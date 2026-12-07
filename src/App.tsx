import { useEffect, useState } from "react";
import { AISettingsModal } from "./components/ai/AISettingsModal";
import { SmartInputModal } from "./components/capture/SmartInputModal";
import { AppShell } from "./components/layout/AppShell";
import { ErrorBoundary } from "./components/layout/ErrorBoundary";
import { CommandPaletteModal } from "./components/search/CommandPaletteModal";
import { en } from "./i18n/en";
import { id } from "./i18n/id";
import { onCloseRequestedFlush, onOpenSmartInput } from "./lib/tauri";
import { useEditorStore } from "./stores/editorStore";
import { useWorkspaceStore } from "./stores/workspaceStore";

export function App() {
  const [smartInputOpen, setSmartInputOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const registerWindowHooks = async () => {
      const registered = await Promise.all([
        onCloseRequestedFlush(
          () => useEditorStore.getState().isDirty,
          () => useEditorStore.getState().flushAllPendingSaves(),
          () => useWorkspaceStore.getState().minimizeToTray
        ),
        onOpenSmartInput(() => {
          if (!disposed) {
            setCommandPaletteOpen(false);
            setSmartInputOpen(true);
          }
        }),
      ]);

      if (disposed) {
        for (const unlisten of registered) {
          unlisten();
        }
        return;
      }

      unlisteners.push(...registered);
    };

    void registerWindowHooks();

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, []);

  useEffect(() => {
    const handleGlobalShortcuts = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod || event.altKey) return;

      const isSpace = event.code === "Space" || event.key === " ";
      if (event.shiftKey && isSpace) {
        event.preventDefault();
        setCommandPaletteOpen(false);
        setSmartInputOpen(true);
        return;
      }

      if (event.shiftKey) return;

      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setSmartInputOpen(false);
        setCommandPaletteOpen(true);
        return;
      }

      const ws = useWorkspaceStore.getState();
      if (!ws.workspaceInfo) return;

      if (key === "n") {
        event.preventDefault();
        const copy = ws.language === "id" ? id : en;
        void ws.createAndOpenNote("", copy.sidebar.newNotePlaceholder);
      } else if (key === "t") {
        event.preventDefault();
        void ws.openTodayTab();
      }
    };

    window.addEventListener("keydown", handleGlobalShortcuts);
    return () => window.removeEventListener("keydown", handleGlobalShortcuts);
  }, []);

  return (
    <>
      <AppShell
        onOpenSmartInput={() => {
          setCommandPaletteOpen(false);
          setAiSettingsOpen(false);
          setSmartInputOpen(true);
        }}
        onOpenCommandPalette={() => {
          setSmartInputOpen(false);
          setAiSettingsOpen(false);
          setCommandPaletteOpen(true);
        }}
        onOpenAiSettings={() => {
          setSmartInputOpen(false);
          setCommandPaletteOpen(false);
          setAiSettingsOpen(true);
        }}
      />
      <ErrorBoundary
        label="AI Settings"
        overlay
        onReset={() => setAiSettingsOpen(false)}
      >
        <AISettingsModal
          isOpen={aiSettingsOpen}
          onClose={() => setAiSettingsOpen(false)}
        />
      </ErrorBoundary>
      <ErrorBoundary
        label="Smart Input"
        overlay
        onReset={() => setSmartInputOpen(false)}
      >
        <SmartInputModal
          isOpen={smartInputOpen}
          onClose={() => setSmartInputOpen(false)}
        />
      </ErrorBoundary>
      <ErrorBoundary
        label="Command Palette"
        overlay
        onReset={() => setCommandPaletteOpen(false)}
      >
        <CommandPaletteModal
          isOpen={commandPaletteOpen}
          onClose={() => setCommandPaletteOpen(false)}
        />
      </ErrorBoundary>
    </>
  );
}

export default App;
