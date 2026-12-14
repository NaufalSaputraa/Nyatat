import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertTriangle,
  ArrowUpRight,
  BookmarkPlus,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  List,
  Plus,
  Repeat,
  X,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { isTaskStatusDone } from "../../lib/taskUtils";
import {
  createNote,
  formatAppError,
  isTauriRuntime,
  updateNoteProperties as ipcUpdateNoteProperties,
} from "../../lib/tauri";
import { useTaskStore } from "../../stores/taskStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { Priority, TaskItem } from "../../types/ipc";
import { TaskCalendarView } from "./TaskCalendarView";
import {
  EMPTY_TASK_FILTER,
  PrioritySignalIcon,
  StatusRingIcon,
  TaskFilterBar,
  cycleTaskPriority,
  extractAvailableTags,
  filterTaskItems,
  formatLocalizedPriority,
  getLocalIsoDate,
  getTaskItemKey,
  hasActiveTaskFilter,
  isEditingTextElement,
  normalizeDateKey,
  observeScrollRect,
  toggleOrCycleTaskStatus,
} from "./taskViewUtils";

type TaskGroupKey = "overdue" | "today" | "upcoming" | "no-date" | "completed";

type FlatAllTasksRow =
  | {
      type: "header";
      group: TaskGroupKey;
      label: string;
      count: number;
      collapsible: boolean;
      collapsed: boolean;
    }
  | {
      type: "task";
      item: TaskItem;
      group: TaskGroupKey;
    };

interface VirtualAllTasksViewProps {
  showToast?: boolean;
  onOpenSidePeek?: (relPath: string) => void;
}

const GROUP_ORDER: TaskGroupKey[] = [
  "overdue",
  "today",
  "upcoming",
  "no-date",
  "completed",
];

function classifyTaskGroup(item: TaskItem, todayStr: string): TaskGroupKey {
  const isDone = item.isDone || isTaskStatusDone(item.status);
  if (isDone) {
    return "completed";
  }
  const dateKey = normalizeDateKey(item.dueDate);
  if (!dateKey) {
    return "no-date";
  }
  if (dateKey < todayStr) {
    return "overdue";
  }
  if (dateKey === todayStr) {
    return "today";
  }
  return "upcoming";
}

export function VirtualAllTasksView({
  showToast = true,
  onOpenSidePeek,
}: VirtualAllTasksViewProps) {
  const language = useWorkspaceStore((s) => s.language);
  const storeOpenSidePeek = useWorkspaceStore((s) => s.openSidePeek);
  const refreshTree = useWorkspaceStore((s) => s.refreshTree);
  const pendingTaskFilter = useWorkspaceStore((s) => s.pendingTaskFilter);
  const clearPendingTaskFilter = useWorkspaceStore(
    (s) => s.clearPendingTaskFilter
  );
  const saveFilterView = useWorkspaceStore((s) => s.saveFilterView);

  const tasks = useTaskStore((s) => s.tasks);
  const isLoading = useTaskStore((s) => s.isLoading);
  const taskError = useTaskStore((s) => s.error);
  const activeToast = useTaskStore((s) => s.activeToast);
  const loadAllTasks = useTaskStore((s) => s.loadAllTasks);
  const bulkMarkDone = useTaskStore((s) => s.bulkMarkDone);
  const bulkSetPriority = useTaskStore((s) => s.bulkSetPriority);
  const convertInlineTaskToPage = useTaskStore(
    (s) => s.convertInlineTaskToPage
  );
  const undoLastAction = useTaskStore((s) => s.undoLastAction);
  const dismissToast = useTaskStore((s) => s.dismissToast);
  const clearError = useTaskStore((s) => s.clearError);

  const copy = language === "id" ? id : en;
  const parentRef = useRef<HTMLDivElement>(null);
  const newTaskInputRef = useRef<HTMLInputElement>(null);

  const [completedCollapsed, setCompletedCollapsed] = useState(true);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>({});
  const [showNewTask, setShowNewTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [priorityMenuOpen, setPriorityMenuOpen] = useState(false);
  const [convertingKey, setConvertingKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"list" | "calendar">("list");
  const [filter, setFilter] = useState(EMPTY_TASK_FILTER);
  const [savingView, setSavingView] = useState(false);
  const [savedViewName, setSavedViewName] = useState("");

  useEffect(() => {
    if (pendingTaskFilter) {
      setFilter(pendingTaskFilter);
      clearPendingTaskFilter();
    }
  }, [clearPendingTaskFilter, pendingTaskFilter]);

  const displayError = actionError ?? taskError;

  const todayStr = getLocalIsoDate();
  const availableTags = useMemo(() => extractAvailableTags(tasks), [tasks]);
  const filteredTasks = useMemo(
    () => filterTaskItems(tasks, filter),
    [filter, tasks]
  );

  useEffect(() => {
    if (isTauriRuntime() || useTaskStore.getState().tasks.length === 0) {
      void loadAllTasks().catch(() => undefined);
    }
  }, [loadAllTasks]);

  useEffect(() => {
    if (showNewTask) {
      newTaskInputRef.current?.focus();
    }
  }, [showNewTask]);

  const { flatRows, visibleTasks } = useMemo(() => {
    const buckets: Record<TaskGroupKey, TaskItem[]> = {
      overdue: [],
      today: [],
      upcoming: [],
      "no-date": [],
      completed: [],
    };
    for (const item of filteredTasks) {
      buckets[classifyTaskGroup(item, todayStr)].push(item);
    }

    const groupLabels: Record<TaskGroupKey, string> = {
      overdue: copy.views.groupOverdue,
      today: copy.views.groupToday,
      upcoming: copy.views.groupUpcoming,
      "no-date": copy.views.groupNoDate,
      completed: copy.views.groupCompleted,
    };

    const rows: FlatAllTasksRow[] = [];
    const visTasks: TaskItem[] = [];

    for (const group of GROUP_ORDER) {
      const items = buckets[group];
      if (items.length === 0) continue;
      const isCompleted = group === "completed";
      const isCollapsed = isCompleted && completedCollapsed;

      rows.push({
        type: "header",
        group,
        label: groupLabels[group],
        count: items.length,
        collapsible: isCompleted,
        collapsed: isCollapsed,
      });

      if (!isCollapsed) {
        for (const item of items) {
          rows.push({ type: "task", item, group });
          visTasks.push(item);
        }
      }
    }

    return { flatRows: rows, visibleTasks: visTasks };
  }, [completedCollapsed, copy, filteredTasks, todayStr]);

  const virtualizer = useVirtualizer({
    count: flatRows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (idx) => (flatRows[idx]?.type === "header" ? 40 : 54),
    overscan: 8,
    initialRect: { width: 800, height: 600 },
    observeElementRect: observeScrollRect,
  });

  const resolvedFocusedKey = useMemo(() => {
    if (visibleTasks.length === 0) return null;
    if (
      focusedKey &&
      visibleTasks.some((item) => getTaskItemKey(item) === focusedKey)
    ) {
      return focusedKey;
    }
    return getTaskItemKey(visibleTasks[0]);
  }, [focusedKey, visibleTasks]);

  const selectedItems = useMemo(() => {
    const keySet = new Set(
      Object.entries(selectedKeys)
        .filter(([, v]) => v)
        .map(([k]) => k)
    );
    return tasks.filter((item) => keySet.has(getTaskItemKey(item)));
  }, [selectedKeys, tasks]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (isEditingTextElement(event.target)) {
        return;
      }

      const key = event.key.toLowerCase();
      if (!["c", "j", "k", "s", "p", "x"].includes(key)) {
        return;
      }

      if (key === "c") {
        event.preventDefault();
        setShowNewTask(true);
        return;
      }

      if (visibleTasks.length === 0) {
        return;
      }

      const currentIdx = Math.max(
        0,
        visibleTasks.findIndex(
          (item) => getTaskItemKey(item) === resolvedFocusedKey
        )
      );

      if (key === "j") {
        event.preventDefault();
        const nextIdx = Math.min(visibleTasks.length - 1, currentIdx + 1);
        const nextKey = getTaskItemKey(visibleTasks[nextIdx]);
        setFocusedKey(nextKey);
        const flatIdx = flatRows.findIndex(
          (row) => row.type === "task" && getTaskItemKey(row.item) === nextKey
        );
        if (flatIdx >= 0) {
          virtualizer.scrollToIndex(flatIdx, { align: "auto" });
        }
        return;
      }

      if (key === "k") {
        event.preventDefault();
        const prevIdx = Math.max(0, currentIdx - 1);
        const prevKey = getTaskItemKey(visibleTasks[prevIdx]);
        setFocusedKey(prevKey);
        const flatIdx = flatRows.findIndex(
          (row) => row.type === "task" && getTaskItemKey(row.item) === prevKey
        );
        if (flatIdx >= 0) {
          virtualizer.scrollToIndex(flatIdx, { align: "auto" });
        }
        return;
      }

      const activeItem = visibleTasks[currentIdx];
      if (!activeItem) return;
      const activeKey = getTaskItemKey(activeItem);

      if (key === "x") {
        event.preventDefault();
        setFocusedKey(activeKey);
        setSelectedKeys((prev) => ({
          ...prev,
          [activeKey]: !prev[activeKey],
        }));
        return;
      }

      if (key === "s") {
        event.preventDefault();
        void toggleOrCycleTaskStatus(activeItem);
        return;
      }

      if (key === "p") {
        event.preventDefault();
        void cycleTaskPriority(activeItem);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [flatRows, resolvedFocusedKey, virtualizer, visibleTasks]);

  const handleOpen = (relPath: string) => {
    if (onOpenSidePeek) {
      onOpenSidePeek(relPath);
    } else {
      storeOpenSidePeek(relPath);
    }
  };

  const handleCreateNewTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTaskTitle.trim();
    if (!trimmed) return;
    setNewTaskTitle("");
    setShowNewTask(false);
    setActionError(null);
    clearError();
    try {
      const created = await createNote("Tasks", trimmed);
      await ipcUpdateNoteProperties(
        created.relPath,
        { status: "To Do" },
        created.contentHash
      ).catch(() => undefined);
      await loadAllTasks().catch(() => undefined);
      await refreshTree().catch(() => undefined);
    } catch (err) {
      setActionError(formatAppError(err));
    }
  };

  const handleQuickAddForDate = async (dateStr: string, title: string) => {
    setActionError(null);
    clearError();
    try {
      const created = await createNote("Tasks", title);
      await ipcUpdateNoteProperties(
        created.relPath,
        { status: "To Do", due_date: dateStr },
        created.contentHash
      ).catch(() => undefined);
      await loadAllTasks().catch(() => undefined);
      await refreshTree().catch(() => undefined);
    } catch (err) {
      setActionError(formatAppError(err));
    }
  };

  const handleBulkDone = async () => {
    if (selectedItems.length === 0) return;
    const count = selectedItems.length;
    await bulkMarkDone(
      selectedItems,
      `${count} ${copy.views.itemsLabel} — ${copy.views.markDone}`
    );
    setSelectedKeys({});
    setPriorityMenuOpen(false);
  };

  const handleBulkPriority = async (priority: Priority | null) => {
    if (selectedItems.length === 0) return;
    const count = selectedItems.length;
    await bulkSetPriority(
      selectedItems,
      priority,
      `${count} ${copy.views.itemsLabel} — ${copy.views.setPriority}`
    );
    setSelectedKeys({});
    setPriorityMenuOpen(false);
  };

  return (
    <div
      data-testid="virtual-all-tasks-view"
      className="relative mx-auto flex h-full w-full max-w-5xl flex-col gap-4 px-6 py-6"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p
            className="text-[11px] font-semibold tracking-wider uppercase"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.workspace.allTasksLabel}
          </p>
          <div className="flex items-baseline gap-2.5">
            <h1
              className="text-2xl font-semibold tracking-tight"
              style={{ color: "var(--text-primary)" }}
            >
              {copy.sidebar.allTasks}
            </h1>
            <span
              className="tabular-nums text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              {tasks.length} {copy.views.itemsLabel}
            </span>
          </div>
          <p
            className="mt-0.5 text-[11px]"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.views.shortcutsHint}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label={copy.sidebar.allTasks}
            className="flex items-center rounded-lg border p-0.5"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "var(--bg-sidebar)",
            }}
          >
            <button
              type="button"
              onClick={() => setViewMode("list")}
              aria-pressed={viewMode === "list"}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors"
              style={{
                backgroundColor:
                  viewMode === "list" ? "var(--bg-card)" : "transparent",
                color:
                  viewMode === "list"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
              }}
            >
              <List className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.views.viewList}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("calendar")}
              aria-pressed={viewMode === "calendar"}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors"
              style={{
                backgroundColor:
                  viewMode === "calendar" ? "var(--bg-card)" : "transparent",
                color:
                  viewMode === "calendar"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
              }}
            >
              <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.views.viewCalendar}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowNewTask((prev) => !prev)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-fg)",
            }}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{copy.views.addTask}</span>
          </button>
        </div>
      </header>

      {tasks.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <TaskFilterBar
              filter={filter}
              availableTags={availableTags}
              copy={copy}
              onChange={setFilter}
            />
          </div>

          {hasActiveTaskFilter(filter) &&
            (savingView ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const trimmed = savedViewName.trim();
                  if (trimmed) {
                    void saveFilterView(trimmed, filter);
                  }
                  setSavedViewName("");
                  setSavingView(false);
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  type="text"
                  autoFocus
                  value={savedViewName}
                  onChange={(e) => setSavedViewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setSavedViewName("");
                      setSavingView(false);
                    }
                  }}
                  placeholder={copy.views.saveViewPlaceholder}
                  aria-label={copy.views.saveViewPlaceholder}
                  className="h-7 w-36 rounded-lg border px-2 text-xs outline-none focus:border-[var(--accent)]"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-card)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  type="submit"
                  className="h-7 rounded-lg px-2.5 text-xs font-medium"
                  style={{
                    backgroundColor: "var(--accent)",
                    color: "var(--accent-fg)",
                  }}
                >
                  {copy.views.createNote}
                </button>
              </form>
            ) : (
              <button
                type="button"
                data-testid="save-filter-view-button"
                onClick={() => setSavingView(true)}
                className="inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium hover:bg-[var(--bg-hover)]"
                style={{
                  borderColor: "var(--border-subtle)",
                  backgroundColor: "var(--bg-card)",
                  color: "var(--text-secondary)",
                }}
              >
                <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{copy.views.saveView}</span>
              </button>
            ))}
        </div>
      )}

      {showNewTask && (
        <form
          onSubmit={(e) => void handleCreateNewTask(e)}
          className="flex items-center gap-2 rounded-xl border p-2.5"
          style={{
            borderColor: "var(--border-strong)",
            backgroundColor: "var(--bg-card)",
          }}
        >
          <input
            ref={newTaskInputRef}
            data-testid="new-task-input"
            type="text"
            value={newTaskTitle}
            onChange={(e) => setNewTaskTitle(e.target.value)}
            placeholder={copy.views.newTaskPlaceholder}
            aria-label={copy.views.newTaskPlaceholder}
            className="min-w-0 flex-1 rounded-lg border px-3 py-1.5 text-xs"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "var(--bg-canvas)",
              color: "var(--text-primary)",
            }}
          />
          <button
            type="submit"
            className="rounded-lg px-3 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-fg)",
            }}
          >
            {copy.views.createNote}
          </button>
          <button
            type="button"
            onClick={() => setShowNewTask(false)}
            aria-label={copy.status.dismiss}
            className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </form>
      )}

      {displayError && (
        <div
          role="alert"
          data-testid="all-tasks-error"
          className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
          style={{
            borderColor: "var(--danger)",
            backgroundColor: "var(--bg-card)",
            color: "var(--danger)",
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{displayError}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setActionError(null);
              clearError();
            }}
            aria-label={copy.status.dismiss}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{ color: "var(--danger)" }}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {isLoading && tasks.length === 0 ? (
        <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
          {copy.sidePeek.loading}
        </p>
      ) : viewMode === "calendar" ? (
        <TaskCalendarView
          tasks={filteredTasks}
          onOpenSidePeek={handleOpen}
          onQuickAddTask={handleQuickAddForDate}
        />
      ) : flatRows.length === 0 ? (
        <div
          className="flex flex-1 items-center justify-center rounded-xl border border-dashed p-8 text-sm"
          style={{
            borderColor: "var(--border-strong)",
            color: "var(--text-secondary)",
          }}
        >
          {copy.views.emptyAllTasks}
        </div>
      ) : (
        <div
          ref={parentRef}
          data-testid="all-tasks-scroll"
          className="nyatat-scroll min-h-0 flex-1 overflow-y-auto rounded-xl border"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-card)",
          }}
        >
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = flatRows[virtualRow.index];
              if (row.type === "header") {
                return (
                  <div
                    key={`header:${row.group}`}
                    data-testid={`task-group-${row.group}`}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${virtualRow.size}px`,
                      transform: `translateY(${virtualRow.start}px)`,
                      borderColor: "var(--border-subtle)",
                      backgroundColor: "var(--bg-sidebar)",
                    }}
                    className="flex items-center justify-between border-b px-4"
                  >
                    {row.collapsible ? (
                      <button
                        type="button"
                        onClick={() => setCompletedCollapsed((prev) => !prev)}
                        aria-expanded={!row.collapsed}
                        className="flex items-center gap-1.5 text-xs font-semibold tracking-wider uppercase"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {row.collapsed ? (
                          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{row.label}</span>
                      </button>
                    ) : (
                      <span
                        className="text-xs font-semibold tracking-wider uppercase"
                        style={{
                          color:
                            row.group === "overdue"
                              ? "var(--danger)"
                              : "var(--text-secondary)",
                        }}
                      >
                        {row.label}
                      </span>
                    )}

                    <span
                      className="tabular-nums rounded-full px-2 py-0.5 text-[11px] font-medium"
                      style={{
                        backgroundColor: "var(--bg-hover)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {row.count}
                    </span>
                  </div>
                );
              }

              const { item } = row;
              const itemKey = getTaskItemKey(item);
              const itemIsDone = item.isDone || isTaskStatusDone(item.status);
              const isFocused = itemKey === resolvedFocusedKey;
              const isSelected = Boolean(selectedKeys[itemKey]);
              const dateKey = normalizeDateKey(item.dueDate);
              const isOverdue = Boolean(
                dateKey && !itemIsDone && dateKey < todayStr
              );

              return (
                <div
                  key={itemKey}
                  data-testid="all-tasks-row"
                  data-focused={isFocused ? "true" : "false"}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                    borderColor: "var(--border-subtle)",
                    backgroundColor: isSelected
                      ? "var(--bg-active)"
                      : isFocused
                        ? "var(--bg-hover)"
                        : "transparent",
                  }}
                  className="flex items-center justify-between gap-3 border-b px-4 text-xs transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label={`Select ${item.title}`}
                      onClick={() => {
                        setFocusedKey(itemKey);
                        setSelectedKeys((prev) => ({
                          ...prev,
                          [itemKey]: !prev[itemKey],
                        }));
                      }}
                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border"
                      style={{
                        borderColor: isSelected
                          ? "var(--accent)"
                          : "var(--border-strong)",
                        backgroundColor: isSelected
                          ? "var(--accent)"
                          : "transparent",
                        color: "var(--accent-fg)",
                      }}
                    >
                      {isSelected && <Check className="h-3 w-3" aria-hidden="true" />}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setFocusedKey(itemKey);
                        void toggleOrCycleTaskStatus(item);
                      }}
                      aria-label={`${copy.views.toggleTaskDone}: ${item.title}`}
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                    >
                      <StatusRingIcon status={item.status} isDone={item.isDone} />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setFocusedKey(itemKey);
                        handleOpen(item.relPath);
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span
                        className="block truncate font-medium hover:underline"
                        style={{
                          color: itemIsDone
                            ? "var(--text-secondary)"
                            : "var(--text-primary)",
                          textDecoration: itemIsDone ? "line-through" : undefined,
                        }}
                      >
                        {item.title}
                      </span>
                      <span
                        className="block truncate text-[11px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {item.relPath}
                      </span>
                    </button>
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    {item.kind === "inline" && item.lineIndex !== undefined && (
                      <button
                        type="button"
                        disabled={convertingKey === itemKey}
                        onClick={() => {
                          setFocusedKey(itemKey);
                          setConvertingKey(itemKey);
                          setActionError(null);
                          clearError();
                          void (async () => {
                            try {
                              await convertInlineTaskToPage(
                                item.relPath,
                                item.lineIndex!
                              );
                            } catch (err) {
                              setActionError(formatAppError(err));
                            } finally {
                              setConvertingKey((prev) =>
                                prev === itemKey ? null : prev
                              );
                            }
                          })();
                        }}
                        aria-label={`${copy.views.convertToTask}: ${item.title}`}
                        title={copy.views.convertToTask}
                        className="inline-flex h-6 items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-60"
                        style={{
                          borderColor: "var(--border-strong)",
                          color: "var(--text-primary)",
                        }}
                      >
                        <ArrowUpRight
                          className="h-3 w-3 shrink-0"
                          aria-hidden="true"
                        />
                        <span>
                          {convertingKey === itemKey
                            ? copy.views.convertingToTask
                            : copy.views.convertToTask}
                        </span>
                      </button>
                    )}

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

                    {item.recurrence && (
                      <span
                        title={item.recurrence}
                        className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium"
                        style={{
                          backgroundColor: "var(--accent-soft)",
                          color: "var(--accent)",
                        }}
                      >
                        <Repeat className="h-2.5 w-2.5" aria-hidden="true" />
                      </span>
                    )}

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
                </div>
              );
            })}
          </div>
        </div>
      )}

      {selectedItems.length > 0 && (
        <div
          data-testid="bulk-edit-bar"
          role="region"
          aria-label={copy.views.selectedSuffix}
          className="fixed bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-xl border px-3.5 py-2 text-xs shadow-lg"
          style={{
            borderColor: "var(--border-strong)",
            backgroundColor: "var(--bg-elevated)",
            color: "var(--text-primary)",
          }}
        >
          <span className="tabular-nums font-semibold">
            {selectedItems.length} {copy.views.selectedSuffix}
          </span>

          <button
            type="button"
            onClick={() => void handleBulkDone()}
            className="rounded-lg px-2.5 py-1 font-medium"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-fg)",
            }}
          >
            {copy.views.markDone}
          </button>

          <div
            ref={(el) => {
              if (!priorityMenuOpen || !el) return;
              const onPointerDown = (ev: PointerEvent) => {
                if (!el.contains(ev.target as Node)) {
                  setPriorityMenuOpen(false);
                }
              };
              const onKeyDown = (ev: KeyboardEvent) => {
                if (ev.key === "Escape") {
                  ev.preventDefault();
                  setPriorityMenuOpen(false);
                }
              };
              document.addEventListener("pointerdown", onPointerDown, true);
              window.addEventListener("keydown", onKeyDown, true);
              return () => {
                document.removeEventListener("pointerdown", onPointerDown, true);
                window.removeEventListener("keydown", onKeyDown, true);
              };
            }}
            className="relative"
          >
            <button
              type="button"
              onClick={() => setPriorityMenuOpen((prev) => !prev)}
              aria-expanded={priorityMenuOpen}
              className="nyatat-btn rounded-lg border px-2.5 py-1 font-medium hover:bg-[var(--bg-hover)]"
              style={{ borderColor: "var(--border-strong)" }}
            >
              {copy.views.setPriority}
            </button>

            {priorityMenuOpen && (
              <div
                role="menu"
                className="nyatat-popover-in absolute bottom-9 left-0 z-40 flex min-w-[172px] flex-col gap-0.5 rounded-xl border p-1.5 shadow-xl"
                style={{
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-elevated)",
                }}
              >
                <p
                  className="px-2 py-1 text-[10px] font-semibold tracking-wider uppercase"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.views.priorityMenuHint}
                </p>
                {(["high", "medium", "low", null] as const).map((prio) => (
                  <button
                    key={prio ?? "none"}
                    type="button"
                    role="menuitem"
                    onClick={() => void handleBulkPriority(prio)}
                    className="nyatat-btn flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)]"
                  >
                    <PrioritySignalIcon priority={prio} size={13} />
                    <span>{formatLocalizedPriority(prio, copy)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setSelectedKeys({});
              setPriorityMenuOpen(false);
            }}
            className="rounded-lg px-2 py-1 hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            {copy.views.clearSelection}
          </button>
        </div>
      )}

      {showToast && activeToast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="undo-toast"
          className="fixed right-5 bottom-5 z-30 flex items-center gap-3 rounded-lg border px-3.5 py-2 text-xs shadow-lg"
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
  );
}
