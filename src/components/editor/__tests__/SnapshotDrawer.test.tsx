import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as tauri from "../../../lib/tauri";
import { useEditorStore } from "../../../stores/editorStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import type { NoteDocument, SnapshotDiff, SnapshotEntry } from "../../../types/ipc";
import { SnapshotDrawer } from "../SnapshotDrawer";
import { TiptapEditor } from "../TiptapEditor";

vi.mock("../../../lib/tauri", async () => {
  const actual = await vi.importActual<typeof import("../../../lib/tauri")>(
    "../../../lib/tauri"
  );
  return {
    ...actual,
    listSnapshots: vi.fn(),
    diffSnapshot: vi.fn(),
    restoreSnapshot: vi.fn(),
    saveNote: vi.fn(),
    readNote: vi.fn(),
    getWorkspaceTree: vi.fn().mockResolvedValue([]),
    getBacklinks: vi.fn().mockResolvedValue([]),
    resolveWikilink: vi.fn().mockResolvedValue(null),
    searchNotes: vi.fn().mockResolvedValue([]),
  };
});

function makeDoc(overrides: Partial<NoteDocument> = {}): NoteDocument {
  return {
    id: "note-1",
    relPath: "Projects/Alpha.md",
    title: "Alpha",
    icon: null,
    hasFrontmatter: true,
    frontmatter: { status: "To Do" },
    bodyMarkdown: "Current content",
    rawContent: "---\nstatus: To Do\n---\nCurrent content",
    contentHash: "H1",
    updatedAt: "2026-12-07T10:00:00Z",
    ...overrides,
  };
}

describe("SnapshotDrawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.getState().reset();
    useWorkspaceStore.getState().reset();
    useWorkspaceStore.setState({ language: "en" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("test_snapshot_drawer_displays_diff_and_restores_safely", async () => {
    const doc = makeDoc();
    useEditorStore.getState().setActiveDocument(doc);

    const snapshots: SnapshotEntry[] = [
      {
        snapshotId: "snap-1",
        createdAt: "2026-12-07T09:50:00Z",
        reason: "periodic",
        sizeBytes: 512,
      },
      {
        snapshotId: "snap-2",
        createdAt: "2026-12-07T09:30:00Z",
        reason: "pre_ai",
        sizeBytes: 1536,
      },
    ];

    const diff1: SnapshotDiff = {
      snapshotId: "snap-1",
      lines: [{ kind: "equal", text: "Latest auto snapshot" }],
    };
    const diff2: SnapshotDiff = {
      snapshotId: "snap-2",
      lines: [
        { kind: "equal", text: "Unchanged line" },
        { kind: "delete", text: "Old <script>alert(1)</script> line" },
        { kind: "insert", text: "New restored line" },
      ],
    };

    const restoredDoc = makeDoc({
      bodyMarkdown: "Restored body from snap-2",
      rawContent: "---\nstatus: To Do\n---\nRestored body from snap-2",
      contentHash: "H_RESTORED",
      updatedAt: "2026-12-07T10:05:00Z",
    });

    vi.mocked(tauri.listSnapshots).mockResolvedValueOnce(snapshots);
    vi.mocked(tauri.diffSnapshot).mockImplementation(async (_rel, id) =>
      id === "snap-2" ? diff2 : diff1
    );
    vi.mocked(tauri.restoreSnapshot).mockResolvedValueOnce(restoredDoc);

    const onClose = vi.fn();
    const { container } = render(
      <SnapshotDrawer
        isOpen
        relPath="Projects/Alpha.md"
        onClose={onClose}
      />
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");

    await waitFor(() => {
      expect(tauri.listSnapshots).toHaveBeenCalledWith("Projects/Alpha.md");
      expect(screen.getByText("Auto")).toBeInTheDocument();
      expect(screen.getByText("Before AI")).toBeInTheDocument();
    });

    const snap2Button = screen.getByRole("button", { name: /Before AI/i });
    fireEvent.click(snap2Button);

    await waitFor(() => {
      expect(tauri.diffSnapshot).toHaveBeenCalledWith(
        "Projects/Alpha.md",
        "snap-2"
      );
      expect(screen.getByText(/Unchanged line/)).toBeInTheDocument();
      expect(
        screen.getByText(/Old <script>alert\(1\)<\/script> line/)
      ).toBeInTheDocument();
      expect(screen.getByText(/New restored line/)).toBeInTheDocument();
    });

    // Ensure no script tag was injected into the DOM
    expect(container.querySelector("script")).toBeNull();

    const restoreButton = screen.getByRole("button", { name: /^restore$/i });
    fireEvent.click(restoreButton);

    await waitFor(() => {
      expect(tauri.restoreSnapshot).toHaveBeenCalledWith(
        "Projects/Alpha.md",
        "snap-2",
        "H1"
      );
      const session = useEditorStore.getState().documentsByPath["Projects/Alpha.md"];
      expect(session?.document.bodyMarkdown).toBe("Restored body from snap-2");
      expect(session?.baseHash).toBe("H_RESTORED");
      expect(session?.isDirty).toBe(false);
      expect(session?.conflict).toBeNull();
      expect(session?.revision).toBe(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("flushes pending dirty save before restoring and closes on Escape", async () => {
    const doc = makeDoc({ contentHash: "H1" });
    useEditorStore.getState().setActiveDocument(doc);
    useEditorStore
      .getState()
      .scheduleSaveNote(doc.relPath, { bodyMarkdown: "Unsaved local edit" });

    vi.mocked(tauri.saveNote).mockResolvedValueOnce({
      contentHash: "H2",
      updatedAt: "2026-12-07T10:01:00Z",
      id: "note-1",
    });
    vi.mocked(tauri.listSnapshots).mockResolvedValueOnce([
      {
        snapshotId: "snap-1",
        createdAt: "2026-12-07T09:50:00Z",
        reason: "pre_conflict",
        sizeBytes: 120,
      },
    ]);
    vi.mocked(tauri.diffSnapshot).mockResolvedValueOnce({
      snapshotId: "snap-1",
      lines: [{ kind: "insert", text: "Recovered line" }],
    });
    vi.mocked(tauri.restoreSnapshot).mockResolvedValueOnce(
      makeDoc({ bodyMarkdown: "Recovered line", contentHash: "H3" })
    );

    const onClose = vi.fn();
    render(
      <SnapshotDrawer isOpen relPath={doc.relPath} onClose={onClose} />
    );

    await waitFor(() => {
      expect(screen.getByText(/Recovered line/)).toBeInTheDocument();
    });

    // Escape closes drawer
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Click Restore: must flush pending save (getting H2) then call restoreSnapshot with H2
    fireEvent.click(screen.getByRole("button", { name: /^restore$/i }));

    await waitFor(() => {
      expect(tauri.saveNote).toHaveBeenCalledWith(
        doc.relPath,
        "H1",
        expect.objectContaining({ bodyMarkdown: "Unsaved local edit" })
      );
      expect(tauri.restoreSnapshot).toHaveBeenCalledWith(
        doc.relPath,
        "snap-1",
        "H2"
      );
    });
  });

  it("displays CONFLICT_DETECTED and IO_ERROR cleanly without closing drawer", async () => {
    const doc = makeDoc({ contentHash: "H1" });
    useEditorStore.getState().setActiveDocument(doc);

    vi.mocked(tauri.listSnapshots).mockResolvedValueOnce([
      {
        snapshotId: "snap-1",
        createdAt: "2026-12-07T09:50:00Z",
        reason: "pre_delete",
        sizeBytes: 256,
      },
    ]);
    vi.mocked(tauri.diffSnapshot).mockResolvedValueOnce({
      snapshotId: "snap-1",
      lines: [{ kind: "equal", text: "Line A" }],
    });
    vi.mocked(tauri.restoreSnapshot)
      .mockRejectedValueOnce({
        code: "CONFLICT_DETECTED",
        message: "File changed on disk",
        diskHash: "H_DISK",
        diskContent: "External disk content",
      })
      .mockRejectedValueOnce({
        code: "IO_ERROR",
        message: "Disk read-only",
      });

    const onClose = vi.fn();
    render(
      <SnapshotDrawer isOpen relPath={doc.relPath} onClose={onClose} />
    );

    await waitFor(() => {
      expect(screen.getByText(/Line A/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /^restore$/i }));

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("CONFLICT_DETECTED");
    });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /^restore$/i }));

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("IO_ERROR");
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("TiptapEditor History button opens SnapshotDrawer and Restore updates editor content", async () => {
    const doc = makeDoc({ bodyMarkdown: "Before restore text", contentHash: "H1" });
    useEditorStore.getState().setActiveDocument(doc);

    vi.mocked(tauri.listSnapshots).mockResolvedValueOnce([
      {
        snapshotId: "snap-old",
        createdAt: "2026-12-07T09:00:00Z",
        reason: "periodic",
        sizeBytes: 300,
      },
    ]);
    vi.mocked(tauri.diffSnapshot).mockResolvedValueOnce({
      snapshotId: "snap-old",
      lines: [
        { kind: "delete", text: "Before restore text" },
        { kind: "insert", text: "After restore text" },
      ],
    });
    vi.mocked(tauri.restoreSnapshot).mockResolvedValueOnce(
      makeDoc({
        bodyMarkdown: "After restore text",
        rawContent: "---\nstatus: To Do\n---\nAfter restore text",
        contentHash: "H_NEW",
      })
    );

    const { container } = render(<TiptapEditor relPath={doc.relPath} />);
    expect(container.querySelector(".ProseMirror")?.textContent).toContain(
      "Before restore text"
    );

    const historyBtn = screen.getByRole("button", { name: /version history/i });
    fireEvent.click(historyBtn);

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByText(/After restore text/)).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^restore$/i }));
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(container.querySelector(".ProseMirror")?.textContent).toContain(
        "After restore text"
      );
    });
  });

  it("uses --accent-hover on pre_ai badge and disables Restore when diffSnapshot fails", async () => {
    const doc = makeDoc({ contentHash: "H1" });
    useEditorStore.getState().setActiveDocument(doc);

    vi.mocked(tauri.listSnapshots).mockResolvedValueOnce([
      {
        snapshotId: "snap-broken",
        createdAt: "2026-12-07T09:50:00Z",
        reason: "pre_ai",
        sizeBytes: 256,
      },
      {
        snapshotId: "snap-ok",
        createdAt: "2026-12-07T09:40:00Z",
        reason: "periodic",
        sizeBytes: 256,
      },
    ]);
    vi.mocked(tauri.diffSnapshot)
      .mockRejectedValueOnce({
        code: "IO_ERROR",
        message: "Corrupt zstd snapshot frame",
      })
      .mockResolvedValueOnce({
        snapshotId: "snap-ok",
        lines: [{ kind: "equal", text: "Valid snapshot line" }],
      });

    render(<SnapshotDrawer isOpen relPath={doc.relPath} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Corrupt zstd snapshot frame/
      );
    });

    const preAiBadge = screen.getByText("Before AI");
    expect(preAiBadge.style.backgroundColor).toBe("var(--accent-soft)");
    expect(preAiBadge.style.color).toBe("var(--accent-hover)");

    const restoreBtn = screen.getByRole("button", { name: /^restore$/i });
    expect(restoreBtn).toBeDisabled();
    fireEvent.click(restoreBtn);
    expect(tauri.restoreSnapshot).not.toHaveBeenCalled();

    // Selecting a valid snapshot re-enables Restore once diff succeeds
    fireEvent.click(screen.getByRole("button", { name: /Auto/i }));
    await waitFor(() => {
      expect(screen.getByText(/Valid snapshot line/)).toBeInTheDocument();
      expect(restoreBtn).not.toBeDisabled();
    });
  });
});
