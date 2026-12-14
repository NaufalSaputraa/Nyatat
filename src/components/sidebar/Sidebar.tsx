import { useState } from "react";
import {
  Activity,
  CalendarDays,
  CheckSquare,
  FileArchive,
  FolderPlus,
  FolderSync,
  Monitor,
  Moon,
  Network,
  Pin,
  Plus,
  Settings,
  Sun,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { pickWorkspaceDirectory } from "../../lib/tauri";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { MiniCalendar } from "./MiniCalendar";
import { VirtualFileTree } from "./VirtualFileTree";
import { Tooltip } from "../ui/Tooltip";

interface SidebarProps {
  onOpenAiSettings?: () => void;
  onOpenNotionImport?: () => void;
  onOpenDiagnostics?: () => void;
}

export function Sidebar({
  onOpenAiSettings,
  onOpenNotionImport,
  onOpenDiagnostics,
}: SidebarProps = {}) {
  const {
    workspaceInfo,
    pinnedPaths,
    isIndexing,
    indexProgress,
    language,
    theme,
    tabs,
    activeTabId,
    openWorkspaceAt,
    openTodayTab,
    openAllTasksTab,
    openGraphTab,
    openNoteTab,
    moveTreeNode,
    createAndOpenNote,
    createFolderAndRefresh,
    cycleTheme,
    setLanguage,
  } = useWorkspaceStore();

  const copy = language === "id" ? id : en;
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [folderError, setFolderError] = useState<string | null>(null);
  const [rootDropActive, setRootDropActive] = useState(false);

  const themeLabel =
    theme === "dark"
      ? copy.topBar.themeDark
      : theme === "system"
        ? copy.topBar.themeSystem
        : copy.topBar.themeLight;
  const ThemeIcon = theme === "dark" ? Moon : theme === "system" ? Monitor : Sun;

  const handleSwitchWorkspace = async () => {
    const picked = await pickWorkspaceDirectory();
    if (picked) {
      await openWorkspaceAt(picked);
    }
  };

  const handleNewNote = async () => {
    await createAndOpenNote("", copy.sidebar.newNotePlaceholder);
  };

  const handleCreateFolderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) {
      setCreatingFolder(false);
      return;
    }
    setFolderError(null);
    try {
      await createFolderAndRefresh("", trimmed);
      setNewFolderName("");
      setCreatingFolder(false);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <aside
      aria-label="Workspace navigation"
      className="nyatat-no-print flex h-full w-[260px] shrink-0 flex-col select-none"
      style={{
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

        <Tooltip
          label={copy.sidebar.switchWorkspace}
          description={copy.sidebar.switchWorkspaceDesc}
          align="start"
        >
          <button
            type="button"
            onClick={() => void handleSwitchWorkspace()}
            aria-label={copy.sidebar.switchWorkspace}
            className="nyatat-icon-btn inline-flex h-7 w-7 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <FolderSync className="h-4 w-4" aria-hidden="true" />
          </button>
        </Tooltip>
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
        <Tooltip
          label={copy.sidebar.today}
          description={copy.sidebar.todayDesc}
          shortcut="Ctrl+T"
          side="right"
        >
          <button
            type="button"
            onClick={() => void openTodayTab()}
            className="nyatat-btn relative flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor:
                activeTab?.kind === "today" ? "var(--bg-active)" : "transparent",
              color:
                activeTab?.kind === "today"
                  ? "var(--text-primary)"
                  : "var(--text-secondary)",
            }}
          >
            {activeTab?.kind === "today" && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-r-full"
                style={{ backgroundColor: "var(--accent)" }}
              />
            )}
            <CalendarDays
              className="h-4 w-4 shrink-0"
              style={{ color: "var(--accent)" }}
              aria-hidden="true"
            />
            <span>{copy.sidebar.today}</span>
          </button>
        </Tooltip>

        <Tooltip
          label={copy.sidebar.allTasks}
          description={copy.sidebar.allTasksDesc}
          side="right"
        >
          <button
            type="button"
            onClick={openAllTasksTab}
            className="nyatat-btn relative flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor:
                activeTab?.kind === "all-tasks" ? "var(--bg-active)" : "transparent",
              color:
                activeTab?.kind === "all-tasks"
                  ? "var(--text-primary)"
                  : "var(--text-secondary)",
            }}
          >
            {activeTab?.kind === "all-tasks" && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-r-full"
                style={{ backgroundColor: "var(--accent)" }}
              />
            )}
            <CheckSquare className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{copy.sidebar.allTasks}</span>
          </button>
        </Tooltip>

        <Tooltip
          label={copy.sidebar.graph}
          description={copy.sidebar.graphDesc}
          shortcut="Ctrl+G"
          side="right"
        >
          <button
            type="button"
            onClick={openGraphTab}
            className="nyatat-btn relative flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor:
                activeTab?.kind === "graph" ? "var(--bg-active)" : "transparent",
              color:
                activeTab?.kind === "graph"
                  ? "var(--text-primary)"
                  : "var(--text-secondary)",
            }}
          >
            {activeTab?.kind === "graph" && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-r-full"
                style={{ backgroundColor: "var(--accent)" }}
              />
            )}
            <Network className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{copy.sidebar.graph}</span>
          </button>
        </Tooltip>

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
        <div
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("application/x-nyatat-node")) {
              return;
            }
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (!rootDropActive) setRootDropActive(true);
          }}
          onDragLeave={() => {
            if (rootDropActive) setRootDropActive(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setRootDropActive(false);
            const raw = e.dataTransfer.getData("application/x-nyatat-node");
            if (!raw) return;
            try {
              const payload = JSON.parse(raw) as {
                relPath: string;
                isDir: boolean;
              };
              if (!payload.relPath || !payload.relPath.includes("/")) {
                return;
              }
              void moveTreeNode(payload.relPath, "", payload.isDir);
            } catch {
              // Ignore malformed drag payload
            }
          }}
          className="mx-1 flex items-center justify-between rounded-md px-2 py-1 transition-colors"
          style={{
            backgroundColor: rootDropActive
              ? "var(--accent-soft)"
              : "transparent",
            boxShadow: rootDropActive
              ? "inset 0 0 0 1px var(--accent)"
              : undefined,
          }}
        >
          <span
            className="text-[11px] font-semibold tracking-wider uppercase"
            style={{
              color: rootDropActive ? "var(--accent)" : "var(--text-secondary)",
            }}
          >
            {rootDropActive ? copy.sidebar.dropToMoveRoot : copy.sidebar.files}
          </span>
          <div className="flex items-center gap-0.5">
            <Tooltip
              label={copy.sidebar.newFolder}
              description={copy.sidebar.newFolderDesc}
              align="end"
            >
              <button
                type="button"
                onClick={() => {
                  setCreatingFolder((v) => !v);
                  setFolderError(null);
                }}
                aria-label={copy.sidebar.newFolder}
                className="nyatat-icon-btn inline-flex h-5 w-5 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--text-secondary)" }}
              >
                <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </Tooltip>

            <Tooltip
              label={copy.sidebar.newNote}
              description={copy.sidebar.newNoteDesc}
              shortcut="Ctrl+N"
              align="end"
            >
              <button
                type="button"
                onClick={() => void handleNewNote()}
                aria-label={copy.sidebar.newNote}
                className="nyatat-icon-btn inline-flex h-5 w-5 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--text-secondary)" }}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        </div>

        {creatingFolder && (
          <form
            onSubmit={(e) => void handleCreateFolderSubmit(e)}
            className="nyatat-popover-in px-2 pb-1.5"
          >
            <input
              type="text"
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setCreatingFolder(false);
                  setNewFolderName("");
                  setFolderError(null);
                }
              }}
              placeholder={copy.sidebar.newFolderPlaceholder}
              aria-label={copy.sidebar.newFolderPlaceholder}
              className="w-full rounded-md border px-2 py-1 text-xs"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
            {folderError && (
              <p className="mt-1 text-[11px]" style={{ color: "var(--danger)" }}>
                {folderError}
              </p>
            )}
          </form>
        )}

        <VirtualFileTree />
      </div>

      <footer
        className="flex shrink-0 items-center justify-between gap-1 border-t px-2 py-1.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex items-center gap-0.5">
          <Tooltip
            label={copy.topBar.languageLabel}
            description={copy.topBar.languageDesc}
            align="start"
            side="top"
          >
            <button
              type="button"
              onClick={() => setLanguage(language === "id" ? "en" : "id")}
              aria-label={copy.topBar.languageLabel}
              className="nyatat-icon-btn tabular-nums inline-flex h-7 items-center justify-center rounded px-2 text-xs font-semibold tracking-wide hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              {language.toUpperCase()}
            </button>
          </Tooltip>

          <Tooltip
            label={themeLabel}
            description={copy.topBar.themeDesc}
            align="start"
            side="top"
          >
            <button
              type="button"
              onClick={() => void cycleTheme()}
              aria-label={themeLabel}
              className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ThemeIcon className="h-4 w-4" aria-hidden="true" />
            </button>
          </Tooltip>
        </div>

        <div className="flex items-center gap-0.5">
          {onOpenNotionImport && (
            <Tooltip
              label={copy.topBar.importNotion}
              description={copy.topBar.importNotionDesc}
              align="end"
              side="top"
            >
              <button
                type="button"
                onClick={onOpenNotionImport}
                aria-label={copy.topBar.importNotion}
                data-testid="topbar-notion-import-button"
                className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <FileArchive className="h-4 w-4" aria-hidden="true" />
              </button>
            </Tooltip>
          )}

          {onOpenDiagnostics && (
            <Tooltip
              label={copy.topBar.diagnostics}
              description={copy.topBar.diagnosticsDesc}
              align="end"
              side="top"
            >
              <button
                type="button"
                onClick={onOpenDiagnostics}
                aria-label={copy.topBar.diagnostics}
                data-testid="topbar-diagnostics-button"
                className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Activity className="h-4 w-4" aria-hidden="true" />
              </button>
            </Tooltip>
          )}

          {onOpenAiSettings && (
            <Tooltip
              label={copy.topBar.aiSettings}
              description={copy.topBar.aiSettingsDesc}
              align="end"
              side="top"
            >
              <button
                type="button"
                onClick={onOpenAiSettings}
                aria-label={copy.topBar.aiSettings}
                className="nyatat-icon-btn inline-flex h-7 w-7 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Settings className="h-4 w-4" aria-hidden="true" />
              </button>
            </Tooltip>
          )}
        </div>
      </footer>
    </aside>
  );
}
