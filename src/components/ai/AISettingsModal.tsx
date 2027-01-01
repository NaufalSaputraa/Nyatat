import { useEffect, useId, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  KeyRound,
  Loader2,
  PlugZap,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { en, type Translations } from "../../i18n/en";
import { id } from "../../i18n/id";
import { aiTestConnection, formatAppError } from "../../lib/tauri";
import { useAiStore } from "../../stores/aiStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { AiProvider } from "../../types/ipc";
import { ToggleSwitch } from "../ui/ToggleSwitch";
import { McpIntegrationSection } from "./McpIntegrationSection";

export interface AISettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface ProviderPreset {
  provider: AiProvider;
  endpointUrl: string;
  model: string;
}

export const AI_PROVIDER_PRESETS: Record<AiProvider, ProviderPreset> = {
  gemini: {
    provider: "gemini",
    endpointUrl: "https://generativelanguage.googleapis.com",
    model: "gemini-2.5-flash",
  },
  openai: {
    provider: "openai",
    endpointUrl: "https://api.openai.com",
    model: "gpt-4o-mini",
  },
  ollama: {
    provider: "ollama",
    endpointUrl: "http://127.0.0.1:11434",
    model: "llama3.2",
  },
};

export const AI_MODEL_SUGGESTIONS: Record<AiProvider, string[]> = {
  gemini: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
  openai: ["gpt-4o-mini", "gpt-4.1-mini", "gpt-4.1"],
  ollama: ["llama3.2", "qwen2.5:7b", "gemma3:4b", "mistral", "deepseek-r1:8b"],
};

export function formatConnectionError(
  rawMessage: string,
  provider: AiProvider,
  copy: Translations
): { summary: string; details: string | null } {
  const lower = rawMessage.toLowerCase();
  if (lower.includes("network_blocked")) {
    return {
      summary: copy.aiSettings.errorNetworkBlocked,
      details: rawMessage,
    };
  }
  if (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("unauthorized") ||
    lower.includes("invalid api key") ||
    lower.includes("api_key_invalid")
  ) {
    return {
      summary: copy.aiSettings.errorAuthFailed,
      details: rawMessage,
    };
  }
  if (
    provider === "ollama" &&
    (lower.includes("error sending request") ||
      lower.includes("connection refused") ||
      lower.includes("connection failed") ||
      lower.includes("tcp connect"))
  ) {
    return {
      summary: copy.aiSettings.errorOllamaOffline,
      details: rawMessage,
    };
  }
  if (
    lower.includes("error sending request") ||
    lower.includes("connection failed") ||
    lower.includes("timed out")
  ) {
    return {
      summary: copy.aiSettings.errorConnectionFailed,
      details: rawMessage,
    };
  }
  return { summary: rawMessage, details: null };
}

export function AISettingsModal({ isOpen, onClose }: AISettingsModalProps) {
  const language = useWorkspaceStore((s) => s.language);
  const copy = language === "id" ? id : en;
  const headingId = useId();
  const endpointInputRef = useRef<HTMLInputElement>(null);

  const config = useAiStore((s) => s.config);
  const isLoadingConfig = useAiStore((s) => s.isLoadingConfig);
  const isSavingConfig = useAiStore((s) => s.isSavingConfig);
  const error = useAiStore((s) => s.error);
  const loadConfig = useAiStore((s) => s.loadConfig);
  const saveConfig = useAiStore((s) => s.saveConfig);
  const clearError = useAiStore((s) => s.clearError);

  const [provider, setProvider] = useState<AiProvider>("gemini");
  const [endpointUrl, setEndpointUrl] = useState(
    AI_PROVIDER_PRESETS.gemini.endpointUrl
  );
  const [model, setModel] = useState(AI_PROVIDER_PRESETS.gemini.model);
  const [localOnlyLock, setLocalOnlyLock] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [savedNotice, setSavedNotice] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    details?: string | null;
  } | null>(null);
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const modelMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!modelMenuOpen) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        modelMenuRef.current &&
        !modelMenuRef.current.contains(event.target as Node)
      ) {
        setModelMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setModelMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [modelMenuOpen]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    clearError();
    setApiKey("");
    setSavedNotice(false);
    setTestResult(null);

    void loadConfig().then((loaded) => {
      if (!active || !loaded) return;
      setProvider(loaded.provider);
      setEndpointUrl(loaded.endpointUrl);
      setModel(loaded.model);
      setLocalOnlyLock(loaded.localOnlyLock);
    });

    return () => {
      active = false;
    };
  }, [isOpen, loadConfig, clearError]);

  useEffect(() => {
    if (!isOpen || isLoadingConfig) return;
    const frame = requestAnimationFrame(() => {
      if (!useAiStore.getState().isLoadingConfig) {
        endpointInputRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen, isLoadingConfig]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const isFormDisabled = isLoadingConfig || isSavingConfig;

  const handleSelectPreset = (nextProvider: AiProvider) => {
    if (isFormDisabled) return;
    const preset = AI_PROVIDER_PRESETS[nextProvider];
    setProvider(preset.provider);
    setEndpointUrl(preset.endpointUrl);
    setModel(preset.model);
    setSavedNotice(false);
    setTestResult(null);
    clearError();
  };

  const handleTestConnection = async () => {
    if (isFormDisabled || testingConnection) return;
    setTestingConnection(true);
    setTestResult(null);
    setShowErrorDetails(false);
    clearError();
    try {
      const trimmedKey = apiKey.trim();
      const res = await aiTestConnection({
        provider,
        endpointUrl: endpointUrl.trim(),
        model: model.trim(),
        localOnlyLock,
        ...(trimmedKey ? { apiKey: trimmedKey } : {}),
      });
      if (res.ok) {
        setTestResult({ ok: true, message: res.message, details: null });
      } else {
        const formatted = formatConnectionError(res.message, provider, copy);
        setTestResult({
          ok: false,
          message: formatted.summary,
          details: formatted.details,
        });
      }
    } catch (err) {
      const formatted = formatConnectionError(
        formatAppError(err),
        provider,
        copy
      );
      setTestResult({
        ok: false,
        message: formatted.summary,
        details: formatted.details,
      });
    } finally {
      setTestingConnection(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingConfig) return;
    setSavedNotice(false);

    const trimmedKey = apiKey.trim();
    const saved = await saveConfig({
      provider,
      endpointUrl: endpointUrl.trim(),
      model: model.trim(),
      localOnlyLock,
      ...(trimmedKey ? { apiKey: trimmedKey } : {}),
    });

    if (saved) {
      setApiKey("");
      setSavedNotice(true);
    }
  };

  const presetOptions: Array<{ id: AiProvider; label: string }> = [
    { id: "gemini", label: copy.aiSettings.presetGemini },
    { id: "openai", label: copy.aiSettings.presetOpenAi },
    { id: "ollama", label: copy.aiSettings.presetOllama },
  ];

  return (
    <div
      className="nyatat-modal-backdrop nyatat-backdrop-blur fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[10vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        className="nyatat-modal-surface w-full max-w-lg rounded-xl border shadow-2xl"
        style={{
          borderColor: "var(--border-strong)",
          backgroundColor: "var(--bg-elevated)",
          color: "var(--text-primary)",
        }}
      >
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2">
            <Sparkles
              className="h-4 w-4 shrink-0"
              style={{ color: "var(--accent)" }}
              aria-hidden="true"
            />
            <div>
              <h2 id={headingId} className="text-sm font-semibold">
                {copy.aiSettings.title}
              </h2>
              <p
                className="text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {copy.aiSettings.subtitle}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={copy.aiSettings.close}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-4">
          <div className="space-y-1.5">
            <span
              className="block text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.aiSettings.providerLabel}
            </span>
            <div
              role="group"
              aria-label={copy.aiSettings.providerLabel}
              className="grid grid-cols-3 gap-1.5"
            >
              {presetOptions.map((option) => {
                const active = provider === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    disabled={isFormDisabled}
                    aria-pressed={active}
                    onClick={() => handleSelectPreset(option.id)}
                    className="rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    style={
                      active
                        ? {
                            borderColor: "var(--accent)",
                            backgroundColor: "var(--accent)",
                            color: "var(--accent-fg)",
                          }
                        : {
                            borderColor: "var(--border-strong)",
                            backgroundColor: "var(--bg-card)",
                            color: "var(--text-primary)",
                          }
                    }
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="ai-settings-endpoint"
              className="block text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.aiSettings.endpointLabel}
            </label>
            <input
              id="ai-settings-endpoint"
              ref={endpointInputRef}
              type="url"
              required
              disabled={isFormDisabled}
              value={endpointUrl}
              onChange={(e) => {
                setEndpointUrl(e.target.value);
                setSavedNotice(false);
              }}
              placeholder={copy.aiSettings.endpointPlaceholder}
              className="w-full rounded-lg border px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          <div ref={modelMenuRef} className="relative space-y-1">
            <label
              htmlFor="ai-settings-model"
              className="block text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.aiSettings.modelLabel}
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id="ai-settings-model"
                type="text"
                required
                disabled={isFormDisabled}
                value={model}
                onChange={(e) => {
                  setModel(e.target.value);
                  setSavedNotice(false);
                }}
                placeholder={copy.aiSettings.modelPlaceholder}
                className="min-w-0 flex-1 rounded-lg border px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                style={{
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-canvas)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                type="button"
                disabled={isFormDisabled}
                aria-label={copy.aiSettings.modelSuggestionsLabel}
                aria-expanded={modelMenuOpen}
                onClick={() => setModelMenuOpen((prev) => !prev)}
                className="nyatat-btn inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg border hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                style={{
                  borderColor: modelMenuOpen
                    ? "var(--accent)"
                    : "var(--border-strong)",
                  backgroundColor: "var(--bg-canvas)",
                  color: "var(--text-secondary)",
                }}
              >
                <ChevronDown
                  className="nyatat-chevron h-3.5 w-3.5"
                  style={{
                    transform: modelMenuOpen ? "rotate(180deg)" : "rotate(0deg)",
                  }}
                  aria-hidden="true"
                />
              </button>
            </div>
            {modelMenuOpen && (
              <div
                role="listbox"
                aria-label={copy.aiSettings.modelSuggestionsLabel}
                className="nyatat-popover-in absolute right-0 left-0 z-30 mt-1 rounded-xl border p-1 shadow-xl"
                style={{
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-elevated)",
                }}
              >
                <p
                  className="px-2.5 py-1 text-[10px] font-semibold tracking-wider uppercase"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.aiSettings.modelSuggestionsLabel}
                </p>
                {AI_MODEL_SUGGESTIONS[provider].map((presetModel) => (
                  <button
                    key={presetModel}
                    type="button"
                    role="option"
                    aria-selected={model === presetModel}
                    onClick={() => {
                      setModel(presetModel);
                      setSavedNotice(false);
                      setModelMenuOpen(false);
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor:
                        model === presetModel ? "var(--bg-active)" : "transparent",
                      color: "var(--text-primary)",
                    }}
                  >
                    <span>{presetModel}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1">
            <label
              htmlFor="ai-settings-apikey"
              className="flex items-center gap-1.5 text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.aiSettings.apiKeyLabel}</span>
            </label>
            <input
              id="ai-settings-apikey"
              type="password"
              autoComplete="off"
              disabled={isFormDisabled}
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                setSavedNotice(false);
              }}
              placeholder={copy.aiSettings.apiKeyPlaceholder}
              className="w-full rounded-lg border px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
            {config?.hasApiKey && (
              <p
                className="text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {copy.aiSettings.apiKeySavedHint}
              </p>
            )}
          </div>

          <div
            className="rounded-lg border p-3"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "var(--bg-sidebar)",
            }}
          >
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5">
                <ToggleSwitch
                  id="ai-settings-local-lock"
                  disabled={isFormDisabled}
                  checked={localOnlyLock}
                  ariaDescribedBy="ai-settings-local-lock-hint"
                  onChange={(nextChecked) => {
                    setLocalOnlyLock(nextChecked);
                    setSavedNotice(false);
                  }}
                />
              </div>
              <div className="space-y-0.5">
                <label
                  htmlFor="ai-settings-local-lock"
                  className="flex cursor-pointer items-center gap-1.5 text-xs font-medium"
                >
                  <ShieldAlert
                    className="h-3.5 w-3.5"
                    style={{ color: "var(--accent)" }}
                    aria-hidden="true"
                  />
                  <span>{copy.aiSettings.localOnlyLockLabel}</span>
                </label>
                <p
                  id="ai-settings-local-lock-hint"
                  className="text-[11px] leading-relaxed"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copy.aiSettings.localOnlyLockHint}
                </p>
              </div>
            </div>
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-md border px-3 py-1.5 text-xs"
              style={{
                borderColor: "var(--danger)",
                color: "var(--danger)",
              }}
            >
              {error}
            </p>
          )}

          {savedNotice && !error && (
            <p
              role="status"
              className="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs"
              style={{
                borderColor: "var(--success)",
                color: "var(--success)",
              }}
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{copy.aiSettings.savedMessage}</span>
            </p>
          )}

          {testResult && (
            <div
              role={testResult.ok ? "status" : "alert"}
              className="nyatat-popover-in rounded-md border px-3 py-2 text-xs"
              style={{
                borderColor: testResult.ok ? "var(--success)" : "var(--danger)",
                color: testResult.ok ? "var(--success)" : "var(--danger)",
              }}
            >
              <div className="flex items-start gap-1.5">
                {testResult.ok ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="min-w-0 flex-1 break-words leading-snug">
                  {testResult.message}
                </span>
              </div>
              {testResult.details && (
                <div className="mt-1.5 pl-5">
                  <button
                    type="button"
                    onClick={() => setShowErrorDetails((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium underline-offset-2 hover:underline"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {showErrorDetails ? (
                      <ChevronDown className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>{copy.aiSettings.technicalDetails}</span>
                  </button>
                  {showErrorDetails && (
                    <p
                      className="mt-1 rounded px-2 py-1 font-mono text-[10.5px] break-all"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {testResult.details}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={isFormDisabled || testingConnection}
              onClick={() => void handleTestConnection()}
              className="nyatat-btn inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)",
              }}
            >
              {testingConnection ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <PlugZap className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>
                {testingConnection
                  ? copy.aiSettings.testingConnection
                  : copy.aiSettings.testConnection}
              </span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="nyatat-btn rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                style={{
                  borderColor: "var(--border-strong)",
                  color: "var(--text-secondary)",
                }}
              >
                {copy.aiSettings.close}
              </button>
              <button
                type="submit"
                disabled={isSavingConfig || isLoadingConfig}
                className="nyatat-btn rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                style={{
                  backgroundColor: "var(--accent)",
                  color: "var(--accent-fg)",
                }}
              >
                {isSavingConfig ? copy.aiSettings.saving : copy.aiSettings.save}
              </button>
            </div>
          </div>
        </form>
        <McpIntegrationSection copy={copy} />
      </div>
    </div>
  );
}
