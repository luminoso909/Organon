import { create } from "zustand";

export interface ConfirmOptions {
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  hideCancel?: boolean;
}

interface ActiveConfirm extends ConfirmOptions {
  resolve: (value: boolean) => void;
}

interface ConfirmState {
  current: ActiveConfirm | null;
  ask: (options: ConfirmOptions) => Promise<boolean>;
  respond: (confirmed: boolean) => void;
}

export const useConfirmStore = create<ConfirmState>((set, get) => ({
  current: null,

  ask: (options) =>
    new Promise<boolean>((resolve) => {
      const prev = get().current;
      if (prev) {
        prev.resolve(false);
      }
      set({
        current: {
          confirmLabel: options.danger ? "确认删除" : "确认",
          cancelLabel: "取消",
          danger: false,
          ...options,
          resolve,
        },
      });
    }),

  respond: (confirmed) => {
    const cur = get().current;
    if (cur) {
      cur.resolve(confirmed);
    }
    set({ current: null });
  },
}));

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return useConfirmStore.getState().ask(options);
}

export function alertAction(options: Omit<ConfirmOptions, "cancelLabel" | "hideCancel">): Promise<boolean> {
  return useConfirmStore.getState().ask({
    confirmLabel: "我知道了",
    ...options,
    hideCancel: true,
  });
}

export function showTerminalBusyAlert(processName?: string): Promise<boolean> {
  const proc = processName?.trim();
  const procLabel = proc ? `「${proc}」` : "前台进程";
  return alertAction({
    title: "终端正在运行进程，已阻断发送",
    description:
      `右侧终端当前正在运行 ${procLabel}，本次操作已被直接阻断，不会向终端写入任何需求或命令。\n\n` +
      "请等待当前进程结束，或在右侧终端按 Ctrl+C 终止后再试；如需多任务并行，可在「设置 → 模型注册」切换为后台静默模式或 API。",
    confirmLabel: "我知道了",
  });
}
