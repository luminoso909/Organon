import { useEffect, useRef, useState } from "react";
import { Download, FileText, Loader2 } from "lucide-react";

interface ExportMenuButtonProps {
  disabled?: boolean;
  loading?: boolean;
  variant?: "boxed" | "bare";
  onExportMarkdown: () => void | Promise<void>;
  onExportPdf: () => void | Promise<void>;
}

export function ExportMenuButton({
  disabled = false,
  loading = false,
  variant = "boxed",
  onExportMarkdown,
  onExportPdf,
}: ExportMenuButtonProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        (menuRef.current && target && menuRef.current.contains(target)) ||
        (btnRef.current && target && btnRef.current.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const handleToggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      const menuW = 164;
      const menuH = 92;
      const left = Math.max(8, Math.min(rect.right - menuW, window.innerWidth - menuW - 8));
      const top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - menuH - 8));
      setPos({ top, left });
    }
    setOpen(true);
  };

  return (
    <div className="relative">
      <button
        ref={btnRef}
        type="button"
        disabled={disabled || loading}
        onClick={handleToggle}
        title="导出"
        className={
          variant === "bare"
            ? "w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] disabled:opacity-50"
            : "w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer transition-all hover:border-[var(--org-accent)] disabled:opacity-50"
        }
        style={
          variant === "bare"
            ? { color: "var(--org-fg)" }
            : {
                background: "var(--org-surface)",
                borderColor: "var(--org-border)",
                color: "var(--org-fg)",
              }
        }
      >
        {loading ? (
          <Loader2 className={variant === "bare" ? "w-3.5 h-3.5 animate-spin" : "w-4 h-4 animate-spin"} />
        ) : (
          <Download className={variant === "bare" ? "w-3.5 h-3.5" : "w-4 h-4"} />
        )}
      </button>

      {open && pos && (
        <div
          ref={menuRef}
          className="fixed w-[164px] rounded-xl border shadow-xl p-1.5 z-[70] space-y-0.5 text-xs"
          style={{
            top: pos.top,
            left: pos.left,
            background: "var(--org-surface)",
          }}
        >
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              void onExportMarkdown();
            }}
            className="w-full text-left px-2.5 py-2 rounded-lg cursor-pointer font-medium hover:bg-[var(--org-hover)] flex items-center gap-2"
          >
            <Download className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--org-accent)" }} />
            <span>导出 Markdown</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              void onExportPdf();
            }}
            className="w-full text-left px-2.5 py-2 rounded-lg cursor-pointer font-medium hover:bg-[var(--org-hover)] flex items-center gap-2"
          >
            <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--org-accent)" }} />
            <span>导出 PDF</span>
          </button>
        </div>
      )}
    </div>
  );
}
