import {
  CalendarDays,
  CheckSquare,
  FolderSync,
  Pin,
  Plus,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { pickWorkspaceDirectory } from "../../lib/tauri";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { MiniCalendar } from "./MiniCalendar";
import { VirtualFileTree } from "./VirtualFileTree";

export function Sidebar() {
  const {
    workspaceInfo,
    pinnedPaths,
    isIndexing,
    indexProgress,
    language,
    tabs,
    activeTabId,
    openWorkspaceAt,
    openTodayTab,
    openAllTasksTab,
    openNoteTab,
    createAndOpenNote,
  } = useWorkspaceStore();

  const copy = language === "id" ? id : en;
  const activeTab = tabs.find((t) => t.id === activeTabId);

  const handleSwitchWorkspace = async () => {
    const picked = await pickWorkspaceDirectory();
    if (picked) {
      await openWorkspaceAt(picked);
    }
  };

  const handleNewNote = async () => {
    await createAndOpenNote("", copy.sidebar.newNotePlaceholder);
  };

  return (
    <aside
      aria-label="Workspace navigation"
      className="nyatat-no-print flex h-full w-[260px] shrink-0 flex-col border-r select-none"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-sidebar)",
      }}
    >
      <div
        className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="min-w-0 flex-1">
          <p
            className="truncate text-sm font-semibold tracking-tight"
            style={{ color: "var(--text-primary)" }}
            title={workspaceInfo?.rootPath}
          >
            {workspaceInfo?.name ?? copy.appName}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleSwitchWorkspace()}
          aria-label={copy.sidebar.switchWorkspace}
          title={copy.sidebar.switchWorkspace}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <FolderSync className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {isIndexing && (
        <div
          className="tabular-nums flex items-center justify-between border-b px-3 py-1 text-[11px]"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--accent-soft)",
            color: "var(--accent)",
          }}
        >
          <span>{copy.sidebar.indexing}...</span>
          {indexProgress && (
            <span>
              {indexProgress.processed}/{indexProgress.total}
            </span>
          )}
        </div>
      )}

      <div className="flex flex-col gap-1 p-2">
        <button
          type="button"
          onClick={() => void openTodayTab()}
          className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
          style={{
            backgroundColor:
              activeTab?.kind === "today" ? "var(--bg-active)" : "transparent",
            color:
              activeTab?.kind === "today"
                ? "var(--text-primary)"
                : "var(--text-secondary)",
          }}
        >
          <CalendarDays
            className="h-4 w-4 shrink-0"
            style={{ color: "var(--accent)" }}
            aria-hidden="true"
          />
          <span>{copy.sidebar.today}</span>
        </button>

        <button
          type="button"
          onClick={openAllTasksTab}
          className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
          style={{
            backgroundColor:
              activeTab?.kind === "all-tasks" ? "var(--bg-active)" : "transparent",
            color:
              activeTab?.kind === "all-tasks"
                ? "var(--text-primary)"
                : "var(--text-secondary)",
          }}
        >
          <CheckSquare className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{copy.sidebar.allTasks}</span>
        </button>

        <div className="pt-1">
          <MiniCalendar />
        </div>
      </div>

      {pinnedPaths.length > 0 && (
        <div className="px-2 pb-2">
          <p
            className="px-2 pb-1 text-[11px] font-semibold tracking-wider uppercase"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.sidebar.pinned}
          </p>
          <div className="flex flex-col gap-0.5">
            {pinnedPaths.map((relPath) => {
              const title = relPath.split("/").pop()?.replace(/\.md$/i, "") ?? relPath;
              const isActive = activeTab?.relPath === relPath;
              return (
                <button
                  key={relPath}
                  type="button"
                  onClick={() => void openNoteTab(relPath, title)}
                  className="flex items-center gap-1.5 rounded-md px-2 py-1 text-left text-[13px] transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: isActive ? "var(--bg-active)" : "transparent",
                    color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
                  }}
                >
                  <Pin
                    className="h-3 w-3 shrink-0"
                    style={{ color: "var(--accent)" }}
                    aria-hidden="true"
                  />
                  <span className="truncate font-medium">{title}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col pt-1">
        <div className="flex items-center justify-between px-3 pb-1">
          <span
            className="text-[11px] font-semibold tracking-wider uppercase"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.sidebar.files}
          </span>
          <button
            type="button"
            onClick={() => void handleNewNote()}
            aria-label={copy.sidebar.newNote}
            title={copy.sidebar.newNote}
            className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <VirtualFileTree />
      </div>
    </aside>
  );
}
