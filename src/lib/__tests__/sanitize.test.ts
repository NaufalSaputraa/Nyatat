import { describe, expect, it } from "vitest";
import { isSafeExternalUrl, normalizeSnippetTokens } from "../sanitize";

describe("sanitize security helpers", () => {
  it("test_external_url_whitelist_blocks_javascript", () => {
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("JAVASCRIPT:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("  javascript:void(0)  ")).toBe(false);
    expect(isSafeExternalUrl("file:///C:/Windows/System32/cmd.exe")).toBe(false);
    expect(isSafeExternalUrl("cmd://calc")).toBe(false);
    expect(isSafeExternalUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeExternalUrl("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeExternalUrl("")).toBe(false);
    expect(isSafeExternalUrl("/relative/path")).toBe(false);

    expect(isSafeExternalUrl("https://notion.com")).toBe(true);
    expect(isSafeExternalUrl("http://localhost:3000/docs")).toBe(true);
    expect(isSafeExternalUrl("mailto:team@nyatat.app")).toBe(true);
  });

  it("preserves raw XSS text in snippet tokens without HTML execution", () => {
    const tokens = normalizeSnippetTokens([
      { text: "<img src=x onerror=alert(1)> ", highlight: false },
      { text: "Roadmap", highlight: true },
    ]);

    expect(tokens).toEqual([
      { text: "<img src=x onerror=alert(1)> ", highlight: false },
      { text: "Roadmap", highlight: true },
    ]);
  });
});
