import { useEffect, useState, type ReactNode } from "react";
import { Bell, CalendarDays, FolderOpen, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import {
  onIndexProgress,
  onOpenToday,
  onReminderDue,
  onTreeUpdated,
  pickWorkspaceDirectory,
} from "../../lib/tauri";
import { useEditorStore } from "../../stores/editorStore";
import { useTaskStore } from "../../stores/taskStore";
import { useWorkspaceStore, type WorkspaceTab } from "../../stores/workspaceStore";
import type { ReminderDuePayload } from "../../types/ipc";
import { Sidebar } from "../sidebar/Sidebar";
import { ErrorBoundary } from "./ErrorBoundary";
import { SidePeekDrawer } from "./SidePeekDrawer";
import { TopBar } from "./TopBar";

interface AppShellProps {
  renderMainTab?: (tab: WorkspaceTab) => ReactNode;
  renderSidePeek?: (relPath: string) => ReactNode;
  onOpenSmartInput?: () => void;
}

export function AppShell({
  renderMainTab,
  renderSidePeek,
  onOpenSmartInput,
}: AppShellProps) {
  const {
    workspaceInfo,
    sidebarCollapsed,
    tabs,
    activeTabId,
    language,
    error,
    initializeApp,
    openWorkspaceAt,
    handleIndexProgress,
    setTree,
    openTodayTab,
    goBack,
    goForward,
    toggleSidebar,
    closeSidePeek,
  } = useWorkspaceStore();

  const activeSession = useEditorStore((s) => {
    const activeTab = tabs.find((t) => t.id === activeTabId);
    return activeTab?.relPath ? s.documentsByPath[activeTab.relPath] : undefined;
  });
  const scheduleSaveNote = useEditorStore((s) => s.scheduleSaveNote);

  const activeToast = useTaskStore((s) => s.activeToast);
  const undoLastAction = useTaskStore((s) => s.undoLastAction);
  const dismissToast = useTaskStore((s) => s.dismissToast);

  const [manualPath, setManualPath] = useState("");
  const [dueReminder, setDueReminder] = useState<ReminderDuePayload | null>(null);

  const copy = language === "id" ? id : en;
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const boot = async () => {
      const registered = await Promise.all([
        onIndexProgress((payload) => {
          if (!disposed) {
            void handleIndexProgress(payload.processed, payload.total, payload.done);
          }
        }),
        onTreeUpdated((nextTree) => {
          if (!disposed) {
            setTree(nextTree);
          }
        }),
        onOpenToday(() => {
          if (!disposed) {
            void openTodayTab();
          }
        }),
        onReminderDue((payload) => {
          if (!disposed) {
            setDueReminder(payload);
          }
        }),
      ]);

      if (disposed) {
        for (const unlisten of registered) {
          unlisten();
        }
        return;
      }

      unlisteners.push(...registered);
      await initializeApp();
    };

    void boot();

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [handleIndexProgress, initializeApp, openTodayTab, setTree]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        void goBack();
      } else if (event.altKey && event.key === "ArrowRight") {
        event.preventDefault();
        void goForward();
      } else if ((event.ctrlKey || event.metaKey) && event.key === "\\") {
        event.preventDefault();
        toggleSidebar();
      } else if (event.key === "Escape") {
        if (useWorkspaceStore.getState().sidePeekRelPath) {
          event.preventDefault();
          closeSidePeek();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [closeSidePeek, goBack, goForward, toggleSidebar]);

  const handleChooseFolder = async () => {
    const picked = await pickWorkspaceDirectory();
    if (picked) {
      await openWorkspaceAt(picked);
    }
  };

  const handleOpenManualPath = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = manualPath.trim();
    if (!trimmed) return;
    await openWorkspaceAt(trimmed);
  };

  const renderDefaultTab = (tab: WorkspaceTab) => {
    if (tab.kind === "note" || tab.kind === "today") {
      const doc = activeSession?.document;
      return (
        <div className="mx-auto flex h-full w-full max-w-3xl flex-col gap-3 px-6 py-6">
          <div className="flex items-center justify-between gap-2">
            <h1
              className="text-2xl font-semibold tracking-tight"
              style={{ color: "var(--text-primary)" }}
            >
              {doc?.icon ? `${doc.icon} ` : ""}
              {doc?.title ?? tab.title}
            </h1>
            <span
              className="tabular-nums text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              {activeSession?.isSaving
                ? copy.status.saving
                : activeSession?.isDirty
                  ? copy.status.dirty
                  : copy.status.saved}
            </span>
          </div>

          {doc ? (
            <textarea
              aria-label={doc.title}
              value={activeSession?.pendingBodyMarkdown ?? doc.bodyMarkdown}
              onChange={(e) =>
                scheduleSaveNote(doc.relPath, { bodyMarkdown: e.target.value })
              }
              className="nyatat-scroll min-h-[360px] flex-1 resize-none rounded-lg border p-4 font-mono text-sm leading-relaxed"
              style={{
                borderColor: "var(--border-subtle)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
          ) : (
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              {copy.sidePeek.loading}
            </p>
          )}
        </div>
      );
    }

    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-6 py-8">
        <p
          className="text-xs font-semibold tracking-wider uppercase"
          style={{ color: "var(--text-secondary)" }}
        >
          {tab.kind === "folder"
            ? copy.workspace.folderViewLabel
            : copy.workspace.allTasksLabel}
        </p>
        <h1
          className="text-2xl font-semibold tracking-tight"
          style={{ color: "var(--text-primary)" }}
        >
          {tab.title}
        </h1>
        {tab.relPath && (
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            {tab.relPath}
          </p>
        )}
      </div>
    );
  };

  return (
    <div
      className="flex h-screen w-screen overflow-hidden"
      style={{
        backgroundColor: "var(--bg-canvas)",
        color: "var(--text-primary)",
      }}
    >
      {workspaceInfo && !sidebarCollapsed && (
        <ErrorBoundary label="Sidebar">
          <Sidebar />
        </ErrorBoundary>
      )}

      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar onOpenSmartInput={onOpenSmartInput} />

        {dueReminder && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center justify-between gap-2 border-b px-4 py-2 text-xs"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "var(--accent-soft)",
              color: "var(--text-primary)",
            }}
          >
            <div className="flex items-center gap-2">
              <Bell
                className="h-3.5 w-3.5 shrink-0"
                style={{ color: "var(--accent)" }}
                aria-hidden="true"
              />
              <span className="font-medium">{copy.status.reminderDue}:</span>
              <span>{dueReminder.title}</span>
            </div>
            <button
              type="button"
              onClick={() => setDueReminder(null)}
              aria-label={copy.status.dismiss}
              className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        <ErrorBoundary label="Main Canvas">
          <main className="nyatat-scroll relative min-h-0 flex-1 overflow-y-auto">
            {!workspaceInfo ? (
              <div className="flex h-full items-center justify-center p-6">
                <div
                  className="w-full max-w-md rounded-xl border p-6"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                  }}
                >
                  <div className="mb-4 flex items-center gap-2.5">
                    <FolderOpen
                      className="h-6 w-6"
                      style={{ color: "var(--accent)" }}
                      aria-hidden="true"
                    />
                    <h1 className="text-lg font-semibold tracking-tight">
                      {copy.workspace.welcomeTitle}
                    </h1>
                  </div>

                  <p
                    className="mb-5 text-sm leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {copy.workspace.welcomeDescription}
                  </p>

                  {error && (
                    <p
                      role="alert"
                      className="mb-4 rounded-md border px-3 py-2 text-xs"
                      style={{
                        borderColor: "var(--danger)",
                        color: "var(--danger)",
                      }}
                    >
                      {error}
                    </p>
                  )}

                  <div className="space-y-3">
                    <button
                      type="button"
                      onClick={() => void handleChooseFolder()}
                      className="w-full rounded-lg px-4 py-2 text-sm font-medium transition-colors"
                      style={{
                        backgroundColor: "var(--accent)",
                        color: "var(--accent-fg)",
                      }}
                    >
                      {copy.workspace.chooseFolder}
                    </button>

                    <form
                      onSubmit={(e) => void handleOpenManualPath(e)}
                      className="flex gap-2"
                    >
                      <input
                        type="text"
                        value={manualPath}
                        onChange={(e) => setManualPath(e.target.value)}
                        placeholder={copy.workspace.manualPathPlaceholder}
                        className="min-w-0 flex-1 rounded-lg border px-3 py-1.5 text-xs"
                        style={{
                          borderColor: "var(--border-strong)",
                          backgroundColor: "var(--bg-canvas)",
                          color: "var(--text-primary)",
                        }}
                      />
                      <button
                        type="submit"
                        className="rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: "var(--border-strong)" }}
                      >
                        {copy.workspace.openPathButton}
                      </button>
                    </form>
                  </div>
                </div>
              </div>
            ) : !activeTab ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                <CalendarDays
                  className="h-8 w-8"
                  style={{ color: "var(--accent)" }}
                  aria-hidden="true"
                />
                <h1 className="text-base font-semibold">
                  {copy.workspace.emptyTabTitle}
                </h1>
                <p
                  className="max-w-sm text-sm"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.workspace.emptyTabHint}
                </p>
                <button
                  type="button"
                  onClick={() => void openTodayTab()}
                  className="mt-1 rounded-lg px-4 py-2 text-xs font-medium"
                  style={{
                    backgroundColor: "var(--accent)",
                    color: "var(--accent-fg)",
                  }}
                >
                  {copy.sidebar.today}
                </button>
              </div>
            ) : renderMainTab ? (
              renderMainTab(activeTab)
            ) : (
              renderDefaultTab(activeTab)
            )}
          </main>
        </ErrorBoundary>

        {activeToast && (
          <div
            role="status"
            aria-live="polite"
            className="absolute right-4 bottom-4 z-20 flex items-center gap-3 rounded-lg border px-3.5 py-2 text-xs shadow-lg"
            style={{
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
            }}
          >
            <span className="max-w-[240px] truncate font-medium">
              {activeToast.message}
            </span>
            <button
              type="button"
              onClick={() => void undoLastAction()}
              className="font-semibold hover:underline"
              style={{ color: "var(--accent)" }}
            >
              {copy.status.undo}
            </button>
            <button
              type="button"
              onClick={dismissToast}
              aria-label={copy.status.dismiss}
              className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      <ErrorBoundary label="Side Peek">
        <SidePeekDrawer renderContent={renderSidePeek} />
      </ErrorBoundary>
    </div>
  );
}
