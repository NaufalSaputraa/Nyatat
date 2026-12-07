import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "../../../App";
import * as tauri from "../../../lib/tauri";
import { useAiStore } from "../../../stores/aiStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import type { AiConfig } from "../../../types/ipc";
import { AISettingsModal } from "../AISettingsModal";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: vi.fn(() => ({
    onCloseRequested: vi.fn().mockResolvedValue(() => {}),
    hide: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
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
    aiGetConfig: vi.fn(),
    aiSaveConfig: vi.fn(),
  };
});

describe("Task 6: aiStore & AISettingsModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAiStore.getState().reset();
    useWorkspaceStore.getState().reset();
    useWorkspaceStore.setState({ language: "en" });

    vi.mocked(tauri.getAppConfig).mockResolvedValue({
      lastWorkspace: null,
      minimizeToTray: true,
      language: "en",
      workspaceConfig: null,
    });
  });

  it("test_ai_settings_saves_config_and_local_only_lock", async () => {
    const initialConfig: AiConfig = {
      provider: "gemini",
      endpointUrl: "https://generativelanguage.googleapis.com",
      model: "gemini-2.5-flash",
      localOnlyLock: false,
      hasApiKey: false,
    };
    const savedConfig: AiConfig = {
      provider: "ollama",
      endpointUrl: "http://127.0.0.1:11434",
      model: "llama3.2",
      localOnlyLock: true,
      hasApiKey: true,
    };

    vi.mocked(tauri.aiGetConfig).mockResolvedValueOnce(initialConfig);
    vi.mocked(tauri.aiSaveConfig).mockResolvedValueOnce(savedConfig);

    const onClose = vi.fn();
    render(<AISettingsModal isOpen={true} onClose={onClose} />);

    await waitFor(() => expect(tauri.aiGetConfig).toHaveBeenCalledTimes(1));

    // Switch provider preset to Ollama
    const ollamaPresetBtn = screen.getByRole("button", { name: /ollama/i });
    fireEvent.click(ollamaPresetBtn);

    const endpointInput = screen.getByLabelText(/endpoint/i) as HTMLInputElement;
    const modelInput = screen.getByLabelText(/model/i) as HTMLInputElement;
    expect(endpointInput.value).toBe("http://127.0.0.1:11434");
    expect(modelInput.value).toBe("llama3.2");

    // Enter API key in masked password field
    const apiKeyInput = screen.getByLabelText(/api key/i) as HTMLInputElement;
    expect(apiKeyInput.type).toBe("password");
    fireEvent.change(apiKeyInput, { target: { value: "sk-secret-test-key" } });
    expect(apiKeyInput.value).toBe("sk-secret-test-key");

    // Enable Local-Only Lock toggle
    const localLockToggle = screen.getByLabelText(/local-only lock/i) as HTMLInputElement;
    expect(localLockToggle.checked).toBe(false);
    fireEvent.click(localLockToggle);
    expect(localLockToggle.checked).toBe(true);

    // Save configuration
    const saveButton = screen.getByRole("button", { name: /save/i });
    fireEvent.click(saveButton);

    await waitFor(() =>
      expect(tauri.aiSaveConfig).toHaveBeenCalledWith({
        provider: "ollama",
        endpointUrl: "http://127.0.0.1:11434",
        model: "llama3.2",
        localOnlyLock: true,
        apiKey: "sk-secret-test-key",
      })
    );

    // Raw apiKey must be cleared from component form state after save
    await waitFor(() => expect(apiKeyInput.value).toBe(""));

    // Raw apiKey must NEVER be stored in Zustand state
    const storeState = useAiStore.getState();
    expect(storeState.config).toEqual(savedConfig);
    expect(JSON.stringify(storeState)).not.toContain("sk-secret-test-key");
  });

  it("opens AISettingsModal from TopBar Settings button inside App", async () => {
    vi.mocked(tauri.aiGetConfig).mockResolvedValue({
      provider: "gemini",
      endpointUrl: "https://generativelanguage.googleapis.com",
      model: "gemini-2.5-flash",
      localOnlyLock: false,
      hasApiKey: false,
    });

    render(<App />);
    await waitFor(() => expect(tauri.getAppConfig).toHaveBeenCalled());

    const settingsBtn = screen.getByRole("button", { name: /ai settings/i });
    fireEvent.click(settingsBtn);

    expect(
      await screen.findByRole("dialog", { name: /ai settings/i })
    ).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: /ai settings/i })
      ).not.toBeInTheDocument()
    );
  });

  it("disables all form controls while loading config and focuses endpoint once loaded", async () => {
    let resolveLoad!: (cfg: AiConfig) => void;
    vi.mocked(tauri.aiGetConfig).mockImplementationOnce(
      () =>
        new Promise<AiConfig>((resolve) => {
          resolveLoad = resolve;
        })
    );

    render(<AISettingsModal isOpen={true} onClose={vi.fn()} />);

    const geminiBtn = screen.getByRole("button", { name: /^gemini$/i });
    const openAiBtn = screen.getByRole("button", { name: /openai/i });
    const ollamaBtn = screen.getByRole("button", { name: /ollama/i });
    const endpointInput = screen.getByLabelText(/endpoint/i) as HTMLInputElement;
    const modelInput = screen.getByLabelText(/model/i) as HTMLInputElement;
    const apiKeyInput = screen.getByLabelText(/api key/i) as HTMLInputElement;
    const localLock = screen.getByLabelText(/local-only lock/i) as HTMLInputElement;
    const saveBtn = screen.getByRole("button", { name: /save/i });

    expect(useAiStore.getState().isLoadingConfig).toBe(true);
    expect(geminiBtn).toBeDisabled();
    expect(openAiBtn).toBeDisabled();
    expect(ollamaBtn).toBeDisabled();
    expect(endpointInput).toBeDisabled();
    expect(modelInput).toBeDisabled();
    expect(apiKeyInput).toBeDisabled();
    expect(localLock).toBeDisabled();
    expect(saveBtn).toBeDisabled();
    expect(document.activeElement).not.toBe(endpointInput);

    resolveLoad({
      provider: "openai",
      endpointUrl: "https://api.openai.com",
      model: "gpt-4o",
      localOnlyLock: true,
      hasApiKey: true,
    });

    await waitFor(() => {
      expect(useAiStore.getState().isLoadingConfig).toBe(false);
      expect(endpointInput).not.toBeDisabled();
      expect(geminiBtn).not.toBeDisabled();
      expect(apiKeyInput).not.toBeDisabled();
      expect(localLock).not.toBeDisabled();
      expect(saveBtn).not.toBeDisabled();
      expect(endpointInput.value).toBe("https://api.openai.com");
      expect(modelInput.value).toBe("gpt-4o");
      expect(localLock.checked).toBe(true);
    });

    await waitFor(() => {
      expect(document.activeElement).toBe(endpointInput);
    });
  });
});
