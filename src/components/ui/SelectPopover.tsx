import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";

export interface SelectOption {
  value: string;
  label: string;
  icon?: ReactNode;
  description?: string;
}

export interface SelectPopoverProps {
  id?: string;
  ariaLabel: string;
  value: string;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  align?: "start" | "end";
  minWidth?: number;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyLabel?: string;
  headerLabel?: string;
  onChange: (value: string) => void;
  className?: string;
  compact?: boolean;
}

export function SelectPopover({
  id,
  ariaLabel,
  value,
  options,
  placeholder = "Select...",
  disabled = false,
  align = "start",
  minWidth = 180,
  searchable = false,
  searchPlaceholder = "Filter...",
  emptyLabel = "No matches",
  headerLabel,
  onChange,
  className = "",
  compact = false,
}: SelectPopoverProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    openUp: boolean;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.description?.toLowerCase().includes(q)
    );
  }, [options, query]);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const width = Math.max(rect.width, minWidth);
    const estHeight = Math.min(260, filteredOptions.length * 36 + 56);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < estHeight && rect.top > estHeight;
    const top = openUp
      ? Math.max(8, rect.top - 6)
      : Math.min(window.innerHeight - 16, rect.bottom + 6);

    const rawLeft = align === "end" ? rect.right - width : rect.left;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rawLeft));
    setCoords({ top, left, width, openUp });
  }, [align, filteredOptions.length, minWidth]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return undefined;
    const selectedIndex = filteredOptions.findIndex((o) => o.value === value);
    setHighlightIdx(selectedIndex >= 0 ? selectedIndex : 0);
  }, [open, value, filteredOptions]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return undefined;
    }

    if (searchable) {
      const raf = window.requestAnimationFrame(() => {
        searchRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }
    return undefined;
  }, [open, searchable]);

  useEffect(() => {
    if (!open) return undefined;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        (triggerRef.current && triggerRef.current.contains(target)) ||
        (menuRef.current && menuRef.current.contains(target))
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
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setHighlightIdx((prev) =>
          filteredOptions.length === 0 ? 0 : (prev + 1) % filteredOptions.length
        );
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setHighlightIdx((prev) =>
          filteredOptions.length === 0
            ? 0
            : (prev - 1 + filteredOptions.length) % filteredOptions.length
        );
      } else if (event.key === "Enter" && filteredOptions.length > 0) {
        const activeEl = document.activeElement;
        if (
          menuRef.current?.contains(activeEl) ||
          triggerRef.current === activeEl
        ) {
          event.preventDefault();
          const chosen = filteredOptions[highlightIdx] ?? filteredOptions[0];
          if (chosen) {
            onChange(chosen.value);
            setOpen(false);
            triggerRef.current?.focus();
          }
        }
      }
    };

    const handleScrollOrResize = () => updatePosition();

    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleScrollOrResize);
    window.addEventListener("scroll", handleScrollOrResize, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleScrollOrResize);
      window.removeEventListener("scroll", handleScrollOrResize, true);
    };
  }, [filteredOptions, highlightIdx, onChange, open, updatePosition]);

  const menu =
    open && coords && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            className="nyatat-popover-in fixed z-[75] flex max-h-64 flex-col overflow-hidden rounded-xl border p-1 shadow-xl"
            style={{
              top: coords.openUp ? undefined : `${coords.top}px`,
              bottom: coords.openUp
                ? `${window.innerHeight - coords.top}px`
                : undefined,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              transformOrigin: coords.openUp ? "bottom center" : "top center",
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
            }}
          >
            {headerLabel && (
              <div
                className="px-2.5 py-1 text-[10px] font-semibold tracking-wider uppercase"
                style={{ color: "var(--text-secondary)" }}
              >
                {headerLabel}
              </div>
            )}

            {searchable && (
              <div
                className="mb-1 flex items-center gap-1.5 rounded-lg border px-2 py-1"
                style={{
                  borderColor: "var(--border-subtle)",
                  backgroundColor: "var(--bg-canvas)",
                }}
              >
                <Search
                  className="h-3 w-3 shrink-0"
                  style={{ color: "var(--text-secondary)" }}
                  aria-hidden="true"
                />
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setHighlightIdx(0);
                  }}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                  style={{ color: "var(--text-primary)" }}
                />
              </div>
            )}

            <div className="nyatat-scroll min-h-0 flex-1 overflow-y-auto">
              {filteredOptions.length === 0 ? (
                <p
                  className="px-2.5 py-2 text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {emptyLabel}
                </p>
              ) : (
                filteredOptions.map((opt, idx) => {
                  const isSelected = opt.value === value;
                  const isHighlighted = idx === highlightIdx;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => setHighlightIdx(idx)}
                      onClick={() => {
                        onChange(opt.value);
                        setOpen(false);
                        triggerRef.current?.focus();
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
                      style={{
                        backgroundColor: isSelected
                          ? "var(--bg-active)"
                          : isHighlighted
                            ? "var(--bg-hover)"
                            : "transparent",
                        color: "var(--text-primary)",
                      }}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        {opt.icon && (
                          <span className="shrink-0">{opt.icon}</span>
                        )}
                        <span className="min-w-0 flex-1 truncate font-medium">
                          {opt.label}
                        </span>
                      </span>
                      {isSelected && (
                        <Check
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: "var(--accent)" }}
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        id={id}
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          if (
            !open &&
            (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")
          ) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={`nyatat-btn flex items-center justify-between gap-2 rounded-md border text-left transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
          compact ? "px-2 py-1 text-xs" : "px-2.5 py-1.5 text-xs"
        } ${className}`}
        style={{
          borderColor: open ? "var(--accent)" : "var(--border-strong)",
          backgroundColor: "var(--bg-canvas)",
          color: selectedOption ? "var(--text-primary)" : "var(--text-secondary)",
        }}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
          {selectedOption?.icon && (
            <span className="shrink-0">{selectedOption.icon}</span>
          )}
          <span className="truncate">
            {selectedOption ? selectedOption.label : placeholder}
          </span>
        </span>
        <ChevronDown
          className="nyatat-chevron h-3.5 w-3.5 shrink-0"
          style={{
            color: "var(--text-secondary)",
            transform: open ? "rotate(180deg)" : "rotate(0deg)",
          }}
          aria-hidden="true"
        />
      </button>
      {menu}
    </>
  );
}
