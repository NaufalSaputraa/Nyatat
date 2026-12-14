import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Plus, Repeat } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { isTaskStatusDone } from "../../lib/taskUtils";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { TaskItem } from "../../types/ipc";
import {
  getLocalIsoDate,
  getTaskItemKey,
  normalizeDateKey,
} from "./taskViewUtils";

interface TaskCalendarViewProps {
  tasks: TaskItem[];
  onOpenSidePeek: (relPath: string) => void;
  onQuickAddTask?: (dateStr: string, title: string) => Promise<void> | void;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toIsoDate(year: number, monthZeroBased: number, day: number): string {
  return `${year}-${pad2(monthZeroBased + 1)}-${pad2(day)}`;
}

export function TaskCalendarView({
  tasks,
  onOpenSidePeek,
  onQuickAddTask,
}: TaskCalendarViewProps) {
  const language = useWorkspaceStore((s) => s.language);
  const copy = language === "id" ? id : en;

  const todayStr = getLocalIsoDate();
  const [todayYear, todayMonth] = todayStr.split("-").map(Number);

  const [viewYear, setViewYear] = useState(todayYear);
  const [viewMonth, setViewMonth] = useState(todayMonth - 1); // 0-indexed
  const [quickAddDate, setQuickAddDate] = useState<string | null>(null);
  const [quickAddTitle, setQuickAddTitle] = useState("");

  const monthTitle = useMemo(() => {
    const dt = new Date(viewYear, viewMonth, 1);
    return new Intl.DateTimeFormat(language === "id" ? "id-ID" : "en-US", {
      month: "long",
      year: "numeric",
    }).format(dt);
  }, [language, viewMonth, viewYear]);

  const weekdayLabels = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(language === "id" ? "id-ID" : "en-US", {
      weekday: "short",
    });
    // 2026-04-06 is a Monday
    return Array.from({ length: 7 }, (_, idx) =>
      fmt.format(new Date(2026, 3, 6 + idx))
    );
  }, [language]);

  const calendarCells = useMemo(() => {
    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    const startOffset = (firstOfMonth.getDay() + 6) % 7; // Mon = 0 .. Sun = 6
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

    const cells: Array<{
      iso: string;
      day: number;
      inCurrentMonth: boolean;
    }> = [];

    for (let i = 0; i < totalCells; i += 1) {
      const d = new Date(viewYear, viewMonth, 1 - startOffset + i);
      cells.push({
        iso: toIsoDate(d.getFullYear(), d.getMonth(), d.getDate()),
        day: d.getDate(),
        inCurrentMonth: d.getMonth() === viewMonth,
      });
    }
    return cells;
  }, [viewMonth, viewYear]);

  const tasksByDate = useMemo(() => {
    const map = new Map<string, TaskItem[]>();
    for (const item of tasks) {
      const dateKey = normalizeDateKey(item.dueDate);
      if (!dateKey) continue;
      const list = map.get(dateKey);
      if (list) {
        list.push(item);
      } else {
        map.set(dateKey, [item]);
      }
    }
    return map;
  }, [tasks]);

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const goToday = () => {
    setViewYear(todayYear);
    setViewMonth(todayMonth - 1);
  };

  const handleSubmitQuickAdd = async (e: React.FormEvent, dateStr: string) => {
    e.preventDefault();
    const trimmed = quickAddTitle.trim();
    if (!trimmed || !onQuickAddTask) return;
    setQuickAddTitle("");
    setQuickAddDate(null);
    await onQuickAddTask(dateStr, trimmed);
  };

  return (
    <div
      data-testid="task-calendar-view"
      className="flex min-h-0 flex-1 flex-col gap-3 rounded-xl border p-3"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-card)",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <h2
          data-testid="calendar-month-title"
          className="text-sm font-semibold capitalize"
          style={{ color: "var(--text-primary)" }}
        >
          {monthTitle}
        </h2>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={goPrevMonth}
            aria-label={copy.calendar.prevMonth}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={goToday}
            className="inline-flex h-7 items-center rounded-md border px-2.5 text-xs font-medium hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {copy.sidebar.today}
          </button>
          <button
            type="button"
            onClick={goNextMonth}
            aria-label={copy.calendar.nextMonth}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase">
        {weekdayLabels.map((label) => (
          <div
            key={label}
            className="py-1"
            style={{ color: "var(--text-secondary)" }}
          >
            {label}
          </div>
        ))}
      </div>

      <div className="nyatat-scroll grid min-h-0 flex-1 grid-cols-7 auto-rows-fr gap-1 overflow-y-auto">
        {calendarCells.map((cell) => {
          const dayTasks = tasksByDate.get(cell.iso) ?? [];
          const isToday = cell.iso === todayStr;

          return (
            <div
              key={cell.iso}
              data-testid={`calendar-day-${cell.iso}`}
              className="group flex min-h-[86px] flex-col gap-1 rounded-lg border p-1.5 transition-colors"
              style={{
                borderColor: isToday ? "var(--accent)" : "var(--border-subtle)",
                backgroundColor: cell.inCurrentMonth
                  ? "var(--bg-canvas)"
                  : "var(--bg-sidebar)",
                opacity: cell.inCurrentMonth ? 1 : 0.65,
              }}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className="tabular-nums inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 text-[11px] font-medium"
                  style={{
                    backgroundColor: isToday ? "var(--accent)" : "transparent",
                    color: isToday
                      ? "var(--accent-fg)"
                      : "var(--text-secondary)",
                  }}
                >
                  {cell.day}
                </span>

                {onQuickAddTask && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuickAddDate(cell.iso);
                      setQuickAddTitle("");
                    }}
                    aria-label={`${copy.views.quickAddForDate} ${cell.iso}`}
                    title={`${copy.views.quickAddForDate} ${cell.iso}`}
                    className="inline-flex h-5 w-5 items-center justify-center rounded opacity-0 transition-opacity hover:bg-[var(--bg-hover)] group-focus-within:opacity-100 group-hover:opacity-100"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>

              {quickAddDate === cell.iso && (
                <form onSubmit={(e) => void handleSubmitQuickAdd(e, cell.iso)}>
                  <input
                    type="text"
                    autoFocus
                    value={quickAddTitle}
                    onChange={(e) => setQuickAddTitle(e.target.value)}
                    onBlur={() => setQuickAddDate(null)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setQuickAddDate(null);
                    }}
                    placeholder={copy.views.newTaskPlaceholder}
                    aria-label={copy.views.newTaskPlaceholder}
                    className="w-full rounded border px-1.5 py-0.5 text-[11px] outline-none"
                    style={{
                      borderColor: "var(--accent)",
                      backgroundColor: "var(--bg-card)",
                      color: "var(--text-primary)",
                    }}
                  />
                </form>
              )}

              <div className="flex flex-col gap-0.5 overflow-hidden">
                {dayTasks.slice(0, 3).map((item) => {
                  const done = item.isDone || isTaskStatusDone(item.status);
                  const isOverdue = !done && cell.iso < todayStr;
                  return (
                    <button
                      key={getTaskItemKey(item)}
                      type="button"
                      onClick={() => onOpenSidePeek(item.relPath)}
                      className="flex w-full items-center gap-1 rounded px-1.5 py-0.5 text-left text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        backgroundColor: isOverdue
                          ? "rgba(239, 68, 68, 0.12)"
                          : "var(--bg-card)",
                        color: isOverdue
                          ? "var(--danger)"
                          : done
                            ? "var(--text-secondary)"
                            : "var(--text-primary)",
                        textDecoration: done ? "line-through" : undefined,
                      }}
                    >
                      {item.recurrence && (
                        <Repeat
                          className="h-2.5 w-2.5 shrink-0"
                          style={{ color: "var(--accent)" }}
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate font-medium">{item.title}</span>
                    </button>
                  );
                })}
                {dayTasks.length > 3 && (
                  <span
                    className="px-1 text-[10px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    +{dayTasks.length - 3}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
