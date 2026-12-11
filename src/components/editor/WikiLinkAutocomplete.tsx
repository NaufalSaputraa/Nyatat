import { FileText, Plus } from "lucide-react";

export interface WikiLinkCandidate {
  id: string;
  target: string;
  title: string;
  relPath: string;
  isCreate?: boolean;
}

export function buildWikiLinkDisplayItems(
  items: WikiLinkCandidate[],
  query: string
): WikiLinkCandidate[] {
  const trimmedQuery = query.trim();
  const hasExactMatch = items.some(
    (item) =>
      item.title.toLowerCase() === trimmedQuery.toLowerCase() ||
      item.target.toLowerCase() === trimmedQuery.toLowerCase()
  );

  if (trimmedQuery && !hasExactMatch) {
    return [
      ...items,
      {
        id: `create:${trimmedQuery}`,
        target: trimmedQuery,
        title: trimmedQuery,
        relPath: `${trimmedQuery}.md`,
        isCreate: true,
      },
    ];
  }

  return items;
}

interface WikiLinkAutocompleteProps {
  isOpen: boolean;
  query: string;
  items: WikiLinkCandidate[];
  selectedIndex: number;
  position: { top: number; left: number };
  ariaLabel: string;
  emptyLabel: string;
  createLabel: string;
  onHoverIndex: (index: number) => void;
  onSelect: (item: WikiLinkCandidate) => void;
}

export function WikiLinkAutocomplete({
  isOpen,
  query,
  items,
  selectedIndex,
  position,
  ariaLabel,
  emptyLabel,
  createLabel,
  onHoverIndex,
  onSelect,
}: WikiLinkAutocompleteProps) {
  if (!isOpen) {
    return null;
  }

  const displayItems = buildWikiLinkDisplayItems(items, query);

  return (
    <div
      role="listbox"
      aria-label={ariaLabel}
      data-testid="wikilink-autocomplete"
      className="nyatat-popover-in nyatat-scroll fixed z-30 max-h-64 w-72 overflow-y-auto rounded-lg border p-1 shadow-lg"
      style={{
        top: `${position.top}px`,
        left: `${position.left}px`,
        borderColor: "var(--border-strong)",
        backgroundColor: "var(--bg-elevated)",
        color: "var(--text-primary)",
      }}
    >
      {displayItems.length === 0 ? (
        <div
          className="px-2.5 py-2 text-xs"
          style={{ color: "var(--text-secondary)" }}
        >
          {emptyLabel}
        </div>
      ) : (
        displayItems.map((item, idx) => {
          const isSelected = idx === selectedIndex;
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={isSelected}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(item);
              }}
              onMouseEnter={() => onHoverIndex(idx)}
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors"
              style={{
                backgroundColor: isSelected ? "var(--bg-active)" : "transparent",
                color: "var(--text-primary)",
              }}
            >
              {item.isCreate ? (
                <Plus
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: "var(--accent)" }}
                  aria-hidden="true"
                />
              ) : (
                <FileText
                  className="h-3.5 w-3.5 shrink-0"
                  style={{
                    color: isSelected ? "var(--accent)" : "var(--text-secondary)",
                  }}
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0 flex-1">
                <span className="block truncate font-medium">
                  {item.isCreate ? `${createLabel}: [[${item.target}]]` : item.title}
                </span>
                {!item.isCreate && (
                  <span
                    className="block truncate text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {item.relPath}
                  </span>
                )}
              </div>
            </button>
          );
        })
      )}
    </div>
  );
}
