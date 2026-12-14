import { useEffect, useMemo, useState } from "react";
import { Kanban, List, Table2 } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { useTaskStore } from "../../stores/taskStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { FolderViewKind, TaskItem } from "../../types/ipc";
import { KanbanBoard } from "./KanbanBoard";
import { VirtualTableView } from "./VirtualTableView";
import {
  DEFAULT_KANBAN_COLUMNS,
  EMPTY_TASK_FILTER,
  NewNoteTemplatePicker,
  PrioritySignalIcon,
  StatusRingIcon,
  TaskFilterBar,
  extractAvailableTags,
  filterTaskItems,
  getLocalIsoDate,
  getTaskItemKey,
  normalizeDateKey,
  toggleOrCycleTaskStatus,
} from "./taskViewUtils";

interface FolderViewContainerProps {
  folderRelPath: string;
  title?: string;
}

const EMPTY_ITEMS: TaskItem[] = [];

function resolveViewKind(raw: string | undefined): FolderViewKind {
  if (raw === "table" || raw === "kanban" || raw === "list") {
    return raw;
  }
  return "list";
}

export function FolderViewContainer({
  folderRelPath,
  title,
}: FolderViewContainerProps) {
  const language = useWorkspaceStore((s) => s.language);
  const folderViewConfig = useWorkspaceStore(
    (s) => s.folderViews[folderRelPath]
  );
  const setFolderView = useWorkspaceStore((s) => s.setFolderView);
  const openSidePeek = useWorkspaceStore((s) => s.openSidePeek);

  const items = useTaskStore(
    (s) => s.folderItemsByPath[folderRelPath] ?? EMPTY_ITEMS
  );
  const loadFolderItems = useTaskStore((s) => s.loadFolderItems);
  const isLoading = useTaskStore((s) => s.isLoading);

  const copy = language === "id" ? id : en;
  const activeView = resolveViewKind(folderViewConfig?.view);
  const kanbanColumns =
    folderViewConfig?.kanbanColumns && folderViewConfig.kanbanColumns.length > 0
      ? folderViewConfig.kanbanColumns
      : DEFAULT_KANBAN_COLUMNS;

  const [filter, setFilter] = useState(EMPTY_TASK_FILTER);
  const availableTags = useMemo(() => extractAvailableTags(items), [items]);
  const filteredItems = useMemo(
    () => filterTaskItems(items, filter),
    [filter, items]
  );

  useEffect(() => {
    void loadFolderItems(folderRelPath).catch(() => undefined);
  }, [folderRelPath, loadFolderItems]);

  const handleSwitchView = (nextView: FolderViewKind) => {
    void setFolderView(folderRelPath, {
      view: nextView,
      kanbanColumns,
    });
  };

  const displayTitle =
    title || folderRelPath.split("/").pop() || copy.workspace.folderViewLabel;
  const todayStr = getLocalIsoDate();

  return (
    <div
      data-testid="folder-view-container"
      className="mx-auto flex h-full w-full max-w-6xl flex-col gap-4 px-6 py-6"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p
            className="text-[11px] font-semibold tracking-wider uppercase"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.workspace.folderViewLabel}
          </p>
          <div className="flex items-baseline gap-2.5">
            <h1
              className="truncate text-2xl font-semibold tracking-tight"
              style={{ color: "var(--text-primary)" }}
            >
              {displayTitle}
            </h1>
            <span
              className="tabular-nums text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              {items.length} {copy.views.itemsLabel}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label={copy.workspace.folderViewLabel}
            className="inline-flex items-center rounded-lg border p-0.5"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "var(--bg-sidebar)",
            }}
          >
            <button
              type="button"
              onClick={() => handleSwitchView("list")}
              aria-pressed={activeView === "list"}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors"
              style={{
                backgroundColor:
                  activeView === "list" ? "var(--bg-card)" : "transparent",
                color:
                  activeView === "list"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
              }}
            >
              <List className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.views.list}</span>
            </button>

            <button
              type="button"
              onClick={() => handleSwitchView("table")}
              aria-pressed={activeView === "table"}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors"
              style={{
                backgroundColor:
                  activeView === "table" ? "var(--bg-card)" : "transparent",
                color:
                  activeView === "table"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
              }}
            >
              <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.views.table}</span>
            </button>

            <button
              type="button"
              onClick={() => handleSwitchView("kanban")}
              aria-pressed={activeView === "kanban"}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors"
              style={{
                backgroundColor:
                  activeView === "kanban" ? "var(--bg-card)" : "transparent",
                color:
                  activeView === "kanban"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
              }}
            >
              <Kanban className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.views.kanban}</span>
            </button>
          </div>

          <NewNoteTemplatePicker
            folderRelPath={folderRelPath}
            copy={copy}
            onCreated={() => void loadFolderItems(folderRelPath).catch(() => undefined)}
          />
        </div>
      </header>

      {items.length > 0 && (
        <TaskFilterBar
          filter={filter}
          availableTags={availableTags}
          copy={copy}
          onChange={setFilter}
        />
      )}

      {isLoading && items.length === 0 ? (
        <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
          {copy.sidePeek.loading}
        </p>
      ) : activeView === "table" ? (
        <VirtualTableView items={filteredItems} kanbanColumns={kanbanColumns} />
      ) : activeView === "kanban" ? (
        <KanbanBoard
          items={filteredItems}
          columns={kanbanColumns}
          onUpdateColumns={(nextCols) =>
            void setFolderView(folderRelPath, {
              view: activeView,
              kanbanColumns: nextCols,
            })
          }
        />
      ) : filteredItems.length === 0 ? (
        <div
          className="flex flex-1 items-center justify-center rounded-xl border border-dashed p-8 text-sm"
          style={{
            borderColor: "var(--border-strong)",
            color: "var(--text-secondary)",
          }}
        >
          {copy.views.emptyFolder}
        </div>
      ) : (
        <div
          data-testid="folder-list-view"
          className="nyatat-scroll min-h-0 flex-1 overflow-y-auto rounded-xl border"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-card)",
          }}
        >
          <ul className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
            {filteredItems.map((item) => {
              const dateKey = normalizeDateKey(item.dueDate);
              const isOverdue = Boolean(
                dateKey && !item.isDone && dateKey < todayStr
              );
              return (
                <li
                  key={getTaskItemKey(item)}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        void toggleOrCycleTaskStatus(item, kanbanColumns)
                      }
                      aria-label={`${copy.views.toggleTaskDone}: ${item.title}`}
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                    >
                      <StatusRingIcon
                        status={item.status}
                        isDone={item.isDone}
                      />
                    </button>

                    <button
                      type="button"
                      onClick={() => openSidePeek(item.relPath)}
                      className="min-w-0 flex-1 truncate text-left font-medium hover:underline"
                      style={{
                        color: item.isDone
                          ? "var(--text-secondary)"
                          : "var(--text-primary)",
                        textDecoration: item.isDone ? "line-through" : undefined,
                      }}
                    >
                      {item.title}
                    </button>
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    {item.tags.slice(0, 2).map((tag) => (
                      <span
                        key={tag}
                        className="rounded px-1.5 py-0.5 text-[11px]"
                        style={{
                          backgroundColor: "var(--bg-hover)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        #{tag}
                      </span>
                    ))}

                    <PrioritySignalIcon priority={item.priority} />

                    {dateKey && (
                      <span
                        className="tabular-nums text-[11px]"
                        style={{
                          color: isOverdue
                            ? "var(--danger)"
                            : "var(--text-secondary)",
                          fontWeight: isOverdue ? 600 : 400,
                        }}
                      >
                        {dateKey}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
