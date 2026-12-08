import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { listen } from "@tauri-apps/api/event";
import { useTaskStore } from "../../../stores/taskStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import * as tauri from "../../../lib/tauri";
import type { SmartInputPreview } from "../../../types/ipc";
import { QuickCaptureApp } from "../../../quick-capture";

const mockHide = vi.fn().mockResolvedValue(undefined);
const mockClose = vi.fn().mockResolvedValue(undefined);

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: vi.fn(() => ({
    hide: mockHide,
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
    smartCapture: vi.fn(),
  };
});

describe("Task 4: QuickCaptureWindow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem("nyatat:theme", "dark");
    localStorage.setItem("nyatat:lang", "en");
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    useTaskStore.getState().reset();
    useWorkspaceStore.getState().reset();
    useWorkspaceStore.setState({ language: "en" });
  });

  afterEach(() => {
    localStorage.clear();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    delete document.documentElement.dataset.theme;
  });

  it("test_quick_capture_root_submits_and_hides_window", async () => {
    const parsedPreview: SmartInputPreview = {
      kind: "reminder",
      title: "Pay electricity bill",
      dueDate: "2026-12-09",
      reminderAt: "2026-12-09T09:00:00Z",
      priority: "high",
      tags: ["bills"],
      targetFolder: "Tasks",
    };

    vi.mocked(tauri.parseSmartInput).mockResolvedValue(parsedPreview);
    vi.mocked(tauri.smartCapture).mockResolvedValue({
      createdPaths: ["Tasks/Pay electricity bill.md"],
    });

    render(<QuickCaptureApp />);

    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe("dark")
    );
    expect(tauri.getAppConfig).not.toHaveBeenCalled();

    const input = screen.getByRole("textbox", { name: /smart input/i });
    fireEvent.change(input, {
      target: { value: "remind pay electricity bill tomorrow 09:00 !!! #bills" },
    });

    await waitFor(() =>
      expect(tauri.parseSmartInput).toHaveBeenCalledWith(
        "remind pay electricity bill tomorrow 09:00 !!! #bills"
      )
    );

    const submitButton = screen.getByRole("button", {
      name: /capture|save|create/i,
    });
    fireEvent.click(submitButton);

    await waitFor(() =>
      expect(tauri.smartCapture).toHaveBeenCalledWith([parsedPreview])
    );
    await waitFor(() => expect(mockHide).toHaveBeenCalledTimes(1));
    expect(mockClose).not.toHaveBeenCalled();
    expect(tauri.getWorkspaceTree).toHaveBeenCalledTimes(1);
    expect(tauri.getAppConfig).not.toHaveBeenCalled();
    expect(tauri.listAllTasks).not.toHaveBeenCalled();
  });

  it("reads theme and language from localStorage without invoking restricted IPC commands", async () => {
    localStorage.setItem("nyatat:theme", "light");
    localStorage.setItem("nyatat:lang", "id");

    render(<QuickCaptureApp />);

    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe("light")
    );
    expect(useWorkspaceStore.getState().language).toBe("id");
    expect(screen.getByRole("textbox", { name: /smart input/i })).toBeInTheDocument();
    expect(tauri.getAppConfig).not.toHaveBeenCalled();
    expect(tauri.listAllTasks).not.toHaveBeenCalled();
  });

  it("hides window on Escape, resets input on quick-capture-open, and falls back to close if hide rejects", async () => {
    let quickCaptureOpenHandler: (() => void) | null = null;
    vi.mocked(listen).mockImplementation(async (eventName, handler) => {
      if (eventName === "nyatat://quick-capture-open") {
        quickCaptureOpenHandler = () =>
          handler({ event: eventName, id: 1, payload: undefined });
      }
      return () => {};
    });
    vi.mocked(tauri.parseSmartInput).mockResolvedValue({
      kind: "note",
      title: "Draft idea",
      dueDate: null,
      reminderAt: null,
      priority: null,
      tags: [],
      targetFolder: "Inbox",
    });

    render(<QuickCaptureApp />);

    const input = screen.getByRole("textbox", {
      name: /smart input/i,
    }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Draft idea" } });
    expect(input.value).toBe("Draft idea");

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(mockHide).toHaveBeenCalledTimes(1));

    await waitFor(() => expect(quickCaptureOpenHandler).not.toBeNull());
    act(() => {
      quickCaptureOpenHandler!();
    });

    const resetInput = screen.getByRole("textbox", {
      name: /smart input/i,
    }) as HTMLInputElement;
    expect(resetInput.value).toBe("");

    mockHide.mockRejectedValueOnce(new Error("hide unavailable"));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
  });
});
