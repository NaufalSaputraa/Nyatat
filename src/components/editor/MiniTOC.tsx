import { useMemo, useState } from "react";
import { ChevronRight, List } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { Collapse } from "../ui/Collapse";

export interface TocHeading {
  level: 1 | 2 | 3;
  text: string;
  id: string;
  occurrence: number;
}

export interface MiniTOCProps {
  headings?: TocHeading[];
  markdown?: string;
  activeHeadingId?: string | null;
  onJumpToHeading: (heading: TocHeading) => void;
  defaultCollapsed?: boolean;
}

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .trim();
}

function slugifyHeading(text: string, fallbackIndex: number): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
  return slug || `heading-${fallbackIndex}`;
}

/**
 * Extracts h1-h3 headings from Markdown while skipping YAML frontmatter
 * and fenced code blocks (backticks or tildes).
 */
export function extractHeadingsFromMarkdown(markdown: string): TocHeading[] {
  if (!markdown) {
    return [];
  }

  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let startIndex = 0;

  if (lines[0]?.trim() === "---") {
    for (let i = 1; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (trimmed === "---" || trimmed === "...") {
        startIndex = i + 1;
        break;
      }
    }
  }

  const headings: TocHeading[] = [];
  const slugCounts = new Map<string, number>();
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let i = startIndex; i < lines.length; i += 1) {
    const line = lines[i];

    if (fenceChar) {
      const trimmed = line.trim();
      const closeMatch = trimmed.match(/^(`{3,}|~{3,})\s*$/);
      if (
        closeMatch &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    const openMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (openMatch) {
      fenceChar = openMatch[1][0] as "`" | "~";
      fenceLen = openMatch[1].length;
      continue;
    }

    const headingMatch = line.match(/^\s{0,3}(#{1,3})\s+(.+?)\s*#*\s*$/);
    if (!headingMatch) {
      continue;
    }

    const level = headingMatch[1].length as 1 | 2 | 3;
    const text = stripInlineMarkdown(headingMatch[2]);
    if (!text) {
      continue;
    }

    const baseSlug = slugifyHeading(text, headings.length);
    const occurrence = slugCounts.get(baseSlug) ?? 0;
    slugCounts.set(baseSlug, occurrence + 1);
    const headingId = occurrence === 0 ? baseSlug : `${baseSlug}-${occurrence}`;

    headings.push({
      level,
      text,
      id: headingId,
      occurrence,
    });
  }

  return headings;
}

export function MiniTOC({
  headings: headingsProp,
  markdown,
  activeHeadingId,
  onJumpToHeading,
  defaultCollapsed = false,
}: MiniTOCProps) {
  const language = useWorkspaceStore((s) => s.language);
  const copy = language === "id" ? id : en;
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [internalActiveId, setInternalActiveId] = useState<string | null>(null);

  const headings = useMemo(
    () => headingsProp ?? extractHeadingsFromMarkdown(markdown ?? ""),
    [headingsProp, markdown]
  );

  if (headings.length === 0) {
    return null;
  }

  const effectiveActiveId =
    activeHeadingId !== undefined ? activeHeadingId : internalActiveId;

  return (
    <nav
      aria-label={copy.editor.tocTitle}
      data-testid="mini-toc"
      className="nyatat-no-print rounded-lg border px-2.5 py-1.5 text-xs"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-sidebar)",
        color: "var(--text-primary)",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          aria-expanded={!collapsed}
          aria-label={
            collapsed ? copy.editor.tocExpand : copy.editor.tocCollapse
          }
          className="nyatat-btn inline-flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left text-[11px] font-semibold tracking-wide uppercase hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <ChevronRight
            className={`nyatat-chevron h-3.5 w-3.5 shrink-0 ${!collapsed ? "rotate-90" : ""}`}
            aria-hidden="true"
          />
          <List className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{copy.editor.tocTitle}</span>
        </button>
        <span
          className="tabular-nums shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
          style={{
            backgroundColor: "var(--bg-card)",
            color: "var(--text-secondary)",
          }}
        >
          {headings.length}
        </span>
      </div>

      <Collapse open={!collapsed}>
        <ul className="mt-1.5 space-y-0.5 border-t pt-1.5" style={{ borderColor: "var(--border-subtle)" }}>
          {headings.map((heading) => {
            const isActive = heading.id === effectiveActiveId;
            const indentPx = heading.level === 1 ? 8 : heading.level === 2 ? 18 : 28;
            return (
              <li key={heading.id}>
                <button
                  type="button"
                  onClick={() => {
                    setInternalActiveId(heading.id);
                    onJumpToHeading(heading);
                  }}
                  aria-current={isActive ? "location" : undefined}
                  className="block w-full truncate rounded py-1 pr-2 text-left text-xs transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  style={{
                    paddingLeft: `${indentPx}px`,
                    backgroundColor: isActive ? "var(--bg-active)" : "transparent",
                    color: isActive ? "var(--accent)" : "var(--text-primary)",
                    fontWeight: isActive
                      ? 600
                      : heading.level === 1
                        ? 600
                        : 400,
                  }}
                >
                  {heading.text}
                </button>
              </li>
            );
          })}
        </ul>
      </Collapse>
    </nav>
  );
}
