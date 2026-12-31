import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import { AlertTriangle, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import { apiFetch, openLocalSocket } from "@/api/client";
import { deriveXtermTheme, FONT_THEME_STACKS } from "@/lib/themeEngine";
import { confirmAction, showTerminalBusyAlert } from "@/stores/confirmStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";

import type { TerminalShortcut } from "@/types/api";

const EMPTY_SHORTCUTS: TerminalShortcut[] = [];

interface TerminalPanelProps {
  activeCourseId: string | null;
}

export function TerminalPanel({ activeCourseId }: TerminalPanelProps) {
  const appearance = useSettingsStore((s) => s.settings.appearance);
  const terminalShortcuts = useSettingsStore(
    (s) => s.settings.models.terminal_shortcuts ?? EMPTY_SHORTCUTS
  );
  const registerTerminalWriter = useWorkspaceStore((s) => s.registerTerminalWriter);
  const terminalBusy = useWorkspaceStore((s) => s.terminalBusy);
  const terminalProcess = useWorkspaceStore((s) => s.terminalProcess);
  const setTerminalStatus = useWorkspaceStore((s) => s.setTerminalStatus);
  const openTab = useWorkspaceStore((s) => s.openTab);
  const setActiveSettingsSection = useWorkspaceStore((s) => s.setActiveSettingsSection);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const initialCourseIdRef = useRef<string | null>(activeCourseId);

  const [connected, setConnected] = useState(false);
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [busyWarning, setBusyWarning] = useState<string | null>(null);
  const warnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showBusyWarning = (procName: string) => {
    const label = procName ? `（${procName}）` : "";
    setBusyWarning(
      `当前终端正在运行进程${label}，无法启动其他 CLI。请等待当前进程结束或在终端按 Ctrl+C 终止后再试。`
    );
    if (warnTimerRef.current) clearTimeout(warnTimerRef.current);
    warnTimerRef.current = setTimeout(() => setBusyWarning(null), 4200);
  };

  // Mount single persistent xterm.js & WebSocket PTY (NEVER torn down on sidebar hide or course switch!)
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const fontStack =
      FONT_THEME_STACKS[appearance.font_theme]?.mono ??
      "'SF Mono', ui-monospace, Menlo, monospace";

    const term = new Terminal({
      cursorBlink: true,
      fontSize: appearance.font_size_terminal,
      fontFamily: fontStack,
      theme: deriveXtermTheme(appearance),
      allowTransparency: false,
      scrollback: 3000,
    });
    const fitAddon = new FitAddon();
    const linksAddon = new WebLinksAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(linksAddon);
    term.open(container);
    try {
      fitAddon.fit();
    } catch {
      // Container might start collapsed
    }

    termRef.current = term;
    fitRef.current = fitAddon;

    const controller = new AbortController();
    const initCid = initialCourseIdRef.current;
    const qs = initCid ? `?course_id=${encodeURIComponent(initCid)}` : "";
    let ws: WebSocket | null = null;

    let lastCols = 0;
    let lastRows = 0;
    const sendResize = (force = false) => {
      if (ws?.readyState !== WebSocket.OPEN) return;
      if (!force && term.cols === lastCols && term.rows === lastRows) return;
      lastCols = term.cols;
      lastRows = term.rows;
      ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
    };

    openLocalSocket("terminal", controller.signal, qs).then((socket) => {
      if (controller.signal.aborted) {
        socket.close();
        return;
      }
      ws = socket;
      wsRef.current = socket;
      ws.onopen = () => {
        setConnected(true);
        setTerminalStatus({ connected: true, busy: false, process: "" });
        try {
          fitAddon.fit();
          sendResize(true);
        } catch {
          // Ignore hidden size
        }
      };

      ws.onmessage = (evt) => {
        if (typeof evt.data === "string") {
          term.write(evt.data);
        }
      };

      ws.onclose = () => {
        setConnected(false);
        setTerminalStatus({ connected: false, busy: false, process: "" });
      };
    }).catch(() => {
      if (!controller.signal.aborted) {
        setConnected(false);
        setTerminalStatus({ connected: false, busy: false, process: "" });
      }
    });

    const dataDisp = term.onData((data) => {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    });

    registerTerminalWriter((text: string) => {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data: text }));
        term.focus();
        return true;
      }
      return false;
    });

    let resizeTimer: number | null = null;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      // Do not refit when hidden / 0x0 (preserves live terminal columns while collapsed)
      if (!rect || rect.width < 40 || rect.height < 40) return;
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        try {
          fitAddon.fit();
          sendResize();
        } catch {
          // ignore layout race
        }
      }, 110);
    });
    ro.observe(container);

    return () => {
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      if (warnTimerRef.current) {
        clearTimeout(warnTimerRef.current);
      }
      registerTerminalWriter(null);
      setTerminalStatus({ connected: false, busy: false, process: "" });
      ro.disconnect();
      dataDisp.dispose();
      controller.abort();
      if (ws) ws.onclose = null;
      ws?.close();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      wsRef.current = null;
    };
  }, [reconnectNonce]);

  // Live theme, font size & font family synchronization with global Organon theme
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const fontStack =
      FONT_THEME_STACKS[appearance.font_theme]?.mono ??
      "'SF Mono', ui-monospace, Menlo, monospace";
    term.options.theme = deriveXtermTheme(appearance);
    term.options.fontSize = appearance.font_size_terminal;
    term.options.fontFamily = fontStack;
    try {
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect && rect.width > 40 && rect.height > 40) {
        fitRef.current?.fit();
      }
    } catch {
      // ignore
    }
  }, [appearance]);

  // Guard browser-level page reload / close only while a terminal process is running
  useEffect(() => {
    if (!terminalBusy) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [terminalBusy]);

  const handleRefreshTerminal = async () => {
    let busy = terminalBusy;
    let proc = terminalProcess;
    if (!busy) {
      try {
        const status = await apiFetch<{ connected: boolean; busy: boolean; process: string }>(
          "/api/terminal/status"
        );
        setTerminalStatus(status);
        busy = status.busy;
        proc = status.process;
      } catch {
        // Fall back to local state if status endpoint fails
      }
    }
    if (!busy) {
      setReconnectNonce((n) => n + 1);
      return;
    }
    const procLabel = proc ? `（${proc}）` : "";
    const ok = await confirmAction({
      title: "确认刷新终端？",
      description: `当前终端有进程正在运行${procLabel}，刷新将中断该进程并重新连接终端。是否确认刷新？`,
      confirmLabel: "确认刷新",
      cancelLabel: "取消",
      danger: true,
    });
    if (ok) {
      setReconnectNonce((n) => n + 1);
    }
  };

  const sendQuickShortcut = async (shortcut: TerminalShortcut) => {
    if (terminalBusy) {
      showBusyWarning(terminalProcess);
      void showTerminalBusyAlert(terminalProcess);
      return;
    }
    // Instant authoritative backend check to eliminate any race window
    try {
      const status = await apiFetch<{ connected: boolean; busy: boolean; process: string }>(
        "/api/terminal/status"
      );
      setTerminalStatus(status);
      if (!status.connected) {
        setBusyWarning("终端尚未连接，未发送命令。");
        return;
      }
      if (status.busy) {
        showBusyWarning(status.process);
        void showTerminalBusyAlert(status.process);
        return;
      }
    } catch {
      setBusyWarning("无法确认终端状态，未发送命令。");
      return;
    }

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      setBusyWarning(null);
      ws.send(JSON.stringify({ type: "input", data: `${shortcut.command.trim()}\n` }));
      termRef.current?.focus();
    }
  };

  return (
    <div className="h-full w-full flex flex-col min-h-0 relative">
      {/* Unified Single-Terminal Header (aligned with 想法与解法; custom shortcuts only) */}
      <div
        className="min-h-[44px] px-3.5 py-2 border-b flex flex-wrap items-center justify-between shrink-0 select-none gap-2"
        style={{ background: "var(--org-surface-subtle)" }}
      >
        <div className="flex items-center gap-2 min-w-0 text-sm font-semibold">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${terminalBusy ? "animate-pulse" : ""}`}
            style={{
              backgroundColor: terminalBusy
                ? "#D97706"
                : connected
                ? "var(--org-accent)"
                : "var(--org-border-strong)",
            }}
            title={
              terminalBusy
                ? `运行中：${terminalProcess || "进程"}`
                : connected
                ? "PTY 已连接（空闲）"
                : "未连接"
            }
          />
          <span className="truncate">
            {terminalBusy
              ? `运行中 · ${terminalProcess || "进程"}`
              : connected
              ? "单终端就绪"
              : "连接中..."}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {terminalShortcuts.map((shortcut) => (
            <button
              key={shortcut.id}
              type="button"
              onClick={() => sendQuickShortcut(shortcut)}
              title={
                terminalBusy
                  ? `当前终端正在运行（${terminalProcess || "进程"}），无法同时启动 ${shortcut.label}`
                  : `在当前终端执行：${shortcut.command}`
              }
              className={`px-2.5 py-1 rounded-lg border text-xs font-mono font-medium transition-all ${
                terminalBusy
                  ? "opacity-45 cursor-not-allowed"
                  : "cursor-pointer hover:border-[var(--org-accent)] hover:text-[var(--org-accent)]"
              }`}
              style={{ background: "var(--org-surface)", color: "var(--org-fg)" }}
            >
              {shortcut.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void handleRefreshTerminal()}
            title={
              terminalBusy
                ? `当前正在运行（${terminalProcess || "进程"}），点击将询问是否确认刷新终端`
                : "刷新并重启终端"
            }
            className="org-icon-btn w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer"
            style={{ background: "var(--org-surface)" }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveSettingsSection("terminal");
              openTab({ id: "settings", kind: "settings", title: "设置" });
            }}
            title="终端控制"
            className="org-icon-btn w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer"
            style={{ background: "var(--org-surface)" }}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Busy Process Warning Banner */}
      {busyWarning && (
        <div className="mx-2.5 mt-2 px-3 py-2 rounded-xl border border-amber-300 bg-amber-50/90 text-amber-800 text-xs flex items-start justify-between gap-2 shrink-0">
          <span className="flex items-start gap-1.5 leading-snug">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{busyWarning}</span>
          </span>
          <button
            type="button"
            onClick={() => setBusyWarning(null)}
            className="p-0.5 cursor-pointer opacity-70 hover:opacity-100 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* xterm.js viewport */}
      <div
        ref={containerRef}
        className="flex-1 min-h-0 w-full px-3 py-2 overflow-hidden"
        style={{ background: "var(--org-surface)" }}
      />
    </div>
  );
}
