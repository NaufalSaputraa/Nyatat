import { useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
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
  observeScrollRect,
  toggleOrCycleTaskStatus,
} from "./taskViewUtils";

interface VirtualTableViewProps {
  items: TaskItem[];
  kanbanColumns?: string[];
  onOpenSidePeek?: (relPath: string) => void;
}

export function VirtualTableView({
  items,
  kanbanColumns = DEFAULT_KANBAN_COLUMNS,
  onOpenSidePeek,
}: VirtualTableViewProps) {
  const language = useWorkspaceStore((s) => s.language);
  const storeOpenSidePeek = useWorkspaceStore((s) => s.openSidePeek);
  const copy = language === "id" ? id : en;

  const parentRef = useRef<HTMLDivElement>(null);
  const todayStr = getLocalIsoDate();

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 48,
    overscan: 8,
    initialRect: { width: 800, height: 600 },
    observeElementRect: observeScrollRect,
  });

  const handleOpen = (relPath: string) => {
    if (onOpenSidePeek) {
      onOpenSidePeek(relPath);
    } else {
      storeOpenSidePeek(relPath);
    }
  };

  if (items.length === 0) {
    return (
      <div
        className="flex flex-1 items-center justify-center rounded-xl border border-dashed p-8 text-sm"
        style={{
          borderColor: "var(--border-strong)",
          color: "var(--text-secondary)",
        }}
      >
        {copy.views.emptyFolder}
      </div>
    );
  }

  return (
    <div
      data-testid="virtual-table-view"
      className="nyatat-scroll flex min-h-0 flex-1 flex-col overflow-x-auto overflow-y-hidden rounded-xl border"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-card)",
      }}
    >
      <div className="flex min-h-0 min-w-[660px] flex-1 flex-col">
        <div
          role="row"
          className="grid shrink-0 grid-cols-[minmax(180px,1fr)_136px_108px_112px_156px] items-center gap-3 border-b px-4 py-2 text-[11px] font-semibold tracking-wider uppercase"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-sidebar)",
            color: "var(--text-secondary)",
          }}
        >
          <span>{copy.views.colTitle}</span>
          <span>{copy.views.colStatus}</span>
          <span>{copy.views.colPriority}</span>
          <span>{copy.views.colDueDate}</span>
          <span>{copy.views.colTags}</span>
        </div>

        <div
          ref={parentRef}
          role="table"
          aria-label={copy.views.table}
          className="nyatat-scroll min-h-0 flex-1 overflow-y-auto"
        >
        <div
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: "100%",
            position: "relative",
          }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const item = items[virtualRow.index];
            const key = getTaskItemKey(item);
            const dateKey = normalizeDateKey(item.dueDate);
            const isOverdue = Boolean(dateKey && !item.isDone && dateKey < todayStr);

            return (
              <div
                key={key}
                role="row"
                data-testid="virtual-table-row"
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  height: `${virtualRow.size}px`,
                  transform: `translateY(${virtualRow.start}px)`,
                  borderColor: "var(--border-subtle)",
                }}
                className="grid grid-cols-[minmax(180px,1fr)_136px_108px_112px_156px] items-center gap-3 border-b px-4 text-xs transition-colors hover:bg-[var(--bg-hover)]"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleOrCycleTaskStatus(item, kanbanColumns);
                    }}
                    aria-label={`${copy.views.toggleTaskDone}: ${item.title}`}
                    title={copy.views.toggleTaskDone}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                  >
                    <StatusRingIcon status={item.status} isDone={item.isDone} />
                  </button>

                  <button
                    type="button"
                    onClick={() => handleOpen(item.relPath)}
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

                <div className="flex items-center gap-1.5 truncate">
                  <StatusRingIcon
                    status={item.status}
                    isDone={item.isDone}
                    size={12}
                  />
                  <span
                    className="truncate"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {formatLocalizedStatus(item.status, copy, kanbanColumns)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <PrioritySignalIcon priority={item.priority} />
                  <span
                    className="truncate"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {item.priority ? formatLocalizedPriority(item.priority, copy) : "—"}
                  </span>
                </div>

                <span
                  className="tabular-nums truncate"
                  style={{
                    color: isOverdue ? "var(--danger)" : "var(--text-secondary)",
                    fontWeight: isOverdue ? 600 : 400,
                  }}
                >
                  {dateKey || "—"}
                </span>

                <div className="flex items-center gap-1 overflow-hidden">
                  {item.tags.slice(0, 2).map((tag) => (
                    <span
                      key={tag}
                      className="truncate rounded px-1.5 py-0.5 text-[11px]"
                      style={{
                        backgroundColor: "var(--bg-hover)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      #{tag}
                    </span>
                  ))}
                  {item.tags.length > 2 && (
                    <span
                      className="tabular-nums text-[11px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      +{item.tags.length - 2}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      </div>
    </div>
  );
}
