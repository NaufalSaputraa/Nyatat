import { Fragment, createElement, type ReactNode } from "react";
import type { SnippetToken } from "../types/ipc";

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

/**
 * Validates that an external URL uses an explicitly safe protocol (`https:`, `http:`, or `mailto:`).
 * Blocks `javascript:`, `file:`, `cmd:`, `data:`, `vbscript:`, control characters, and relative paths.
 */
export function isSafeExternalUrl(url: string): boolean {
  if (typeof url !== "string") {
    return false;
  }
  const trimmed = url.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
      return false;
    }
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.hostname.length > 0;
    }
    return parsed.pathname.length > 0;
  } catch {
    return false;
  }
}

/**
 * Normalizes snippet tokens as pure text tokens with zero HTML parsing.
 */
export function normalizeSnippetTokens(tokens: SnippetToken[]): SnippetToken[] {
  return tokens.map((token) => ({
    text: typeof token.text === "string" ? token.text : String(token.text ?? ""),
    highlight: Boolean(token.highlight),
  }));
}

/**
 * Renders FTS5 snippet tokens safely into React nodes without `dangerouslySetInnerHTML`.
 */
export function renderSnippetTokens(tokens: SnippetToken[]): ReactNode {
  const safeTokens = normalizeSnippetTokens(tokens);
  return createElement(
    Fragment,
    null,
    safeTokens.map((token, index) =>
      token.highlight
        ? createElement(
            "mark",
            {
              key: index,
              className:
                "rounded-[2px] bg-[var(--accent-soft)] px-0.5 text-[var(--text-primary)] font-medium",
            },
            token.text
          )
        : createElement("span", { key: index }, token.text)
    )
  );
}
