import { useCallback, useEffect, useId, useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { Activity, CheckCircle2, Download, RefreshCw, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import {
  exportDiagnosticsBundle,
  formatAppError,
  getHealthDiagnostics,
} from "../../lib/tauri";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { HealthDiagnostics } from "../../types/ipc";

export interface DiagnosticsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) {
    return `${Math.max(0, Math.round(bytes))} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function DiagnosticsModal({ isOpen, onClose }: DiagnosticsModalProps) {
  const language = useWorkspaceStore((s) => s.language);
  const copy = language === "id" ? id : en;
  const headingId = useId();

  const [metrics, setMetrics] = useState<HealthDiagnostics | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportedNotice, setExportedNotice] = useState(false);

  const loadMetrics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getHealthDiagnostics();
      setMetrics(data);
    } catch (err) {
      setError(formatAppError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setExportedNotice(false);
    void loadMetrics();
  }, [isOpen, loadMetrics]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleExportBundle = async () => {
    if (exporting) return;
    setError(null);
    setExportedNotice(false);
    setExporting(true);
    try {
      const destPath = await saveDialog({
        defaultPath: "nyatat-diagnostics.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof destPath === "string" && destPath.trim()) {
        await exportDiagnosticsBundle(destPath);
        setExportedNotice(true);
      }
    } catch (err) {
      setError(formatAppError(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className="nyatat-modal-backdrop nyatat-backdrop-blur fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[10vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        data-testid="diagnostics-modal"
        className="nyatat-modal-surface w-full max-w-xl rounded-xl border shadow-2xl"
        style={{
          borderColor: "var(--border-strong)",
          backgroundColor: "var(--bg-elevated)",
          color: "var(--text-primary)",
        }}
      >
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2">
            <Activity
              className="h-4 w-4 shrink-0"
              style={{ color: "var(--accent)" }}
              aria-hidden="true"
            />
            <div>
              <h2 id={headingId} className="text-sm font-semibold">
                {copy.diagnostics.title}
              </h2>
              <p
                className="text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {copy.diagnostics.subtitle}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={copy.diagnostics.close}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-4 p-4">
          {loading && !metrics ? (
            <p
              className="py-4 text-center text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.diagnostics.loading}
            </p>
          ) : null}

          {metrics && (
            <>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <div
                  className="rounded-lg border px-3 py-2"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <dt
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.diagnostics.totalPages}
                  </dt>
                  <dd className="tabular-nums text-base font-semibold">
                    {metrics.totalPages}
                  </dd>
                </div>

                <div
                  className="rounded-lg border px-3 py-2"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <dt
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.diagnostics.totalTasks}
                  </dt>
                  <dd className="tabular-nums text-base font-semibold">
                    {metrics.totalTasks}
                  </dd>
                </div>

                <div
                  className="rounded-lg border px-3 py-2"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <dt
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.diagnostics.ftsLatency}
                  </dt>
                  <dd className="tabular-nums text-base font-semibold">
                    {metrics.ftsLatencyMs} ms
                  </dd>
                </div>

                <div
                  className="rounded-lg border px-3 py-2"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <dt
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.diagnostics.indexSize}
                  </dt>
                  <dd className="tabular-nums text-sm font-semibold">
                    {formatByteSize(metrics.indexSizeBytes)}
                  </dd>
                </div>

                <div
                  className="rounded-lg border px-3 py-2 sm:col-span-2"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <dt
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.diagnostics.snapshotSize}
                  </dt>
                  <dd className="tabular-nums text-sm font-semibold">
                    {formatByteSize(metrics.snapshotSizeBytes)}
                  </dd>
                </div>
              </dl>

              <div className="space-y-1.5">
                <p
                  className="text-xs font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.diagnostics.recentErrors}
                </p>
                {metrics.lastErrors.length === 0 ? (
                  <p
                    className="rounded-lg border px-3 py-2 text-xs"
                    style={{
                      borderColor: "var(--border-subtle)",
                      backgroundColor: "var(--bg-sidebar)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {copy.diagnostics.noErrors}
                  </p>
                ) : (
                  <ul
                    className="nyatat-scroll max-h-40 space-y-1 rounded-lg border p-2.5 font-mono text-[11px]"
                    style={{
                      borderColor: "var(--border-subtle)",
                      backgroundColor: "var(--bg-sidebar)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {metrics.lastErrors.map((line, idx) => (
                      <li key={`${idx}-${line}`} className="break-words">
                        {line}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-md border px-3 py-1.5 text-xs"
              style={{
                borderColor: "var(--danger)",
                color: "var(--danger)",
              }}
            >
              {error}
            </p>
          )}

          {exportedNotice && !error && (
            <p
              role="status"
              className="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs"
              style={{
                borderColor: "var(--success)",
                color: "var(--success)",
              }}
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{copy.diagnostics.exportedNotice}</span>
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadMetrics()}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)",
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.diagnostics.refresh}</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                style={{
                  borderColor: "var(--border-strong)",
                  color: "var(--text-secondary)",
                }}
              >
                {copy.diagnostics.close}
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExportBundle()}
                className="inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                style={{
                  backgroundColor: "var(--accent)",
                  color: "var(--accent-fg)",
                }}
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {exporting
                    ? copy.diagnostics.exporting
                    : copy.diagnostics.exportBundle}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
