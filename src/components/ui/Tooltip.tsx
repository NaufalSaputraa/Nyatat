import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";

export interface TooltipProps {
  label: string;
  description?: string;
  shortcut?: string;
  side?: "top" | "bottom" | "right";
  align?: "start" | "center" | "end";
  disabled?: boolean;
  children: ReactElement<{
    onMouseEnter?: (e: MouseEvent) => void;
    onMouseLeave?: (e: MouseEvent) => void;
    onFocus?: (e: FocusEvent) => void;
    onBlur?: (e: FocusEvent) => void;
    onMouseDown?: (e: MouseEvent) => void;
    "aria-describedby"?: string;
  }>;
}

export function Tooltip({
  label,
  description,
  shortcut,
  side = "bottom",
  align = "center",
  disabled = false,
  children,
}: TooltipProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    transformOrigin: string;
  } | null>(null);
  const timerRef = useRef<number | null>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const tooltipId = useId();

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleOpen = useCallback(
    (delayMs: number) => {
      if (disabled) return;
      clearTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setOpen(true);
      }, delayMs);
    },
    [clearTimer, disabled]
  );

  const closeImmediately = useCallback(() => {
    clearTimer();
    setOpen(false);
  }, [clearTimer]);

  useEffect(() => {
    return () => clearTimer();
  }, [clearTimer]);

  const updateCoords = useCallback(() => {
    const el = anchorRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const estWidth = 240;
    const estHeight = description ? 56 : 30;
    const gap = 8;

    let top = 0;
    let left = 0;
    let transformOrigin = "top center";

    if (side === "right") {
      top = Math.max(8, Math.min(window.innerHeight - estHeight - 8, rect.top + rect.height / 2 - estHeight / 2));
      left = Math.min(window.innerWidth - estWidth - 8, rect.right + gap);
      transformOrigin = "left center";
    } else if (side === "top") {
      top = Math.max(8, rect.top - estHeight - gap);
      if (align === "start") {
        left = rect.left;
      } else if (align === "end") {
        left = rect.right - estWidth;
      } else {
        left = rect.left + rect.width / 2 - estWidth / 2;
      }
      left = Math.max(8, Math.min(window.innerWidth - estWidth - 8, left));
      transformOrigin = "bottom center";
    } else {
      top = Math.min(window.innerHeight - estHeight - 8, rect.bottom + gap);
      if (align === "start") {
        left = rect.left;
      } else if (align === "end") {
        left = rect.right - estWidth;
      } else {
        left = rect.left + rect.width / 2 - estWidth / 2;
      }
      left = Math.max(8, Math.min(window.innerWidth - estWidth - 8, left));
      transformOrigin = "top center";
    }

    setCoords({ top, left, transformOrigin });
  }, [align, description, side]);

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    updateCoords();
  }, [open, updateCoords]);

  useEffect(() => {
    if (!open) return undefined;
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeImmediately();
      }
    };
    window.addEventListener("keydown", handleEsc);
    window.addEventListener("scroll", updateCoords, true);
    window.addEventListener("resize", updateCoords);
    return () => {
      window.removeEventListener("keydown", handleEsc);
      window.removeEventListener("scroll", updateCoords, true);
      window.removeEventListener("resize", updateCoords);
    };
  }, [closeImmediately, open, updateCoords]);

  const existingDescribedBy = children.props["aria-describedby"];
  const describedBy = open
    ? [existingDescribedBy, tooltipId].filter(Boolean).join(" ")
    : existingDescribedBy;

  const trigger = cloneElement(children, {
    "aria-describedby": describedBy,
    onMouseEnter: (e: MouseEvent) => {
      children.props.onMouseEnter?.(e);
      scheduleOpen(220);
    },
    onMouseLeave: (e: MouseEvent) => {
      children.props.onMouseLeave?.(e);
      closeImmediately();
    },
    onFocus: (e: FocusEvent) => {
      children.props.onFocus?.(e);
      scheduleOpen(180);
    },
    onBlur: (e: FocusEvent) => {
      children.props.onBlur?.(e);
      closeImmediately();
    },
    onMouseDown: (e: MouseEvent) => {
      children.props.onMouseDown?.(e);
      closeImmediately();
    },
  });

  const tooltipContent =
    open && !disabled && coords && typeof document !== "undefined"
      ? createPortal(
          <span
            id={tooltipId}
            role="tooltip"
            className="nyatat-popover-in pointer-events-none fixed z-[80] w-max max-w-[240px] rounded-lg border px-2.5 py-1.5 text-left shadow-lg"
            style={{
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              transformOrigin: coords.transformOrigin,
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
            }}
          >
            <span className="flex items-center justify-between gap-2 text-[11px] font-semibold leading-tight">
              <span>{label}</span>
              {shortcut && (
                <kbd
                  className="tabular-nums shrink-0 rounded border px-1 py-0.5 font-mono text-[10px] font-medium"
                  style={{
                    borderColor: "var(--border-subtle)",
                    backgroundColor: "var(--bg-sidebar)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {shortcut}
                </kbd>
              )}
            </span>
            {description && (
              <span
                className="mt-0.5 block text-[10.5px] font-normal leading-snug whitespace-normal"
                style={{ color: "var(--text-secondary)" }}
              >
                {description}
              </span>
            )}
          </span>,
          document.body
        )
      : null;

  return (
    <span ref={anchorRef} className="relative inline-flex items-center">
      {trigger}
      {tooltipContent}
    </span>
  );
}
