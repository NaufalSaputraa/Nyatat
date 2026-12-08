import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import * as tauri from "../../../lib/tauri";
import { useEditorStore } from "../../../stores/editorStore";
import { useTaskStore } from "../../../stores/taskStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import type { NoteDocument } from "../../../types/ipc";
import { AppShell } from "../../layout/AppShell";
import { MiniTOC, extractHeadingsFromMarkdown } from "../MiniTOC";
import { TiptapEditor } from "../TiptapEditor";

if (typeof Range !== "undefined") {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () =>
      ({
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
  }
}

vi.mock("../../../lib/tauri", async () => {
  const actual = await vi.importActual<typeof import("../../../lib/tauri")>(
    "../../../lib/tauri"
  );
  return {
    ...actual,
    getAppConfig: vi.fn(),
    getWorkspaceTree: vi.fn().mockResolvedValue([]),
    openDailyNote: vi.fn(),
    readNote: vi.fn(),
    saveNote: vi.fn(),
    getBacklinks: vi.fn().mockResolvedValue([]),
    resolveWikilink: vi.fn().mockResolvedValue(null),
    searchNotes: vi.fn().mockResolvedValue([]),
    onIndexProgress: vi.fn().mockResolvedValue(() => {}),
    onTreeUpdated: vi.fn().mockResolvedValue(() => {}),
    onOpenToday: vi.fn().mockResolvedValue(() => {}),
    onReminderDue: vi.fn().mockResolvedValue(() => {}),
    onFileChanged: vi.fn().mockResolvedValue(() => {}),
    onFileDeleted: vi.fn().mockResolvedValue(() => {}),
  };
});

function makeDoc(overrides: Partial<NoteDocument> = {}): NoteDocument {
  return {
    id: "note-1",
    relPath: "Projects/Main.md",
    title: "Main Note",
    icon: null,
    hasFrontmatter: false,
    frontmatter: {},
    bodyMarkdown: "# H1\n\nBody\n\n## H2\n\n### H3",
    rawContent: "# H1\n\nBody\n\n## H2\n\n### H3",
    contentHash: "H1",
    updatedAt: "2026-12-08T00:00:00Z",
    ...overrides,
  };
}

describe("Phase 3 Task 7: MiniTOC, Split View, and Export PDF", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.getState().reset();
    useTaskStore.getState().reset();
    useWorkspaceStore.getState().reset();
    useWorkspaceStore.setState({ language: "en" });
    vi.mocked(tauri.getAppConfig).mockResolvedValue({
      lastWorkspace: null,
      minimizeToTray: true,
      language: "en",
      workspaceConfig: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("test_mini_toc_extracts_headings_and_jumps", async () => {
    const markdown = [
      "---",
      "title: Ignored Frontmatter",
      "# Not a heading",
      "---",
      "",
      "# H1",
      "",
      "```md",
      "# Heading Inside Code Fence",
      "## Also Ignored",
      "```",
      "",
      "## H2",
      "",
      "~~~",
      "### Ignored Tilde Fence",
      "~~~",
      "",
      "### H3",
      "",
      "## H2",
    ].join("\n");

    const headings = extractHeadingsFromMarkdown(markdown);
    expect(headings).toHaveLength(4);
    expect(headings.map((h) => ({ level: h.level, text: h.text, occurrence: h.occurrence }))).toEqual([
      { level: 1, text: "H1", occurrence: 0 },
      { level: 2, text: "H2", occurrence: 0 },
      { level: 3, text: "H3", occurrence: 0 },
      { level: 2, text: "H2", occurrence: 1 },
    ]);

    const onJump = vi.fn();
    render(
      <MiniTOC
        headings={headings}
        activeHeadingId={headings[0].id}
        onJumpToHeading={onJump}
      />
    );

    const nav = screen.getByRole("navigation", { name: /outline|table of contents/i });
    expect(nav).toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: "H1" })).toHaveAttribute(
      "aria-current",
      "location"
    );

    fireEvent.click(within(nav).getByRole("button", { name: "H3" }));
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(onJump).toHaveBeenCalledWith(headings[2]);

    // Verify end-to-end jump inside TiptapEditor scrolls the target heading DOM node into view
    const doc = makeDoc({
      relPath: "Notes/Outline.md",
      title: "Outline",
      bodyMarkdown: "# H1\n\nIntro\n\n## H2\n\nSection\n\n### H3\n\nDetails",
    });
    useEditorStore.getState().setActiveDocument(doc);

    let capturedEditor: Editor | null = null;
    const { container } = render(
      <TiptapEditor
        relPath={doc.relPath}
        onEditorReady={(ed) => {
          capturedEditor = ed;
        }}
      />
    );
    await waitFor(() => expect(capturedEditor).not.toBeNull());

    const h3El = container.querySelector(".ProseMirror h3") as HTMLElement | null;
    expect(h3El).not.toBeNull();
    const scrollMock = vi.fn();
    h3El!.scrollIntoView = scrollMock;

    const editorToc = within(container).getByTestId("mini-toc");
    fireEvent.click(within(editorToc).getByRole("button", { name: "H3" }));
    expect(scrollMock).toHaveBeenCalledTimes(1);
  });

  it("test_split_view_renders_secondary_pane_independently", async () => {
    const primaryDoc = makeDoc({
      id: "primary-1",
      relPath: "Projects/Main.md",
      title: "Main Note",
      bodyMarkdown: "# Primary Heading\n\nPrimary body content",
      rawContent: "# Primary Heading\n\nPrimary body content",
      contentHash: "P1",
    });
    const refDoc = makeDoc({
      id: "ref-2",
      relPath: "Notes/Ref.md",
      title: "Ref Note",
      bodyMarkdown: "# Reference Heading\n\nReference body content",
      rawContent: "# Reference Heading\n\nReference body content",
      contentHash: "R1",
    });

    vi.mocked(tauri.readNote).mockImplementation(async (relPath: string) => {
      if (relPath === refDoc.relPath) return refDoc;
      if (relPath === primaryDoc.relPath) return primaryDoc;
      throw new Error(`Unexpected readNote: ${relPath}`);
    });

    useEditorStore.getState().setActiveDocument(primaryDoc);
    useWorkspaceStore.setState({
      language: "en",
      workspaceInfo: {
        rootPath: "D:\\Notes",
        name: "Notes",
        totalPages: 2,
        isIndexing: false,
        indexedMs: 5,
      },
      tree: [
        { name: "Main.md", relPath: primaryDoc.relPath, isDir: false },
        { name: "Ref.md", relPath: refDoc.relPath, isDir: false },
      ],
      tabs: [
        { id: `note:${primaryDoc.relPath}`, kind: "note", title: "Main Note", relPath: primaryDoc.relPath },
      ],
      activeTabId: `note:${primaryDoc.relPath}`,
    });

    render(<AppShell />);
    await waitFor(() => expect(tauri.getAppConfig).toHaveBeenCalled());

    await act(async () => {
      await useWorkspaceStore.getState().openInSplitPane(refDoc.relPath);
    });

    expect(useWorkspaceStore.getState().splitPanePath).toBe(refDoc.relPath);
    // Must not overwrite primary active tab or activeRelPath
    expect(useWorkspaceStore.getState().activeTabId).toBe(`note:${primaryDoc.relPath}`);
    expect(useEditorStore.getState().activeRelPath).toBe(primaryDoc.relPath);

    const primaryPane = screen.getByTestId("primary-editor-pane");
    const splitPane = await screen.findByTestId("split-editor-pane");

    await waitFor(() => {
      expect(within(primaryPane).getByText("Primary body content")).toBeInTheDocument();
      expect(within(splitPane).getByText("Reference body content")).toBeInTheDocument();
    });

    // Editing primary pane in Raw mode must NOT dirty secondary pane
    fireEvent.click(within(primaryPane).getByRole("button", { name: /^raw$/i }));
    const primaryTextarea = within(primaryPane).getByRole("textbox", {
      name: /raw markdown editor/i,
    });
    fireEvent.change(primaryTextarea, {
      target: { value: "# Primary Heading\n\nEdited primary only" },
    });

    expect(useEditorStore.getState().documentsByPath[primaryDoc.relPath]?.isDirty).toBe(true);
    expect(useEditorStore.getState().documentsByPath[refDoc.relPath]?.isDirty).toBe(false);

    // Closing secondary pane removes it cleanly
    fireEvent.click(within(splitPane).getByRole("button", { name: /close split/i }));
    expect(useWorkspaceStore.getState().splitPanePath).toBeNull();
    expect(screen.queryByTestId("split-editor-pane")).not.toBeInTheDocument();

    // TopBar Split View toggle button opens another note from tree and toggles off
    const splitToggleBtn = screen.getByTestId("topbar-split-view-button");
    fireEvent.click(splitToggleBtn);
    await waitFor(() => {
      expect(useWorkspaceStore.getState().splitPanePath).toBe(refDoc.relPath);
      expect(screen.getByTestId("split-editor-pane")).toBeInTheDocument();
    });
    fireEvent.click(splitToggleBtn);
    expect(useWorkspaceStore.getState().splitPanePath).toBeNull();
  });

  it("TiptapEditor defaults relPath to editorStore.activeRelPath when omitted", async () => {
    const doc = makeDoc({
      relPath: "Notes/DefaultActive.md",
      title: "Default Active",
      bodyMarkdown: "Fallback active body",
    });
    useEditorStore.getState().setActiveDocument(doc);

    render(<TiptapEditor />);
    await waitFor(() => {
      expect(screen.getByText("Fallback active body")).toBeInTheDocument();
    });
  });

  it("triggers window.print on Export PDF button and Ctrl+P shortcut", async () => {
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    const primaryDoc = makeDoc();
    useEditorStore.getState().setActiveDocument(primaryDoc);
    useWorkspaceStore.setState({
      language: "en",
      workspaceInfo: {
        rootPath: "D:\\Notes",
        name: "Notes",
        totalPages: 1,
        isIndexing: false,
        indexedMs: 5,
      },
      tabs: [
        { id: `note:${primaryDoc.relPath}`, kind: "note", title: "Main Note", relPath: primaryDoc.relPath },
      ],
      activeTabId: `note:${primaryDoc.relPath}`,
    });

    render(<AppShell />);
    await waitFor(() => expect(tauri.getAppConfig).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("topbar-export-pdf-button"));
    expect(printSpy).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    expect(printSpy).toHaveBeenCalledTimes(2);
    printSpy.mockRestore();

    // Verify TopBar header is marked non-printable while PageHeader remains printable
    const topBarHeader = document.querySelector("header.nyatat-no-print");
    expect(topBarHeader).not.toBeNull();
    const pageHeader = screen
      .getByTestId("nyatat-editor")
      .querySelector("header");
    expect(pageHeader).not.toBeNull();
    expect(pageHeader).not.toHaveClass("nyatat-no-print");
    expect(within(pageHeader as HTMLElement).getByDisplayValue("Main Note")).toBeInTheDocument();

    const nodeFs = (await import(/* @vite-ignore */ `${"node:"}fs`)) as {
      readFileSync: (file: string, encoding: string) => string;
    };
    const nodePath = (await import(/* @vite-ignore */ `${"node:"}path`)) as {
      resolve: (...segments: string[]) => string;
    };
    const cwd = (
      globalThis as unknown as { process: { cwd: () => string } }
    ).process.cwd();
    const printCss = nodeFs.readFileSync(
      nodePath.resolve(cwd, "src", "styles", "print.css"),
      "utf8"
    );

    // Ensure bare `header,` is not globally hidden inside @media print
    expect(printCss).toMatch(/@media\s+print/);
    expect(printCss).not.toMatch(/^\s*header,\s*$/m);
    expect(printCss).toMatch(/\.nyatat-no-print/);
    expect(printCss).toMatch(/\[data-testid="nyatat-editor"\]\s*>\s*header/);
  });
});
