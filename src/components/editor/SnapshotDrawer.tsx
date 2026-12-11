import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, History, RotateCcw, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import {
  diffSnapshot,
  formatAppError,
  isAppError,
  listSnapshots,
} from "../../lib/tauri";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type {
  DiffLine,
  SnapshotDiff,
  SnapshotEntry,
  SnapshotReason,
} from "../../types/ipc";

export interface SnapshotDrawerProps {
  isOpen: boolean;
  relPath: string;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTimestamp(iso: string, language: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  try {
    return date.toLocaleString(language === "id" ? "id-ID" : "en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return iso;
  }
}

function getReasonBadgeStyle(reason: SnapshotReason): {
  backgroundColor: string;
  color: string;
} {
  switch (reason) {
    case "pre_ai":
      return {
        backgroundColor: "var(--accent-soft)",
        color: "var(--accent-hover)",
      };
    case "pre_conflict":
    case "pre_delete":
      return {
        backgroundColor: "var(--bg-hover)",
        color: "var(--danger)",
      };
    case "periodic":
    default:
      return {
        backgroundColor: "var(--bg-sidebar)",
        color: "var(--text-secondary)",
      };
  }
}

function getDiffLineAppearance(kind: DiffLine["kind"]): {
  prefix: string;
  backgroundColor: string;
  prefixColor: string;
  textColor: string;
} {
  switch (kind) {
    case "insert":
      return {
        prefix: "+",
        backgroundColor: "rgba(21, 128, 61, 0.12)",
        prefixColor: "var(--success)",
        textColor: "var(--text-primary)",
      };
    case "delete":
      return {
        prefix: "-",
        backgroundColor: "rgba(185, 28, 28, 0.12)",
        prefixColor: "var(--danger)",
        textColor: "var(--text-primary)",
      };
    case "equal":
    default:
      return {
        prefix: " ",
        backgroundColor: "transparent",
        prefixColor: "var(--text-secondary)",
        textColor: "var(--text-secondary)",
      };
  }
}

export function SnapshotDrawer({
  isOpen,
  relPath,
  onClose,
}: SnapshotDrawerProps) {
  const language = useWorkspaceStore((s) => s.language);
  const restoreSnapshotFromHistory = useEditorStore(
    (s) => s.restoreSnapshotFromHistory
  );
  const reloadNoteFromDisk = useEditorStore((s) => s.reloadNoteFromDisk);
  const copy = language === "id" ? id : en;
  const headingId = useId();
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const loadSeqRef = useRef(0);
  const diffSeqRef = useRef(0);

  const [snapshots, setSnapshots] = useState<SnapshotEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [diff, setDiff] = useState<SnapshotDiff | null>(null);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [isLoadingDiff, setIsLoadingDiff] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isConflict, setIsConflict] = useState(false);

  const loadDiffForSnapshot = useCallback(
    async (targetRelPath: string, snapshotId: string) => {
      const seq = ++diffSeqRef.current;
      setSelectedId(snapshotId);
      setDiff(null);
      setIsLoadingDiff(true);
      setError(null);
      setIsConflict(false);
      try {
        const result = await diffSnapshot(targetRelPath, snapshotId);
        if (diffSeqRef.current !== seq) return;
        setDiff(result);
      } catch (err) {
        if (diffSeqRef.current !== seq) return;
        setDiff(null);
        setError(formatAppError(err));
      } finally {
        if (diffSeqRef.current === seq) {
          setIsLoadingDiff(false);
        }
      }
    },
    []
  );

  const loadSnapshotsList = useCallback(
    async (targetRelPath: string) => {
      const seq = ++loadSeqRef.current;
      diffSeqRef.current += 1;
      setIsLoadingList(true);
      setError(null);
      setIsConflict(false);
      setDiff(null);
      setSelectedId(null);

      try {
        const entries = await listSnapshots(targetRelPath);
        if (loadSeqRef.current !== seq) return;
        setSnapshots(entries);
        setIsLoadingList(false);
        if (entries.length > 0) {
          void loadDiffForSnapshot(targetRelPath, entries[0].snapshotId);
        }
      } catch (err) {
        if (loadSeqRef.current !== seq) return;
        setSnapshots([]);
        setIsLoadingList(false);
        setError(formatAppError(err));
      }
    },
    [loadDiffForSnapshot]
  );

  useEffect(() => {
    if (!isOpen) return;
    void loadSnapshotsList(relPath);
    const frame = requestAnimationFrame(() => {
      closeBtnRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen, loadSnapshotsList, relPath]);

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

  const handleRestore = async () => {
    if (!selectedId || !diff || isLoadingDiff || isRestoring) return;
    setIsRestoring(true);
    setError(null);
    setIsConflict(false);
    try {
      await restoreSnapshotFromHistory(relPath, selectedId);
      onClose();
    } catch (err) {
      setError(formatAppError(err));
      setIsConflict(isAppError(err) && err.code === "CONFLICT_DETECTED");
    } finally {
      setIsRestoring(false);
    }
  };

  const handleReloadFromDisk = async () => {
    setError(null);
    setIsConflict(false);
    try {
      await reloadNoteFromDisk(relPath);
      if (selectedId) {
        await loadDiffForSnapshot(relPath, selectedId);
      }
    } catch (err) {
      setError(formatAppError(err));
    }
  };

  const drawerContent = (
    <div
      className="nyatat-modal-backdrop nyatat-backdrop-blur nyatat-no-print fixed inset-0 z-50 flex justify-end bg-black/35"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        data-testid="snapshot-drawer"
        className="nyatat-drawer-right flex h-full w-[440px] max-w-[92vw] shrink-0 flex-col border-l"
        style={{
          borderColor: "var(--border-subtle)",
          backgroundColor: "var(--bg-elevated)",
          color: "var(--text-primary)",
          boxShadow: "var(--shadow-drawer)",
        }}
      >
        <header
          className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-4"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <History
              className="h-4 w-4 shrink-0"
              style={{ color: "var(--accent)" }}
              aria-hidden="true"
            />
            <h2 id={headingId} className="truncate text-sm font-semibold">
              {copy.snapshots.title}
            </h2>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label={copy.snapshots.close}
            title={copy.snapshots.close}
            className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        {error && (
          <div
            role="alert"
            className="mx-4 mt-3 flex flex-col gap-2 rounded-lg border px-3 py-2 text-xs"
            style={{
              borderColor: "var(--danger)",
              backgroundColor: "var(--bg-card)",
              color: "var(--danger)",
            }}
          >
            <div className="flex items-start gap-2">
              <AlertTriangle
                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1 break-words">
                <p>{error}</p>
                {isConflict && (
                  <p
                    className="mt-1"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.snapshots.conflictHint}
                  </p>
                )}
              </div>
            </div>
            {isConflict && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void handleReloadFromDisk()}
                  className="rounded border px-2 py-1 text-[11px] font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  style={{
                    borderColor: "var(--danger)",
                    color: "var(--danger)",
                  }}
                >
                  {copy.editor.reloadFromDisk}
                </button>
              </div>
            )}
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className="nyatat-scroll max-h-[210px] shrink-0 border-b p-3"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            {isLoadingList ? (
              <p
                className="px-2 py-4 text-center text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                {copy.snapshots.loading}
              </p>
            ) : snapshots.length === 0 ? (
              <p
                className="px-2 py-4 text-center text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                {copy.snapshots.empty}
              </p>
            ) : (
              <ul className="space-y-1">
                {snapshots.map((entry) => {
                  const isSelected = entry.snapshotId === selectedId;
                  const reasonLabel =
                    copy.snapshots.reasons[entry.reason] ?? entry.reason;
                  const badgeStyle = getReasonBadgeStyle(entry.reason);
                  return (
                    <li key={entry.snapshotId}>
                      <button
                        type="button"
                        onClick={() =>
                          void loadDiffForSnapshot(relPath, entry.snapshotId)
                        }
                        aria-pressed={isSelected}
                        className="flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                        style={{
                          borderColor: isSelected
                            ? "var(--accent)"
                            : "transparent",
                          backgroundColor: isSelected
                            ? "var(--bg-active)"
                            : "transparent",
                        }}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                            style={badgeStyle}
                          >
                            {reasonLabel}
                          </span>
                          <span
                            className="tabular-nums truncate font-medium"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {formatTimestamp(entry.createdAt, language)}
                          </span>
                        </div>
                        <span
                          className="tabular-nums shrink-0 text-[11px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {formatBytes(entry.sizeBytes)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="flex min-h-0 flex-1 flex-col">
            <div
              className="flex shrink-0 items-center justify-between border-b px-4 py-2 text-[11px] font-semibold tracking-wide uppercase"
              style={{
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <span>{copy.snapshots.diffTitle}</span>
            </div>

            <div className="nyatat-scroll min-h-0 flex-1 p-3 font-mono text-xs leading-relaxed">
              {isLoadingDiff ? (
                <p
                  className="py-6 text-center font-sans text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.snapshots.diffLoading}
                </p>
              ) : !selectedId ? (
                <p
                  className="py-6 text-center font-sans text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.snapshots.selectPrompt}
                </p>
              ) : !diff || diff.lines.length === 0 ? (
                <p
                  className="py-6 text-center font-sans text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.snapshots.diffEmpty}
                </p>
              ) : (
                <div
                  data-testid="snapshot-diff-lines"
                  className="overflow-hidden rounded-lg border"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  {diff.lines.map((line, index) => {
                    const appearance = getDiffLineAppearance(line.kind);
                    return (
                      <div
                        key={`${diff.snapshotId}:${index}`}
                        data-diff-kind={line.kind}
                        className="flex items-start gap-2 px-2.5 py-0.5 whitespace-pre-wrap break-words"
                        style={{
                          backgroundColor: appearance.backgroundColor,
                          color: appearance.textColor,
                        }}
                      >
                        <span
                          aria-hidden="true"
                          className="w-3 shrink-0 select-none font-semibold"
                          style={{ color: appearance.prefixColor }}
                        >
                          {appearance.prefix}
                        </span>
                        <span className="min-w-0 flex-1">{line.text}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        <footer
          className="flex shrink-0 items-center justify-end gap-2 border-t px-4 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)",
            }}
          >
            {copy.snapshots.cancel}
          </button>
          <button
            type="button"
            disabled={!selectedId || !diff || isLoadingDiff || isRestoring}
            onClick={() => void handleRestore()}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-opacity disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-fg)",
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {isRestoring ? copy.snapshots.restoring : copy.snapshots.restore}
            </span>
          </button>
        </footer>
      </aside>
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(drawerContent, document.body)
    : drawerContent;
}
