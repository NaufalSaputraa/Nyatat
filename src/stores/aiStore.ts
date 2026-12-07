import { create } from "zustand";
import {
  aiGetConfig,
  aiSaveConfig,
  formatAppError,
  type AiSaveConfigParams,
} from "../lib/tauri";
import type { AiConfig } from "../types/ipc";

interface AiState {
  config: AiConfig | null;
  isLoadingConfig: boolean;
  isSavingConfig: boolean;
  isStreaming: boolean;
  streamBuffer: string;
  error: string | null;

  loadConfig: () => Promise<AiConfig | null>;
  saveConfig: (params: AiSaveConfigParams) => Promise<AiConfig | null>;
  clearError: () => void;
  reset: () => void;
}

const initialState = {
  config: null as AiConfig | null,
  isLoadingConfig: false,
  isSavingConfig: false,
  isStreaming: false,
  streamBuffer: "",
  error: null as string | null,
};

export const useAiStore = create<AiState>((set) => ({
  ...initialState,

  loadConfig: async () => {
    set({ isLoadingConfig: true, error: null });
    try {
      const config = await aiGetConfig();
      set({ config, isLoadingConfig: false });
      return config;
    } catch (err) {
      set({
        isLoadingConfig: false,
        error: formatAppError(err),
      });
      return null;
    }
  },

  saveConfig: async (params) => {
    set({ isSavingConfig: true, error: null });
    try {
      // Forward apiKey directly to IPC; never store raw apiKey in Zustand state.
      const saved = await aiSaveConfig(params);
      set({ config: saved, isSavingConfig: false });
      return saved;
    } catch (err) {
      set({
        isSavingConfig: false,
        error: formatAppError(err),
      });
      return null;
    }
  },

  clearError: () => set({ error: null }),

  reset: () => set({ ...initialState }),
}));
