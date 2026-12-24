import { useEffect, useState } from "react";
import { ArrowUpCircle, Copy, Download, RefreshCw, Sparkles } from "lucide-react";
import { api } from "../api";
import type { SettingsData } from "../types";

type OtaLatest = {
  tag?: string;
  version?: string;
  release_url?: string;
  published_at?: string;
  msi_url?: string;
  apk_url?: string;
  msi_sha256?: string;
  auto_update_enabled?: boolean;
};

export function AgentView({
  settings,
  onSettingsChange,
  onToast,
}: {
  settings: SettingsData | null;
  onSettingsChange: (s: SettingsData) => void;
  onToast: (msg: string) => void;
}) {
  const [serverUrl, setServerUrl] = useState(settings?.server_url || window.location.origin);
  const [group, setGroup] = useState("Geral");
  const [scanLocal, setScanLocal] = useState(false);
  const [ota, setOta] = useState<OtaLatest | null>(null);
  const [otaLoading, setOtaLoading] = useState(false);
  const [triggering, setTriggering] = useState(false);

  const cleanUrl = (serverUrl || settings?.server_url || window.location.origin).replace(/\/+$/, "");
  const token = settings?.agent_token || "";

  const msiCmd = `msiexec /i SonarGridAgent.msi /qn SERVER_URL="${cleanUrl}" AGENT_TOKEN="${token}" GROUP_NAME="${group}" SCAN_LOCAL="${scanLocal ? "true" : "false"}"`;
  const psCmd = `irm "${cleanUrl}/download/install_windows.ps1" -OutFile "$env:TEMP\\install_sg.ps1"; powershell -ExecutionPolicy Bypass -File "$env:TEMP\\install_sg.ps1" -ServerUrl "${cleanUrl}" -Token "${token}" -Group "${group}"${scanLocal ? " -ScanLocal" : ""}`;
  const linuxCmd = `curl -fsSL "${cleanUrl}/download/install_linux.sh" | sudo bash -s -- --server "${cleanUrl}" --token "${token}" --group "${group}"${scanLocal ? " --scan-local" : ""}`;

  const loadOta = async (refresh = false) => {
    setOtaLoading(true);
    try {
      const data = await api<OtaLatest>(`/api/agent/latest${refresh ? "?refresh=true" : ""}`);
      setOta(data);
    } catch {
      // silencioso se offline
    } finally {
      setOtaLoading(false);
    }
  };

  useEffect(() => {
    loadOta(false);
  }, []);

  const toggleAutoUpdate = async (enabled: boolean) => {
    try {
      await api("/api/agent/update-settings", {
        method: "POST",
        body: JSON.stringify({ auto_update_enabled: enabled }),
      });
      setOta((prev) => ({ ...(prev || {}), auto_update_enabled: enabled }));
      onToast(enabled ? "Atualização automática ativada!" : "Atualização automática desativada.");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Erro ao salvar configuração OTA.");
    }
  };

  const triggerUpdateAll = async () => {
    if (!window.confirm("Sinalizar todos os agentes desatualizados para baixar e instalar a última versão agora?")) return;
    setTriggering(true);
    try {
      await api("/api/agent/trigger-update", { method: "POST", body: JSON.stringify({}) });
      onToast("Atualização enviada! Os agentes Windows atualizam no próximo heartbeat.");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Erro ao disparar atualização.");
    } finally {
      setTriggering(false);
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast("Comando copiado!");
    } catch {
      onToast("Selecione e copie manualmente.");
    }
  };

  const rotateToken = async () => {
    if (!window.confirm("Gerar um novo token do agente? Os agentes atuais precisarão ser reconfigurados.")) return;
    const res = await api<{ agent_token: string }>("/api/settings/rotate-token", { method: "POST" });
    if (settings) {
      onSettingsChange({ ...settings, agent_token: res.agent_token });
    }
    onToast("Novo token gerado!");
  };

  return (
    <div className="space-y-4">
      <div className="sg-panel">
        <div className="sg-panel-header flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Sparkles size={16} className="text-emerald-400" />
            <h2 className="text-sm font-semibold text-white">Atualização Automática dos Agentes (OTA)</h2>
            {ota?.tag && (
              <a
                href={ota.release_url || "#"}
                target="_blank"
                rel="noreferrer"
                className="sg-badge bg-emerald-500/15 text-emerald-300 hover:underline"
              >
                Última release: {ota.tag}
              </a>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="sg-btn sg-btn-sm" onClick={() => loadOta(true)} disabled={otaLoading}>
              <RefreshCw size={13} /> {otaLoading ? "Verificando..." : "Verificar release"}
            </button>
            <button
              type="button"
              className="sg-btn-primary sg-btn-sm"
              onClick={triggerUpdateAll}
              disabled={triggering}
            >
              <ArrowUpCircle size={14} /> {triggering ? "Enviando..." : "Atualizar todos os agentes"}
            </button>
          </div>
        </div>
        <div className="space-y-2 p-4 text-xs text-slate-300">
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={ota?.auto_update_enabled !== false}
              onChange={(e) => toggleAutoUpdate(e.target.checked)}
              className="accent-emerald-500"
            />
            <span>
              Atualizar automaticamente todos os agentes Windows sempre que uma nova versão for publicada (validação{" "}
              <code className="text-emerald-300">SHA-256</code>)
            </span>
          </label>
          <p className="text-[11px] text-slate-400">
            No Windows, o agente baixa o novo <code>.msi</code> e instala silenciosamente como <code>SYSTEM</code>. No
            Android, o app exibe uma notificação para baixar e instalar a nova versão.
          </p>
        </div>
      </div>

      <div className="sg-panel">
        <div className="sg-panel-header flex-wrap gap-2">
          <h2 className="text-sm font-semibold text-white">Configuração do Instalador</h2>
          <div className="flex flex-wrap gap-2">
            <a href="/download/SonarGridAgent.msi" className="sg-btn-primary sg-btn-sm">
              <Download size={14} /> Baixar Windows (.msi)
            </a>
            <a href="/download/SonarGridAgent.apk" className="sg-btn sg-btn-sm">
              <Download size={14} /> Baixar Android (.apk)
            </a>
          </div>
        </div>
        <div className="grid gap-4 p-4 md:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs text-slate-400">URL do Servidor</label>
            <input className="sg-input font-mono" value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Grupo Padrão</label>
            <input className="sg-input" value={group} onChange={(e) => setGroup(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Token do Agente</label>
            <div className="flex gap-2">
              <input className="sg-input font-mono" value={token} readOnly />
              <button type="button" className="sg-btn shrink-0" onClick={rotateToken} title="Gerar novo token">
                <RefreshCw size={15} />
              </button>
            </div>
          </div>
        </div>
        <div className="border-t border-slate-800/80 px-4 py-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={scanLocal}
              onChange={(e) => setScanLocal(e.target.checked)}
              className="accent-emerald-500"
            />
            Ativar varredura LAN no agente (--scan-local)
          </label>
        </div>
      </div>

      {[
        { title: "Windows — Instalação silenciosa (.msi)", cmd: msiCmd },
        { title: "Windows — PowerShell (com fallback automático para MSI)", cmd: psCmd },
        { title: "Linux — Bash", cmd: linuxCmd },
      ].map((block) => (
        <div key={block.title} className="sg-panel">
          <div className="sg-panel-header">
            <h3 className="text-sm font-semibold text-white">{block.title}</h3>
            <button type="button" className="sg-btn sg-btn-sm" onClick={() => copy(block.cmd)}>
              <Copy size={13} /> Copiar
            </button>
          </div>
          <div className="p-4">
            <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-sg-input p-3 font-mono text-xs text-emerald-300">
              {block.cmd}
            </pre>
          </div>
        </div>
      ))}
    </div>
  );
}
