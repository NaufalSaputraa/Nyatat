import { useEffect, useState, type ReactNode } from "react";

interface CollapseProps {
  open: boolean;
  children: ReactNode;
  className?: string;
}

/**
 * Smooth height & opacity disclosure using CSS Grid (`0fr` ↔ `1fr`).
 * Mounts on open and unmounts after the 210ms exit transition so closed
 * sections stay light in the DOM and never duplicate hidden option text.
 */
export function Collapse({ open, children, className = "" }: CollapseProps) {
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      const frame = requestAnimationFrame(() => {
        setExpanded(true);
      });
      return () => cancelAnimationFrame(frame);
    }

    setExpanded(false);
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!mounted) {
    return null;
  }

  return (
    <div
      className={`nyatat-collapse ${className}`}
      data-open={expanded ? "true" : "false"}
      aria-hidden={!expanded}
      inert={!expanded}
    >
      <div className="nyatat-collapse-inner">{children}</div>
    </div>
  );
}
