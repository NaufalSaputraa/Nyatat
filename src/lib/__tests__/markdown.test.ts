import { describe, expect, it } from "vitest";
import { Editor } from "@tiptap/react";
import {
  applyUrlSmartPaste,
  createNyatatExtensions,
  findInlineTaskLineIndexInNote,
  formatWikilinkMarkdown,
  parseMarkdownToDoc,
  parseWikilinkInner,
  resolveNyatatImageSrc,
  sanitizeHtml,
  serializeDocToMarkdown,
} from "../markdown";

describe("markdown round-trip, NyatatImage, smart paste, and HTML sanitization", () => {
  it("test_markdown_roundtrip_idempotency", () => {
    const inputMarkdown = [
      "# Project Overview",
      "",
      "## Details and Checklist",
      "",
      "<details>",
      "<summary>Architecture Notes</summary>",
      "",
      "Local-first Markdown storage with **SQLite** FTS5.",
      "",
      "</details>",
      "",
      "- [ ] Draft specification",
      "- [x] Implement parser",
      "",
      "| Feature | Status |",
      "| --- | --- |",
      "| Search | Ready |",
      "| Editor | In Progress |",
      "",
      "```ts",
      "const greet = (name: string) => `Hello ${name}`;",
      "```",
    ].join("\n");

    const parsedFirst = parseMarkdownToDoc(inputMarkdown);
    const serializedFirst = serializeDocToMarkdown(parsedFirst);

    const parsedSecond = parseMarkdownToDoc(serializedFirst);
    const serializedSecond = serializeDocToMarkdown(parsedSecond);

    expect(serializedSecond).toBe(serializedFirst);
    expect(serializedFirst).toContain("# Project Overview");
    expect(serializedFirst).toContain("## Details and Checklist");
    expect(serializedFirst).toContain("<details>");
    expect(serializedFirst).toContain("<summary>Architecture Notes</summary>");
    expect(serializedFirst).toContain("- [ ] Draft specification");
    expect(serializedFirst).toContain("- [x] Implement parser");
    expect(serializedFirst).toContain("| Feature");
    expect(serializedFirst).toContain("```ts");

    // Also verify Editor + TrailingNode round-trip idempotency
    const ed1 = new Editor({
      extensions: createNyatatExtensions(),
      content: inputMarkdown,
      contentType: "markdown",
    });
    const ed1Out = ed1.getMarkdown();
    ed1.destroy();

    const ed2 = new Editor({
      extensions: createNyatatExtensions(),
      content: ed1Out,
      contentType: "markdown",
    });
    const ed2Out = ed2.getMarkdown();
    ed2.destroy();
    expect(ed2Out).toBe(ed1Out);
  });

  it("test_nyatat_image_keeps_portable_markdown_src", () => {
    expect(resolveNyatatImageSrc("../assets/abc.png", "windows")).toBe(
      "http://nyatat-asset.localhost/abc.png"
    );
    expect(resolveNyatatImageSrc("../assets/abc.png", "unix")).toBe(
      "nyatat-asset://localhost/abc.png"
    );

    const docWithImage = {
      type: "doc",
      content: [
        {
          type: "image",
          attrs: {
            markdownSrc: "../assets/abc.png",
            alt: "Diagram",
          },
        },
      ],
    };

    const markdown = serializeDocToMarkdown(docWithImage);
    expect(markdown).toBe("![Diagram](../assets/abc.png)");
    expect(markdown).not.toContain("nyatat-asset.localhost");
    expect(markdown).not.toContain("nyatat-asset://");

    const editor = new Editor({
      extensions: createNyatatExtensions(),
      content: docWithImage,
    });

    try {
      const img = editor.view.dom.querySelector("img");
      expect(img).not.toBeNull();
      const renderedSrc = img?.getAttribute("src") ?? "";
      expect(
        renderedSrc === "http://nyatat-asset.localhost/abc.png" ||
          renderedSrc === "nyatat-asset://localhost/abc.png"
      ).toBe(true);
      expect(editor.getMarkdown()).toBe("![Diagram](../assets/abc.png)");
    } finally {
      editor.destroy();
    }
  });

  it("test_url_smart_paste_wraps_selected_text", () => {
    expect(applyUrlSmartPaste("docs", "https://example.com")).toBe(
      "[docs](https://example.com)"
    );
    expect(applyUrlSmartPaste("email", "mailto:hi@example.com")).toBe(
      "[email](mailto:hi@example.com)"
    );
    expect(applyUrlSmartPaste("docs", "  http://example.com/guide  ")).toBe(
      "[docs](http://example.com/guide)"
    );

    // Rejects unsafe schemes, empty selection, and plain text
    expect(applyUrlSmartPaste("docs", "javascript:alert(1)")).toBeNull();
    expect(applyUrlSmartPaste("docs", "JAVASCRIPT:alert(1)")).toBeNull();
    expect(applyUrlSmartPaste("docs", "file:///C:/Windows/System32")).toBeNull();
    expect(applyUrlSmartPaste("docs", "data:text/html,<script>1</script>")).toBeNull();
    expect(applyUrlSmartPaste("", "https://example.com")).toBeNull();
    expect(applyUrlSmartPaste("   ", "https://example.com")).toBeNull();
    expect(applyUrlSmartPaste("docs", "plain text not a url")).toBeNull();
  });

  it("sanitizes dangerous raw HTML while preserving details and summary", () => {
    const dirtyHtml = [
      '<details onclick="alert(1)">',
      "<summary>Safe Toggle</summary>",
      "<p>Visible paragraph</p>",
      '<script>window.pwned = true;</script>',
      '<iframe src="https://evil.example/embed"></iframe>',
      '<img src="../assets/pic.png" onerror="alert(2)" />',
      '<a href="javascript:alert(3)" onmouseover="alert(4)">Click</a>',
      "</details>",
    ].join("");

    const cleaned = sanitizeHtml(dirtyHtml);
    expect(cleaned).toContain("<details>");
    expect(cleaned).toContain("<summary>Safe Toggle</summary>");
    expect(cleaned).toContain("<p>Visible paragraph</p>");
    expect(cleaned).not.toMatch(/<script/i);
    expect(cleaned).not.toMatch(/<iframe/i);
    expect(cleaned).not.toMatch(/\sonerror=/i);
    expect(cleaned).not.toMatch(/\sonclick=/i);
    expect(cleaned).not.toMatch(/\sonmouseover=/i);
    expect(cleaned).not.toMatch(/javascript:/i);

    const parsedDoc = parseMarkdownToDoc(
      [
        '<script>alert("xss")</script>',
        "",
        '<details onclick="evil()">',
        "<summary>Safe Toggle</summary>",
        "",
        "Safe body",
        "",
        "</details>",
      ].join("\n")
    );
    const roundTripped = serializeDocToMarkdown(parsedDoc);
    expect(roundTripped).not.toContain("<script");
    expect(roundTripped).not.toContain("alert(");
    expect(roundTripped).not.toContain("onclick");
    expect(roundTripped).toContain("<details>");
    expect(roundTripped).toContain("<summary>Safe Toggle</summary>");
    expect(roundTripped).toContain("Safe body");

    // Unsafe link schemes in Markdown are stripped while keeping visible text
    const xssLinkDoc = parseMarkdownToDoc(
      "[evil](javascript:alert(1)) and [safe](https://example.com)"
    );
    const xssLinkMd = serializeDocToMarkdown(xssLinkDoc);
    expect(xssLinkMd).not.toContain("javascript:");
    expect(xssLinkMd).toContain("evil");
    expect(xssLinkMd).toContain("[safe](https://example.com)");
  });

  it("sanitizes dangerous raw HTML on initial Editor mount with contentType markdown", () => {
    const editor = new Editor({
      extensions: createNyatatExtensions(),
      content:
        '<script>alert(1)</script>\n\n<iframe src="https://evil.example"></iframe>\n\n<img src="../assets/pic.png" onerror="alert(2)" />\n\n<a href="javascript:alert(3)">Click</a>\n\n<div onclick="alert(4)">Hello</div>',
      contentType: "markdown",
    });

    try {
      const html = editor.getHTML();
      const md = editor.getMarkdown();
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/<iframe/i);
      expect(html).not.toMatch(/\sonerror=/i);
      expect(html).not.toMatch(/\sonclick=/i);
      expect(html).not.toMatch(/javascript:/i);
      expect(md).not.toContain("alert(");
      expect(md).toBe("![](../assets/pic.png)\n\nClick\n\nHello");
    } finally {
      editor.destroy();
    }
  });

  it("test_wikilink_heading_alias_roundtrip_idempotency", () => {
    const inputMarkdown = [
      "See [[Proyek/Plan#Target|Rencana Q4]] and `[[NotALink]]`",
      "",
      "Also check [[Simple]], [[Guide#Section]], and [[AliasOnly|My Alias]].",
      "",
      "```markdown",
      "[[FencedCodeNotALink#Sec|Alias]]",
      "```",
    ].join("\n");

    const parsedFirst = parseMarkdownToDoc(inputMarkdown);
    const serializedFirst = serializeDocToMarkdown(parsedFirst);

    const parsedSecond = parseMarkdownToDoc(serializedFirst);
    const serializedSecond = serializeDocToMarkdown(parsedSecond);

    expect(serializedSecond).toBe(serializedFirst);
    expect(serializedFirst).toContain(
      "See [[Proyek/Plan#Target|Rencana Q4]] and `[[NotALink]]`"
    );
    expect(serializedFirst).toContain(
      "Also check [[Simple]], [[Guide#Section]], and [[AliasOnly|My Alias]]."
    );
    expect(serializedFirst).toContain("[[FencedCodeNotALink#Sec|Alias]]");

    // Verify inline code stays a text node with code mark, not a wikilink node
    const firstPara = parsedFirst.content?.[0];
    expect(firstPara?.type).toBe("paragraph");
    const wikiNodes = (firstPara?.content ?? []).filter(
      (n) => n.type === "nyatatWikiLink"
    );
    expect(wikiNodes).toHaveLength(1);
    expect(wikiNodes[0].attrs).toEqual({
      target: "Proyek/Plan",
      heading: "Target",
      alias: "Rencana Q4",
    });

    // Verify full Editor 2x round-trip idempotency
    const ed1 = new Editor({
      extensions: createNyatatExtensions(),
      content: inputMarkdown,
      contentType: "markdown",
    });
    const ed1Out = ed1.getMarkdown();
    const domText = ed1.view.dom.textContent ?? "";
    expect(domText).toContain("Rencana Q4");
    expect(domText).toContain("[[NotALink]]");
    ed1.destroy();

    const ed2 = new Editor({
      extensions: createNyatatExtensions(),
      content: ed1Out,
      contentType: "markdown",
    });
    const ed2Out = ed2.getMarkdown();
    ed2.destroy();

    expect(ed2Out).toBe(ed1Out);
    expect(ed2Out).toContain("[[Proyek/Plan#Target|Rencana Q4]]");
    expect(ed2Out).toContain("`[[NotALink]]`");
  });

  it("parses wikilink variants, rejects malformed links, and indexes inline tasks accurately", () => {
    expect(parseWikilinkInner("Alpha#Intro|Read Intro")).toEqual({
      target: "Alpha",
      heading: "Intro",
      alias: "Read Intro",
    });
    expect(parseWikilinkInner("Alpha|Alias#Sec")).toEqual({
      target: "Alpha",
      heading: "Sec",
      alias: "Alias",
    });
    expect(parseWikilinkInner("")).toBeNull();
    expect(parseWikilinkInner("#OnlyHeading")).toBeNull();
    expect(parseWikilinkInner("Nested [[Link")).toBeNull();
    expect(parseWikilinkInner("Line\nBreak")).toBeNull();

    expect(
      formatWikilinkMarkdown({
        target: "Tasks/Ship",
        heading: "Checklist",
        alias: "Ship It",
      })
    ).toBe("[[Tasks/Ship#Checklist|Ship It]]");

    const noteWithFmAndFences = [
      "---",
      "title: Daily",
      "---",
      "# Daily",
      "```markdown",
      "- [ ] Fake task in fence",
      "```",
      "- [ ] First real task",
      "  - [x] Nested child task",
    ].join("\n");

    expect(findInlineTaskLineIndexInNote(noteWithFmAndFences, 0)).toBe(7);
    expect(findInlineTaskLineIndexInNote(noteWithFmAndFences, 1)).toBe(8);
    expect(findInlineTaskLineIndexInNote(noteWithFmAndFences, 2)).toBeNull();
  });

  it("scenario_13_complex_markdown_with_image_and_wikilinks_2x_roundtrip", () => {
    const complexMarkdown = [
      "# Phase 2 Integration Spec",
      "",
      "## Checklist & References",
      "",
      "Review [[Proyek/Plan#Target|Rencana Q4]] and keep `[[NotALink]]` literal.",
      "",
      "<details>",
      "<summary>Technical Details</summary>",
      "",
      "Markdown body with **bold** and inline code `const x = 1`.",
      "",
      "</details>",
      "",
      "- [ ] Verify wikilinks",
      "- [x] Verify image portability",
      "",
      "| Component | State |",
      "| --- | --- |",
      "| Snapshots | Ready |",
      "| Graph | Ready |",
      "",
      "```ts",
      'const link = "[[FencedNotALink]]";',
      "```",
      "",
      "![Architecture Diagram](../assets/img.png)",
    ].join("\n");

    const parsed1 = parseMarkdownToDoc(complexMarkdown);
    const out1 = serializeDocToMarkdown(parsed1);

    const parsed2 = parseMarkdownToDoc(out1);
    const out2 = serializeDocToMarkdown(parsed2);

    expect(out2).toBe(out1);
    expect(out1).toContain("# Phase 2 Integration Spec");
    expect(out1).toContain("<details>");
    expect(out1).toContain("<summary>Technical Details</summary>");
    expect(out1).toContain("- [ ] Verify wikilinks");
    expect(out1).toContain("| Component");
    expect(out1).toContain("```ts");
    expect(out1).toContain("![Architecture Diagram](../assets/img.png)");
    expect(out1).toContain("[[Proyek/Plan#Target|Rencana Q4]]");
    expect(out1).toContain("`[[NotALink]]`");
    expect(out1).not.toContain("nyatat-asset");

    const ed1 = new Editor({
      extensions: createNyatatExtensions(),
      content: complexMarkdown,
      contentType: "markdown",
    });
    const edOut1 = ed1.getMarkdown();
    ed1.destroy();

    const ed2 = new Editor({
      extensions: createNyatatExtensions(),
      content: edOut1,
      contentType: "markdown",
    });
    const edOut2 = ed2.getMarkdown();
    ed2.destroy();

    expect(edOut2).toBe(edOut1);
    expect(edOut2).toContain("![Architecture Diagram](../assets/img.png)");
    expect(edOut2).toContain("[[Proyek/Plan#Target|Rencana Q4]]");
    expect(edOut2).toContain("`[[NotALink]]`");
  });

  it("test_callout_and_katex_roundtrip_and_prose_dollar_safety", () => {
    // 1. Standalone Callout, KaTeX, and prose/code dollar safety assertions
    const focusMarkdown = [
      "> [!WARNING]",
      "> Watch out",
      ">",
      "> Continuation paragraph in callout.",
      "",
      "> [!TIP]",
      "> Use `Ctrl+K` for quick search.",
      "",
      "> Regular blockquote stays a blockquote.",
      "",
      "Inline math $E = mc^2$ and currency Price is $100 and $200 plus $100$ stay safe.",
      "",
      "Mixed prose $100 and $x$ plus literal `$not_math$` and $50 before `$also_not_math$`.",
      "",
      "$$",
      "\\sum_{i=1}^n x_i",
      "$$",
      "",
      "```markdown",
      "> [!WARNING]",
      "> Fake callout inside code",
      "Inline $E = mc^2$ and block $$\\sum_{i=1}^n x_i$$ in code",
      "```",
    ].join("\n");

    const parsedFocus1 = parseMarkdownToDoc(focusMarkdown);
    const serializedFocus1 = serializeDocToMarkdown(parsedFocus1);
    const parsedFocus2 = parseMarkdownToDoc(serializedFocus1);
    const serializedFocus2 = serializeDocToMarkdown(parsedFocus2);

    expect(serializedFocus2).toBe(serializedFocus1);

    const topContent = parsedFocus1.content ?? [];
    const calloutNodes = topContent.filter((n) => n.type === "nyatatCallout");
    expect(calloutNodes).toHaveLength(2);
    expect(calloutNodes[0].attrs?.calloutType).toBe("WARNING");
    expect(calloutNodes[1].attrs?.calloutType).toBe("TIP");

    const blockquoteNodes = topContent.filter((n) => n.type === "blockquote");
    expect(blockquoteNodes).toHaveLength(1);

    const blockMathNodes = topContent.filter((n) => n.type === "blockMath");
    expect(blockMathNodes).toHaveLength(1);
    expect(blockMathNodes[0].attrs?.latex).toBe("\\sum_{i=1}^n x_i");

    // Check inline math vs currency $100 and $200 vs inline code `$not_math$`
    const currencyPara = topContent.find(
      (n) =>
        n.type === "paragraph" &&
        (n.content ?? []).some(
          (c) => c.type === "text" && c.text?.includes("Price is $100 and $200")
        )
    );
    expect(currencyPara).toBeDefined();
    const currencyInlineMaths = (currencyPara?.content ?? []).filter(
      (c) => c.type === "inlineMath"
    );
    expect(currencyInlineMaths).toHaveLength(1);
    expect(currencyInlineMaths[0].attrs?.latex).toBe("E = mc^2");
    expect(serializedFocus1).toContain("Price is $100 and $200");
    expect(serializedFocus1).toContain("$100$");

    const mixedPara = topContent.find(
      (n) =>
        n.type === "paragraph" &&
        (n.content ?? []).some(
          (c) => c.type === "text" && c.text?.includes("Mixed prose $100")
        )
    );
    expect(mixedPara).toBeDefined();
    const mixedInlineMaths = (mixedPara?.content ?? []).filter(
      (c) => c.type === "inlineMath"
    );
    expect(mixedInlineMaths).toHaveLength(1);
    expect(mixedInlineMaths[0].attrs?.latex).toBe("x");
    const mixedCodeNodes = (mixedPara?.content ?? []).filter(
      (c) =>
        c.type === "text" &&
        (c.marks ?? []).some((m) => m.type === "code")
    );
    expect(mixedCodeNodes.map((n) => n.text)).toEqual([
      "$not_math$",
      "$also_not_math$",
    ]);

    // 2. Full Scenario #13 Combined Document 2x Round-Trip Idempotency
    const scenario13Combined = [
      "# Phase 3 Integration Spec",
      "",
      "## Complete Rich Blocks",
      "",
      "<details>",
      "<summary>Architecture Notes</summary>",
      "",
      "Local-first Markdown storage with **SQLite** FTS5 and $a^2 + b^2 = c^2$.",
      "",
      "</details>",
      "",
      "> [!WARNING]",
      "> Watch out for external edits while editing",
      "> Check [[Proyek/Plan#Target|Rencana Q4]] first.",
      "",
      "- [ ] Verify callout round-trip",
      "- [x] Verify KaTeX prose dollar safety",
      "",
      "| Feature | Status |",
      "| --- | --- |",
      "| Callout | Ready |",
      "| KaTeX | Ready |",
      "",
      "Inline math $E = mc^2$ costs $0; Price is $100 and $200. Keep `[[NotALink]]` and `$not_math$` literal.",
      "",
      "$$",
      "\\sum_{i=1}^n x_i",
      "$$",
      "",
      "```ts",
      'const price = "$100 and $200";',
      'const math = "$E = mc^2$";',
      'const wiki = "[[FencedNotALink]]";',
      "// > [!WARNING] fake callout",
      "```",
      "",
      "![Architecture Diagram](../assets/img.png)",
      "",
      "Linked to [[Proyek/Plan#Target|Rencana Q4]] and `[[NotALink]]`.",
    ].join("\n");

    const s1 = serializeDocToMarkdown(parseMarkdownToDoc(scenario13Combined));
    const s2 = serializeDocToMarkdown(parseMarkdownToDoc(s1));
    expect(s2).toBe(s1);
    expect(s1).toContain("# Phase 3 Integration Spec");
    expect(s1).toContain("<details>");
    expect(s1).toContain("<summary>Architecture Notes</summary>");
    expect(s1).toContain("> [!WARNING]");
    expect(s1).toContain("- [ ] Verify callout round-trip");
    expect(s1).toContain("| Feature");
    expect(s1).toContain("$E = mc^2$");
    expect(s1).toContain("$$\n\\sum_{i=1}^n x_i\n$$");
    expect(s1).toContain("Price is $100 and $200");
    expect(s1).toContain("`$not_math$`");
    expect(s1).toContain("![Architecture Diagram](../assets/img.png)");
    expect(s1).toContain("[[Proyek/Plan#Target|Rencana Q4]]");
    expect(s1).toContain("`[[NotALink]]`");
    expect(s1).not.toContain("nyatat-asset");

    // Full Editor 2x round-trip + offline KaTeX DOM rendering check
    const ed1 = new Editor({
      extensions: createNyatatExtensions(),
      content: scenario13Combined,
      contentType: "markdown",
    });
    const edOut1 = ed1.getMarkdown();
    expect(ed1.view.dom.querySelector('[data-type="callout"][data-callout-type="WARNING"]')).not.toBeNull();
    expect(ed1.view.dom.querySelector('[data-type="inline-math"] .katex')).not.toBeNull();
    expect(ed1.view.dom.querySelector('[data-type="block-math"] .katex')).not.toBeNull();
    ed1.destroy();

    const ed2 = new Editor({
      extensions: createNyatatExtensions(),
      content: edOut1,
      contentType: "markdown",
    });
    const edOut2 = ed2.getMarkdown();
    ed2.destroy();

    expect(edOut2).toBe(edOut1);
    expect(edOut2).toContain("> [!WARNING]");
    expect(edOut2).toContain("$E = mc^2$");
    expect(edOut2).toContain("$$\n\\sum_{i=1}^n x_i\n$$");
    expect(edOut2).toContain("Price is $100 and $200");
    expect(edOut2).toContain("`$not_math$`");
    expect(edOut2).toContain("![Architecture Diagram](../assets/img.png)");
    expect(edOut2).toContain("[[Proyek/Plan#Target|Rencana Q4]]");
    expect(edOut2).toContain("`[[NotALink]]`");
  });

  it("supports all five callout types case-insensitively and single-line block math 2x round-trip", () => {
    const allCalloutsMd = [
      "> [!note]",
      "> Note body with $x_1$ math",
      "",
      "> [!IMPORTANT]",
      "> Important detail",
      "",
      "> [!CAUTION]",
      "> Danger zone",
      "",
      "$$a^2 + b^2 = c^2$$",
    ].join("\n");

    const pass1 = serializeDocToMarkdown(parseMarkdownToDoc(allCalloutsMd));
    const pass2 = serializeDocToMarkdown(parseMarkdownToDoc(pass1));
    expect(pass2).toBe(pass1);
    expect(pass1).toContain("> [!NOTE]\n> Note body with $x_1$ math");
    expect(pass1).toContain("> [!IMPORTANT]\n> Important detail");
    expect(pass1).toContain("> [!CAUTION]\n> Danger zone");
    expect(pass1).toContain("$$\na^2 + b^2 = c^2\n$$");
  });
});
