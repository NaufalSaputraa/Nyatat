import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "../../../App";
import { useEditorStore } from "../../../stores/editorStore";
import { useTaskStore } from "../../../stores/taskStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import * as tauri from "../../../lib/tauri";
import type { NoteDocument, SearchHit, SmartInputPreview } from "../../../types/ipc";
import { SmartInputModal } from "../SmartInputModal";

type CloseRequestedHandler = (event: {
  preventDefault: () => void;
  isPreventDefault: () => boolean;
}) => Promise<void> | void;

const mockHide = vi.fn().mockResolvedValue(undefined);
const mockDestroy = vi.fn().mockResolvedValue(undefined);
const mockClose = vi.fn().mockResolvedValue(undefined);
let registeredCloseHandler: CloseRequestedHandler | null = null;
const mockOnCloseRequested = vi.fn(async (handler: CloseRequestedHandler) => {
  registeredCloseHandler = handler;
  return () => {
    if (registeredCloseHandler === handler) {
      registeredCloseHandler = null;
    }
  };
});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: vi.fn(() => ({
    onCloseRequested: mockOnCloseRequested,
    hide: mockHide,
    destroy: mockDestroy,
    close: mockClose,
  })),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../../../lib/tauri", async () => {
  const actual = await vi.importActual<typeof import("../../../lib/tauri")>(
    "../../../lib/tauri"
  );
  return {
    ...actual,
    getAppConfig: vi.fn(),
    getWorkspaceTree: vi.fn().mockResolvedValue([]),
    listAllTasks: vi.fn().mockResolvedValue([]),
    parseSmartInput: vi.fn(),
    aiParseSmartInput: vi.fn(),
    smartCapture: vi.fn(),
    searchNotes: vi.fn(),
    saveNote: vi.fn(),
    readNote: vi.fn(),
    createNote: vi.fn(),
    openDailyNote: vi.fn(),
  };
});

function makeDoc(overrides: Partial<NoteDocument> = {}): NoteDocument {
  return {
    id: "note-1",
    relPath: "Notes/Draft.md",
    title: "Draft",
    icon: null,
    hasFrontmatter: false,
    frontmatter: {},
    bodyMarkdown: "Initial body",
    rawContent: "Initial body",
    contentHash: "HASH-1",
    updatedAt: "2026-12-07T00:00:00Z",
    ...overrides,
  };
}

describe("Task 9: SmartInputModal, Global Shortcuts, and onCloseRequested Flush", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registeredCloseHandler = null;
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};

    useEditorStore.getState().reset();
    useTaskStore.getState().reset();
    useWorkspaceStore.getState().reset();
    useWorkspaceStore.setState({
      language: "en",
      minimizeToTray: true,
    });

    vi.mocked(tauri.getAppConfig).mockResolvedValue({
      lastWorkspace: null,
      minimizeToTray: true,
      language: "en",
      workspaceConfig: null,
    });
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("test_smart_input_renders_clickable_preview_chips_and_submits", async () => {
    const parsedPreview: SmartInputPreview = {
      kind: "reminder",
      title: "Bayar kos",
      dueDate: "2026-12-08",
      reminderAt: "2026-12-08T02:00:00Z",
      priority: "high",
      tags: ["keuangan"],
      targetFolder: "Tasks",
    };

    vi.mocked(tauri.parseSmartInput).mockResolvedValue(parsedPreview);
    vi.mocked(tauri.smartCapture).mockResolvedValue({
      createdPaths: ["Tasks/Bayar kos.md"],
    });

    const onClose = vi.fn();
    render(<SmartInputModal isOpen={true} onClose={onClose} />);

    const input = screen.getByRole("textbox", { name: /smart input/i });
    fireEvent.change(input, {
      target: { value: "ingatkan bayar kos besok jam 09:00 !!! #keuangan" },
    });

    await waitFor(() =>
      expect(tauri.parseSmartInput).toHaveBeenCalledWith(
        "ingatkan bayar kos besok jam 09:00 !!! #keuangan"
      )
    );

    const reminderChip = await screen.findByRole("button", { name: /reminder/i });
    expect(reminderChip).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /high/i })).toBeInTheDocument();
    expect(screen.getByText("#keuangan")).toBeInTheDocument();

    const taskChip = screen.getByRole("button", { name: /^task$/i });
    fireEvent.click(taskChip);
    expect(taskChip).toHaveAttribute("aria-pressed", "true");

    const submitButton = screen.getByRole("button", { name: /capture|save|create/i });
    fireEvent.click(submitButton);

    await waitFor(() =>
      expect(tauri.smartCapture).toHaveBeenCalledWith([
        {
          ...parsedPreview,
          kind: "task",
        },
      ])
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(tauri.getWorkspaceTree).toHaveBeenCalled();
    expect(tauri.listAllTasks).toHaveBeenCalled();
  });

  it("test_on_close_requested_flushes_dirty_editor", async () => {
    let resolveSave!: (value: {
      contentHash: string;
      updatedAt: string;
      id: string;
    }) => void;
    vi.mocked(tauri.saveNote).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        })
    );

    render(<App />);

    await waitFor(() => expect(mockOnCloseRequested).toHaveBeenCalledTimes(1));
    expect(registeredCloseHandler).not.toBeNull();

    const doc = makeDoc();
    act(() => {
      useEditorStore.getState().setActiveDocument(doc);
      useEditorStore.getState().scheduleSaveNote(doc.relPath, {
        bodyMarkdown: "Unsaved changes before close",
      });
    });
    expect(useEditorStore.getState().isDirty).toBe(true);

    let prevented = false;
    const closeEvent = {
      preventDefault: () => {
        prevented = true;
      },
      isPreventDefault: () => prevented,
    };

    let closePromise!: Promise<void>;
    act(() => {
      closePromise = Promise.resolve(registeredCloseHandler!(closeEvent));
    });

    expect(prevented).toBe(true);
    expect(tauri.saveNote).toHaveBeenCalledWith(doc.relPath, "HASH-1", {
      bodyMarkdown: "Unsaved changes before close",
    });
    expect(mockHide).not.toHaveBeenCalled();

    await act(async () => {
      resolveSave({
        contentHash: "HASH-2",
        updatedAt: "2026-12-07T01:00:00Z",
        id: "note-1",
      });
      await closePromise;
    });

    expect(useEditorStore.getState().isDirty).toBe(false);
    expect(mockHide).toHaveBeenCalledTimes(1);
    expect(mockDestroy).not.toHaveBeenCalled();

    // Also verify minimizeToTray=false destroys window cleanly after flush
    vi.mocked(tauri.saveNote).mockResolvedValueOnce({
      contentHash: "HASH-3",
      updatedAt: "2026-12-07T01:05:00Z",
      id: "note-1",
    });
    act(() => {
      useWorkspaceStore.setState({ minimizeToTray: false });
      useEditorStore.getState().scheduleSaveNote(doc.relPath, {
        bodyMarkdown: "Unsaved before full exit",
      });
    });

    let preventedExit = false;
    await act(async () => {
      await registeredCloseHandler!({
        preventDefault: () => {
          preventedExit = true;
        },
        isPreventDefault: () => preventedExit,
      });
    });
    expect(preventedExit).toBe(true);
    expect(mockDestroy).toHaveBeenCalledTimes(1);
  });

  it("opens SmartInput via Ctrl+Shift+Space and Command Palette via Ctrl+K with XSS-safe snippets", async () => {
    const hits: SearchHit[] = [
      {
        pageId: "p1",
        relPath: "Notes/Security.md",
        title: "Security Notes",
        snippetTokens: [
          { text: "Check ", highlight: false },
          { text: "<script>alert(1)</script>", highlight: true },
          { text: " handling", highlight: false },
        ],
        score: 1.0,
      },
    ];
    vi.mocked(tauri.searchNotes).mockResolvedValue(hits);
    vi.mocked(tauri.readNote).mockResolvedValue(
      makeDoc({ relPath: "Notes/Security.md", title: "Security Notes" })
    );

    render(<App />);
    await waitFor(() => expect(tauri.getAppConfig).toHaveBeenCalled());

    fireEvent.keyDown(window, { key: " ", code: "Space", ctrlKey: true, shiftKey: true });
    expect(
      await screen.findByRole("dialog", { name: /smart input/i })
    ).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /smart input/i })).not.toBeInTheDocument()
    );

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const searchInput = await screen.findByRole("textbox", { name: /search/i });
    fireEvent.change(searchInput, { target: { value: "script" } });

    await waitFor(() =>
      expect(tauri.searchNotes).toHaveBeenCalledWith("script", null, null, 30)
    );
    const markEl = await screen.findByText("<script>alert(1)</script>");
    expect(markEl.tagName).toBe("MARK");
  });

  it("ignores invalid datetime-local edits in SmartInputModal without throwing", async () => {
    const parsedPreview: SmartInputPreview = {
      kind: "reminder",
      title: "Pay rent",
      dueDate: "2026-12-08",
      reminderAt: "2026-12-08T02:00:00Z",
      priority: null,
      tags: [],
      targetFolder: "Tasks",
    };
    vi.mocked(tauri.parseSmartInput).mockResolvedValue(parsedPreview);
    vi.mocked(tauri.smartCapture).mockResolvedValue({
      createdPaths: ["Tasks/Pay rent.md"],
    });

    const onClose = vi.fn();
    render(<SmartInputModal isOpen={true} onClose={onClose} />);

    const input = screen.getByRole("textbox", { name: /smart input/i });
    fireEvent.change(input, { target: { value: "Pay rent tomorrow" } });

    const dateChip = await screen.findByRole("button", { name: /due date/i });
    fireEvent.click(dateChip);

    const reminderInput = screen.getByLabelText(/reminder/i);
    expect(() =>
      fireEvent.change(reminderInput, { target: { value: "not-a-valid-date" } })
    ).not.toThrow();

    // Clearing the reminder input resets reminderAt to null cleanly
    fireEvent.change(reminderInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /capture|save|create/i }));

    await waitFor(() =>
      expect(tauri.smartCapture).toHaveBeenCalledWith([
        expect.objectContaining({ reminderAt: null }),
      ])
    );
  });

  it("isolates SmartInputModal render crashes inside App ErrorBoundary without crashing AppShell", async () => {
    const malformedPreview = {
      kind: "task",
      title: "Corrupted preview",
      dueDate: null,
      reminderAt: null,
      priority: null,
      tags: null,
      targetFolder: "Tasks",
    } as unknown as SmartInputPreview;
    vi.mocked(tauri.parseSmartInput).mockResolvedValueOnce(malformedPreview);

    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<App />);
    await waitFor(() => expect(tauri.getAppConfig).toHaveBeenCalled());

    fireEvent.keyDown(window, {
      key: " ",
      code: "Space",
      ctrlKey: true,
      shiftKey: true,
    });
    const input = await screen.findByRole("textbox", { name: /smart input/i });
    fireEvent.change(input, { target: { value: "trigger malformed preview" } });

    const alerts = await screen.findAllByRole("alert");
    expect(alerts.some((el) => /smart input/i.test(el.textContent ?? ""))).toBe(true);
    // Main AppShell welcome UI remains mounted and unaffected
    expect(screen.getByRole("button", { name: /choose folder/i })).toBeInTheDocument();
    consoleSpy.mockRestore();
  });

  it("test_smart_input_tier2_ai_parse_multi_card_capture", async () => {
    const singlePreview: SmartInputPreview = {
      kind: "task",
      title: "Buy groceries and email team",
      dueDate: null,
      reminderAt: null,
      priority: null,
      tags: [],
      targetFolder: "Tasks",
    };
    const aiParsedItems: SmartInputPreview[] = [
      {
        kind: "task",
        title: "Buy groceries",
        dueDate: "2026-12-08",
        reminderAt: null,
        priority: "medium",
        tags: ["errands"],
        targetFolder: "Tasks",
      },
      {
        kind: "reminder",
        title: "Email team about release",
        dueDate: "2026-12-08",
        reminderAt: "2026-12-08T09:00:00Z",
        priority: "high",
        tags: ["work"],
        targetFolder: "Inbox",
      },
    ];

    vi.mocked(tauri.parseSmartInput).mockResolvedValue(singlePreview);
    vi.mocked(tauri.aiParseSmartInput).mockResolvedValue(aiParsedItems);
    vi.mocked(tauri.smartCapture).mockResolvedValue({
      createdPaths: ["Inbox/Email team about release.md"],
    });

    const onClose = vi.fn();
    render(<SmartInputModal isOpen={true} onClose={onClose} />);

    const input = screen.getByRole("textbox", { name: /smart input/i });
    fireEvent.change(input, {
      target: { value: "Buy groceries tomorrow and remind me to email team at 9am" },
    });

    await waitFor(() =>
      expect(tauri.parseSmartInput).toHaveBeenCalled()
    );

    const aiParseBtn = screen.getByRole("button", { name: /ai parse/i });
    fireEvent.click(aiParseBtn);

    await waitFor(() =>
      expect(tauri.aiParseSmartInput).toHaveBeenCalledWith(
        "Buy groceries tomorrow and remind me to email team at 9am"
      )
    );

    // Both parsed cards are rendered with checkboxes checked by default
    const checkboxes = await screen.findAllByRole("checkbox");
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]).toBeChecked();
    expect(checkboxes[1]).toBeChecked();
    expect(screen.getByText("Buy groceries")).toBeInTheDocument();
    expect(screen.getByText("Email team about release")).toBeInTheDocument();

    // Uncheck the first card; only the second card should be submitted
    fireEvent.click(checkboxes[0]);
    expect(checkboxes[0]).not.toBeChecked();
    expect(checkboxes[1]).toBeChecked();

    const submitButton = screen.getByRole("button", { name: /capture|save|create/i });
    fireEvent.click(submitButton);

    await waitFor(() =>
      expect(tauri.smartCapture).toHaveBeenCalledWith([aiParsedItems[1]])
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("triggers Tier-2 AI Parse via Tab key, allows editing chips, and surfaces NETWORK_BLOCKED errors", async () => {
    const aiParsedItems: SmartInputPreview[] = [
      {
        kind: "task",
        title: "Write release notes",
        dueDate: null,
        reminderAt: null,
        priority: "low",
        tags: [],
        targetFolder: "Tasks",
      },
    ];

    vi.mocked(tauri.parseSmartInput).mockResolvedValue(aiParsedItems[0]);
    vi.mocked(tauri.aiParseSmartInput)
      .mockRejectedValueOnce({
        code: "NETWORK_BLOCKED",
        message: "Blocked non-loopback endpoint while Local-Only Lock is active",
      })
      .mockResolvedValueOnce(aiParsedItems);
    vi.mocked(tauri.smartCapture).mockResolvedValue({
      createdPaths: ["Inbox/Write release notes.md"],
    });

    const onClose = vi.fn();
    render(<SmartInputModal isOpen={true} onClose={onClose} />);

    const input = screen.getByRole("textbox", { name: /smart input/i });
    fireEvent.change(input, { target: { value: "Write release notes" } });
    await waitFor(() => expect(tauri.parseSmartInput).toHaveBeenCalled());

    // Press Tab -> triggers aiParseSmartInput; first call returns NETWORK_BLOCKED
    fireEvent.keyDown(input, { key: "Tab" });
    await waitFor(() => expect(tauri.aiParseSmartInput).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("alert")).toHaveTextContent("NETWORK_BLOCKED");

    // Press Tab again -> succeeds and opens Tier-2 card
    fireEvent.keyDown(input, { key: "Tab" });
    await waitFor(() => expect(tauri.aiParseSmartInput).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Write release notes")).toBeInTheDocument();

    // Edit kind -> note (also updates default folder to Inbox), and cycle priority low -> null
    fireEvent.click(screen.getByRole("button", { name: /^note$/i }));
    fireEvent.click(screen.getByRole("button", { name: /priority: low/i }));

    // Edit targetFolder via folder chip
    fireEvent.click(screen.getByRole("button", { name: /folder: inbox/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Daily$/i }));

    fireEvent.click(screen.getByRole("button", { name: /capture selected/i }));

    await waitFor(() =>
      expect(tauri.smartCapture).toHaveBeenCalledWith([
        {
          ...aiParsedItems[0],
          kind: "note",
          priority: null,
          targetFolder: "Daily",
        },
      ])
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("test_typing_while_ai_parse_pending_unlocks_isAiParsing_and_allows_capture", async () => {
    let resolveAiParse!: (value: SmartInputPreview[]) => void;
    vi.mocked(tauri.aiParseSmartInput).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAiParse = resolve;
        })
    );
    const firstPreview: SmartInputPreview = {
      kind: "task",
      title: "Initial task",
      dueDate: null,
      reminderAt: null,
      priority: null,
      tags: [],
      targetFolder: "Tasks",
    };
    const editedPreview: SmartInputPreview = {
      kind: "task",
      title: "Edited task",
      dueDate: null,
      reminderAt: null,
      priority: null,
      tags: [],
      targetFolder: "Tasks",
    };
    vi.mocked(tauri.parseSmartInput)
      .mockResolvedValueOnce(firstPreview)
      .mockResolvedValueOnce(editedPreview);
    vi.mocked(tauri.smartCapture).mockResolvedValueOnce({
      createdPaths: ["Tasks/Edited task.md"],
    });

    const onClose = vi.fn();
    render(<SmartInputModal isOpen={true} onClose={onClose} />);

    const input = screen.getByRole("textbox", { name: /smart input/i });
    fireEvent.change(input, { target: { value: "Initial task" } });
    await waitFor(() => expect(tauri.parseSmartInput).toHaveBeenCalledTimes(1));

    // Trigger AI parse (remains pending)
    fireEvent.click(screen.getByRole("button", { name: /ai parse/i }));
    await waitFor(() => expect(tauri.aiParseSmartInput).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: /parsing with ai/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^capture$/i })).toBeDisabled();

    // Edit text while AI parse is still pending -> must unlock immediately
    fireEvent.change(input, { target: { value: "Edited task" } });
    await waitFor(() => expect(tauri.parseSmartInput).toHaveBeenCalledTimes(2));

    expect(screen.getByRole("button", { name: /ai parse/i })).toBeEnabled();
    const submitBtn = screen.getByRole("button", { name: /^capture$/i });
    expect(submitBtn).toBeEnabled();

    // Resolve stale AI parse after text edit -> must stay in Tier-1 and remain unlocked
    await act(async () => {
      resolveAiParse([
        {
          kind: "note",
          title: "Stale AI item",
          dueDate: null,
          reminderAt: null,
          priority: null,
          tags: [],
          targetFolder: "Inbox",
        },
      ]);
    });
    expect(screen.queryByText("Stale AI item")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^capture$/i })).toBeEnabled();

    fireEvent.click(submitBtn);
    await waitFor(() =>
      expect(tauri.smartCapture).toHaveBeenCalledWith([editedPreview])
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("test_tab_does_not_intercept_or_retrigger_when_tier2_cards_are_open", async () => {
    const aiParsedItems: SmartInputPreview[] = [
      {
        kind: "task",
        title: "Review PR",
        dueDate: null,
        reminderAt: null,
        priority: null,
        tags: [],
        targetFolder: "Tasks",
      },
    ];
    vi.mocked(tauri.parseSmartInput).mockResolvedValue(aiParsedItems[0]);
    vi.mocked(tauri.aiParseSmartInput).mockResolvedValue(aiParsedItems);

    render(<SmartInputModal isOpen={true} onClose={vi.fn()} />);

    const input = screen.getByRole("textbox", { name: /smart input/i });
    fireEvent.change(input, { target: { value: "Review PR" } });
    await waitFor(() => expect(tauri.parseSmartInput).toHaveBeenCalled());

    // First Tab triggers Tier-2 AI parse and prevents default focus jump
    const firstTabEvent = createEvent.keyDown(input, { key: "Tab" });
    fireEvent(input, firstTabEvent);
    expect(firstTabEvent.defaultPrevented).toBe(true);

    await waitFor(() => expect(tauri.aiParseSmartInput).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Review PR")).toBeInTheDocument();

    // Subsequent Tab when Tier-2 cards are open must NOT preventDefault or re-trigger AI parse
    const secondTabEvent = createEvent.keyDown(input, { key: "Tab" });
    fireEvent(input, secondTabEvent);
    expect(secondTabEvent.defaultPrevented).toBe(false);
    expect(tauri.aiParseSmartInput).toHaveBeenCalledTimes(1);
  });
});
