import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  Minus,
  Plus,
  X,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id as idLocale } from "../../i18n/id";

export interface DateTimePickerProps {
  id?: string;
  ariaLabel: string;
  mode: "date" | "datetime";
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  compact?: boolean;
  language: "en" | "id";
  className?: string;
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDays(base: Date, days: number): string {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  return toIsoDate(d);
}

function parseMonthCursor(value: string): { year: number; month: number } {
  const datePart = value.slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
  if (match) {
    return {
      year: Number(match[1]),
      month: Number(match[2]) - 1,
    };
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() };
}

function buildMonthGrid(year: number, month: number): Array<{
  iso: string;
  day: number;
  inMonth: boolean;
}> {
  const firstOfMonth = new Date(year, month, 1);
  const mondayBasedStart = (firstOfMonth.getDay() + 6) % 7;
  const gridStart = new Date(year, month, 1 - mondayBasedStart);

  const cells: Array<{ iso: string; day: number; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i++) {
    const cellDate = new Date(
      gridStart.getFullYear(),
      gridStart.getMonth(),
      gridStart.getDate() + i
    );
    cells.push({
      iso: toIsoDate(cellDate),
      day: cellDate.getDate(),
      inMonth: cellDate.getMonth() === month,
    });
  }
  return cells;
}

function parseTimePart(value: string): { hour: number; minute: number } {
  const timeMatch = /T(\d{2}):(\d{2})/.exec(value);
  if (timeMatch) {
    return {
      hour: Math.min(23, Math.max(0, Number(timeMatch[1]))),
      minute: Math.min(59, Math.max(0, Number(timeMatch[2]))),
    };
  }
  return { hour: 9, minute: 0 };
}

function formatTime(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

const QUICK_TIMES = ["09:00", "13:00", "18:00", "21:00"] as const;

export function DateTimePicker({
  id,
  ariaLabel,
  mode,
  value,
  onChange,
  placeholder,
  compact = false,
  language,
  className = "",
}: DateTimePickerProps) {
  const copy = language === "id" ? idLocale : en;
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(() => parseMonthCursor(value));
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    openUp: boolean;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();

  const todayIso = toIsoDate(new Date());
  const selectedDate = value.slice(0, 10);
  const { hour, minute } = parseTimePart(value);

  useEffect(() => {
    if (open) {
      setCursor(parseMonthCursor(value));
    }
  }, [open, value]);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const popW = 264;
    const popH = mode === "datetime" ? 360 : 285;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < popH && rect.top > popH;
    const top = openUp
      ? Math.max(8, rect.top - 6)
      : Math.min(window.innerHeight - 16, rect.bottom + 6);
    const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.left));
    setCoords({ top, left, openUp });
  }, [mode]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return undefined;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        (triggerRef.current && triggerRef.current.contains(target)) ||
        (popoverRef.current && popoverRef.current.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, updatePosition]);

  const cells = useMemo(
    () => buildMonthGrid(cursor.year, cursor.month),
    [cursor.year, cursor.month]
  );

  const commitDate = (isoDate: string, keepOpen = false) => {
    if (mode === "date") {
      onChange(isoDate);
      if (!keepOpen) {
        setOpen(false);
        triggerRef.current?.focus();
      }
      return;
    }
    const nextTime = formatTime(hour, minute);
    onChange(`${isoDate}T${nextTime}`);
  };

  const commitTime = (nextHour: number, nextMinute: number) => {
    const baseDate = selectedDate || todayIso;
    const h = ((nextHour % 24) + 24) % 24;
    const m = ((nextMinute % 60) + 60) % 60;
    onChange(`${baseDate}T${formatTime(h, m)}`);
  };

  const displayLabel = useMemo(() => {
    if (!value) {
      return (
        placeholder ??
        (mode === "datetime"
          ? copy.datePicker.selectDateTime
          : copy.datePicker.selectDate)
      );
    }
    if (mode === "date") {
      return value.slice(0, 10);
    }
    return `${value.slice(0, 10)} · ${formatTime(hour, minute)}`;
  }, [copy.datePicker.selectDate, copy.datePicker.selectDateTime, hour, minute, mode, placeholder, value]);

  const popover =
    open && coords && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={popoverRef}
            id={popoverId}
            role="dialog"
            aria-label={ariaLabel}
            className="nyatat-popover-in fixed z-[75] w-[264px] rounded-xl border p-2.5 shadow-xl"
            style={{
              top: coords.openUp ? undefined : `${coords.top}px`,
              bottom: coords.openUp
                ? `${window.innerHeight - coords.top}px`
                : undefined,
              left: `${coords.left}px`,
              transformOrigin: coords.openUp ? "bottom left" : "top left",
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
            }}
          >
            {/* Quick presets */}
            <div className="mb-2 flex items-center gap-1">
              <button
                type="button"
                onClick={() => commitDate(todayIso)}
                className="flex-1 rounded-md border px-1.5 py-1 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                {copy.datePicker.today}
              </button>
              <button
                type="button"
                onClick={() => commitDate(addDays(new Date(), 1))}
                className="flex-1 rounded-md border px-1.5 py-1 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                {copy.datePicker.tomorrow}
              </button>
              <button
                type="button"
                onClick={() => commitDate(addDays(new Date(), 7))}
                className="flex-1 rounded-md border px-1.5 py-1 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                {copy.datePicker.nextWeek}
              </button>
            </div>

            {/* Month header */}
            <div className="mb-1.5 flex items-center justify-between px-0.5">
              <span className="text-xs font-semibold">
                {copy.calendar.months[cursor.month]} {cursor.year}
              </span>
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  aria-label={copy.calendar.prevMonth}
                  onClick={() =>
                    setCursor((c) =>
                      c.month === 0
                        ? { year: c.year - 1, month: 11 }
                        : { year: c.year, month: c.month - 1 }
                    )
                  }
                  className="nyatat-icon-btn inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={copy.calendar.nextMonth}
                  onClick={() =>
                    setCursor((c) =>
                      c.month === 11
                        ? { year: c.year + 1, month: 0 }
                        : { year: c.year, month: c.month + 1 }
                    )
                  }
                  className="nyatat-icon-btn inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Weekday labels */}
            <div
              className="mb-1 grid grid-cols-7 text-center text-[10px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.calendar.weekdays.map((wd) => (
                <span key={wd} className="py-0.5">
                  {wd}
                </span>
              ))}
            </div>

            {/* Calendar grid */}
            <div className="grid grid-cols-7 gap-0.5">
              {cells.map((cell) => {
                const isSelected = cell.iso === selectedDate;
                const isToday = cell.iso === todayIso;
                return (
                  <button
                    key={cell.iso}
                    type="button"
                    onClick={() => commitDate(cell.iso, mode === "datetime")}
                    className="tabular-nums relative inline-flex h-7 w-full items-center justify-center rounded-md text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: isSelected
                        ? "var(--accent)"
                        : "transparent",
                      color: isSelected
                        ? "var(--accent-fg)"
                        : cell.inMonth
                          ? "var(--text-primary)"
                          : "var(--text-secondary)",
                      opacity: cell.inMonth || isSelected ? 1 : 0.45,
                    }}
                  >
                    {cell.day}
                    {isToday && !isSelected && (
                      <span
                        aria-hidden="true"
                        className="absolute bottom-0.5 h-1 w-1 rounded-full"
                        style={{ backgroundColor: "var(--accent)" }}
                      />
                    )}
                  </button>
                );
              })}
            </div>

            {mode === "datetime" && (
              <div
                className="mt-2 border-t pt-2"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span
                    className="flex items-center gap-1 text-[11px] font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Clock className="h-3 w-3" aria-hidden="true" />
                    <span>{copy.datePicker.timeLabel}</span>
                  </span>

                  <div className="flex items-center gap-1">
                    {/* Hour stepper */}
                    <div
                      className="flex items-center rounded border px-1 py-0.5"
                      style={{
                        borderColor: "var(--border-strong)",
                        backgroundColor: "var(--bg-canvas)",
                      }}
                    >
                      <button
                        type="button"
                        aria-label="Decrease hour"
                        onClick={() => commitTime(hour - 1, minute)}
                        className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
                      >
                        <Minus className="h-2.5 w-2.5" aria-hidden="true" />
                      </button>
                      <span className="tabular-nums w-5 text-center text-xs font-semibold">
                        {String(hour).padStart(2, "0")}
                      </span>
                      <button
                        type="button"
                        aria-label="Increase hour"
                        onClick={() => commitTime(hour + 1, minute)}
                        className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
                      >
                        <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                      </button>
                    </div>
                    <span className="text-xs font-bold">:</span>
                    {/* Minute stepper (15m steps) */}
                    <div
                      className="flex items-center rounded border px-1 py-0.5"
                      style={{
                        borderColor: "var(--border-strong)",
                        backgroundColor: "var(--bg-canvas)",
                      }}
                    >
                      <button
                        type="button"
                        aria-label="Decrease minute"
                        onClick={() => commitTime(hour, minute - 15)}
                        className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
                      >
                        <Minus className="h-2.5 w-2.5" aria-hidden="true" />
                      </button>
                      <span className="tabular-nums w-5 text-center text-xs font-semibold">
                        {String(minute).padStart(2, "0")}
                      </span>
                      <button
                        type="button"
                        aria-label="Increase minute"
                        onClick={() => commitTime(hour, minute + 15)}
                        className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
                      >
                        <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1">
                  {QUICK_TIMES.map((preset) => {
                    const [ph, pm] = preset.split(":").map(Number);
                    const active = hour === ph && minute === pm;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => commitTime(ph, pm)}
                        className="tabular-nums flex-1 rounded border py-0.5 text-[10px] font-medium hover:bg-[var(--bg-hover)]"
                        style={{
                          borderColor: active
                            ? "var(--accent)"
                            : "var(--border-subtle)",
                          backgroundColor: active
                            ? "var(--accent-soft)"
                            : "transparent",
                          color: active
                            ? "var(--accent)"
                            : "var(--text-secondary)",
                        }}
                      >
                        {preset}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div
              className="mt-2 flex items-center justify-between border-t pt-1.5"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <button
                type="button"
                onClick={() => {
                  onChange("");
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                className="rounded px-2 py-1 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--text-secondary)" }}
              >
                {copy.datePicker.clear}
              </button>
              {mode === "datetime" && (
                <button
                  type="button"
                  onClick={() => {
                    if (!value) {
                      commitDate(todayIso, true);
                    }
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                  className="rounded px-2.5 py-1 text-[11px] font-semibold"
                  style={{
                    backgroundColor: "var(--accent)",
                    color: "var(--accent-fg)",
                  }}
                >
                  {copy.datePicker.done}
                </button>
              )}
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <div
        className={`nyatat-btn flex items-center justify-between gap-1 rounded-md border transition-colors hover:bg-[var(--bg-hover)] ${
          compact ? "px-2 py-1 text-xs" : "px-2.5 py-1.5 text-xs"
        } ${className}`}
        style={{
          borderColor: open ? "var(--accent)" : "var(--border-strong)",
          backgroundColor: "var(--bg-canvas)",
          color: value ? "var(--text-primary)" : "var(--text-secondary)",
        }}
      >
        <button
          id={id}
          ref={triggerRef}
          type="button"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? popoverId : undefined}
          onClick={() => setOpen((prev) => !prev)}
          className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-left focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
        >
          {mode === "datetime" ? (
            <Clock
              className="h-3.5 w-3.5 shrink-0"
              style={{ color: "var(--text-secondary)" }}
              aria-hidden="true"
            />
          ) : (
            <Calendar
              className="h-3.5 w-3.5 shrink-0"
              style={{ color: "var(--text-secondary)" }}
              aria-hidden="true"
            />
          )}
          <span className="tabular-nums truncate">{displayLabel}</span>
        </button>

        {value && (
          <button
            type="button"
            aria-label={copy.datePicker.clear}
            onClick={(e) => {
              e.stopPropagation();
              onChange("");
            }}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        )}
      </div>
      {popover}
    </>
  );
}
