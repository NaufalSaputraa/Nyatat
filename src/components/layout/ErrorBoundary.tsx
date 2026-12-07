import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { useWorkspaceStore } from "../../stores/workspaceStore";

interface ErrorBoundaryProps {
  label?: string;
  overlay?: boolean;
  onReset?: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || "Unexpected rendering error",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[ErrorBoundary:${this.props.label ?? "panel"}]`, error, info.componentStack);
  }

  private handleReset = (): void => {
    this.props.onReset?.();
    this.setState({ hasError: false, errorMessage: null });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const lang = useWorkspaceStore.getState().language;
    const copy = lang === "id" ? id : en;

    const alertCard = (
      <div
        role="alert"
        className={
          this.props.overlay
            ? "flex w-full max-w-md flex-col items-center justify-center gap-3 rounded-xl border p-6 text-center shadow-2xl"
            : "flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center"
        }
        style={{
          borderColor: this.props.overlay ? "var(--border-strong)" : undefined,
          backgroundColor: this.props.overlay ? "var(--bg-elevated)" : "var(--bg-canvas)",
          color: "var(--text-primary)",
        }}
      >
        <AlertTriangle
          className="h-6 w-6 shrink-0"
          style={{ color: "var(--danger)" }}
          aria-hidden="true"
        />
        <div className="max-w-sm space-y-1">
          <p className="text-sm font-medium">{copy.errorBoundary.title}</p>
          {this.props.label && (
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {this.props.label}
            </p>
          )}
          {this.state.errorMessage && (
            <p
              className="mt-1 rounded border px-2.5 py-1.5 text-left font-mono text-xs break-words"
              style={{
                borderColor: "var(--border-subtle)",
                backgroundColor: "var(--bg-sidebar)",
                color: "var(--text-secondary)",
              }}
            >
              {this.state.errorMessage}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={this.handleReset}
          className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors"
          style={{
            borderColor: "var(--border-strong)",
            backgroundColor: "var(--bg-elevated)",
            color: "var(--text-primary)",
          }}
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          {copy.errorBoundary.retry}
        </button>
      </div>
    );

    if (this.props.overlay) {
      return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-6">
          {alertCard}
        </div>
      );
    }

    return alertCard;
  }
}
