import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppShell } from "../AppShell";
import { ErrorBoundary } from "../ErrorBoundary";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { useEditorStore } from "../../../stores/editorStore";
import * as tauri from "../../../lib/tauri";

vi.mock("../../../lib/tauri", async () => {
  const actual = await vi.importActual<typeof import("../../../lib/tauri")>(
    "../../../lib/tauri"
  );
  return {
    ...actual,
    getAppConfig: vi.fn(),
    openDailyNote: vi.fn(),
    readNote: vi.fn(),
    onIndexProgress: vi.fn().mockResolvedValue(() => {}),
    onTreeUpdated: vi.fn().mockResolvedValue(() => {}),
    onOpenToday: vi.fn().mockResolvedValue(() => {}),
    onReminderDue: vi.fn().mockResolvedValue(() => {}),
  };
});

describe("ErrorBoundary and 3-pane AppShell", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.getState().reset();
    useWorkspaceStore.getState().reset();
    vi.mocked(tauri.getAppConfig).mockResolvedValue({
      lastWorkspace: null,
      minimizeToTray: true,
      language: "en",
      workspaceConfig: null,
    });
  });

  it("isolates panel crashes in ErrorBoundary and allows reload", () => {
    useWorkspaceStore.setState({ language: "en" });
    let shouldThrow = true;
    function Bomb() {
      if (shouldThrow) {
        throw new Error("boom in sidebar");
      }
      return <div>Recovered Panel</div>;
    }

    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <ErrorBoundary label="Sidebar">
        <Bomb />
      </ErrorBoundary>
    );

    expect(screen.getByRole("alert")).toHaveTextContent("boom in sidebar");
    shouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: /reload panel/i }));
    expect(screen.getByText("Recovered Panel")).toBeInTheDocument();
    consoleSpy.mockRestore();
  });

  it("renders sidebar, calendar week toggle, and SidePeekDrawer when workspace is active", async () => {
    useWorkspaceStore.setState({
      language: "en",
      workspaceInfo: {
        rootPath: "D:\\Notes",
        name: "Notes",
        totalPages: 1,
        isIndexing: false,
        indexedMs: 5,
      },
      tree: [
        {
          name: "Daily",
          relPath: "Daily",
          isDir: true,
          children: [
            {
              name: "2026-12-07.md",
              relPath: "Daily/2026-12-07.md",
              isDir: false,
            },
          ],
        },
        {
          name: "Readme.md",
          relPath: "Readme.md",
          isDir: false,
          isPinned: true,
        },
      ],
      sidePeekRelPath: "Readme.md",
    });

    render(<AppShell />);
    await waitFor(() => expect(tauri.getAppConfig).toHaveBeenCalled());

    expect(screen.getByText("Notes")).toBeInTheDocument();
    expect(screen.getByTestId("side-peek-drawer")).toBeInTheDocument();

    const collapseCalendarBtn = screen.getByRole("button", {
      name: /collapse to 1-week strip/i,
    });
    fireEvent.click(collapseCalendarBtn);
    expect(
      screen.getByRole("button", { name: /expand to full month/i })
    ).toBeInTheDocument();
  });

  it("registers Tauri event listeners before calling initializeApp", async () => {
    const callOrder: string[] = [];
    vi.mocked(tauri.onIndexProgress).mockImplementationOnce(async () => {
      callOrder.push("onIndexProgress");
      return () => {};
    });
    vi.mocked(tauri.getAppConfig).mockImplementationOnce(async () => {
      callOrder.push("getAppConfig");
      return {
        lastWorkspace: null,
        minimizeToTray: true,
        language: "en",
        workspaceConfig: null,
      };
    });

    render(<AppShell />);
    await waitFor(() => expect(tauri.getAppConfig).toHaveBeenCalled());

    expect(callOrder).toEqual(["onIndexProgress", "getAppConfig"]);
  });
});
