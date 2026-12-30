import { create } from "zustand";

export interface ConfirmOptions {
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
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
