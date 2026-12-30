import { apiFetch } from "@/api/client";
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

export async function dispatchTerminalCLITask(payload: {
  task_kind: CLITaskKind;
  course_id: string;
  chapter_id?: string;
  block_id?: string;
  params?: Record<string, unknown>;
}): Promise<PreparedCLITask> {
  const ws = useWorkspaceStore.getState();
  if (ws.terminalBusy) {
    const label = ws.terminalProcess ? `（${ws.terminalProcess}）` : "";
    throw new Error(
      `当前终端正在运行进程${label}，无法启动其他 CLI 任务。请等待当前进程结束或在右侧终端按 Ctrl+C 终止后再试。`
    );
  }
  const res = await apiFetch<PreparedCLITask>("/api/cli/prepare-task", {
    method: "POST",
    body: JSON.stringify({
      task_kind: payload.task_kind,
      course_id: payload.course_id,
      chapter_id: payload.chapter_id ?? null,
      block_id: payload.block_id ?? null,
      params: payload.params ?? {},
    }),
  });
  ws.sendToTerminal(`${res.shell_command}\n`);
  return res;
}
