import { useState } from "react";
import {
  AlertTriangle,
  Copy,
  FileWarning,
  RefreshCw,
  RotateCcw,
  Save,
  X,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { formatAppError } from "../../lib/tauri";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

export interface ExternalConflictBannerProps {
  relPath: string;
}

export function ExternalConflictBanner({ relPath }: ExternalConflictBannerProps) {
  const session = useEditorStore((s) => s.documentsByPath[relPath]);
  const reloadNoteFromDisk = useEditorStore((s) => s.reloadNoteFromDisk);
  const resolveConflictKeepMine = useEditorStore(
    (s) => s.resolveConflictKeepMine
  );
  const saveConflictCopy = useEditorStore((s) => s.saveConflictCopy);
  const recreateDeletedNote = useEditorStore((s) => s.recreateDeletedNote);
  const evictDocument = useEditorStore((s) => s.evictDocument);
  const language = useWorkspaceStore((s) => s.language);

  const [busyAction, setBusyAction] = useState<
    "reload" | "keep" | "copy" | "restore" | null
  >(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!session || (!session.conflict && !session.deletedOnDisk)) {
    return null;
  }

  const copy = language === "id" ? id : en;

  const handleReload = async () => {
    if (busyAction) return;
    setBusyAction("reload");
    setActionError(null);
    try {
      await reloadNoteFromDisk(relPath);
    } catch (err) {
      setActionError(formatAppError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleKeepMine = async () => {
    if (busyAction) return;
    setBusyAction("keep");
    setActionError(null);
    try {
      await resolveConflictKeepMine(relPath);
    } catch (err) {
      setActionError(formatAppError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveAsCopy = async () => {
    if (busyAction) return;
    setBusyAction("copy");
    setActionError(null);
    try {
      const created = await saveConflictCopy(relPath);
      const ws = useWorkspaceStore.getState();
      await ws.refreshTree().catch(() => undefined);
      if (created) {
        await ws.openNoteTab(created.relPath, created.title).catch(() => undefined);
      }
    } catch (err) {
      setActionError(formatAppError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreDeleted = async () => {
    if (busyAction) return;
    setBusyAction("restore");
    setActionError(null);
    try {
      await recreateDeletedNote(relPath);
      await useWorkspaceStore.getState().refreshTree().catch(() => undefined);
    } catch (err) {
      setActionError(formatAppError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCloseDeletedTab = async () => {
    const ws = useWorkspaceStore.getState();
    const matchingTabs = ws.tabs.filter((t) => t.relPath === relPath);
    evictDocument(relPath);
    if (ws.sidePeekRelPath === relPath) {
      ws.closeSidePeek();
    }
    for (const tab of matchingTabs) {
      await ws.closeTab(tab.id).catch(() => undefined);
    }
  };

  if (session.deletedOnDisk) {
    return (
      <div
        role="alert"
        data-testid="external-deleted-banner"
        className="flex flex-col gap-2 rounded-lg border px-3 py-2.5 text-xs"
        style={{
          borderColor: "var(--danger)",
          backgroundColor: "var(--bg-card)",
          color: "var(--text-primary)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileWarning
              className="h-4 w-4 shrink-0"
              style={{ color: "var(--danger)" }}
              aria-hidden="true"
            />
            <span className="font-medium">{copy.conflictBanner.deletedTitle}</span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleRestoreDeleted()}
              className="inline-flex items-center gap-1 rounded px-2.5 py-1 font-semibold transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-fg)",
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {busyAction === "restore"
                  ? copy.conflictBanner.restoringToDisk
                  : copy.conflictBanner.restoreToDisk}
              </span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleCloseDeletedTab()}
              className="inline-flex items-center gap-1 rounded border px-2.5 py-1 font-medium hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)",
              }}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.conflictBanner.closeTab}</span>
            </button>
          </div>
        </div>

        {actionError && (
          <p className="text-[11px]" style={{ color: "var(--danger)" }}>
            {actionError}
          </p>
        )}
      </div>
    );
  }

  return (
    <div
      role="alert"
      data-testid="external-conflict-banner"
      className="nyatat-toast-in flex flex-col gap-2 rounded-lg border px-3 py-2.5 text-xs"
      style={{
        borderColor: "var(--danger)",
        backgroundColor: "var(--bg-card)",
        color: "var(--text-primary)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlertTriangle
            className="h-4 w-4 shrink-0"
            style={{ color: "var(--danger)" }}
            aria-hidden="true"
          />
          <span className="font-medium">{copy.conflictBanner.conflictTitle}</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleReload()}
            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 font-medium hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)",
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{copy.conflictBanner.reloadFromDisk}</span>
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleKeepMine()}
            className="inline-flex items-center gap-1 rounded px-2.5 py-1 font-semibold transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-fg)",
            }}
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {busyAction === "keep"
                ? copy.conflictBanner.keepingMine
                : copy.conflictBanner.keepMine}
            </span>
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleSaveAsCopy()}
            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 font-medium hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)",
            }}
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {busyAction === "copy"
                ? copy.conflictBanner.savingCopy
                : copy.conflictBanner.saveAsCopy}
            </span>
          </button>
        </div>
      </div>

      {actionError && (
        <p className="text-[11px]" style={{ color: "var(--danger)" }}>
          {actionError}
        </p>
      )}
    </div>
  );
}
