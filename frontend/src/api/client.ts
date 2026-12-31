/** Lightweight REST + SSE client for Organon backend. */

export class ApiError extends Error {
  constructor(public status: number, detail: string) {
    super(`HTTP ${status}: ${detail}`);
  }
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const resp = await fetch(url, { ...init, headers });
  if (!resp.ok) {
    let detail = resp.statusText;
    try {
      const data = await resp.json();
      detail = data.detail || JSON.stringify(data);
    } catch {
      // ignore parse failure
    }
    throw new ApiError(resp.status, detail);
  }
  return (await resp.json()) as T;
}

// Each connection (including retries) gets a fresh ticket, never logged in the URL.
export async function openLocalSocket(
  channel: "events" | "terminal",
  signal: AbortSignal,
  query = ""
): Promise<WebSocket> {
  const { ticket } = await apiFetch<{ ticket: string }>("/api/ws-ticket/" + channel, {
    method: "POST",
    signal,
  });
  signal.throwIfAborted();
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(protocol + "//" + location.host + "/ws/" + channel + query, [
    "organon",
    ticket,
  ]);
}

export interface SSEEvent {
  event: string;
  data: unknown;
}

export async function streamSSE(
  url: string,
  body: unknown,
  onEvent: (evt: SSEEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!resp.ok || !resp.body) {
    let detail = resp.statusText;
    try {
      const err = await resp.json();
      detail = err.detail || detail;
    } catch {
      // ignore
    }
    throw new Error(`SSE HTTP ${resp.status}: ${detail}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let finished = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      if (!finished) throw new Error("生成连接意外中断，未收到完成事件，请刷新后重试。");
      return;
    }
    buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");

    let sepIndex = buffer.indexOf("\n\n");
    while (sepIndex !== -1) {
      const rawBlock = buffer.slice(0, sepIndex).trim();
      buffer = buffer.slice(sepIndex + 2);
      sepIndex = buffer.indexOf("\n\n");
      if (!rawBlock) continue;

      let eventName = "message";
      const dataLines: string[] = [];
      for (const line of rawBlock.split("\n")) {
        if (line.startsWith("event:")) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trim());
        }
      }
      const dataStr = dataLines.join("\n");
      if (!dataStr) continue;
      let data: unknown;
      try {
        data = JSON.parse(dataStr);
      } catch {
        data = dataStr;
      }
      if (eventName === "done" || eventName === "error") finished = true;
      onEvent({ event: eventName, data });
    }
  }
}
