import { useCallback, useEffect, useState } from "react";
import { GitBranch, RefreshCw, UploadCloud, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import {
  formatAppError,
  gitInitRepo,
  gitStatus,
  gitSync,
  isTauriRuntime,
} from "../../lib/tauri";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { GitStatusInfo } from "../../types/ipc";

interface GitSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function GitSyncModal({ isOpen, onClose }: GitSyncModalProps) {
  const language = useWorkspaceStore((s) => s.language);
  const copy = language === "id" ? id : en;

  const [status, setStatus] = useState<GitStatusInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [initializing, setInitializing] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [resultMsg, setResultMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLoading(true);
    setError(null);
    try {
      const info = await gitStatus();
      setStatus(info);
    } catch (err) {
      setError(formatAppError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setResultMsg(null);
    setError(null);
    void loadStatus();
  }, [isOpen, loadStatus]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleInit = async () => {
    setInitializing(true);
    setError(null);
    setResultMsg(null);
    try {
      const next = await gitInitRepo();
      setStatus(next);
    } catch (err) {
      setError(formatAppError(err));
    } finally {
      setInitializing(false);
    }
  };

  const handleSync = async (e: React.FormEvent) => {
    e.preventDefault();
    setSyncing(true);
    setError(null);
    setResultMsg(null);
    try {
      const res = await gitSync(commitMsg);
      setResultMsg(res.message);
      setCommitMsg("");
      await loadStatus();
    } catch (err) {
      setError(formatAppError(err));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={copy.gitSync.title}
      data-testid="git-sync-modal"
      className="nyatat-backdrop-blur fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="nyatat-modal-in flex w-full max-w-md flex-col gap-4 rounded-2xl border p-5 shadow-2xl"
        style={{
          borderColor: "var(--border-strong)",
          backgroundColor: "var(--bg-elevated)",
          color: "var(--text-primary)",
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <GitBranch className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold">{copy.gitSync.title}</h2>
              <p
                className="text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                {copy.gitSync.subtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void loadStatus()}
              disabled={loading}
              aria-label={copy.gitSync.refresh}
              className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded-lg hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={copy.gitSync.close}
              className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded-lg hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border px-3 py-2 text-xs"
            style={{
              borderColor: "var(--danger)",
              backgroundColor: "var(--bg-card)",
              color: "var(--danger)",
            }}
          >
            {error}
          </div>
        )}

        {resultMsg && (
          <div
            role="status"
            className="rounded-lg border px-3 py-2 text-xs"
            style={{
              borderColor: "var(--accent)",
              backgroundColor: "var(--accent-soft)",
              color: "var(--text-primary)",
            }}
          >
            {resultMsg}
          </div>
        )}

        {status && !status.gitAvailable ? (
          <p className="text-xs" style={{ color: "var(--danger)" }}>
            {copy.gitSync.gitMissing}
          </p>
        ) : status && !status.isRepo ? (
          <div
            className="flex flex-col gap-3 rounded-xl border p-4 text-xs"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "var(--bg-card)",
            }}
          >
            <p style={{ color: "var(--text-secondary)" }}>
              {copy.gitSync.notRepo}
            </p>
            <button
              type="button"
              disabled={initializing}
              onClick={() => void handleInit()}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-3 font-medium"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-fg)",
              }}
            >
              <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {initializing
                  ? copy.gitSync.initializing
                  : copy.gitSync.initRepo}
              </span>
            </button>
          </div>
        ) : (
          <>
            <div
              className="grid grid-cols-3 gap-2 rounded-xl border p-3 text-xs"
              style={{
                borderColor: "var(--border-subtle)",
                backgroundColor: "var(--bg-card)",
              }}
            >
              <div>
                <p
                  className="text-[11px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.gitSync.branch}
                </p>
                <p className="truncate font-semibold">
                  {status?.branch ?? "main"}
                </p>
              </div>
              <div>
                <p
                  className="text-[11px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.gitSync.remote}
                </p>
                <p className="truncate font-semibold">
                  {status?.remote ?? copy.gitSync.noRemote}
                </p>
              </div>
              <div>
                <p
                  className="text-[11px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.gitSync.changes}
                </p>
                <p className="tabular-nums font-semibold">
                  {status?.changedFiles ?? 0}
                </p>
              </div>
            </div>

            {status && status.summaryLines.length > 0 ? (
              <pre
                className="nyatat-scroll max-h-28 overflow-y-auto rounded-lg border p-2.5 font-mono text-[11px]"
                style={{
                  borderColor: "var(--border-subtle)",
                  backgroundColor: "var(--bg-canvas)",
                  color: "var(--text-secondary)",
                }}
              >
                {status.summaryLines.slice(0, 12).join("\n")}
              </pre>
            ) : (
              <p
                className="text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                {copy.gitSync.cleanTree}
              </p>
            )}

            <form
              onSubmit={(e) => void handleSync(e)}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={commitMsg}
                onChange={(e) => setCommitMsg(e.target.value)}
                placeholder={copy.gitSync.commitPlaceholder}
                aria-label={copy.gitSync.commitPlaceholder}
                className="h-8 min-w-0 flex-1 rounded-lg border px-2.5 text-xs outline-none focus:border-[var(--accent)]"
                style={{
                  borderColor: "var(--border-subtle)",
                  backgroundColor: "var(--bg-canvas)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                type="submit"
                disabled={syncing}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-60"
                style={{
                  backgroundColor: "var(--accent)",
                  color: "var(--accent-fg)",
                }}
              >
                <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {syncing ? copy.gitSync.syncing : copy.gitSync.syncNow}
                </span>
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
