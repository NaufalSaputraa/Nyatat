import { common, createLowlight } from "lowlight";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details";
import Image, { inputRegex as imageInputRegex } from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import { BlockMath, InlineMath } from "@tiptap/extension-mathematics";
import Placeholder from "@tiptap/extension-placeholder";
import { Table, TableCell, TableHeader, TableRow, renderTableToMarkdown } from "@tiptap/extension-table";
import { TaskItem } from "@tiptap/extension-task-item";
import { TaskList } from "@tiptap/extension-task-list";
import { Markdown, MarkdownManager } from "@tiptap/markdown";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  Extension,
  InputRule,
  Node,
  mergeAttributes,
  nodeInputRule,
  type AnyExtension,
  type Editor,
  type JSONContent,
  type MarkdownToken,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { isSafeExternalUrl } from "./sanitize";

declare module "@tiptap/extension-image" {
  interface SetImageOptions {
    markdownSrc?: string;
  }
}

const lowlight = createLowlight(common);

const DANGEROUS_HTML_TAGS = new Set([
  "script",
  "iframe",
  "object",
  "embed",
  "applet",
  "base",
  "meta",
  "link",
  "style",
  "noscript",
  "template",
]);

const URL_ATTRIBUTES = new Set([
  "href",
  "src",
  "xlink:href",
  "action",
  "formaction",
  "poster",
  "data",
]);

const ASSET_PATH_PATTERN = /^(?:\.{1,2}\/)*assets\/([^?#\s]+)$/;
const WINDOWS_ASSET_PREFIX = "http://nyatat-asset.localhost/";
const UNIX_ASSET_PREFIX = "nyatat-asset://localhost/";

export type AssetPlatform = "windows" | "unix";

export function isWindowsPlatform(): boolean {
  if (typeof navigator !== "undefined") {
    const nav = navigator as Navigator & {
      userAgentData?: { platform?: string };
    };
    const explicitPlatform = (
      nav.userAgentData?.platform ||
      navigator.platform ||
      ""
    ).toLowerCase();
    if (explicitPlatform) {
      if (explicitPlatform.includes("win")) return true;
      if (
        explicitPlatform.includes("mac") ||
        explicitPlatform.includes("linux") ||
        explicitPlatform.includes("x11")
      ) {
        return false;
      }
    }
    const ua = (navigator.userAgent || "").toLowerCase();
    if (ua.includes("win")) return true;
    if (ua.includes("mac") || ua.includes("linux") || ua.includes("x11")) {
      return false;
    }
  }
  const runtimeProcess = (
    globalThis as { process?: { platform?: string } }
  ).process;
  if (runtimeProcess && typeof runtimeProcess.platform === "string") {
    return runtimeProcess.platform === "win32";
  }
  return false;
}

function normalizeAssetRelativeFilename(raw: string): string | null {
  const trimmed = raw.trim().replace(/\\/g, "/");
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return null;
  }
  const match = trimmed.match(ASSET_PATH_PATTERN);
  if (!match) {
    return null;
  }
  const filename = match[1];
  const segments = filename.split("/").filter(Boolean);
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === "." || segment === "..")
  ) {
    return null;
  }
  return segments.join("/");
}

function extractAssetFilenameFromCustomUrl(url: string): string | null {
  const trimmed = url.trim();
  let rest = "";
  if (trimmed.startsWith(WINDOWS_ASSET_PREFIX)) {
    rest = trimmed.slice(WINDOWS_ASSET_PREFIX.length);
  } else if (trimmed.startsWith(UNIX_ASSET_PREFIX)) {
    rest = trimmed.slice(UNIX_ASSET_PREFIX.length);
  } else {
    return null;
  }
  const clean = rest.split(/[?#]/)[0].replace(/^\/+/, "");
  const segments = clean.split("/").filter(Boolean);
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === "." || segment === "..")
  ) {
    return null;
  }
  return segments.join("/");
}

export function resolveNyatatAssetUrl(
  filename: string,
  platform?: AssetPlatform
): string {
  const clean = filename.replace(/^\/+/, "");
  const useWindows =
    platform === "windows"
      ? true
      : platform === "unix"
        ? false
        : isWindowsPlatform();
  return useWindows
    ? `${WINDOWS_ASSET_PREFIX}${clean}`
    : `${UNIX_ASSET_PREFIX}${clean}`;
}

export function toPortableImageSrc(src: string): string {
  if (typeof src !== "string") {
    return "";
  }
  const trimmed = src.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return "";
  }
  if (ASSET_PATH_PATTERN.test(trimmed.replace(/\\/g, "/"))) {
    const filename = normalizeAssetRelativeFilename(trimmed);
    return filename ? trimmed.replace(/\\/g, "/") : "";
  }
  const customFile = extractAssetFilenameFromCustomUrl(trimmed);
  if (customFile) {
    return `assets/${customFile}`;
  }
  if (isSafeExternalUrl(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return trimmed;
      }
    } catch {
      return "";
    }
  }
  return "";
}

export function resolveNyatatImageSrc(
  markdownSrc: string,
  platform?: AssetPlatform
): string {
  if (typeof markdownSrc !== "string") {
    return "";
  }
  const trimmed = markdownSrc.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return "";
  }
  const relFile = normalizeAssetRelativeFilename(trimmed);
  if (relFile) {
    return resolveNyatatAssetUrl(relFile, platform);
  }
  const customFile = extractAssetFilenameFromCustomUrl(trimmed);
  if (customFile) {
    return resolveNyatatAssetUrl(customFile, platform);
  }
  if (isSafeExternalUrl(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return trimmed;
      }
    } catch {
      return "";
    }
  }
  return "";
}

function isSafeHtmlAttrUrl(attrName: string, rawVal: string): boolean {
  const val = rawVal.replace(/[\u0000-\u0020\u007f]+/g, "").trim();
  if (!val) {
    return false;
  }
  if (val.startsWith("#")) {
    return attrName === "href";
  }
  if (attrName === "src") {
    return resolveNyatatImageSrc(rawVal) !== "";
  }
  if (attrName === "href") {
    return isSafeExternalUrl(rawVal);
  }
  return isSafeExternalUrl(rawVal);
}

/**
 * Sanitizes raw HTML by removing dangerous active elements (`<script>`, `<iframe>`, etc.),
 * inline event handler attributes (`on*`), and unsafe URL schemes (`javascript:`, `file:`, `data:`),
 * while preserving safe semantic tags such as `<details>` and `<summary>`.
 */
export function sanitizeHtml(html: string): string {
  if (typeof html !== "string" || !html.trim()) {
    return "";
  }

  if (typeof DOMParser === "undefined") {
    return html
      .replace(/<script\b[\s\S]*?<\/script>/gi, "")
      .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, "")
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/(href|src)\s*=\s*(?:"javascript:[^"]*"|'javascript:[^']*')/gi, "");
  }

  const parsed = new DOMParser().parseFromString(html, "text/html");
  const elements = Array.from(parsed.body.querySelectorAll("*"));
  for (const el of elements) {
    const tag = el.tagName.toLowerCase();
    if (DANGEROUS_HTML_TAGS.has(tag)) {
      el.remove();
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      const nameLower = attr.name.toLowerCase();
      if (nameLower.startsWith("on") || nameLower === "srcdoc") {
        el.removeAttribute(attr.name);
        continue;
      }
      if (URL_ATTRIBUTES.has(nameLower) && !isSafeHtmlAttrUrl(nameLower, attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  }

  return parsed.body.innerHTML;
}

/**
 * Pure URL-on-Selection Smart Paste helper.
 * Wraps `selectedText` in `[selectedText](url)` when `selectedText` is non-empty and
 * `pastedText` is a single valid external URL (`https:`, `http:`, or `mailto:`).
 */
export function applyUrlSmartPaste(
  selectedText: string,
  pastedText: string
): string | null {
  if (typeof selectedText !== "string" || typeof pastedText !== "string") {
    return null;
  }
  if (selectedText.trim().length === 0) {
    return null;
  }
  const trimmedUrl = pastedText.trim();
  if (!trimmedUrl || /\s/.test(trimmedUrl) || !isSafeExternalUrl(trimmedUrl)) {
    return null;
  }
  return `[${selectedText}](${trimmedUrl})`;
}

/**
 * Custom Image node that stores portable relative `markdownSrc` (`../assets/<hash>.png`)
 * for lossless Markdown output while rendering a platform-aware `nyatat-asset` `<img>` URL.
 */
export const NyatatImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      markdownSrc: {
        default: null,
        parseHTML: (element: HTMLElement) => {
          const explicit = element.getAttribute("data-markdown-src");
          if (explicit) {
            return toPortableImageSrc(explicit) || null;
          }
          const src = element.getAttribute("src") ?? "";
          return toPortableImageSrc(src) || null;
        },
        renderHTML: (attributes: Record<string, unknown>) => {
          const markdownSrc =
            typeof attributes.markdownSrc === "string"
              ? attributes.markdownSrc
              : "";
          return markdownSrc ? { "data-markdown-src": markdownSrc } : {};
        },
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "img[src]",
        getAttrs: (dom: HTMLElement) => {
          const rawSrc = dom.getAttribute("src") ?? "";
          const rawMd = dom.getAttribute("data-markdown-src") ?? rawSrc;
          const portable = toPortableImageSrc(rawMd) || toPortableImageSrc(rawSrc);
          const resolved = resolveNyatatImageSrc(portable || rawSrc);
          if (!resolved) {
            return false;
          }
          return {
            src: resolved,
            markdownSrc: portable || null,
          };
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const rawMarkdownSrc =
      (typeof node.attrs.markdownSrc === "string" && node.attrs.markdownSrc) ||
      (typeof node.attrs.src === "string" && node.attrs.src) ||
      "";
    const resolvedSrc = resolveNyatatImageSrc(rawMarkdownSrc);
    const attrs = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
      src: resolvedSrc || null,
    });
    if (!resolvedSrc) {
      delete attrs.src;
    }
    return ["img", attrs];
  },

  parseMarkdown: (token, helpers) => {
    const portable = toPortableImageSrc(String(token.href ?? ""));
    const resolved = resolveNyatatImageSrc(portable);
    return helpers.createNode("image", {
      src: resolved || null,
      markdownSrc: portable || null,
      title: token.title ?? null,
      alt: token.text ?? null,
    });
  },

  renderMarkdown: (node) => {
    const attrs = node.attrs ?? {};
    const markdownSrc =
      (typeof attrs.markdownSrc === "string" && attrs.markdownSrc) ||
      toPortableImageSrc(typeof attrs.src === "string" ? attrs.src : "");
    const alt = typeof attrs.alt === "string" ? attrs.alt : "";
    const title = typeof attrs.title === "string" ? attrs.title : "";
    return title ? `![${alt}](${markdownSrc} "${title}")` : `![${alt}](${markdownSrc})`;
  },

  addCommands() {
    return {
      setImage:
        (options: {
          src: string;
          markdownSrc?: string;
          alt?: string;
          title?: string;
          width?: number;
          height?: number;
        }) =>
        ({ commands }) => {
          const portable = options.markdownSrc
            ? toPortableImageSrc(options.markdownSrc) || options.markdownSrc
            : toPortableImageSrc(options.src);
          const resolved =
            resolveNyatatImageSrc(portable || options.src) || options.src;
          return commands.insertContent({
            type: this.name,
            attrs: {
              ...options,
              src: resolved,
              markdownSrc: portable || null,
            },
          });
        },
    };
  },

  addInputRules() {
    return [
      nodeInputRule({
        find: imageInputRegex,
        type: this.type,
        getAttributes: (match) => {
          const [, , alt, rawSrc, title] = match;
          const portable = toPortableImageSrc(rawSrc);
          const resolved = resolveNyatatImageSrc(portable || rawSrc);
          return {
            src: resolved || rawSrc,
            markdownSrc: portable || rawSrc,
            alt,
            title,
          };
        },
      }),
    ];
  },
});

function extractSafeSummaryText(rawSummary: string): string {
  const sanitized = sanitizeHtml(rawSummary);
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(sanitized, "text/html");
    return (doc.body.textContent ?? "").trim();
  }
  return sanitized.replace(/<[^>]*>/g, "").trim();
}

function collectPlainTextNodes(nodes: JSONContent[]): JSONContent[] {
  const out: JSONContent[] = [];
  for (const node of nodes) {
    if (node.type === "text" && typeof node.text === "string") {
      out.push({ type: "text", text: node.text });
    } else if (Array.isArray(node.content)) {
      out.push(...collectPlainTextNodes(node.content));
    }
  }
  return out;
}

function findMatchingDetailsClose(
  src: string,
  searchStart: number
): { closeStart: number; closeEnd: number } | null {
  const tagRegex = /<\/?details\b[^>]*>/gi;
  tagRegex.lastIndex = searchStart;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(src)) !== null) {
    const tagText = match[0];
    if (/^<\/details/i.test(tagText)) {
      depth -= 1;
      if (depth === 0) {
        let closeEnd = match.index + tagText.length;
        const after = src.slice(closeEnd);
        const trailingSpaces = after.match(/^[ \t]*(?=\r?\n|$)/);
        if (trailingSpaces) {
          closeEnd += trailingSpaces[0].length;
        }
        return { closeStart: match.index, closeEnd };
      }
    } else {
      depth += 1;
    }
  }
  return null;
}

export const NyatatDetails = Details.extend({
  markdownTokenizer: {
    name: "details",
    level: "block",
    start(src: string) {
      const match = src.match(/^[ \t]*<details(?:\s[^>]*)?>/im);
      return match?.index ?? -1;
    },
    tokenize(src, _tokens, lexer) {
      const openMatch = src.match(/^[ \t]*<details(?:\s+([^>]*))?>/i);
      if (!openMatch) {
        return undefined;
      }
      const openEnd = openMatch[0].length;
      const attrString = openMatch[1] ?? "";
      const isOpen = /\bopen\b/i.test(attrString);
      const closeInfo = findMatchingDetailsClose(src, openEnd);
      if (!closeInfo) {
        return undefined;
      }

      const inner = src.slice(openEnd, closeInfo.closeStart);
      const summaryMatch = inner.match(
        /<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i
      );
      const rawSummary = summaryMatch ? summaryMatch[1] : "";
      const safeSummary = extractSafeSummaryText(rawSummary);
      const summaryTokens = safeSummary ? lexer.inlineTokens(safeSummary) : [];

      const rawBody = summaryMatch
        ? inner.slice(0, summaryMatch.index) +
          inner.slice((summaryMatch.index ?? 0) + summaryMatch[0].length)
        : inner;
      const trimmedBody = rawBody
        .replace(/^\s*\r?\n/, "")
        .replace(/\r?\n\s*$/, "")
        .trim();

      const bodyTokens = trimmedBody ? lexer.blockTokens(trimmedBody) : [];
      return {
        type: "details",
        raw: src.slice(0, closeInfo.closeEnd),
        attrs: isOpen ? { open: true } : {},
        summaryTokens,
        bodyTokens,
      } as unknown as MarkdownToken;
    },
  },

  parseMarkdown: (token, h) => {
    const detailsToken = token as MarkdownToken & {
      attrs?: { open?: boolean };
      summaryTokens?: MarkdownToken[];
      bodyTokens?: MarkdownToken[];
    };
    const inlineSummary = detailsToken.summaryTokens?.length
      ? collectPlainTextNodes(h.parseInline(detailsToken.summaryTokens))
      : [];
    const parseBlocks = h.parseBlockChildren ?? h.parseChildren;
    const parsedBody = detailsToken.bodyTokens?.length
      ? parseBlocks(detailsToken.bodyTokens)
      : [];
    const safeBody =
      parsedBody.length > 0 ? parsedBody : [{ type: "paragraph", content: [] }];

    return h.createNode("details", detailsToken.attrs, [
      h.createNode("detailsSummary", undefined, inlineSummary),
      h.createNode("detailsContent", undefined, safeBody),
    ]);
  },

  renderMarkdown: (node, h) => {
    const children = node.content ?? [];
    const summaryNode = children.find((c) => c.type === "detailsSummary");
    const contentNode = children.find((c) => c.type === "detailsContent");

    const summaryText = summaryNode?.content
      ? h.renderChildren(summaryNode.content).trim()
      : "";
    const bodyNodes = contentNode?.content ?? [];
    const renderedBody =
      bodyNodes.length > 0 ? h.renderChildren(bodyNodes, "\n\n").trim() : "";

    const openAttr = node.attrs?.open ? " open" : "";
    if (!renderedBody) {
      return `<details${openAttr}>\n<summary>${summaryText}</summary>\n</details>`;
    }
    return `<details${openAttr}>\n<summary>${summaryText}</summary>\n\n${renderedBody}\n\n</details>`;
  },
});

const NyatatTable = Table.extend({
  renderMarkdown: (node, h) => {
    return renderTableToMarkdown(node, h).trim();
  },
});

const NyatatLink = Link.extend({
  parseMarkdown: (token, helpers) => {
    const href = typeof token.href === "string" ? token.href : "";
    const content = helpers.parseInline(token.tokens || []);
    if (!isSafeExternalUrl(href)) {
      return content;
    }
    return helpers.applyMark("link", content, {
      href,
      title: token.title || null,
    });
  },
});

export interface ParsedWikilinkAttrs {
  target: string;
  heading: string | null;
  alias: string | null;
}

/**
 * Parses the inner body of a `[[Wiki-link]]` matching `crates/nyatat-core/src/parser.rs`:
 * supports `[[target]]`, `[[target#heading]]`, `[[target|alias]]`, `[[target#heading|alias]]`,
 * and `[[target|alias#heading]]`.
 */
export function parseWikilinkInner(inner: string): ParsedWikilinkAttrs | null {
  const trimmed = inner.trim();
  if (!trimmed || trimmed.includes("[[") || /[\r\n]/.test(trimmed)) {
    return null;
  }

  const pipeIdx = trimmed.indexOf("|");
  if (pipeIdx !== -1) {
    const beforePipe = trimmed.slice(0, pipeIdx);
    const afterPipe = trimmed.slice(pipeIdx + 1);
    const hashInBefore = beforePipe.indexOf("#");
    if (hashInBefore !== -1) {
      const target = beforePipe.slice(0, hashInBefore).trim();
      if (!target) {
        return null;
      }
      const heading = beforePipe.slice(hashInBefore + 1).trim() || null;
      const alias = afterPipe.trim() || null;
      return { target, heading, alias };
    }

    const target = beforePipe.trim();
    if (!target) {
      return null;
    }
    const hashInAfter = afterPipe.indexOf("#");
    if (hashInAfter !== -1) {
      const alias = afterPipe.slice(0, hashInAfter).trim() || null;
      const heading = afterPipe.slice(hashInAfter + 1).trim() || null;
      return { target, heading, alias };
    }

    const alias = afterPipe.trim() || null;
    return { target, heading: null, alias };
  }

  const hashIdx = trimmed.indexOf("#");
  if (hashIdx !== -1) {
    const target = trimmed.slice(0, hashIdx).trim();
    if (!target) {
      return null;
    }
    const heading = trimmed.slice(hashIdx + 1).trim() || null;
    return { target, heading, alias: null };
  }

  return { target: trimmed, heading: null, alias: null };
}

export function formatWikilinkMarkdown(attrs: {
  target?: unknown;
  heading?: unknown;
  alias?: unknown;
}): string {
  const target = typeof attrs.target === "string" ? attrs.target.trim() : "";
  if (!target) {
    return "";
  }
  const heading = typeof attrs.heading === "string" ? attrs.heading.trim() : "";
  const alias = typeof attrs.alias === "string" ? attrs.alias.trim() : "";
  let inner = target;
  if (heading) {
    inner += `#${heading}`;
  }
  if (alias) {
    inner += `|${alias}`;
  }
  return `[[${inner}]]`;
}

/**
 * Counts the number of frontmatter lines (including `---` delimiters) in an LF-normalized note,
 * matching `split_frontmatter` in `crates/nyatat-core/src/parser.rs`.
 */
export function countFrontmatterLines(rawContent: string): number {
  const normalized = rawContent.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return 0;
  }
  const lines = normalized.split("\n");
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i] === "---") {
      return i + 1;
    }
  }
  return 0;
}

/**
 * Finds the 0-based line index (including frontmatter lines) of the `taskOrdinal`-th
 * inline task (`- [ ] ...` or `- [x] ...`) outside frontmatter and fenced code blocks.
 */
export function findInlineTaskLineIndexInNote(
  rawContent: string,
  taskOrdinal: number
): number | null {
  if (taskOrdinal < 0) {
    return null;
  }
  const normalized = rawContent.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const bodyStart = countFrontmatterLines(normalized);

  let activeFence: { char: string; len: number } | null = null;
  let seen = 0;

  for (let idx = bodyStart; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const trimmedStart = line.trimStart();

    if (activeFence) {
      let run = 0;
      while (run < trimmedStart.length && trimmedStart[run] === activeFence.char) {
        run += 1;
      }
      if (run >= activeFence.len && trimmedStart.slice(run).trim() === "") {
        activeFence = null;
      }
      continue;
    }

    const first = trimmedStart[0];
    if (first === "`" || first === "~") {
      let run = 0;
      while (run < trimmedStart.length && trimmedStart[run] === first) {
        run += 1;
      }
      if (run >= 3) {
        const info = trimmedStart.slice(run);
        if (!(first === "`" && info.includes("`"))) {
          activeFence = { char: first, len: run };
          continue;
        }
      }
    }

    if (/^- \[[ xX]\] /.test(trimmedStart)) {
      if (seen === taskOrdinal) {
        return idx;
      }
      seen += 1;
    }
  }

  return null;
}

export const NyatatWikiLink = Node.create({
  name: "nyatatWikiLink",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      target: {
        default: "",
        parseHTML: (element: HTMLElement) =>
          element.getAttribute("data-target") ?? "",
        renderHTML: (attributes: Record<string, unknown>) =>
          typeof attributes.target === "string" && attributes.target
            ? { "data-target": attributes.target }
            : {},
      },
      heading: {
        default: null,
        parseHTML: (element: HTMLElement) =>
          element.getAttribute("data-heading") || null,
        renderHTML: (attributes: Record<string, unknown>) =>
          typeof attributes.heading === "string" && attributes.heading
            ? { "data-heading": attributes.heading }
            : {},
      },
      alias: {
        default: null,
        parseHTML: (element: HTMLElement) =>
          element.getAttribute("data-alias") || null,
        renderHTML: (attributes: Record<string, unknown>) =>
          typeof attributes.alias === "string" && attributes.alias
            ? { "data-alias": attributes.alias }
            : {},
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-wikilink]" }, { tag: "a[data-wikilink]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const target = typeof node.attrs.target === "string" ? node.attrs.target : "";
    const heading =
      typeof node.attrs.heading === "string" ? node.attrs.heading : "";
    const alias = typeof node.attrs.alias === "string" ? node.attrs.alias : "";
    const display = alias || (heading ? `${target}#${heading}` : target);
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-wikilink": "true",
        role: "link",
        tabindex: "0",
        class: "nyatat-wikilink",
      }),
      display,
    ];
  },

  markdownTokenizer: {
    name: "nyatatWikiLink",
    level: "inline",
    start(src: string) {
      return src.indexOf("[[");
    },
    tokenize(src: string) {
      if (!src.startsWith("[[")) {
        return undefined;
      }
      const closeIdx = src.indexOf("]]", 2);
      if (closeIdx === -1) {
        return undefined;
      }
      const inner = src.slice(2, closeIdx);
      const parsed = parseWikilinkInner(inner);
      if (!parsed) {
        return undefined;
      }
      return {
        type: "nyatatWikiLink",
        raw: src.slice(0, closeIdx + 2),
        target: parsed.target,
        heading: parsed.heading,
        alias: parsed.alias,
      } as unknown as MarkdownToken;
    },
  },

  parseMarkdown: (token, helpers) => {
    const wikiToken = token as MarkdownToken & {
      target?: string;
      heading?: string | null;
      alias?: string | null;
    };
    const target = typeof wikiToken.target === "string" ? wikiToken.target : "";
    if (!target) {
      return [];
    }
    return helpers.createNode("nyatatWikiLink", {
      target,
      heading: wikiToken.heading ?? null,
      alias: wikiToken.alias ?? null,
    });
  },

  renderMarkdown: (node) => formatWikilinkMarkdown(node.attrs ?? {}),

  addInputRules() {
    return [
      new InputRule({
        find: /\[\[([^[\]\n]+)\]\]$/,
        handler: ({ state, range, match }) => {
          const { $from } = state.selection;
          if (
            $from.parent.type.spec.code ||
            $from.marks().some((m) => m.type.spec.code)
          ) {
            return null;
          }
          const parsed = parseWikilinkInner(match[1] ?? "");
          if (!parsed) {
            return null;
          }
          const node = this.type.create({
            target: parsed.target,
            heading: parsed.heading,
            alias: parsed.alias,
          });
          state.tr.replaceWith(range.from, range.to, node);
        },
      }),
    ];
  },
});

export interface SearchMatchRange {
  from: number;
  to: number;
}

export interface FindReplaceState {
  query: string;
  caseSensitive: boolean;
  activeIndex: number;
}

export const FIND_REPLACE_PLUGIN_KEY = new PluginKey<FindReplaceState>(
  "nyatatFindReplace"
);

/**
 * Finds all text match ranges inside a ProseMirror document using block-local
 * position mapping so matches spanning inline marks are detected accurately.
 */
export function findMatchesInDoc(
  doc: ProseMirrorNode,
  query: string,
  caseSensitive = false
): SearchMatchRange[] {
  if (!query) {
    return [];
  }
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: SearchMatchRange[] = [];

  doc.descendants((node, pos) => {
    if (!node.isTextblock) {
      return true;
    }
    let blockText = "";
    const charPositions: number[] = [];
    node.forEach((child, offset) => {
      const childStart = pos + 1 + offset;
      if (child.isText && child.text) {
        for (let i = 0; i < child.text.length; i += 1) {
          blockText += child.text[i];
          charPositions.push(childStart + i);
        }
      } else if (child.isLeaf) {
        // Insert a neutral separator so matches don't cross inline atoms
        blockText += "\uFFFC";
        charPositions.push(childStart);
      }
    });

    const haystack = caseSensitive ? blockText : blockText.toLowerCase();
    let searchFrom = 0;
    while (searchFrom <= haystack.length - needle.length) {
      const found = haystack.indexOf(needle, searchFrom);
      if (found === -1) {
        break;
      }
      const from = charPositions[found];
      const to = charPositions[found + needle.length - 1] + 1;
      matches.push({ from, to });
      searchFrom = found + Math.max(1, needle.length);
    }
    return false;
  });

  return matches;
}

const NyatatFindReplaceExtension = Extension.create({
  name: "nyatatFindReplace",

  addProseMirrorPlugins() {
    return [
      new Plugin<FindReplaceState>({
        key: FIND_REPLACE_PLUGIN_KEY,
        state: {
          init: () => ({ query: "", caseSensitive: false, activeIndex: 0 }),
          apply: (tr, prev) => {
            const meta = tr.getMeta(FIND_REPLACE_PLUGIN_KEY) as
              | Partial<FindReplaceState>
              | undefined;
            if (!meta) {
              return prev;
            }
            return {
              query: meta.query !== undefined ? meta.query : prev.query,
              caseSensitive:
                meta.caseSensitive !== undefined
                  ? meta.caseSensitive
                  : prev.caseSensitive,
              activeIndex:
                meta.activeIndex !== undefined ? meta.activeIndex : prev.activeIndex,
            };
          },
        },
        props: {
          decorations: (state) => {
            const pluginState = FIND_REPLACE_PLUGIN_KEY.getState(state);
            if (!pluginState || !pluginState.query) {
              return DecorationSet.empty;
            }
            const matches = findMatchesInDoc(
              state.doc,
              pluginState.query,
              pluginState.caseSensitive
            );
            if (matches.length === 0) {
              return DecorationSet.empty;
            }
            const safeActiveIndex = Math.max(
              0,
              Math.min(pluginState.activeIndex, matches.length - 1)
            );
            const decorations = matches.map((m, idx) =>
              Decoration.inline(m.from, m.to, {
                class:
                  idx === safeActiveIndex
                    ? "nyatat-search-match nyatat-search-match-active"
                    : "nyatat-search-match",
              })
            );
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

export function normalizeSerializedMarkdown(markdown: string): string {
  if (!markdown) {
    return "";
  }
  const normalized = markdown.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
  return normalized.trim() === "" ? "" : normalized;
}

function patchMarkdownManagerSecurity(manager: MarkdownManager): void {
  const internal = manager as unknown as {
    parseHTMLToken?: (token: MarkdownToken) => unknown;
  };
  if (typeof internal.parseHTMLToken !== "function") {
    return;
  }
  const originalParseHTMLToken = internal.parseHTMLToken.bind(manager);
  internal.parseHTMLToken = (token: MarkdownToken) => {
    const rawHtml = String(token.text ?? token.raw ?? "");
    const cleaned = sanitizeHtml(rawHtml);
    if (!cleaned.trim()) {
      return null;
    }
    return originalParseHTMLToken({
      ...token,
      raw: cleaned,
      text: cleaned,
    });
  };
}

const NyatatMarkdown = Markdown.extend({
  onBeforeCreate(props) {
    const initialContent = this.editor.options.content;
    const shouldReparseMarkdown =
      this.editor.options.contentType === "markdown" &&
      typeof initialContent === "string";

    if (shouldReparseMarkdown) {
      this.editor.options.content = "";
    }

    this.parent?.(props);

    if (this.storage.manager) {
      patchMarkdownManagerSecurity(this.storage.manager);
    }
    const origGetMarkdown = this.editor.getMarkdown;
    this.editor.getMarkdown = () =>
      normalizeSerializedMarkdown(origGetMarkdown());

    if (shouldReparseMarkdown && this.editor.markdown) {
      const json = this.editor.markdown.parse(initialContent);
      this.editor.options.content = json.content?.length ? json : "";
    }
  },
});

export type CalloutType = "NOTE" | "TIP" | "WARNING" | "IMPORTANT" | "CAUTION";

const CALLOUT_TYPES = new Set<CalloutType>([
  "NOTE",
  "TIP",
  "WARNING",
  "IMPORTANT",
  "CAUTION",
]);

const CALLOUT_LABELS: Record<CalloutType, string> = {
  NOTE: "Note",
  TIP: "Tip",
  WARNING: "Warning",
  IMPORTANT: "Important",
  CAUTION: "Caution",
};

const CALLOUT_HEADER_LINE_REGEX =
  /^ {0,3}>[ \t]*\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\][ \t]*$/i;
const CALLOUT_START_REGEX =
  /^ {0,3}>[ \t]*\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\][ \t]*(?:\r?\n|$)/im;

export function normalizeCalloutType(raw: unknown): CalloutType {
  if (typeof raw === "string") {
    const upper = raw.trim().toUpperCase() as CalloutType;
    if (CALLOUT_TYPES.has(upper)) {
      return upper;
    }
  }
  return "NOTE";
}

declare module "@tiptap/react" {
  interface Commands<ReturnType> {
    nyatatCallout: {
      setCallout: (attrs?: { calloutType?: CalloutType }) => ReturnType;
      toggleCallout: (attrs?: { calloutType?: CalloutType }) => ReturnType;
      unsetCallout: () => ReturnType;
    };
  }
}

export const NyatatCallout = Node.create({
  name: "nyatatCallout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      calloutType: {
        default: "NOTE" as CalloutType,
        parseHTML: (element: HTMLElement) =>
          normalizeCalloutType(element.getAttribute("data-callout-type")),
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-callout-type": normalizeCalloutType(attributes.calloutType),
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const calloutType = normalizeCalloutType(node.attrs.calloutType);
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "callout",
        "data-callout-type": calloutType,
        "data-callout-label": CALLOUT_LABELS[calloutType],
        class: `nyatat-callout nyatat-callout-${calloutType.toLowerCase()}`,
      }),
      0,
    ];
  },

  addCommands() {
    return {
      setCallout:
        (attrs) =>
        ({ commands }) =>
          commands.wrapIn(this.name, {
            calloutType: normalizeCalloutType(attrs?.calloutType),
          }),
      toggleCallout:
        (attrs) =>
        ({ commands }) =>
          commands.toggleWrap(this.name, {
            calloutType: normalizeCalloutType(attrs?.calloutType),
          }),
      unsetCallout:
        () =>
        ({ commands }) =>
          commands.lift(this.name),
    };
  },

  addKeyboardShortcuts() {
    return {
      Backspace: () => {
        const { selection } = this.editor.state;
        if (!selection.empty) {
          return false;
        }
        const { $from } = selection;
        if ($from.parentOffset !== 0) {
          return false;
        }
        const parentDepth = $from.depth - 1;
        if (parentDepth < 0) {
          return false;
        }
        const parent = $from.node(parentDepth);
        if (parent.type !== this.type) {
          return false;
        }
        const index = $from.index(parentDepth);
        if (index > 0 || (parent.childCount === 1 && $from.parent.content.size === 0)) {
          return this.editor.commands.lift(this.name);
        }
        return false;
      },
    };
  },

  addInputRules() {
    return [
      new InputRule({
        find: /^\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\]\s$/i,
        handler: ({ state, range, match }) => {
          const { $from } = state.selection;
          if (
            $from.parent.type.spec.code ||
            $from.marks().some((m) => m.type.spec.code)
          ) {
            return null;
          }
          const parentDepth = $from.depth - 1;
          if (parentDepth < 0) {
            return null;
          }
          const parentNode = $from.node(parentDepth);
          if (parentNode.type.name !== "blockquote" || $from.index(parentDepth) !== 0) {
            return null;
          }
          const calloutType = normalizeCalloutType(match[1]);
          const bqPos = $from.before(parentDepth);
          state.tr.delete(range.from, range.to);
          state.tr.setNodeMarkup(bqPos, this.type, { calloutType });
        },
      }),
    ];
  },

  markdownTokenizer: {
    name: "nyatatCallout",
    level: "block",
    start(src: string) {
      const match = src.match(CALLOUT_START_REGEX);
      return match?.index ?? -1;
    },
    tokenize(src, _tokens, lexer) {
      const lines = src.match(/[^\r\n]*(?:\r?\n|$)/g);
      if (!lines || lines.length === 0) {
        return undefined;
      }
      const firstLineWithEnding = lines[0];
      const firstLine = firstLineWithEnding.replace(/\r?\n$/, "");
      const headerMatch = firstLine.match(CALLOUT_HEADER_LINE_REGEX);
      if (!headerMatch) {
        return undefined;
      }

      const calloutType = normalizeCalloutType(headerMatch[1]);
      let consumedLen = firstLineWithEnding.length;
      const bodyLines: string[] = [];

      for (let i = 1; i < lines.length; i += 1) {
        const lineWithEnding = lines[i];
        if (!lineWithEnding) {
          break;
        }
        const line = lineWithEnding.replace(/\r?\n$/, "");
        const quoteMatch = line.match(/^ {0,3}> ?(.*)$/);
        if (!quoteMatch) {
          break;
        }
        bodyLines.push(quoteMatch[1]);
        consumedLen += lineWithEnding.length;
      }

      const innerMarkdown = bodyLines.join("\n").trim();
      const bodyTokens = innerMarkdown ? lexer.blockTokens(innerMarkdown) : [];

      return {
        type: "nyatatCallout",
        raw: src.slice(0, consumedLen),
        calloutType,
        bodyTokens,
      } as unknown as MarkdownToken;
    },
  },

  parseMarkdown: (token, h) => {
    const calloutToken = token as MarkdownToken & {
      calloutType?: unknown;
      bodyTokens?: MarkdownToken[];
    };
    const calloutType = normalizeCalloutType(calloutToken.calloutType);
    const parseBlocks = h.parseBlockChildren ?? h.parseChildren;
    const parsedBody = calloutToken.bodyTokens?.length
      ? parseBlocks(calloutToken.bodyTokens)
      : [];
    const safeBody =
      parsedBody.length > 0 ? parsedBody : [{ type: "paragraph", content: [] }];

    return h.createNode("nyatatCallout", { calloutType }, safeBody);
  },

  renderMarkdown: (node, h) => {
    const calloutType = normalizeCalloutType(node.attrs?.calloutType);
    const header = `> [!${calloutType}]`;
    const children = node.content ?? [];
    if (children.length === 0) {
      return header;
    }

    const blocks: string[] = [];
    children.forEach((child, index) => {
      const rendered = h.renderChild
        ? h.renderChild(child, index)
        : h.renderChildren([child]);
      const linesWithPrefix = rendered
        .split("\n")
        .map((line) => (line.trim() === "" ? ">" : `> ${line}`));
      blocks.push(linesWithPrefix.join("\n"));
    });

    const hasNonEmptyLine = blocks.some((block) =>
      block.split("\n").some((line) => line !== ">")
    );
    if (!hasNonEmptyLine) {
      return header;
    }

    return `${header}\n${blocks.join("\n>\n")}`;
  },
});

const PURE_CURRENCY_NUMBER_REGEX = /^\d+(?:[.,]\d+)*$/;

function isWhitespaceChar(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function isDigitChar(ch: string | undefined): boolean {
  return ch !== undefined && ch >= "0" && ch <= "9";
}

/**
 * Tokenizes inline `$...$` KaTeX math while leaving currency `$100` / `$200`
 * and inline backtick code spans untouched as literal text.
 */
export function tokenizeInlineMath(
  src: string
): { type: "inlineMath"; raw: string; latex: string } | undefined {
  if (!src.startsWith("$") || src.startsWith("$$")) {
    return undefined;
  }
  const firstInner = src[1];
  if (!firstInner || isWhitespaceChar(firstInner)) {
    return undefined;
  }

  for (let i = 1; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "\n" || ch === "\r" || ch === "`") {
      return undefined;
    }
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "$") {
      if (src[i + 1] === "$") {
        return undefined;
      }
      if (isWhitespaceChar(src[i - 1]) || isDigitChar(src[i + 1])) {
        return undefined;
      }
      const latex = src.slice(1, i).trim();
      if (!latex || PURE_CURRENCY_NUMBER_REGEX.test(latex)) {
        return undefined;
      }
      return {
        type: "inlineMath",
        raw: src.slice(0, i + 1),
        latex,
      };
    }
  }

  return undefined;
}

/**
 * Tokenizes block `$$...$$` display math at the start of a line without crossing blank lines.
 */
export function tokenizeBlockMath(
  src: string
): { type: "blockMath"; raw: string; latex: string } | undefined {
  const openMatch = src.match(/^ {0,3}\$\$/);
  if (!openMatch) {
    return undefined;
  }
  const openEnd = openMatch[0].length;
  const closeIdx = src.indexOf("$$", openEnd);
  if (closeIdx === -1) {
    return undefined;
  }
  const rawInner = src.slice(openEnd, closeIdx);
  if (/\r?\n[ \t]*\r?\n/.test(rawInner)) {
    return undefined;
  }
  const afterClose = src.slice(closeIdx + 2);
  const lineEndMatch = afterClose.match(/^[ \t]*(?=\r?\n|$)/);
  if (!lineEndMatch) {
    return undefined;
  }
  const latex = rawInner.trim();
  if (!latex) {
    return undefined;
  }
  return {
    type: "blockMath",
    raw: src.slice(0, closeIdx + 2 + lineEndMatch[0].length),
    latex,
  };
}

export const NyatatInlineMath = InlineMath.extend({
  markdownTokenizer: {
    name: "inlineMath",
    level: "inline",
    start: (src: string) => src.indexOf("$"),
    tokenize: (src: string) =>
      tokenizeInlineMath(src) as unknown as MarkdownToken | undefined,
  },

  renderMarkdown: (node) => {
    const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex.trim() : "";
    return `$${latex}$`;
  },

  addInputRules() {
    return [
      new InputRule({
        find: (text) => {
          const pattern = /\$\$([^$\n]+?)\$\$(?!\$)/g;
          let match = pattern.exec(text);
          while (match !== null) {
            if (match.index === 0 || text[match.index - 1] !== "$") {
              return {
                index: match.index,
                text: match[0],
                data: { latex: match[1] },
              };
            }
            pattern.lastIndex = match.index + 1;
            match = pattern.exec(text);
          }
          return null;
        },
        handler: ({ state, range, match }) => {
          const { $from } = state.selection;
          if (
            $from.parent.type.spec.code ||
            $from.marks().some((m) => m.type.spec.code)
          ) {
            return null;
          }
          const latex = (match.data as { latex?: unknown } | undefined)?.latex;
          if (typeof latex !== "string" || !latex.trim()) {
            return null;
          }
          state.tr.replaceWith(
            range.from,
            range.to,
            this.type.create({ latex: latex.trim() })
          );
        },
      }),
    ];
  },
});

export const NyatatBlockMath = BlockMath.extend({
  markdownTokenizer: {
    name: "blockMath",
    level: "block",
    start: (src: string) => {
      const match = src.match(/^ {0,3}\$\$/m);
      return match?.index ?? -1;
    },
    tokenize: (src: string) =>
      tokenizeBlockMath(src) as unknown as MarkdownToken | undefined,
  },

  renderMarkdown: (node) => {
    const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex.trim() : "";
    return `$$\n${latex}\n$$`;
  },

  addInputRules() {
    return [
      new InputRule({
        find: /^\$\$\$([^$]+)\$\$\$$/,
        handler: ({ state, range, match }) => {
          const { $from } = state.selection;
          if (
            $from.parent.type.spec.code ||
            $from.marks().some((m) => m.type.spec.code)
          ) {
            return null;
          }
          const latex = (match[1] ?? "").trim();
          if (!latex) {
            return null;
          }
          const { tr } = state;
          const resolvedFrom = state.doc.resolve(range.from);
          const node = this.type.create({ latex });
          const replacementRange =
            resolvedFrom.depth > 0 &&
            resolvedFrom.parent.isTextblock &&
            range.from === resolvedFrom.start() &&
            range.to === resolvedFrom.end() &&
            resolvedFrom
              .node(-1)
              .canReplaceWith(
                resolvedFrom.index(-1),
                resolvedFrom.indexAfter(-1),
                this.type
              )
              ? {
                  from: resolvedFrom.before(),
                  to: resolvedFrom.after(),
                }
              : range;
          tr.replaceWith(replacementRange.from, replacementRange.to, node);
        },
      }),
    ];
  },
});

const CALLOUT_PLUGIN_KEY = new PluginKey("nyatatCalloutDecorator");

export const NyatatCalloutDecorator = Extension.create({
  name: "nyatatCalloutDecorator",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: CALLOUT_PLUGIN_KEY,
        props: {
          decorations(state) {
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name !== "blockquote") {
                return true;
              }
              const firstChild = node.firstChild;
              if (!firstChild || firstChild.type.name !== "paragraph") {
                return false;
              }
              const text = firstChild.textContent;
              const match = text.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i);
              if (!match) {
                return false;
              }
              const kind = match[1].toLowerCase();
              decorations.push(
                Decoration.node(pos, pos + node.nodeSize, {
                  class: `nyatat-callout nyatat-callout-${kind}`,
                  "data-callout": kind,
                })
              );
              const badgeStart = pos + 2;
              const badgeEnd = badgeStart + match[0].length;
              if (badgeEnd <= pos + node.nodeSize) {
                decorations.push(
                  Decoration.inline(badgeStart, badgeEnd, {
                    class: "nyatat-callout-badge",
                  })
                );
              }
              return false;
            });
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

export interface CreateNyatatExtensionsOptions {
  placeholder?: string;
  includePlaceholder?: boolean;
  includeMarkdown?: boolean;
  onInlineMathClick?: (node: ProseMirrorNode, pos: number) => void;
  onBlockMathClick?: (node: ProseMirrorNode, pos: number) => void;
}

export function createNyatatExtensions(
  options: CreateNyatatExtensionsOptions = {}
): AnyExtension[] {
  const {
    placeholder = "Type '/' for blocks...",
    includePlaceholder = true,
    includeMarkdown = true,
    onInlineMathClick,
    onBlockMathClick,
  } = options;

  const extensions: AnyExtension[] = [
    StarterKit.configure({
      codeBlock: false,
      link: false,
    }),
    NyatatLink.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: false,
      isAllowedUri: (url) => isSafeExternalUrl(url),
      shouldAutoLink: (url) => isSafeExternalUrl(url),
    }),
    CodeBlockLowlight.configure({
      lowlight,
      defaultLanguage: null,
    }),
    NyatatDetails.configure({
      persist: true,
      openWithoutDelay: true,
      openClassName: "is-open",
    }),
    DetailsSummary,
    DetailsContent,
    NyatatCallout,
    NyatatBlockMath.configure({
      katexOptions: {
        displayMode: true,
        throwOnError: false,
      },
      onClick: onBlockMathClick,
    }),
    NyatatInlineMath.configure({
      katexOptions: {
        displayMode: false,
        throwOnError: false,
      },
      onClick: onInlineMathClick,
    }),
    TaskList,
    TaskItem.configure({
      nested: true,
    }),
    NyatatTable.configure({
      resizable: false,
    }),
    TableRow,
    TableHeader,
    TableCell,
    NyatatImage,
    NyatatWikiLink,
    NyatatCalloutDecorator,
    NyatatFindReplaceExtension,
  ];

  if (includePlaceholder) {
    extensions.push(
      Placeholder.configure({
        placeholder,
      })
    );
  }

  if (includeMarkdown) {
    extensions.push(
      NyatatMarkdown.configure({
        markedOptions: {
          gfm: true,
          breaks: false,
        },
      })
    );
  }

  return extensions;
}

let cachedHeadlessManager: MarkdownManager | null = null;

export function getMarkdownManager(): MarkdownManager {
  if (!cachedHeadlessManager) {
    cachedHeadlessManager = new MarkdownManager({
      markedOptions: {
        gfm: true,
        breaks: false,
      },
      extensions: createNyatatExtensions({
        includePlaceholder: false,
        includeMarkdown: false,
      }),
    });
    patchMarkdownManagerSecurity(cachedHeadlessManager);
  }
  return cachedHeadlessManager;
}

export function parseMarkdownToDoc(markdown: string): JSONContent {
  return getMarkdownManager().parse(markdown);
}

export function serializeDocToMarkdown(doc: JSONContent): string {
  return normalizeSerializedMarkdown(getMarkdownManager().serialize(doc));
}

export function serializeEditorMarkdown(editor: Editor | null | undefined): string {
  if (!editor || editor.isDestroyed) {
    return "";
  }
  return normalizeSerializedMarkdown(editor.getMarkdown());
}
