import { useMemo, useState } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { ChevronDown, ChevronRight, GripVertical } from "lucide-react";
import { en, type Translations } from "../../i18n/en";
import { id } from "../../i18n/id";
import { isTaskStatusDone } from "../../lib/taskUtils";
import { updateNoteProperties as ipcUpdateNoteProperties } from "../../lib/tauri";
import { useTaskStore } from "../../stores/taskStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { TaskItem } from "../../types/ipc";
import {
  DEFAULT_KANBAN_COLUMNS,
  PrioritySignalIcon,
  StatusRingIcon,
  formatLocalizedPriority,
  formatLocalizedStatus,
  getLocalIsoDate,
  getTaskItemKey,
  normalizeDateKey,
  normalizeStatusKey,
} from "./taskViewUtils";

const NO_STATUS_COLUMN_ID = "__NO_STATUS__";

interface KanbanBoardProps {
  items: TaskItem[];
  columns?: string[];
  onOpenSidePeek?: (relPath: string) => void;
}

function resolveColumnId(status: string, columns: string[]): string {
  const trimmed = status.trim();
  if (!trimmed) {
    return NO_STATUS_COLUMN_ID;
  }
  const norm = normalizeStatusKey(trimmed);
  const matched = columns.find((col) => normalizeStatusKey(col) === norm);
  return matched ?? NO_STATUS_COLUMN_ID;
}

interface KanbanCardProps {
  item: TaskItem;
  columnId: string;
  todayStr: string;
  dragLabel: string;
  copy: Translations;
  onOpen: (relPath: string) => void;
}

function KanbanCard({
  item,
  columnId,
  todayStr,
  dragLabel,
  copy,
  onOpen,
}: KanbanCardProps) {
  const cardId = getTaskItemKey(item);
  const { attributes, listeners, setNodeRef, transform, isDragging } =
    useDraggable({
      id: cardId,
      data: { columnId, item },
    });

  const dateKey = normalizeDateKey(item.dueDate);
  const isOverdue = Boolean(dateKey && !item.isDone && dateKey < todayStr);

  const style: React.CSSProperties = {
    borderColor: isDragging ? "var(--accent)" : "var(--border-subtle)",
    backgroundColor: "var(--bg-card)",
    opacity: isDragging ? 0.72 : 1,
    transform: transform
      ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)`
      : undefined,
  };

  return (
    <div
      ref={setNodeRef}
      data-testid="kanban-card"
      data-relpath={item.relPath}
      style={style}
      onPointerDown={(e) => {
        if (listeners?.onPointerDown) {
          (
            listeners.onPointerDown as React.PointerEventHandler<HTMLDivElement>
          )(e);
        }
      }}
      className="nyatat-card-interactive group flex flex-col gap-2 rounded-lg border p-2.5 text-left hover:border-[var(--border-strong)]"
    >
      <div className="flex items-start justify-between gap-1.5">
        <button
          type="button"
          onClick={() => onOpen(item.relPath)}
          className="flex min-w-0 flex-1 items-start gap-2 text-left text-xs font-medium hover:underline"
          style={{ color: "var(--text-primary)" }}
        >
          <span className="mt-0.5 shrink-0">
            <StatusRingIcon status={item.status} isDone={item.isDone} size={14} />
          </span>
          <span className="line-clamp-2 break-words">{item.title}</span>
        </button>

        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`${dragLabel}: ${item.title}`}
          title={dragLabel}
          className="inline-flex h-5 w-5 shrink-0 cursor-grab items-center justify-center rounded opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100 active:cursor-grabbing"
          style={{ color: "var(--text-secondary)" }}
        >
          <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {(item.priority || dateKey || item.tags.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {item.priority && (
            <span
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--text-secondary)",
              }}
            >
              <PrioritySignalIcon priority={item.priority} size={12} />
              <span>{formatLocalizedPriority(item.priority, copy)}</span>
            </span>
          )}

          {dateKey && (
            <span
              className="tabular-nums rounded px-1.5 py-0.5"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: isOverdue ? "var(--danger)" : "var(--text-secondary)",
                fontWeight: isOverdue ? 600 : 400,
              }}
            >
              {dateKey}
            </span>
          )}

          {item.tags.slice(0, 2).map((tag) => (
            <span
              key={tag}
              className="truncate rounded px-1.5 py-0.5"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--text-secondary)",
              }}
            >
              #{tag}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

interface KanbanColumnProps {
  columnId: string;
  title: string;
  testId: string;
  items: TaskItem[];
  todayStr: string;
  collapsible?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  dragLabel: string;
  collapseLabel: string;
  expandLabel: string;
  copy: Translations;
  onOpen: (relPath: string) => void;
}

function KanbanColumn({
  columnId,
  title,
  testId,
  items,
  todayStr,
  collapsible = false,
  collapsed = false,
  onToggleCollapse,
  dragLabel,
  collapseLabel,
  expandLabel,
  copy,
  onOpen,
}: KanbanColumnProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: columnId,
    data: { columnId },
  });

  return (
    <section
      ref={setNodeRef}
      data-testid={testId}
      aria-label={title}
      className={`flex min-h-[260px] flex-col rounded-xl border p-2.5 transition-[width,background-color,border-color,box-shadow] duration-200 ${
        collapsed ? "w-[164px] shrink-0" : "min-w-[224px] max-w-[300px] flex-1"
      }`}
      style={{
        borderColor: isOver ? "var(--accent)" : "var(--border-subtle)",
        backgroundColor: isOver ? "var(--bg-active)" : "var(--bg-sidebar)",
        boxShadow: isOver ? "0 0 0 1px var(--accent)" : undefined,
      }}
    >
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        {collapsible ? (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-expanded={!collapsed}
            aria-label={`${title} (${collapsed ? expandLabel : collapseLabel})`}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left text-xs font-semibold hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-primary)" }}
          >
            {collapsed ? (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">{title}</span>
          </button>
        ) : (
          <h3
            className="truncate px-1 text-xs font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            {title}
          </h3>
        )}

        <span
          className="tabular-nums rounded-full px-2 py-0.5 text-[11px] font-medium"
          style={{
            backgroundColor: "var(--bg-hover)",
            color: "var(--text-secondary)",
          }}
        >
          {items.length}
        </span>
      </div>

      {!collapsed && (
        <div className="nyatat-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
          {items.map((item) => (
            <KanbanCard
              key={getTaskItemKey(item)}
              item={item}
              columnId={columnId}
              todayStr={todayStr}
              dragLabel={dragLabel}
              copy={copy}
              onOpen={onOpen}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function KanbanBoard({
  items,
  columns = DEFAULT_KANBAN_COLUMNS,
  onOpenSidePeek,
}: KanbanBoardProps) {
  const language = useWorkspaceStore((s) => s.language);
  const storeOpenSidePeek = useWorkspaceStore((s) => s.openSidePeek);
  const copy = language === "id" ? id : en;

  const [noStatusCollapsed, setNoStatusCollapsed] = useState(false);
  const [optimisticStatus, setOptimisticStatus] = useState<Record<string, string>>(
    {}
  );

  const activeColumns =
    columns.length > 0 ? columns : DEFAULT_KANBAN_COLUMNS;
  const todayStr = getLocalIsoDate();

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor)
  );

  const grouped = useMemo(() => {
    const map = new Map<string, TaskItem[]>();
    for (const col of activeColumns) {
      map.set(col, []);
    }
    map.set(NO_STATUS_COLUMN_ID, []);

    for (const item of items) {
      const key = getTaskItemKey(item);
      const effectiveStatus =
        key in optimisticStatus ? optimisticStatus[key] : item.status;
      const colId = resolveColumnId(effectiveStatus, activeColumns);
      const bucket = map.get(colId) ?? map.get(NO_STATUS_COLUMN_ID)!;
      bucket.push(
        effectiveStatus === item.status
          ? item
          : {
              ...item,
              status: effectiveStatus,
              isDone: isTaskStatusDone(effectiveStatus),
            }
      );
    }
    return map;
  }, [activeColumns, items, optimisticStatus]);

  const handleOpen = (relPath: string) => {
    if (onOpenSidePeek) {
      onOpenSidePeek(relPath);
    } else {
      storeOpenSidePeek(relPath);
    }
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over) return;

    const itemKey = String(active.id);
    const draggedItem = items.find((it) => getTaskItemKey(it) === itemKey);
    if (!draggedItem) return;

    const targetColumnId =
      typeof over.data?.current?.columnId === "string"
        ? over.data.current.columnId
        : String(over.id);

    const currentStatus =
      itemKey in optimisticStatus
        ? optimisticStatus[itemKey]
        : draggedItem.status;
    const currentColumnId = resolveColumnId(currentStatus, activeColumns);

    if (targetColumnId === currentColumnId) {
      return;
    }

    const nextStatus =
      targetColumnId === NO_STATUS_COLUMN_ID ? "" : targetColumnId;
    const patchStatus = targetColumnId === NO_STATUS_COLUMN_ID ? null : targetColumnId;

    setOptimisticStatus((prev) => ({ ...prev, [itemKey]: nextStatus }));

    try {
      const res = await useTaskStore
        .getState()
        .updateTaskProperties(draggedItem.relPath, { status: patchStatus });
      if (res === null) {
        await ipcUpdateNoteProperties(
          draggedItem.relPath,
          { status: patchStatus },
          draggedItem.contentHash
        );
      }
    } catch {
      // Error is captured in taskStore.error; finally clears optimistic override.
    } finally {
      setOptimisticStatus((prev) => {
        if (!(itemKey in prev)) return prev;
        const copyMap = { ...prev };
        delete copyMap[itemKey];
        return copyMap;
      });
    }
  };

  const noStatusItems = grouped.get(NO_STATUS_COLUMN_ID) ?? [];

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragEnd={(event) => void handleDragEnd(event)}
    >
      <div
        data-testid="kanban-board"
        className="nyatat-scroll flex min-h-0 flex-1 items-stretch gap-3 overflow-x-auto pb-2"
      >
        {activeColumns.map((col) => (
          <KanbanColumn
            key={col}
            columnId={col}
            title={formatLocalizedStatus(col, copy, activeColumns)}
            testId={`kanban-column-${col}`}
            items={grouped.get(col) ?? []}
            todayStr={todayStr}
            dragLabel={copy.views.dragCard}
            collapseLabel={copy.views.collapseColumn}
            expandLabel={copy.views.expandColumn}
            copy={copy}
            onOpen={handleOpen}
          />
        ))}

        <KanbanColumn
          columnId={NO_STATUS_COLUMN_ID}
          title={copy.views.noStatus}
          testId="kanban-column-no-status"
          items={noStatusItems}
          todayStr={todayStr}
          collapsible
          collapsed={noStatusCollapsed}
          onToggleCollapse={() => setNoStatusCollapsed((prev) => !prev)}
          dragLabel={copy.views.dragCard}
          collapseLabel={copy.views.collapseColumn}
          expandLabel={copy.views.expandColumn}
          copy={copy}
          onOpen={handleOpen}
        />
      </div>
    </DndContext>
  );
}
