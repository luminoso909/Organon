import React from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallbackTitle?: string;
  compact?: boolean;
  resetKey?: string | number;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error("[Organon ErrorBoundary]", error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  handleReset = () => {
    this.setState({ error: null });
  };

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    const { fallbackTitle = "该面板渲染出现异常", compact = false } = this.props;
    return (
      <div
        className={`flex flex-col items-center justify-center text-center gap-2.5 ${
          compact ? "p-3" : "p-6 h-full"
        }`}
        style={{ color: "var(--org-muted)" }}
      >
        <div
          className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full border"
          style={{
            background: "rgba(239, 68, 68, 0.08)",
            borderColor: "#FCA5A5",
            color: "#DC2626",
          }}
        >
          <AlertTriangle className="w-3.5 h-3.5" />
          {fallbackTitle}
        </div>
        <p className="text-xs max-w-md break-words opacity-85">
          {this.state.error.message || "未知渲染错误"}
        </p>
        <button
          type="button"
          onClick={this.handleReset}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)]"
          style={{ background: "var(--org-surface)", color: "var(--org-fg)" }}
        >
          <RotateCcw className="w-3.5 h-3.5" />
          重试渲染
        </button>
      </div>
    );
  }
}
