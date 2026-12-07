import { useEffect, useId, useRef, useState } from "react";
import { CheckCircle2, KeyRound, ShieldAlert, Sparkles, X } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { useAiStore } from "../../stores/aiStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { AiProvider } from "../../types/ipc";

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

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    clearError();
    setApiKey("");
    setSavedNotice(false);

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
    clearError();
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
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[10vh]"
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
        className="w-full max-w-lg rounded-xl border shadow-2xl"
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

          <div className="space-y-1">
            <label
              htmlFor="ai-settings-model"
              className="block text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.aiSettings.modelLabel}
            </label>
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
              className="w-full rounded-lg border px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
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
              <input
                id="ai-settings-local-lock"
                type="checkbox"
                disabled={isFormDisabled}
                checked={localOnlyLock}
                aria-describedby="ai-settings-local-lock-hint"
                onChange={(e) => {
                  setLocalOnlyLock(e.target.checked);
                  setSavedNotice(false);
                }}
                className="mt-0.5 h-4 w-4 rounded accent-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              />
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

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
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
              className="rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-fg)",
              }}
            >
              {isSavingConfig ? copy.aiSettings.saving : copy.aiSettings.save}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
