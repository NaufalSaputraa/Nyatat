import { useEffect, useState } from "react";
import { CheckCircle2, FolderInput, Loader2, PlugZap, ShieldAlert } from "lucide-react";
import type { Translations } from "../../i18n/en";
import {
  connectAntigravityMcp,
  formatAppError,
  getMcpIntegrationStatus,
  importBasicMemory,
  isTauriRuntime,
  type McpIntegrationStatus,
} from "../../lib/tauri";

interface McpIntegrationSectionProps {
  copy: Translations;
}

export function McpIntegrationSection({ copy }: McpIntegrationSectionProps) {
  const [status, setStatus] = useState<McpIntegrationStatus | null>(null);
  const [installRule, setInstallRule] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    void getMcpIntegrationStatus()
      .then((res) => {
        if (active) setStatus(res);
      })
      .catch(() => {
        // Non-fatal inside settings modal
      });
    return () => {
      active = false;
    };
  }, []);

  if (!isTauriRuntime()) {
    return null;
  }

  const handleConnect = async () => {
    setConnecting(true);
    setNotice(null);
    try {
      const updated = await connectAntigravityMcp(false, installRule);
      setStatus(updated);
      setNotice({ ok: true, text: copy.mcpIntegration.connected });
    } catch (err) {
      setNotice({
        ok: false,
        text: `${copy.mcpIntegration.connectError}: ${formatAppError(err)}`,
      });
    } finally {
      setConnecting(false);
    }
  };

  const handleImport = async () => {
    setImporting(true);
    setNotice(null);
    try {
      const res = await importBasicMemory(null, "Memory", false);
      const text = copy.mcpIntegration.importSuccess
        .replace("{imported}", String(res.imported))
        .replace("{skipped}", String(res.skipped))
        .replace("{folder}", res.targetFolder);
      setNotice({ ok: true, text });
    } catch (err) {
      setNotice({
        ok: false,
        text: `${copy.mcpIntegration.importError}: ${formatAppError(err)}`,
      });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      className="border-t px-5 py-3.5"
      style={{ borderColor: "var(--border-subtle)" }}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span
          className="text-xs font-semibold"
          style={{ color: "var(--text-primary)" }}
        >
          {copy.mcpIntegration.title}
        </span>
        {status && (
          <span
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: status.connected
                ? "rgba(34, 197, 94, 0.14)"
                : "var(--bg-hover)",
              color: status.connected ? "var(--success)" : "var(--text-secondary)",
            }}
          >
            {status.connected
              ? copy.mcpIntegration.connected
              : copy.mcpIntegration.notConnected}
          </span>
        )}
      </div>

      <label
        className="mb-2.5 flex cursor-pointer items-center gap-2 text-[11.5px]"
        style={{ color: "var(--text-secondary)" }}
      >
        <input
          type="checkbox"
          checked={installRule}
          onChange={(e) => setInstallRule(e.target.checked)}
          className="rounded"
        />
        <span>{copy.mcpIntegration.installRule}</span>
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={connecting}
          onClick={() => void handleConnect()}
          className="nyatat-btn inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50"
          style={{
            borderColor: "var(--border-strong)",
            color: "var(--text-primary)",
          }}
        >
          {connecting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <PlugZap className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>
            {connecting
              ? copy.mcpIntegration.connecting
              : status?.connected
                ? copy.mcpIntegration.reconnect
                : copy.mcpIntegration.connect}
          </span>
        </button>

        {status?.basicMemoryPath && (
          <button
            type="button"
            disabled={importing}
            onClick={() => void handleImport()}
            className="nyatat-btn inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50"
            style={{
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)",
            }}
          >
            {importing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <FolderInput className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {importing
                ? copy.mcpIntegration.importing
                : copy.mcpIntegration.importBasicMemory}
            </span>
          </button>
        )}
      </div>

      {status?.ruleInstalled && (
        <p
          className="mt-1.5 text-[11px]"
          style={{ color: "var(--text-secondary)" }}
        >
          {copy.mcpIntegration.ruleInstalled}
        </p>
      )}

      {notice && (
        <div
          className="mt-2 flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px]"
          style={{
            borderColor: notice.ok ? "var(--success)" : "var(--danger)",
            color: notice.ok ? "var(--success)" : "var(--danger)",
          }}
        >
          {notice.ok ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1 break-words leading-snug">{notice.text}</span>
        </div>
      )}
    </div>
  );
}
