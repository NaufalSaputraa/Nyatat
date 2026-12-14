import { useEffect, useState, type ReactNode } from "react";
import { Bell, CalendarDays, FolderOpen, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import {
  onFileChanged,
  onFileDeleted,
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
import { AskAIPanel } from "../ai/AskAIPanel";
import { TiptapEditor } from "../editor/TiptapEditor";
import { DiagnosticsModal } from "../modals/DiagnosticsModal";
import { GitSyncModal } from "../modals/GitSyncModal";
import { NotionImportModal } from "../modals/NotionImportModal";
import { Sidebar } from "../sidebar/Sidebar";
import { DailyNoteView } from "../views/DailyNoteView";
import { FolderViewContainer } from "../views/FolderViewContainer";
import { GraphView } from "../views/GraphView";
import { VirtualAllTasksView } from "../views/VirtualAllTasksView";
import { ErrorBoundary } from "./ErrorBoundary";
import { SidePeekDrawer } from "./SidePeekDrawer";
import { TopBar } from "./TopBar";

interface AppShellProps {
  renderMainTab?: (tab: WorkspaceTab) => ReactNode;
  renderSidePeek?: (relPath: string) => ReactNode;
  onOpenSmartInput?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenAiSettings?: () => void;
}

export function AppShell({
  renderMainTab,
  renderSidePeek,
  onOpenSmartInput,
  onOpenCommandPalette,
  onOpenAiSettings,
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
    splitPanePath,
    closeSplitPane,
  } = useWorkspaceStore();

  const activeSession = useEditorStore((s) => {
    const activeTab = tabs.find((t) => t.id === activeTabId);
    return activeTab?.relPath ? s.documentsByPath[activeTab.relPath] : undefined;
  });
  const splitSession = useEditorStore((s) =>
    splitPanePath ? s.documentsByPath[splitPanePath] : undefined
  );

  const activeToast = useTaskStore((s) => s.activeToast);
  const undoLastAction = useTaskStore((s) => s.undoLastAction);
  const dismissToast = useTaskStore((s) => s.dismissToast);

  const [manualPath, setManualPath] = useState("");
  const [dueReminder, setDueReminder] = useState<ReminderDuePayload | null>(null);
  const [askAiOpen, setAskAiOpen] = useState(false);
  const [notionImportOpen, setNotionImportOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [gitSyncOpen, setGitSyncOpen] = useState(false);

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
        onFileChanged((payload) => {
          if (!disposed && payload.source === "external") {
            void useEditorStore
              .getState()
              .handleExternalFileChanged(payload.relPath, payload.newHash);
          }
        }),
        onFileDeleted((payload) => {
          if (!disposed) {
            useEditorStore
              .getState()
              .handleExternalFileDeleted(payload.relPath);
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

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        void useEditorStore.getState().flushAllPendingSaves();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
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
      } else if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "g"
      ) {
        event.preventDefault();
        useWorkspaceStore.getState().openGraphTab();
      } else if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "p"
      ) {
        event.preventDefault();
        window.print();
      } else if (event.key === "Escape" && !event.defaultPrevented) {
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
    if (tab.kind === "today") {
      return <DailyNoteView date={tab.date} />;
    }

    if (tab.kind === "note") {
      const doc = activeSession?.document;
      if (!doc) {
        return (
          <div className="mx-auto flex w-full max-w-[700px] px-6 py-6">
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              {copy.sidePeek.loading}
            </p>
          </div>
        );
      }
      return <TiptapEditor key={`main-${doc.relPath}`} relPath={doc.relPath} />;
    }

    if (tab.kind === "folder") {
      return (
        <FolderViewContainer
          folderRelPath={tab.relPath ?? ""}
          title={tab.title}
        />
      );
    }

    if (tab.kind === "graph") {
      return <GraphView />;
    }

    return <VirtualAllTasksView showToast={false} />;
  };

  return (
    <div
      className="flex h-screen w-screen overflow-hidden"
      style={{
        backgroundColor: "var(--bg-canvas)",
        color: "var(--text-primary)",
      }}
    >
      {workspaceInfo && (
        <div
          className="nyatat-sidebar-shell nyatat-no-print h-full shrink-0 overflow-hidden border-r"
          data-collapsed={sidebarCollapsed ? "true" : "false"}
          aria-hidden={sidebarCollapsed}
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="nyatat-sidebar-inner h-full">
            <ErrorBoundary label="Sidebar">
              <Sidebar
                onOpenAiSettings={onOpenAiSettings}
                onOpenNotionImport={() => {
                  setDiagnosticsOpen(false);
                  setNotionImportOpen(true);
                }}
                onOpenDiagnostics={() => {
                  setNotionImportOpen(false);
                  setGitSyncOpen(false);
                  setDiagnosticsOpen(true);
                }}
                onOpenGitSync={() => {
                  setNotionImportOpen(false);
                  setDiagnosticsOpen(false);
                  setGitSyncOpen(true);
                }}
              />
            </ErrorBoundary>
          </div>
        </div>
      )}

      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar
          onOpenSmartInput={onOpenSmartInput}
          onOpenCommandPalette={onOpenCommandPalette}
          onOpenAiSettings={onOpenAiSettings}
          onOpenNotionImport={() => {
            setDiagnosticsOpen(false);
            setNotionImportOpen(true);
          }}
          onOpenDiagnostics={() => {
            setNotionImportOpen(false);
            setDiagnosticsOpen(true);
          }}
          askAiOpen={askAiOpen}
          onToggleAskAi={() => setAskAiOpen((v) => !v)}
        />

        {dueReminder && (
          <div
            role="status"
            aria-live="polite"
            className="nyatat-toast-in nyatat-no-print flex items-center justify-between gap-2 border-b px-4 py-2 text-xs"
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

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <ErrorBoundary label="Main Canvas">
            <main
              data-testid="primary-editor-pane"
              className="nyatat-scroll relative min-h-0 min-w-0 flex-1 overflow-y-auto"
            >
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
                <div key={activeTab.id} className="nyatat-panel-enter h-full min-h-0">
                  {renderMainTab(activeTab)}
                </div>
              ) : (
                <div key={activeTab.id} className="nyatat-panel-enter h-full min-h-0">
                  {renderDefaultTab(activeTab)}
                </div>
              )}
            </main>
          </ErrorBoundary>

          {workspaceInfo && splitPanePath && (
            <ErrorBoundary label="Split Editor" onReset={() => closeSplitPane()}>
              <section
                role="region"
                aria-label={`${copy.splitView.paneLabel}: ${splitSession?.document.title || splitPanePath}`}
                data-testid="split-editor-pane"
                className="nyatat-drawer-right nyatat-no-print flex min-h-0 min-w-0 flex-1 flex-col border-l"
                style={{
                  borderColor: "var(--border-subtle)",
                  backgroundColor: "var(--bg-canvas)",
                }}
              >
                <div
                  className="flex h-10 shrink-0 items-center justify-between gap-2 border-b px-3"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-sidebar)",
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="truncate text-xs font-medium"
                      style={{ color: "var(--text-primary)" }}
                      title={splitPanePath}
                    >
                      {splitSession?.document.title ||
                        splitPanePath.split("/").pop()?.replace(/\.md$/i, "") ||
                        splitPanePath}
                    </span>
                    {splitSession?.isDirty && (
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: "var(--accent)" }}
                        title={copy.topBar.unsavedChanges}
                        aria-label={copy.topBar.unsavedChanges}
                      />
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={closeSplitPane}
                    aria-label={copy.splitView.close}
                    title={copy.splitView.close}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                <div className="nyatat-scroll min-h-0 flex-1 overflow-y-auto p-4">
                  {!splitSession?.document ? (
                    <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                      {copy.splitView.loading}
                    </p>
                  ) : (
                    <TiptapEditor
                      key={`split-${splitPanePath}`}
                      relPath={splitPanePath}
                      compact
                    />
                  )}
                </div>
              </section>
            </ErrorBoundary>
          )}
        </div>

        {activeToast && (
          <div
            role="status"
            aria-live="polite"
            className="nyatat-toast-in nyatat-no-print absolute right-4 bottom-4 z-20 flex flex-col overflow-hidden rounded-lg border text-xs shadow-lg"
            style={{
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
            }}
          >
            <div className="flex items-center gap-3 px-3.5 py-2">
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
            <div
              key={activeToast.id}
              aria-hidden="true"
              className="nyatat-toast-progress h-[2px] w-full"
              style={{ backgroundColor: "var(--accent)" }}
            />
          </div>
        )}
      </div>

      <ErrorBoundary label="Side Peek">
        <SidePeekDrawer renderContent={renderSidePeek} />
      </ErrorBoundary>

      <ErrorBoundary label="Ask AI" onReset={() => setAskAiOpen(false)}>
        <AskAIPanel isOpen={askAiOpen} onClose={() => setAskAiOpen(false)} />
      </ErrorBoundary>

      <ErrorBoundary
        label="Notion Import"
        overlay
        onReset={() => setNotionImportOpen(false)}
      >
        <NotionImportModal
          isOpen={notionImportOpen}
          onClose={() => setNotionImportOpen(false)}
        />
      </ErrorBoundary>

      <ErrorBoundary
        label="Health Diagnostics"
        overlay
        onReset={() => setDiagnosticsOpen(false)}
      >
        <DiagnosticsModal
          isOpen={diagnosticsOpen}
          onClose={() => setDiagnosticsOpen(false)}
        />
      </ErrorBoundary>

      <ErrorBoundary
        label="Git Sync"
        overlay
        onReset={() => setGitSyncOpen(false)}
      >
        <GitSyncModal
          isOpen={gitSyncOpen}
          onClose={() => setGitSyncOpen(false)}
        />
      </ErrorBoundary>
    </div>
  );
}
