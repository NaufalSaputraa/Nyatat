import { useEffect, useState } from "react";
import { ArrowRightLeft, CalendarDays } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import {
  formatAppError,
  migrateIncompleteTasks,
  openDailyNote,
} from "../../lib/tauri";
import { useEditorStore } from "../../stores/editorStore";
import { useTaskStore } from "../../stores/taskStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { TiptapEditor } from "../editor/TiptapEditor";
import {
  NewNoteTemplatePicker,
  getLocalIsoDate,
  getPreviousIsoDate,
} from "./taskViewUtils";

interface DailyNoteViewProps {
  date?: string;
}

export function DailyNoteView({ date }: DailyNoteViewProps) {
  const language = useWorkspaceStore((s) => s.language);
  const refreshTree = useWorkspaceStore((s) => s.refreshTree);
  const copy = language === "id" ? id : en;

  const targetDate = date || getLocalIsoDate();
  const expectedRelPath = `Daily/${targetDate}.md`;

  const session = useEditorStore((s) => s.documentsByPath[expectedRelPath]);
  const setActiveDocument = useEditorStore((s) => s.setActiveDocument);

  const [loading, setLoading] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setStatusMessage(null);
    setError(null);

    if (useEditorStore.getState().documentsByPath[expectedRelPath]) {
      return;
    }

    let cancelled = false;
    setLoading(true);
    void openDailyNote(targetDate)
      .then((doc) => {
        if (!cancelled) {
          setActiveDocument(doc);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(formatAppError(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [expectedRelPath, setActiveDocument, targetDate]);

  const handleMigrateYesterday = async () => {
    if (migrating) return;
    setMigrating(true);
    setError(null);
    setStatusMessage(null);
    try {
      await useEditorStore.getState().flushPendingSave(expectedRelPath);
      const fromDate = getPreviousIsoDate(targetDate);
      const res = await migrateIncompleteTasks(fromDate, targetDate);
      const updatedDoc = await openDailyNote(targetDate);
      setActiveDocument(updatedDoc);
      await useTaskStore.getState().loadAllTasks().catch(() => undefined);
      await refreshTree().catch(() => undefined);
      setStatusMessage(
        res.movedCount > 0
          ? `${res.movedCount} ${copy.views.migratedCount}`
          : copy.views.noTasksToMigrate
      );
    } catch (err) {
      setError(formatAppError(err));
    } finally {
      setMigrating(false);
    }
  };

  return (
    <div
      data-testid="daily-note-view"
      className="flex h-full min-h-0 flex-col"
    >
      <div
        className="mx-auto flex w-full max-w-[700px] flex-wrap items-center justify-between gap-2 border-b px-6 py-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex items-center gap-2">
          <CalendarDays
            className="h-4 w-4 shrink-0"
            style={{ color: "var(--accent)" }}
            aria-hidden="true"
          />
          <span
            className="text-xs font-semibold tracking-wider uppercase"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.views.dailyTitle}
          </span>
          <span
            className="tabular-nums rounded px-1.5 py-0.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: "var(--text-primary)",
            }}
          >
            {targetDate}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={migrating}
            onClick={() => void handleMigrateYesterday()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-60"
            style={{
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)",
            }}
          >
            <ArrowRightLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {migrating ? copy.views.migrating : copy.views.migrateYesterday}
            </span>
          </button>

          <NewNoteTemplatePicker folderRelPath="" copy={copy} />
        </div>
      </div>

      {statusMessage && (
        <div className="mx-auto w-full max-w-[700px] px-6 pt-2">
          <p
            role="status"
            aria-live="polite"
            className="tabular-nums rounded-lg border px-3 py-1.5 text-xs"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "var(--accent-soft)",
              color: "var(--text-primary)",
            }}
          >
            {statusMessage}
          </p>
        </div>
      )}

      {error && (
        <div className="mx-auto w-full max-w-[700px] px-6 pt-2">
          <p
            role="alert"
            className="rounded-lg border px-3 py-1.5 text-xs"
            style={{
              borderColor: "var(--danger)",
              color: "var(--danger)",
            }}
          >
            {error}
          </p>
        </div>
      )}

      <div className="min-h-0 flex-1">
        {session?.document ? (
          <TiptapEditor
            key={`daily-${session.document.relPath}`}
            relPath={session.document.relPath}
          />
        ) : loading ? (
          <div className="mx-auto flex w-full max-w-[700px] px-6 py-6">
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              {copy.sidePeek.loading}
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
