import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import * as tauri from "../../../lib/tauri";
import { fromLocalDatetimeInputValue, toLocalDatetimeInputValue } from "../../../lib/dateUtils";
import { useEditorStore } from "../../../stores/editorStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import type { NoteDocument } from "../../../types/ipc";
import { PageHeader } from "../PageHeader";
import { PropertiesPanel } from "../PropertiesPanel";
import { SlashMenu, buildSlashCommands, filterSlashCommands } from "../SlashMenu";
import { TiptapEditor, findTaskItemInfoAtSelection } from "../TiptapEditor";
import { BacklinksPanel } from "../BacklinksPanel";
import { WikiLinkAutocomplete } from "../WikiLinkAutocomplete";
import { useTaskStore } from "../../../stores/taskStore";
import { en } from "../../../i18n/en";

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
    renameNote: vi.fn(),
    saveNote: vi.fn(),
    updateNoteProperties: vi.fn(),
    saveAsset: vi.fn(),
    readNote: vi.fn(),
    createNote: vi.fn(),
    getWorkspaceTree: vi.fn().mockResolvedValue([]),
    getBacklinks: vi.fn().mockResolvedValue([]),
    resolveWikilink: vi.fn().mockResolvedValue(null),
    searchNotes: vi.fn().mockResolvedValue([]),
    convertToTask: vi.fn(),
  };
});

function makeDoc(overrides: Partial<NoteDocument> = {}): NoteDocument {
  return {
    id: "note-1",
    relPath: "Projects/Alpha.md",
    title: "Alpha",
    icon: null,
    hasFrontmatter: true,
    frontmatter: {
      status: "To Do",
      priority: "high",
      tags: ["core"],
    },
    bodyMarkdown: "Hello Alpha world\n\nAlpha again",
    rawContent: "---\nstatus: To Do\n---\nHello Alpha world\n\nAlpha again",
    contentHash: "H1",
    updatedAt: "2026-12-07T00:00:00Z",
    ...overrides,
  };
}

describe("Editor components: PageHeader, PropertiesPanel, FindReplace, SlashMenu, TiptapEditor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.getState().reset();
    useTaskStore.getState().reset();
    useWorkspaceStore.getState().reset();
    useWorkspaceStore.setState({ language: "en" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("PageHeader calls renameNote only on blur or Enter, never per keystroke", async () => {
    vi.useFakeTimers();
    const doc = makeDoc();
    useEditorStore.getState().setActiveDocument(doc);

    vi.mocked(tauri.renameNote).mockResolvedValueOnce({
      newRelPath: "Projects/Beta.md",
      updatedLinks: 0,
    });
    vi.mocked(tauri.readNote).mockResolvedValueOnce(
      makeDoc({ relPath: "Projects/Beta.md", title: "Beta", contentHash: "H2" })
    );

    render(<PageHeader relPath={doc.relPath} title={doc.title} icon={doc.icon} />);

    const titleInput = screen.getByRole("textbox", { name: /untitled/i });
    fireEvent.change(titleInput, { target: { value: "B" } });
    fireEvent.change(titleInput, { target: { value: "Be" } });
    fireEvent.change(titleInput, { target: { value: "Beta" } });

    await vi.advanceTimersByTimeAsync(1500);
    expect(tauri.renameNote).not.toHaveBeenCalled();

    fireEvent.keyDown(titleInput, { key: "Enter" });
    await vi.runAllTicks();
    await Promise.resolve();
    await Promise.resolve();

    expect(tauri.renameNote).toHaveBeenCalledTimes(1);
    expect(tauri.renameNote).toHaveBeenCalledWith(
      "Projects/Alpha.md",
      "Projects/Beta.md"
    );
  });

  it("PageHeader Escape reverts draft title and does NOT invoke renameNote on blur", async () => {
    const doc = makeDoc();
    useEditorStore.getState().setActiveDocument(doc);
    vi.mocked(tauri.renameNote).mockResolvedValueOnce({
      newRelPath: "Projects/Cancelled Title.md",
      updatedLinks: 0,
    });

    render(<PageHeader relPath={doc.relPath} title={doc.title} icon={doc.icon} />);

    const titleInput = screen.getByRole("textbox", {
      name: /untitled/i,
    }) as HTMLInputElement;
    act(() => {
      titleInput.focus();
    });
    expect(document.activeElement).toBe(titleInput);

    fireEvent.change(titleInput, { target: { value: "Cancelled Title" } });
    expect(titleInput.value).toBe("Cancelled Title");

    fireEvent.keyDown(titleInput, { key: "Escape" });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(document.activeElement).not.toBe(titleInput);
    expect(titleInput.value).toBe("Alpha");
    expect(tauri.renameNote).not.toHaveBeenCalled();
  });

  it("PageHeader updates emoji icon via editorStore.updateProperties", async () => {
    const doc = makeDoc();
    useEditorStore.getState().setActiveDocument(doc);
    vi.mocked(tauri.updateNoteProperties).mockResolvedValueOnce({
      contentHash: "H2",
      updatedAt: "2026-12-07T00:01:00Z",
      id: "note-1",
    });

    render(<PageHeader relPath={doc.relPath} title={doc.title} icon={doc.icon} />);

    fireEvent.click(screen.getByRole("button", { name: /choose page icon/i }));
    expect(screen.getByRole("dialog", { name: /choose page icon/i })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /choose page icon/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /choose page icon/i }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog", { name: /choose page icon/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /choose page icon/i }));
    fireEvent.click(screen.getByRole("button", { name: "🚀" }));

    await waitFor(() =>
      expect(tauri.updateNoteProperties).toHaveBeenCalledWith(
        "Projects/Alpha.md",
        { icon: "🚀" },
        "H1"
      )
    );
  });

  it("PropertiesPanel expands and updates status, priority, tags, and custom fields", async () => {
    const doc = makeDoc();
    useEditorStore.getState().setActiveDocument(doc);
    vi.mocked(tauri.updateNoteProperties).mockResolvedValue({
      contentHash: "H2",
      updatedAt: "2026-12-07T00:01:00Z",
      id: "note-1",
    });

    render(
      <PropertiesPanel relPath={doc.relPath} frontmatter={doc.frontmatter} />
    );

    expect(screen.getByText("To Do")).toBeInTheDocument();
    expect(screen.getByText(/^high$/i)).toBeInTheDocument();
    expect(screen.getByText("#core")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /expand properties/i })
    );

    const statusTrigger = await screen.findByRole("combobox", { name: "Status" });
    fireEvent.click(statusTrigger);
    fireEvent.click(screen.getByRole("option", { name: "In Progress" }));

    await waitFor(() =>
      expect(tauri.updateNoteProperties).toHaveBeenCalledWith(
        "Projects/Alpha.md",
        { status: "In Progress" },
        "H1"
      )
    );

    const tagInput = screen.getByPlaceholderText(/add tag/i);
    fireEvent.change(tagInput, { target: { value: "urgent" } });
    fireEvent.keyDown(tagInput, { key: "Enter" });

    await waitFor(() =>
      expect(tauri.updateNoteProperties).toHaveBeenCalledWith(
        "Projects/Alpha.md",
        { tags: ["core", "urgent"] },
        "H2"
      )
    );
  });

  it("TiptapEditor supports Doc/Raw toggle, Find & Replace in both modes, and Raw smart paste", async () => {
    const doc = makeDoc();
    useEditorStore.getState().setActiveDocument(doc);

    render(<TiptapEditor relPath={doc.relPath} />);
    const editorRoot = screen.getByTestId("nyatat-editor");

    // Open Find & Replace in Doc mode via Ctrl+H
    fireEvent.keyDown(editorRoot, { key: "h", ctrlKey: true });
    const findInput = screen.getByPlaceholderText(/find in note/i);
    fireEvent.change(findInput, { target: { value: "Alpha" } });

    await waitFor(() => {
      expect(screen.getByText("1/2")).toBeInTheDocument();
    });

    // Replace all in Doc mode
    const replaceInput = screen.getByPlaceholderText(/replace with/i);
    fireEvent.change(replaceInput, { target: { value: "Gamma" } });
    fireEvent.click(screen.getByRole("button", { name: /replace all/i }));

    await waitFor(() => {
      expect(screen.getByText("0/0")).toBeInTheDocument();
      const pending =
        useEditorStore.getState().documentsByPath[doc.relPath]
          ?.pendingBodyMarkdown ?? "";
      expect(pending).toContain("Hello Gamma world");
      expect(pending).toContain("Gamma again");
    });

    // Toggle to Raw mode via Ctrl+E
    fireEvent.keyDown(editorRoot, { key: "e", ctrlKey: true });
    const rawTextarea = screen.getByLabelText(
      /raw markdown editor/i
    ) as HTMLTextAreaElement;
    expect(rawTextarea.value).toContain("Hello Gamma world");

    // Find in Raw mode
    fireEvent.change(findInput, { target: { value: "Gamma" } });
    await waitFor(() => {
      expect(screen.getByText("1/2")).toBeInTheDocument();
    });

    // URL-on-Selection Smart Paste in Raw mode
    fireEvent.change(rawTextarea, { target: { value: "Check docs now" } });
    await waitFor(() => {
      expect(rawTextarea.value).toBe("Check docs now");
    });
    rawTextarea.setSelectionRange(6, 10);
    fireEvent.paste(rawTextarea, {
      clipboardData: {
        getData: (type: string) =>
          type === "text/plain" ? "https://example.com" : "",
      },
    });

    await waitFor(() => {
      expect(rawTextarea.value).toBe(
        "Check [docs](https://example.com) now"
      );
    });
  });

  it("TiptapEditor handles image paste via saveAsset and SlashMenu filtering", async () => {
    const doc = makeDoc({ bodyMarkdown: "" });
    useEditorStore.getState().setActiveDocument(doc);
    vi.mocked(tauri.saveAsset).mockResolvedValueOnce({
      relPath: "../assets/pasted123.png",
      assetUrl: "http://nyatat-asset.localhost/pasted123.png",
    });

    const { container } = render(<TiptapEditor relPath={doc.relPath} />);
    const proseMirror = container.querySelector(".ProseMirror") as HTMLElement;
    expect(proseMirror).not.toBeNull();

    const fakeFile = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", {
      type: "image/png",
    });
    Object.defineProperty(fakeFile, "arrayBuffer", {
      value: async () => new Uint8Array([137, 80, 78, 71]).buffer,
    });

    await act(async () => {
      fireEvent.paste(proseMirror, {
        clipboardData: {
          files: [fakeFile],
          getData: () => "",
        },
      });
    });

    await waitFor(() => {
      expect(tauri.saveAsset).toHaveBeenCalledTimes(1);
      const img = container.querySelector("img");
      expect(img).not.toBeNull();
      expect(img?.getAttribute("src")).toMatch(/nyatat-asset/);
      const pending =
        useEditorStore.getState().documentsByPath[doc.relPath]
          ?.pendingBodyMarkdown ?? "";
      expect(pending).toContain("![shot.png](../assets/pasted123.png)");
      expect(pending).not.toContain("nyatat-asset");
    });
  });

  it("SlashMenu filters block commands and executes selected item", () => {
    const allItems = buildSlashCommands(en);
    const filtered = filterSlashCommands(allItems, "details");
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe("details");

    const onSelect = vi.fn();
    render(
      <SlashMenu
        isOpen
        items={filtered}
        selectedIndex={0}
        position={{ top: 100, left: 40 }}
        emptyLabel={en.editor.slashEmpty}
        onHoverIndex={vi.fn()}
        onSelect={onSelect}
      />
    );

    const option = screen.getByRole("option", { name: /toggle details/i });
    fireEvent.mouseDown(option);
    expect(onSelect).toHaveBeenCalledWith(filtered[0]);
  });

  it("PropertiesPanel converts reminder_at between UTC RFC3339 and local datetime-local", async () => {
    const utcReminder = "2026-12-08T02:00:00Z";
    const doc = makeDoc({
      frontmatter: {
        status: "To Do",
        reminder_at: utcReminder,
      },
    });
    useEditorStore.getState().setActiveDocument(doc);
    vi.mocked(tauri.updateNoteProperties).mockResolvedValue({
      contentHash: "H2",
      updatedAt: "2026-12-07T00:01:00Z",
      id: "note-1",
    });

    render(
      <PropertiesPanel relPath={doc.relPath} frontmatter={doc.frontmatter} />
    );

    fireEvent.click(
      screen.getByRole("button", { name: /expand properties/i })
    );

    const reminderBtn = await screen.findByRole("button", { name: "Reminder" });
    const initialLocal = toLocalDatetimeInputValue(utcReminder);
    expect(reminderBtn.textContent).toContain(initialLocal.slice(0, 10));

    fireEvent.click(reminderBtn);
    fireEvent.click(screen.getByRole("button", { name: "09:00" }));

    const expectedLocal = `${initialLocal.slice(0, 10)}T09:00`;
    await waitFor(() =>
      expect(tauri.updateNoteProperties).toHaveBeenCalledWith(
        doc.relPath,
        { reminder_at: fromLocalDatetimeInputValue(expectedLocal) },
        "H1"
      )
    );
  });

  it("TiptapEditor Reload from disk clears dirty edits and re-hydrates external disk content", async () => {
    const doc = makeDoc({ bodyMarkdown: "Initial body", contentHash: "H1" });
    useEditorStore.getState().setActiveDocument(doc);
    useEditorStore.getState().scheduleSaveNote(doc.relPath, {
      bodyMarkdown: "Stale local draft",
    });

    vi.mocked(tauri.saveNote).mockRejectedValueOnce({
      code: "CONFLICT_DETECTED",
      message: "External change",
      diskHash: "H2",
      diskContent: "---\nstatus: To Do\n---\nFresh disk body",
    });

    await expect(
      useEditorStore.getState().flushPendingSave(doc.relPath)
    ).rejects.toMatchObject({ code: "CONFLICT_DETECTED" });

    vi.mocked(tauri.readNote).mockResolvedValueOnce(
      makeDoc({ bodyMarkdown: "Fresh disk body", contentHash: "H2" })
    );

    const { container } = render(<TiptapEditor relPath={doc.relPath} />);
    const reloadBtn = screen.getByRole("button", { name: /reload from disk/i });
    fireEvent.click(reloadBtn);

    await waitFor(() => {
      expect(tauri.readNote).toHaveBeenCalledWith(doc.relPath);
      expect(
        useEditorStore.getState().documentsByPath[doc.relPath]?.isDirty
      ).toBe(false);
      expect(
        useEditorStore.getState().documentsByPath[doc.relPath]?.conflict
      ).toBeNull();
      expect(container.textContent).toContain("Fresh disk body");
    });
  });

  it("TiptapEditor handleReplaceOne inserts literal text instead of parsing HTML tags", async () => {
    const doc = makeDoc({ bodyMarkdown: "Hello Alpha world" });
    useEditorStore.getState().setActiveDocument(doc);

    const { container } = render(<TiptapEditor relPath={doc.relPath} />);
    const editorRoot = screen.getByTestId("nyatat-editor");

    fireEvent.keyDown(editorRoot, { key: "h", ctrlKey: true });
    const findInput = screen.getByPlaceholderText(/find in note/i);
    fireEvent.change(findInput, { target: { value: "Alpha" } });

    await waitFor(() => {
      expect(screen.getByText("1/1")).toBeInTheDocument();
    });

    const replaceInput = screen.getByPlaceholderText(/replace with/i);
    fireEvent.change(replaceInput, { target: { value: "<b>literal</b>" } });
    fireEvent.keyDown(replaceInput, { key: "Enter" });

    await waitFor(() => {
      const proseMirror = container.querySelector(".ProseMirror");
      expect(proseMirror?.textContent).toContain("Hello <b>literal</b> world");
      expect(container.querySelector(".ProseMirror b")).toBeNull();
    });
  });

  it("test_backlinks_panel_renders_and_opens_source_note", async () => {
    vi.mocked(tauri.getBacklinks).mockResolvedValueOnce([
      {
        sourcePageId: "page-daily",
        sourceRelPath: "Daily/2026-12-07.md",
        sourceTitle: "2026-12-07",
        contextLine: "Discussed [[Projects/Alpha#Scope|Alpha Spec]] with team.",
      },
      {
        sourcePageId: "page-notes",
        sourceRelPath: "Notes/Roadmap.md",
        sourceTitle: "Roadmap",
        contextLine: "Depends on [[Alpha]] <script>alert(1)</script>",
      },
    ]);

    vi.mocked(tauri.readNote).mockResolvedValueOnce(
      makeDoc({
        id: "page-daily",
        relPath: "Daily/2026-12-07.md",
        title: "2026-12-07",
      })
    );

    render(<BacklinksPanel pageId="note-1" relPath="Projects/Alpha.md" />);

    await waitFor(() => {
      expect(tauri.getBacklinks).toHaveBeenCalledWith("note-1");
      expect(screen.getByText("2026-12-07")).toBeInTheDocument();
      expect(
        screen.getByText(
          "Discussed [[Projects/Alpha#Scope|Alpha Spec]] with team."
        )
      ).toBeInTheDocument();
      expect(screen.getByText("Roadmap")).toBeInTheDocument();
      // Script tag is rendered literally as text, never executed or injected
      expect(
        screen.getByText("Depends on [[Alpha]] <script>alert(1)</script>")
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /2026-12-07/i }));

    await waitFor(() => {
      expect(tauri.readNote).toHaveBeenCalledWith("Daily/2026-12-07.md");
      expect(useWorkspaceStore.getState().activeTabId).toBe(
        "note:Daily/2026-12-07.md"
      );
    });
  });

  it("TiptapEditor clicks resolved WikiLink to open tab and offers creating unresolved links", async () => {
    const doc = makeDoc({
      bodyMarkdown: "Link to [[TargetNote#Intro|Target Alias]] and [[Missing Note]].",
    });
    useEditorStore.getState().setActiveDocument(doc);

    vi.mocked(tauri.resolveWikilink)
      .mockResolvedValueOnce({ relPath: "Notes/TargetNote.md" })
      .mockResolvedValueOnce(null);

    vi.mocked(tauri.readNote).mockResolvedValueOnce(
      makeDoc({
        id: "target-1",
        relPath: "Notes/TargetNote.md",
        title: "TargetNote",
        bodyMarkdown: "# Target",
      })
    );
    vi.mocked(tauri.createNote).mockResolvedValueOnce(
      makeDoc({
        id: "created-1",
        relPath: "Missing Note.md",
        title: "Missing Note",
        bodyMarkdown: "",
      })
    );

    const { container } = render(<TiptapEditor relPath={doc.relPath} />);
    const wikiLinks = container.querySelectorAll("[data-wikilink='true']");
    expect(wikiLinks).toHaveLength(2);
    expect(wikiLinks[0].textContent).toBe("Target Alias");

    fireEvent.click(wikiLinks[0]);
    await waitFor(() => {
      expect(tauri.resolveWikilink).toHaveBeenCalledWith("TargetNote");
      expect(tauri.readNote).toHaveBeenCalledWith("Notes/TargetNote.md");
      expect(useWorkspaceStore.getState().activeTabId).toBe(
        "note:Notes/TargetNote.md"
      );
    });

    fireEvent.click(wikiLinks[1]);
    await waitFor(() => {
      expect(tauri.resolveWikilink).toHaveBeenCalledWith("Missing Note");
      expect(screen.getByTestId("unresolved-wikilink-banner")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /create note/i }));
    await waitFor(() => {
      expect(tauri.createNote).toHaveBeenCalledWith("", "Missing Note", undefined);
      expect(useWorkspaceStore.getState().activeTabId).toBe(
        "note:Missing Note.md"
      );
    });
  });

  it("WikiLinkAutocomplete renders candidates and TiptapEditor Convert to Task converts cursor taskItem", async () => {
    const onSelect = vi.fn();
    render(
      <WikiLinkAutocomplete
        isOpen
        query="Alp"
        items={[
          {
            id: "p-alp",
            target: "Projects/Alpha",
            title: "Alpha",
            relPath: "Projects/Alpha.md",
          },
        ]}
        selectedIndex={0}
        position={{ top: 100, left: 40 }}
        ariaLabel={en.editor.wikiLinkAutocompleteLabel}
        emptyLabel={en.editor.wikiLinkEmpty}
        createLabel={en.editor.wikiLinkCreateOption}
        onHoverIndex={vi.fn()}
        onSelect={onSelect}
      />
    );

    fireEvent.mouseDown(screen.getByRole("option", { name: /alpha/i }));
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ target: "Projects/Alpha" })
    );

    // Verify Convert to Task button inside TiptapEditor computes full raw line index (with frontmatter)
    const noteBody = "# Today\n\n- [ ] Beli domain !high @due(2026-12-10)";
    const rawWithFm = `---\ntitle: Today\n---\n${noteBody}`;
    const dailyDoc = makeDoc({
      id: "daily-1",
      relPath: "Daily/2026-12-07.md",
      title: "2026-12-07",
      hasFrontmatter: true,
      frontmatter: { title: "Today" },
      bodyMarkdown: noteBody,
      rawContent: rawWithFm,
      contentHash: "DH1",
    });
    useEditorStore.getState().setActiveDocument(dailyDoc);

    const convertedTaskDoc = makeDoc({
      id: "task-beli",
      relPath: "Tasks/Beli domain.md",
      title: "Beli domain",
      frontmatter: { status: "To Do", priority: "high", due_date: "2026-12-10" },
      bodyMarkdown: "",
      rawContent: "---\nstatus: To Do\n---\n",
      contentHash: "TH1",
    });

    vi.mocked(tauri.readNote)
      .mockResolvedValueOnce(dailyDoc)
      .mockResolvedValueOnce({
        ...dailyDoc,
        bodyMarkdown: "# Today\n\n- [ ] [[Beli domain]]",
        rawContent: "---\ntitle: Today\n---\n# Today\n\n- [ ] [[Beli domain]]",
        contentHash: "DH2",
      });
    vi.mocked(tauri.convertToTask).mockResolvedValueOnce({
      taskNote: convertedTaskDoc,
      updatedSourceHash: "DH2",
    });

    let capturedEditor: Editor | null = null;
    const { container } = render(
      <TiptapEditor
        relPath={dailyDoc.relPath}
        onEditorReady={(ed) => {
          capturedEditor = ed;
        }}
      />
    );

    await waitFor(() => expect(capturedEditor).not.toBeNull());
    const taskParagraph = container.querySelector(
      "ul[data-type='taskList'] li p"
    ) as HTMLElement;
    expect(taskParagraph).not.toBeNull();

    // Move ProseMirror selection inside the taskItem
    let taskTextPos = -1;
    capturedEditor!.state.doc.descendants((node, pos) => {
      if (taskTextPos === -1 && node.type.name === "taskItem") {
        taskTextPos = pos + 2;
        return false;
      }
      return true;
    });
    expect(taskTextPos).toBeGreaterThan(0);
    act(() => {
      capturedEditor!.commands.setTextSelection(taskTextPos);
    });

    const convertBtn = await screen.findByRole("button", {
      name: /convert to task/i,
    });
    fireEvent.click(convertBtn);

    await waitFor(() => {
      // Line 0: ---, 1: title: Today, 2: ---, 3: # Today, 4: "", 5: - [ ] Beli domain ...
      expect(tauri.convertToTask).toHaveBeenCalledWith(
        "Daily/2026-12-07.md",
        5,
        "DH1"
      );
      expect(
        useEditorStore.getState().documentsByPath[dailyDoc.relPath]?.baseHash
      ).toBe("DH2");
      expect(container.querySelector("[data-wikilink='true']")?.textContent).toBe(
        "Beli domain"
      );
    });
  });

  it("TiptapEditor opens WikiLinkAutocomplete when typing [[ and inserts node on Enter", async () => {
    const doc = makeDoc({ bodyMarkdown: "" });
    useEditorStore.getState().setActiveDocument(doc);
    vi.mocked(tauri.searchNotes).mockResolvedValue([
      {
        pageId: "p-1",
        relPath: "Notes/AlphaPlan.md",
        title: "Alpha Plan",
        snippetTokens: [],
        score: 10,
      },
      {
        pageId: "p-2",
        relPath: "Projects/BetaPlan.md",
        title: "Beta Plan",
        snippetTokens: [],
        score: 8,
      },
    ]);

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
    const proseMirror = container.querySelector(".ProseMirror") as HTMLElement;
    expect(proseMirror).not.toBeNull();

    act(() => {
      capturedEditor!.commands.insertContent("[[Plan");
    });

    await waitFor(() => {
      expect(tauri.searchNotes).toHaveBeenCalledWith("Plan", null, null, 12);
      expect(screen.getByTestId("wikilink-autocomplete")).toBeInTheDocument();
      expect(screen.getByText("Alpha Plan")).toBeInTheDocument();
      expect(screen.getByText("Beta Plan")).toBeInTheDocument();
    });

    fireEvent.keyDown(proseMirror, { key: "ArrowDown" });
    fireEvent.keyDown(proseMirror, { key: "Enter" });

    await waitFor(() => {
      expect(
        screen.queryByTestId("wikilink-autocomplete")
      ).not.toBeInTheDocument();
      const wikiEl = container.querySelector("[data-wikilink='true']");
      expect(wikiEl).not.toBeNull();
      expect(wikiEl?.getAttribute("data-target")).toBe("Projects/BetaPlan");
      const pending =
        useEditorStore.getState().documentsByPath[doc.relPath]
          ?.pendingBodyMarkdown ?? "";
      expect(pending).toContain("[[Projects/BetaPlan]]");
    });
  });

  it("findTaskItemInfoAtSelection prioritizes hovered task block over cursor selection", async () => {
    const noteBody = "- [ ] Task A\n\nSeparator paragraph\n\n- [ ] Task B";
    const dailyDoc = makeDoc({
      id: "daily-hover",
      relPath: "Daily/HoverTest.md",
      title: "HoverTest",
      bodyMarkdown: noteBody,
      rawContent: `---\ntitle: HoverTest\n---\n${noteBody}`,
      contentHash: "DH1",
    });
    useEditorStore.getState().setActiveDocument(dailyDoc);

    let capturedEditor: Editor | null = null;
    render(
      <TiptapEditor
        relPath={dailyDoc.relPath}
        onEditorReady={(ed) => {
          capturedEditor = ed;
        }}
      />
    );
    await waitFor(() => expect(capturedEditor).not.toBeNull());

    const taskLists: number[] = [];
    const taskItems: number[] = [];
    let paragraphPos = -1;
    capturedEditor!.state.doc.descendants((node, pos) => {
      if (node.type.name === "taskList") taskLists.push(pos);
      if (node.type.name === "taskItem") taskItems.push(pos);
      if (node.type.name === "paragraph" && node.textContent === "Separator paragraph") {
        paragraphPos = pos;
      }
      return true;
    });

    expect(taskLists).toHaveLength(2);
    expect(taskItems).toHaveLength(2);
    expect(paragraphPos).toBeGreaterThanOrEqual(0);

    // Place cursor inside Task A (ordinal 0)
    act(() => {
      capturedEditor!.commands.setTextSelection(taskItems[0] + 2);
    });

    // Without hovered block (or -1), resolves cursor Task A
    expect(findTaskItemInfoAtSelection(capturedEditor!)).toEqual({
      pos: taskItems[0],
      ordinal: 0,
    });
    expect(findTaskItemInfoAtSelection(capturedEditor!, -1)).toEqual({
      pos: taskItems[0],
      ordinal: 0,
    });

    // Hovering Task B (via taskItem, taskList, or inner paragraph) resolves Task B (ordinal 1)
    expect(findTaskItemInfoAtSelection(capturedEditor!, taskItems[1])).toEqual({
      pos: taskItems[1],
      ordinal: 1,
    });
    expect(findTaskItemInfoAtSelection(capturedEditor!, taskLists[1])).toEqual({
      pos: taskItems[1],
      ordinal: 1,
    });
    expect(findTaskItemInfoAtSelection(capturedEditor!, taskItems[1] + 2)).toEqual({
      pos: taskItems[1],
      ordinal: 1,
    });

    // Hovering an unrelated paragraph does not fall back to cursor Task A
    expect(findTaskItemInfoAtSelection(capturedEditor!, paragraphPos)).toBeNull();
  });

  it("SlashMenu exposes Callout & Math Block commands and TiptapEditor edits clicked KaTeX node", async () => {
    const allItems = buildSlashCommands(en);
    const calloutMatches = filterSlashCommands(allItems, "callout");
    expect(calloutMatches).toHaveLength(1);
    expect(calloutMatches[0].id).toBe("callout");

    const mathMatches = filterSlashCommands(allItems, "math");
    expect(mathMatches).toHaveLength(1);
    expect(mathMatches[0].id).toBe("mathBlock");

    const doc = makeDoc({
      bodyMarkdown: "> [!NOTE]\n> Callout body\n\nInline $E = mc^2$ here.",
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

    const calloutEl = container.querySelector('[data-type="callout"][data-callout-type="NOTE"]');
    expect(calloutEl).not.toBeNull();

    const inlineMathEl = container.querySelector('[data-type="inline-math"]') as HTMLElement | null;
    expect(inlineMathEl).not.toBeNull();
    fireEvent.click(inlineMathEl!);

    const mathDialog = await screen.findByTestId("math-editor-popover");
    expect(mathDialog).toBeInTheDocument();

    const textarea = screen.getByRole("textbox", { name: /edit latex/i }) as HTMLTextAreaElement;
    expect(textarea.value).toBe("E = mc^2");
    fireEvent.change(textarea, { target: { value: "a^2 + b^2 = c^2" } });
    fireEvent.click(screen.getByRole("button", { name: /apply/i }));

    await waitFor(() => {
      expect(screen.queryByTestId("math-editor-popover")).not.toBeInTheDocument();
      const pending =
        useEditorStore.getState().documentsByPath[doc.relPath]?.pendingBodyMarkdown ?? "";
      expect(pending).toContain("$a^2 + b^2 = c^2$");
    });

    // Execute Math Block slash command directly on editor
    act(() => {
      const endPos = capturedEditor!.state.doc.content.size;
      capturedEditor!.commands.setTextSelection(endPos);
      mathMatches[0].run(capturedEditor!, { from: endPos, to: endPos });
    });

    await waitFor(() => {
      const pending =
        useEditorStore.getState().documentsByPath[doc.relPath]?.pendingBodyMarkdown ?? "";
      expect(pending).toContain("$$\nE = mc^2\n$$");
    });
  });

  it("switches relPath without crashing on a destroyed editor instance", async () => {
    const docA = makeDoc({
      id: "note-a",
      relPath: "Notes/A.md",
      title: "Note A",
      bodyMarkdown: "Alpha body content",
      contentHash: "HA",
    });
    const docB = makeDoc({
      id: "note-b",
      relPath: "Notes/B.md",
      title: "Note B",
      bodyMarkdown: "Beta body content",
      contentHash: "HB",
    });
    useEditorStore.getState().setActiveDocument(docA);
    useEditorStore.getState().setActiveDocument(docB);

    const { rerender, container } = render(<TiptapEditor relPath={docA.relPath} />);
    await waitFor(() => {
      expect(container.textContent).toContain("Alpha body content");
    });

    rerender(<TiptapEditor relPath={docB.relPath} />);
    await waitFor(() => {
      expect(container.textContent).toContain("Beta body content");
    });
  });
});
