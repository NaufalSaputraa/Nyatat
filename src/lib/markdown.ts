import { common, createLowlight } from "lowlight";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details";
import Image, { inputRegex as imageInputRegex } from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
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

export interface CreateNyatatExtensionsOptions {
  placeholder?: string;
  includePlaceholder?: boolean;
  includeMarkdown?: boolean;
}

export function createNyatatExtensions(
  options: CreateNyatatExtensionsOptions = {}
): AnyExtension[] {
  const {
    placeholder = "Type '/' for blocks...",
    includePlaceholder = true,
    includeMarkdown = true,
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

export function serializeEditorMarkdown(editor: Editor): string {
  return normalizeSerializedMarkdown(editor.getMarkdown());
}
