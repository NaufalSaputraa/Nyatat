import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import * as tauri from "../../../lib/tauri";
import { useAiStore } from "../../../stores/aiStore";
import { useEditorStore } from "../../../stores/editorStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import type { AiConfig, AiStreamEvent, NoteDocument } from "../../../types/ipc";
import { AppShell } from "../../layout/AppShell";
import { TiptapEditor } from "../../editor/TiptapEditor";
import { AskAIPanel } from "../AskAIPanel";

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
    aiGetConfig: vi.fn(),
    aiStreamInline: vi.fn(),
    aiAskWorkspace: vi.fn(),
    saveNote: vi.fn(),
    readNote: vi.fn(),
    getBacklinks: vi.fn().mockResolvedValue([]),
    resolveWikilink: vi.fn().mockResolvedValue(null),
    searchNotes: vi.fn().mockResolvedValue([]),
    onIndexProgress: vi.fn().mockResolvedValue(() => {}),
    onTreeUpdated: vi.fn().mockResolvedValue(() => {}),
    onOpenToday: vi.fn().mockResolvedValue(() => {}),
    onReminderDue: vi.fn().mockResolvedValue(() => {}),
  };
});

function makeDoc(overrides: Partial<NoteDocument> = {}): NoteDocument {
  return {
    id: "note-ai-1",
    relPath: "Projects/Spec.md",
    title: "Spec",
    icon: null,
    hasFrontmatter: true,
    frontmatter: { status: "To Do" },
    bodyMarkdown: "Original draft sentence.",
    rawContent: "---\nstatus: To Do\n---\nOriginal draft sentence.",
    contentHash: "H1",
    updatedAt: "2026-12-07T00:00:00Z",
    ...overrides,
  };
}

function makeConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: "gemini",
    endpointUrl: "https://generativelanguage.googleapis.com",
    model: "gemini-2.5-flash",
    localOnlyLock: false,
    hasApiKey: true,
    ...overrides,
  };
}

describe("Task 7: InlineAIMenu & AskAIPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAiStore.getState().reset();
    useEditorStore.getState().reset();
    useWorkspaceStore.getState().reset();
    vi.mocked(tauri.getAppConfig).mockResolvedValue({
      lastWorkspace: null,
      minimizeToTray: true,
      language: "en",
      workspaceConfig: null,
    });
    useWorkspaceStore.setState({
      language: "en",
      workspaceInfo: {
        rootPath: "D:\\Notes",
        name: "Notes",
        totalPages: 2,
        isIndexing: false,
        indexedMs: 4,
      },
      tree: [
        {
          name: "Projects",
          relPath: "Projects",
          isDir: true,
          children: [
            {
              name: "Spec.md",
              relPath: "Projects/Spec.md",
              isDir: false,
            },
            {
              name: "Plan.md",
              relPath: "Projects/Plan.md",
              isDir: false,
            },
          ],
        },
      ],
    });
  });

  it("test_ask_ai_defaults_rag_off_for_cloud_and_on_for_ollama_or_local_lock", async () => {
    // 1. Gemini cloud without localOnlyLock -> RAG defaults OFF
    useAiStore.setState({ config: makeConfig({ provider: "gemini", localOnlyLock: false }) });
    useEditorStore.getState().setActiveDocument(makeDoc());

    vi.mocked(tauri.aiAskWorkspace).mockImplementation(async (params) => {
      const events: AiStreamEvent[] = [
        { event: "delta", data: { text: "Safe answer " } },
        { event: "delta", data: { text: "<script>alert(1)</script>" } },
        { event: "done", data: { fullText: "Safe answer <script>alert(1)</script>" } },
      ];
      events.forEach((ev) => params.onEvent(ev));
    });

    const { rerender, unmount } = render(
      <AskAIPanel isOpen={true} onClose={vi.fn()} />
    );

    const ragToggle = screen.getByRole("checkbox", {
      name: /search entire workspace/i,
    }) as HTMLInputElement;
    expect(ragToggle.checked).toBe(false);

    // Opt-in context chip via + Active Note
    const addActiveBtn = screen.getByRole("button", { name: /\+ active note/i });
    fireEvent.click(addActiveBtn);
    expect(screen.getByText("Projects/Spec.md")).toBeInTheDocument();

    const queryInput = screen.getByLabelText(/ask a question/i);
    fireEvent.change(queryInput, { target: { value: "Summarize this spec" } });
    fireEvent.click(screen.getByRole("button", { name: /^ask$/i }));

    await waitFor(() => {
      expect(tauri.aiAskWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({
          query: "Summarize this spec",
          contextRelPaths: ["Projects/Spec.md"],
          useWorkspaceRag: false,
        })
      );
      // Plain React rendering: script tag is visible as literal text, never injected
      expect(
        screen.getByText("Safe answer <script>alert(1)</script>")
      ).toBeInTheDocument();
    });

    unmount();

    // 2. OpenAI cloud without localOnlyLock -> RAG defaults OFF
    useAiStore.setState({
      config: makeConfig({
        provider: "openai",
        endpointUrl: "https://api.openai.com",
        model: "gpt-4o-mini",
        localOnlyLock: false,
      }),
    });
    const openaiRender = render(<AskAIPanel isOpen={true} onClose={vi.fn()} />);
    const openaiRagToggle = screen.getByRole("checkbox", {
      name: /search entire workspace/i,
    }) as HTMLInputElement;
    expect(openaiRagToggle.checked).toBe(false);
    openaiRender.unmount();

    // 3. Ollama -> RAG defaults ON
    useAiStore.setState({
      config: makeConfig({
        provider: "ollama",
        endpointUrl: "http://127.0.0.1:11434",
        model: "llama3.2",
        localOnlyLock: false,
      }),
    });
    const ollamaRender = render(<AskAIPanel isOpen={true} onClose={vi.fn()} />);
    const ollamaRagToggle = screen.getByRole("checkbox", {
      name: /search entire workspace/i,
    }) as HTMLInputElement;
    expect(ollamaRagToggle.checked).toBe(true);
    ollamaRender.unmount();

    // 4. Gemini with localOnlyLock === true -> RAG defaults ON
    useAiStore.setState({
      config: makeConfig({
        provider: "gemini",
        localOnlyLock: true,
      }),
    });
    render(<AskAIPanel isOpen={true} onClose={vi.fn()} />);
    const lockedRagToggle = screen.getByRole("checkbox", {
      name: /search entire workspace/i,
    }) as HTMLInputElement;
    expect(lockedRagToggle.checked).toBe(true);

    // Also verify NETWORK_BLOCKED / IGNORED_PATH error displays via role="alert"
    vi.mocked(tauri.aiAskWorkspace).mockImplementationOnce(async (params) => {
      params.onEvent({
        event: "error",
        data: {
          error: {
            code: "NETWORK_BLOCKED",
            message: "Non-loopback AI endpoint blocked while Local-Only Lock is enabled",
          },
        },
      });
    });

    const lockedQuery = screen.getByLabelText(/ask a question/i);
    fireEvent.change(lockedQuery, { target: { value: "Search notes" } });
    fireEvent.click(screen.getByRole("button", { name: /^ask$/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/NETWORK_BLOCKED/);
    });
    void rerender;
  });

  it("test_inline_ai_streams_diff_preview_and_applies_safely", async () => {
    const doc = makeDoc();
    useEditorStore.getState().setActiveDocument(doc);

    vi.mocked(tauri.saveNote).mockResolvedValueOnce({
      contentHash: "H2",
      updatedAt: "2026-12-07T00:05:00Z",
      id: "note-ai-1",
    });

    let emitStream!: (ev: AiStreamEvent) => void;
    let resolveStream!: () => void;
    vi.mocked(tauri.aiStreamInline).mockImplementationOnce(async (params) => {
      emitStream = params.onEvent;
      await new Promise<void>((resolve) => {
        resolveStream = resolve;
      });
    });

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

    // Select the text inside the editor paragraph
    act(() => {
      const endPos = capturedEditor!.state.doc.content.size;
      capturedEditor!.commands.setTextSelection({ from: 1, to: endPos - 1 });
    });

    // Click the inline AI selection button
    const inlineAiBtn = await screen.findByRole("button", { name: /ask ai/i });
    fireEvent.click(inlineAiBtn);

    const dialog = await screen.findByTestId("inline-ai-menu");
    expect(dialog).toBeInTheDocument();

    const promptInput = screen.getByLabelText(/ai instruction/i);
    fireEvent.change(promptInput, { target: { value: "Make this concise" } });
    fireEvent.click(screen.getByRole("button", { name: /^generate$/i }));

    await waitFor(() => {
      expect(tauri.aiStreamInline).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: "Make this concise",
          selection: "Original draft sentence.",
          noteRelPath: "Projects/Spec.md",
        })
      );
    });

    // Stream delta chunks into Diff Preview without mutating the editor yet
    act(() => {
      emitStream({ event: "delta", data: { text: "Concise " } });
      emitStream({ event: "delta", data: { text: "revised sentence." } });
    });

    const diffPreview = await screen.findByTestId("inline-ai-diff-preview");
    expect(diffPreview).toHaveTextContent("Original draft sentence.");
    expect(diffPreview).toHaveTextContent("Concise revised sentence.");

    // Document must NOT be mutated before explicit Apply
    expect(container.querySelector(".ProseMirror")?.textContent).toBe(
      "Original draft sentence."
    );
    expect(tauri.saveNote).not.toHaveBeenCalled();

    // Finish stream
    act(() => {
      emitStream({
        event: "done",
        data: { fullText: "Concise revised sentence." },
      });
      resolveStream();
    });

    const applyBtn = await screen.findByRole("button", { name: /^apply$/i });
    await waitFor(() => expect(applyBtn).not.toBeDisabled());

    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")?.textContent).toBe(
        "Concise revised sentence."
      );
      expect(tauri.saveNote).toHaveBeenCalledWith(
        "Projects/Spec.md",
        "H1",
        expect.objectContaining({
          bodyMarkdown: "Concise revised sentence.",
          snapshotReason: "pre_ai",
        })
      );
    });
  });

  it("opens InlineAIMenu via /ai slash command and discards on Escape without mutating", async () => {
    const doc = makeDoc({ bodyMarkdown: "Initial line" });
    useEditorStore.getState().setActiveDocument(doc);

    vi.mocked(tauri.aiStreamInline).mockImplementationOnce(async (params) => {
      params.onEvent({ event: "delta", data: { text: "Generated idea" } });
      params.onEvent({ event: "done", data: { fullText: "Generated idea" } });
    });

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

    act(() => {
      const endPos = capturedEditor!.state.doc.content.size - 1;
      capturedEditor!
        .chain()
        .setTextSelection(endPos)
        .splitBlock()
        .insertContent("/ai")
        .run();
    });

    const aiOption = await screen.findByRole("option", { name: /ask ai/i });
    fireEvent.mouseDown(aiOption);

    expect(await screen.findByTestId("inline-ai-menu")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^summarize$/i }));
    await waitFor(() => {
      expect(screen.getByTestId("inline-ai-diff-preview")).toHaveTextContent(
        "Generated idea"
      );
    });

    // Escape closes without applying generated text
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("inline-ai-menu")).not.toBeInTheDocument();
    });
    expect(container.querySelector(".ProseMirror")?.textContent).toBe(
      "Initial line"
    );
    expect(tauri.saveNote).not.toHaveBeenCalled();
  });

  it("supports @Note and @Folder opt-in chips, IGNORED_PATH alert, and TopBar drawer toggle", async () => {
    useAiStore.setState({ config: makeConfig() });

    vi.mocked(tauri.aiAskWorkspace).mockImplementationOnce(async (params) => {
      params.onEvent({
        event: "error",
        data: {
          error: {
            code: "IGNORED_PATH",
            message: "Context path '.nyatat' is ignored by .nyatatignore",
          },
        },
      });
    });

    render(<AppShell />);
    await waitFor(() => expect(tauri.getAppConfig).toHaveBeenCalled());

    const toggleBtn = screen.getByTestId("topbar-ask-ai-button");
    fireEvent.click(toggleBtn);

    expect(await screen.findByTestId("ask-ai-panel")).toBeInTheDocument();

    // Add via @Note picker
    fireEvent.click(screen.getByRole("button", { name: /@note/i }));
    fireEvent.click(screen.getByRole("option", { name: "Projects/Plan.md" }));
    expect(screen.getByText("Projects/Plan.md")).toBeInTheDocument();

    // Add via @Folder picker
    fireEvent.click(screen.getByRole("button", { name: /@folder/i }));
    fireEvent.click(screen.getByRole("option", { name: "Projects" }));
    expect(screen.getByText("Projects")).toBeInTheDocument();

    // Remove the @Note chip
    fireEvent.click(
      screen.getByRole("button", { name: /remove context projects\/plan\.md/i })
    );
    expect(screen.queryByText("Projects/Plan.md")).not.toBeInTheDocument();

    // Submit query with only "Projects" folder chip remaining
    const queryInput = screen.getByLabelText(/ask a question/i);
    fireEvent.change(queryInput, { target: { value: "Review folder" } });
    fireEvent.click(screen.getByRole("button", { name: /^ask$/i }));

    await waitFor(() => {
      expect(tauri.aiAskWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({
          query: "Review folder",
          contextRelPaths: ["Projects"],
          useWorkspaceRag: false,
        })
      );
      expect(screen.getByRole("alert")).toHaveTextContent(/IGNORED_PATH/);
    });
  });

  it("keeps InlineAIMenu open and surfaces save errors when saveNowWithReason fails", async () => {
    const doc = makeDoc({ bodyMarkdown: "Original draft sentence." });
    useEditorStore.getState().setActiveDocument(doc);

    vi.mocked(tauri.aiStreamInline).mockImplementationOnce(async (params) => {
      params.onEvent({ event: "delta", data: { text: "Revised sentence." } });
      params.onEvent({ event: "done", data: { fullText: "Revised sentence." } });
    });

    vi.mocked(tauri.saveNote)
      .mockRejectedValueOnce({
        code: "IO_ERROR",
        message: "Disk temporarily locked",
      })
      .mockResolvedValueOnce({
        contentHash: "H2",
        updatedAt: "2026-12-07T00:05:00Z",
        id: "note-ai-1",
      });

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

    act(() => {
      const endPos = capturedEditor!.state.doc.content.size;
      capturedEditor!.commands.setTextSelection({ from: 1, to: endPos - 1 });
    });

    fireEvent.click(await screen.findByRole("button", { name: /ask ai/i }));
    const promptInput = screen.getByLabelText(/ai instruction/i);
    fireEvent.change(promptInput, { target: { value: "Polish" } });
    fireEvent.click(screen.getByRole("button", { name: /^generate$/i }));

    const applyBtn = await screen.findByRole("button", { name: /^apply$/i });
    await waitFor(() => expect(applyBtn).not.toBeDisabled());
    fireEvent.click(applyBtn);

    // InlineAIMenu must stay open and show the save error via role="alert"
    await waitFor(() => {
      expect(screen.getByTestId("inline-ai-menu")).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent(
        /IO_ERROR.*Disk temporarily locked/
      );
    });

    // Retrying Apply succeeds and closes InlineAIMenu without mangling surrounding text
    fireEvent.click(screen.getByRole("button", { name: /^apply$/i }));
    await waitFor(() => {
      expect(screen.queryByTestId("inline-ai-menu")).not.toBeInTheDocument();
      expect(container.querySelector(".ProseMirror")?.textContent).toBe(
        "Revised sentence."
      );
    });
  });
});
