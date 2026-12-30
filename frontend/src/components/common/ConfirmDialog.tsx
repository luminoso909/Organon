import { useEffect } from "react";
import { AlertTriangle, X } from "lucide-react";
import { useConfirmStore } from "@/stores/confirmStore";

export function ConfirmDialogHost() {
  const current = useConfirmStore((s) => s.current);
  const respond = useConfirmStore((s) => s.respond);

  useEffect(() => {
    if (!current) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        respond(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [current, respond]);

  if (!current) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
      onMouseDown={() => respond(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border shadow-2xl overflow-hidden"
        style={{ background: "var(--org-surface)" }}
      >
        <div className="px-5 py-4 border-b flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
              style={{
                background: current.danger
                  ? "rgba(239, 68, 68, 0.12)"
                  : "var(--org-accent-soft)",
                color: current.danger ? "#DC2626" : "var(--org-accent)",
              }}
            >
              <AlertTriangle className="w-4 h-4" />
            </div>
            <h3 className="text-base font-semibold truncate">{current.title}</h3>
          </div>
          <button
            type="button"
            onClick={() => respond(false)}
            className="org-icon-btn w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-4">
          <p className="text-sm leading-relaxed whitespace-pre-wrap break-words max-h-[50vh] overflow-y-auto" style={{ color: "var(--org-muted)" }}>
            {current.description}
          </p>
        </div>

        <div
          className="px-5 py-3.5 border-t flex items-center justify-end gap-2.5"
          style={{ background: "var(--org-surface-subtle)" }}
        >
          {!current.hideCancel && (
            <button
              type="button"
              onClick={() => respond(false)}
              className="px-4 py-2 rounded-xl border text-sm font-medium cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
              style={{ background: "var(--org-surface)", color: "var(--org-fg)" }}
            >
              {current.cancelLabel ?? "取消"}
            </button>
          )}
          <button
            type="button"
            autoFocus
            onClick={() => respond(true)}
            className="px-4 py-2 rounded-xl text-sm font-medium cursor-pointer transition-opacity hover:opacity-90"
            style={{
              background: current.danger ? "#DC2626" : "var(--org-accent)",
              color: "#FFFFFF",
            }}
          >
            {current.confirmLabel ?? "确认"}
          </button>
        </div>
      </div>
    </div>
  );
}
