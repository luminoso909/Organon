import { apiFetch } from "@/api/client";
import { alertAction, showTerminalBusyAlert } from "@/stores/confirmStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import type { AppSettings, CLICommand } from "@/types/api";

export type CLITaskKind = "outline" | "chapter" | "block_regen" | "block_insert" | "questions";

export interface PreparedCLITask {
  cli: CLICommand;
  task_kind: CLITaskKind;
  task_file: string;
  working_dir: string;
  shell_command: string;
  summary: string;
  auto_submit_enter?: boolean;
  auto_submit_delay_ms?: number;
}

export function isTerminalCLIMode(settings: AppSettings): boolean {
  const b = settings.models.bindings;
  if (!b.use_role_overrides) {
    return b.active_engine === "cli" && b.cli_execution_mode === "terminal";
  }
  return b.prefer_cli_for_heavy_tasks && b.cli_execution_mode === "terminal";
}

export function getActiveModelSummary(settings: AppSettings): {
  engine: "api" | "cli";
  label: string;
  modeTag: string;
} {
  const b = settings.models.bindings;
  if (!b.use_role_overrides) {
    if (b.active_engine === "cli") {
      return {
        engine: "cli",
        label: `CLI · ${b.active_cli}`,
        modeTag: b.cli_execution_mode === "terminal" ? "右侧终端" : "后台静默",
      };
    }
    const provider = settings.models.providers.find((p) => p.id === b.active_provider_id);
    const providerName = provider?.name ?? b.active_provider_id;
    return {
      engine: "api",
      label: `${providerName} · ${b.active_model}`,
      modeTag: "API",
    };
  }

  if (b.prefer_cli_for_heavy_tasks) {
    return {
      engine: "cli",
      label: `分角色 · CLI ${b.preferred_cli}`,
      modeTag: b.cli_execution_mode === "terminal" ? "右侧终端" : "后台静默",
    };
  }
  return {
    engine: "api",
    label: `分角色 · ${b.chapter_model}`,
    modeTag: "API",
  };
}

let dispatchInFlight = false;

export async function dispatchTerminalCLITask(payload: {
  task_kind: CLITaskKind;
  course_id: string;
  chapter_id?: string;
  block_id?: string;
  params?: Record<string, unknown>;
}): Promise<PreparedCLITask> {
  const ws = useWorkspaceStore.getState();
  if (dispatchInFlight) {
    void showTerminalBusyAlert(ws.terminalProcess || "CLI");
    throw new Error("当前终端已有任务正在启动，已阻断本次发送，请稍后再试。");
  }
  if (!ws.terminalConnected || !ws.terminalWriter) {
    ws.revealRightDockPanel("terminal");
    void alertAction({
      title: "终端尚未连接，已阻断发送",
      description: "右侧终端尚未连接完成，本次命令未发送。请等待终端就绪后重试。",
    });
    throw new Error("右侧终端尚未连接，请等待连接后重试。");
  }
  if (ws.terminalBusy) {
    void showTerminalBusyAlert(ws.terminalProcess);
    const label = ws.terminalProcess ? `（${ws.terminalProcess}）` : "";
    throw new Error(
      `当前终端正在运行进程${label}，已阻断本次发送，不会向终端写入命令。`
    );
  }

  dispatchInFlight = true;
  try {
    // Authoritative backend busy check before creating any task file or writing to PTY
    const liveStatus = await apiFetch<{ connected: boolean; busy: boolean; process: string }>(
      "/api/terminal/status"
    );
    ws.setTerminalStatus(liveStatus);
    if (!liveStatus.connected) {
      void alertAction({
        title: "终端尚未连接，已阻断发送",
        description: "右侧终端尚未连接完成，本次命令未发送。请等待终端就绪后重试。",
      });
      throw new Error("右侧终端尚未连接，请等待连接后重试。");
    }
    if (liveStatus.busy) {
      void showTerminalBusyAlert(liveStatus.process);
      const label = liveStatus.process ? `（${liveStatus.process}）` : "";
      throw new Error(
        `当前终端正在运行进程${label}，已阻断本次发送，不会向终端写入命令。`
      );
    }

    let res: PreparedCLITask;
    try {
      res = await apiFetch<PreparedCLITask>("/api/cli/prepare-task", {
        method: "POST",
        body: JSON.stringify({
          task_kind: payload.task_kind,
          course_id: payload.course_id,
          chapter_id: payload.chapter_id ?? null,
          block_id: payload.block_id ?? null,
          params: payload.params ?? {},
        }),
      });
    } catch (err) {
      const msg = String(err);
      if (msg.includes("409") || msg.includes("正在运行进程")) {
        void showTerminalBusyAlert(useWorkspaceStore.getState().terminalProcess);
      }
      throw err;
    }

    const current = useWorkspaceStore.getState();
    if (
      current.terminalWriter !== ws.terminalWriter ||
      !current.terminalConnected ||
      current.terminalBusy
    ) {
      if (current.terminalBusy) {
        void showTerminalBusyAlert(current.terminalProcess);
      }
      throw new Error("终端状态已变化，任务未发送，请重试。");
    }
    if (!ws.terminalWriter(res.shell_command + "\r")) {
      throw new Error("终端连接已断开，命令未发送，请重试。");
    }
    // Optimistically mark terminal busy immediately so rapid second clicks are blocked, never queued
    ws.setTerminalStatus({ connected: true, busy: true, process: res.cli });
    ws.revealRightDockPanel("terminal");
    if (res.auto_submit_enter) {
      const delay = Math.max(800, res.auto_submit_delay_ms ?? 1800);
      const writerRef = ws.terminalWriter;
      window.setTimeout(() => {
        const latest = useWorkspaceStore.getState();
        if (latest.terminalConnected && latest.terminalWriter === writerRef && latest.terminalBusy) {
          writerRef("\r");
        }
      }, delay);
    }
    return res;
  } finally {
    dispatchInFlight = false;
  }
}
