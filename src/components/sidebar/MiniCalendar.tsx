import { useMemo, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { FileTreeNode } from "../../types/ipc";

function formatIsoDate(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function collectDailyDates(nodes: FileTreeNode[], out: Set<string>): void {
  for (const node of nodes) {
    if (node.isDir) {
      if (node.children) {
        collectDailyDates(node.children, out);
      }
    } else {
      const match = /^Daily\/(\d{4}-\d{2}-\d{2})\.md$/i.exec(node.relPath);
      if (match) {
        out.add(match[1]);
      }
    }
  }
}

interface CalendarCell {
  isoDate: string;
  day: number;
  inCurrentMonth: boolean;
}

function buildMonthGrid(year: number, monthIndex: number): CalendarCell[] {
  const firstDay = new Date(year, monthIndex, 1);
  // Monday-first index (0 = Mon ... 6 = Sun)
  const startOffset = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const prevMonthLastDay = new Date(year, monthIndex, 0).getDate();

  const cells: CalendarCell[] = [];

  for (let i = startOffset - 1; i >= 0; i--) {
    const d = prevMonthLastDay - i;
    const prevDate = new Date(year, monthIndex - 1, d);
    cells.push({
      isoDate: formatIsoDate(
        prevDate.getFullYear(),
        prevDate.getMonth(),
        prevDate.getDate()
      ),
      day: d,
      inCurrentMonth: false,
    });
  }

  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({
      isoDate: formatIsoDate(year, monthIndex, d),
      day: d,
      inCurrentMonth: true,
    });
  }

  const trailingCount = (7 - (cells.length % 7)) % 7;
  for (let d = 1; d <= trailingCount; d++) {
    const nextDate = new Date(year, monthIndex + 1, d);
    cells.push({
      isoDate: formatIsoDate(
        nextDate.getFullYear(),
        nextDate.getMonth(),
        nextDate.getDate()
      ),
      day: d,
      inCurrentMonth: false,
    });
  }

  return cells;
}

export function MiniCalendar() {
  const { language, tree, tabs, activeTabId, openTodayTab } = useWorkspaceStore();
  const copy = language === "id" ? id : en;

  const now = new Date();
  const todayIso = formatIsoDate(now.getFullYear(), now.getMonth(), now.getDate());

  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [viewMonth, setViewMonth] = useState(now.getMonth());
  const [collapsedToWeek, setCollapsedToWeek] = useState(false);

  const activeTab = tabs.find((t) => t.id === activeTabId);
  const selectedIso = activeTab?.kind === "today" ? activeTab.date ?? todayIso : todayIso;

  const dailyDates = useMemo(() => {
    const set = new Set<string>();
    collectDailyDates(tree, set);
    return set;
  }, [tree]);

  const allCells = useMemo(
    () => buildMonthGrid(viewYear, viewMonth),
    [viewYear, viewMonth]
  );

  const visibleCells = useMemo(() => {
    if (!collapsedToWeek) {
      return allCells;
    }
    const anchorIdx = allCells.findIndex((c) => c.isoDate === selectedIso);
    const todayIdx = allCells.findIndex((c) => c.isoDate === todayIso);
    const targetIdx = anchorIdx >= 0 ? anchorIdx : todayIdx >= 0 ? todayIdx : 0;
    const weekStart = Math.floor(targetIdx / 7) * 7;
    return allCells.slice(weekStart, weekStart + 7);
  }, [allCells, collapsedToWeek, selectedIso, todayIso]);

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

  const handleToday = () => {
    setViewYear(now.getFullYear());
    setViewMonth(now.getMonth());
    void openTodayTab(todayIso);
  };

  return (
    <section
      aria-label={copy.workspace.dailyNoteLabel}
      className="rounded-lg border p-2 select-none"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-card)",
      }}
    >
      <div className="mb-1.5 flex items-center justify-between gap-1">
        <span
          className="tabular-nums truncate text-xs font-semibold"
          style={{ color: "var(--text-primary)" }}
        >
          {copy.calendar.months[viewMonth]} {viewYear}
        </span>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={handleToday}
            className="rounded px-1.5 py-0.5 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--accent)" }}
          >
            {copy.calendar.todayButton}
          </button>
          <button
            type="button"
            onClick={goPrevMonth}
            aria-label={copy.calendar.prevMonth}
            className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={goNextMonth}
            aria-label={copy.calendar.nextMonth}
            className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setCollapsedToWeek((prev) => !prev)}
            aria-label={
              collapsedToWeek
                ? copy.calendar.expandToMonth
                : copy.calendar.collapseToWeek
            }
            aria-expanded={!collapsedToWeek}
            title={
              collapsedToWeek
                ? copy.calendar.expandToMonth
                : copy.calendar.collapseToWeek
            }
            className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            {collapsedToWeek ? (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-0.5 text-center">
        {copy.calendar.weekdays.map((wd) => (
          <div
            key={wd}
            className="py-0.5 text-[10px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            {wd}
          </div>
        ))}

        {visibleCells.map((cell) => {
          const isToday = cell.isoDate === todayIso;
          const isSelected = cell.isoDate === selectedIso && activeTab?.kind === "today";
          const hasNote = dailyDates.has(cell.isoDate);

          return (
            <button
              key={cell.isoDate}
              type="button"
              onClick={() => void openTodayTab(cell.isoDate)}
              aria-label={cell.isoDate}
              aria-current={isToday ? "date" : undefined}
              className="tabular-nums relative flex h-6 flex-col items-center justify-center rounded text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: isSelected
                  ? "var(--accent)"
                  : isToday
                    ? "var(--accent-soft)"
                    : "transparent",
                color: isSelected
                  ? "#FFFFFF"
                  : isToday
                    ? "var(--accent)"
                    : cell.inCurrentMonth
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                opacity: cell.inCurrentMonth || isSelected || isToday ? 1 : 0.45,
                fontWeight: isToday || isSelected ? 600 : 400,
              }}
            >
              <span>{cell.day}</span>
              {hasNote && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-0.5 h-1 w-1 rounded-full"
                  style={{
                    backgroundColor: isSelected ? "#FFFFFF" : "var(--accent)",
                  }}
                />
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
