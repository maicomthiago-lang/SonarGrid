import { useEffect, useState } from "react";
import { ArrowUpCircle, Copy, Download, QrCode, RefreshCw, Smartphone, Sparkles, Trash2 } from "lucide-react";
import QRCode from "qrcode";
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
  const normalizeServerUrl = (raw?: string) => {
    const u = String(raw || "").trim().replace(/\/+$/, "");
    if (/^https?:\/\/sonargrid-agent-[a-z0-9-]+-[a-z0-9-]+\.vercel\.app$/i.test(u)) {
      return "https://sonargrid-agent.vercel.app";
    }
    return u;
  };

  const [serverUrl, setServerUrl] = useState(normalizeServerUrl(settings?.server_url || window.location.origin));
  const [group, setGroup] = useState("Geral");
  const [scanLocal, setScanLocal] = useState(false);
  const [ota, setOta] = useState<OtaLatest | null>(null);
  const [otaLoading, setOtaLoading] = useState(false);
  const [triggering, setTriggering] = useState(false);

  const cleanUrl = normalizeServerUrl(serverUrl || settings?.server_url || window.location.origin);
  const token = settings?.agent_token || "";
  const [qrDataUrl, setQrDataUrl] = useState("");

  const androidDeepLink = token
    ? `sonargrid://setup?server=${encodeURIComponent(cleanUrl)}&token=${encodeURIComponent(token)}&group=${encodeURIComponent(group || "Geral")}`
    : "";

  const androidEnrollUrl = token
    ? `${cleanUrl}/android-enroll?server=${encodeURIComponent(cleanUrl)}&token=${encodeURIComponent(token)}&group=${encodeURIComponent(group || "Geral")}`
    : "";

  const batDownloadUrl = `/api/agent/installer/windows.bat?group=${encodeURIComponent(group || "Geral")}&scan_local=${scanLocal ? "true" : "false"}&server_url=${encodeURIComponent(cleanUrl)}`;

  useEffect(() => {
    let active = true;
    if (!androidEnrollUrl) {
      setQrDataUrl("");
      return;
    }
    QRCode.toDataURL(androidEnrollUrl, { width: 180, margin: 1, color: { dark: "#0f172a", light: "#ffffff" } })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl("");
      });
    return () => {
      active = false;
    };
  }, [androidEnrollUrl]);

  const msiCmd = `msiexec /i SonarGridAgent.msi /qn SERVER_URL="${cleanUrl}" AGENT_TOKEN="${token}" GROUP_NAME="${group}" SCAN_LOCAL="${scanLocal ? "true" : "false"}"`;
  const psCmd = `irm "${cleanUrl}/download/install_windows.ps1" -OutFile "$env:TEMP\\install_sg.ps1"; powershell -ExecutionPolicy Bypass -File "$env:TEMP\\install_sg.ps1" -ServerUrl "${cleanUrl}" -Token "${token}" -Group "${group}"${scanLocal ? " -ScanLocal" : ""}`;
  const linuxCmd = `curl -fsSL "${cleanUrl}/download/install_linux.sh" | sudo bash -s -- --server "${cleanUrl}" --token "${token}" --group "${group}"${scanLocal ? " --scan-local" : ""}`;

  const winCleanCmd = `$ErrorActionPreference='SilentlyContinue'; @('SonarGridAgent','SonarGridAgentTray','SonarGridAgentOTA','SonarGridAgentTrayLaunch') | ForEach-Object { schtasks /End /TN $_ | Out-Null; schtasks /Delete /F /TN $_ | Out-Null }; Stop-Process -Name 'sonargrid-agent' -Force; Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(powershell|pwsh|wscript|cscript|python|pythonw)(\\.exe)?$' -and $_.CommandLine -match 'sonargrid_tray|SonarGridAgent|sonargrid-agent' -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*') | ForEach-Object { Get-ItemProperty $_ | Where-Object { $_.DisplayName -like 'SonarGrid Agent*' } | ForEach-Object { if ($_.PSChildName -match '^\\{[0-9A-Fa-f-]+\\}$') { Start-Process msiexec.exe -ArgumentList "/x $($_.PSChildName) /qn /norestart" -Wait } } }; Remove-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'SonarGridAgentTray'; Remove-Item -Recurse -Force 'C:\\Program Files\\SonarGrid Agent','C:\\ProgramData\\SonarGridAgent',"$env:TEMP\\install_sg.ps1","$env:TEMP\\SonarGridAgent*.msi"; Write-Host 'SonarGrid Agent removido e limpo com sucesso. Pronto para nova instalacao limpa.' -ForegroundColor Green`;
  const linuxCleanCmd = `sudo systemctl stop sonargrid-agent 2>/dev/null || true; sudo systemctl disable sonargrid-agent 2>/dev/null || true; sudo rm -f /etc/systemd/system/sonargrid-agent.service && sudo systemctl daemon-reload; sudo pkill -f '/opt/sonargrid-agent/agent.py' 2>/dev/null || true; sudo rm -rf /opt/sonargrid-agent /etc/sonargrid ~/.sonargrid && echo 'SonarGrid Agent removido e limpo com sucesso.'`;

  const [outdatedHosts, setOutdatedHosts] = useState<{ id: string; name: string; version: string }[]>([]);

  const parseVer = (v?: string): [number, number, number] => {
    const cleaned = String(v || "").trim().replace(/^[vV]/, "").split("-")[0];
    const p = cleaned.match(/\d+/g) || [];
    return [Number(p[0] || 0), Number(p[1] || 0), Number(p[2] || 0)];
  };

  const isOutdated = (cur?: string, latest?: string): boolean => {
    if (!cur || !latest) return false;
    const c = parseVer(cur);
    const l = parseVer(latest);
    for (let i = 0; i < 3; i++) {
      if (c[i] < l[i]) return true;
      if (c[i] > l[i]) return false;
    }
    return false;
  };

  const loadOta = async (refresh = false) => {
    setOtaLoading(true);
    try {
      const [data, hRes] = await Promise.all([
        api<OtaLatest>(`/api/agent/latest${refresh ? "?refresh=true" : ""}`),
        api<{ hosts?: { id: string; hostname: string; alias?: string; has_agent?: boolean; agent_version?: string }[] }>("/api/hosts"),
      ]);
      setOta(data);
      const latestVer = String(data?.version || data?.tag || "").replace(/^[vV]/, "").trim();
      const outdated = (hRes.hosts || [])
        .filter((h) => h.has_agent && isOutdated(h.agent_version, latestVer))
        .map((h) => ({
          id: h.id,
          name: h.alias || h.hostname || h.id,
          version: h.agent_version || "?",
        }));
      setOutdatedHosts(outdated);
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
    setTriggering(true);
    try {
      const res = await api<{ outdated_count?: number; latest_version?: string }>("/api/agent/trigger-update", {
        method: "POST",
        body: JSON.stringify({}),
      });
      const count = res?.outdated_count ?? outdatedHosts.length;
      const ver = res?.latest_version ? `v${res.latest_version}` : (ota?.tag || "mais recente");
      if (count > 0) {
        onToast(`Atualização ${ver} enviada para ${count} agente(s) desatualizado(s)!`);
      } else {
        onToast(`Todos os agentes já estão na versão ${ver}!`);
      }
      await loadOta(false);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Erro ao disparar atualização.");
    } finally {
      setTriggering(false);
    }
  };

  const copy = async (text: string, msg = "Comando copiado!") => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(msg);
    } catch {
      onToast("Selecione e copie manualmente.");
    }
  };

  const rotateToken = async () => {
    const scopeLabel = settings?.is_tenant_token
      ? `do tenant "${settings.tenant_name || settings.tenant_id}"`
      : "principal do agente";
    if (!window.confirm(`Gerar um novo token ${scopeLabel}? Os agentes atuais precisarão ser reconfigurados.`)) return;
    try {
      const res = await api<{ agent_token: string }>("/api/settings/rotate-token", { method: "POST" });
      if (settings) {
        onSettingsChange({ ...settings, agent_token: res.agent_token });
      }
      onToast("Novo token gerado!");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Erro ao rotacionar token.");
    }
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
              title="Envia a última versão em 1 clique para todos os agentes desatualizados"
            >
              <ArrowUpCircle size={14} />{" "}
              {triggering
                ? "Enviando..."
                : outdatedHosts.length > 0
                ? `Atualizar desatualizados (${outdatedHosts.length})`
                : "Atualizar todos (1 clique)"}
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
              Pré-baixar atualizações automaticamente com validação <code className="text-emerald-300">SHA-256</code> e
              alertar na bandeja do Windows / aplicativo Android
            </span>
          </label>
          {outdatedHosts.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
              <span className="text-amber-300 font-semibold">Desatualizados:</span>
              {outdatedHosts.map((h) => (
                <span key={h.id} className="sg-badge bg-amber-500/15 text-amber-300 font-mono">
                  {h.name} (v{h.version})
                </span>
              ))}
              <a
                href="/download/SonarGridAgent.msi"
                className="sg-btn sg-btn-sm border-amber-500/35 text-amber-300 hover:bg-amber-500/15"
                title="Baixar o instalador Windows (.msi) manualmente caso a atualização da bandeja falhe"
              >
                <Download size={12} /> Baixar .msi manual
              </a>
            </div>
          ) : (
            ota?.tag && (
              <p className="text-[11px] text-emerald-300">
                Todos os agentes reportados estão atualizados ({ota.tag}).
              </p>
            )
          )}
          <p className="text-[11px] text-slate-400">
            No Windows, o ícone da bandeja exibe o alerta da nova versão; ao clicar em atualizar (ou em{" "}
            <strong>Atualizar todos</strong> acima), o novo <code>.msi</code> instala silenciosamente como{" "}
            <code>SYSTEM</code> sem desinstalar nem reiniciar e avisa ao concluir. Se a atualização da bandeja falhar,
            clique no ícone da bandeja e escolha <strong>Baixar instalador (.msi)</strong> para baixar manualmente. No
            Android, a atualização baixa e instala por cima diretamente dentro do aplicativo.
          </p>
        </div>
      </div>

      <div className="sg-panel">
        <div className="sg-panel-header flex-wrap gap-2">
          <h2 className="text-sm font-semibold text-white">Configuração do Instalador</h2>
          <div className="flex flex-wrap gap-2">
            {token && (
              <a
                href={batDownloadUrl}
                className="sg-btn-primary sg-btn-sm"
                title="Baixa um instalador Windows (.bat) já pré-configurado com a URL e o token exclusivo desta organização"
              >
                <Download size={14} /> Instalador Rápido (.bat)
              </a>
            )}
            <a href="/download/SonarGridAgent.msi" className="sg-btn sg-btn-sm">
              <Download size={14} /> Baixar Windows{ota?.version ? ` v${ota.version}` : ""} (.msi)
            </a>
            <a href="/download/SonarGridAgent.apk" className="sg-btn sg-btn-sm">
              <Download size={14} /> Baixar Android{ota?.version ? ` v${ota.version}` : ""} (.apk)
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
              <button
                type="button"
                className="sg-btn shrink-0"
                onClick={() => copy(token, "Token copiado!")}
                title="Copiar token"
                disabled={!token}
              >
                <Copy size={15} />
              </button>
              {!settings?.is_tenant_token && (
                <button type="button" className="sg-btn shrink-0" onClick={rotateToken} title="Gerar novo token">
                  <RefreshCw size={15} />
                </button>
              )}
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              {settings?.is_tenant_token
                ? `Token exclusivo da organização: ${settings.tenant_name || settings.tenant_id || "cliente"}`
                : `Token principal: ${settings?.tenant_name || "Organização Principal"}`}
            </p>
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

      {token && androidEnrollUrl && (
        <div className="sg-panel">
          <div className="sg-panel-header flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <QrCode size={16} className="text-emerald-400" />
              <h2 className="text-sm font-semibold text-white">Instalação e Configuração no Android (QR Code)</h2>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="sg-btn sg-btn-sm"
                onClick={() => copy(androidEnrollUrl, "Link de instalação e configuração copiado!")}
              >
                <Copy size={13} /> Copiar Link
              </button>
              <a href={androidDeepLink} className="sg-btn-primary sg-btn-sm">
                <Smartphone size={13} /> Abrir no App
              </a>
            </div>
          </div>
          <div className="flex flex-col items-center gap-4 p-4 sm:flex-row sm:items-start">
            {qrDataUrl && (
              <div className="shrink-0 rounded-xl bg-white p-2 shadow">
                <img src={qrDataUrl} alt="QR Code de instalação SonarGrid Android" className="h-36 w-36" />
              </div>
            )}
            <div className="space-y-2 text-xs text-slate-300">
              <p>
                Aponte a câmera do celular para o QR Code: ele abre a página oficial que{" "}
                <strong>baixa o APK automaticamente</strong> e exibe o botão{" "}
                <strong>Configurar App em 1 Clique</strong> para preencher <strong>URL do Servidor</strong>,{" "}
                <strong>Token desta organização</strong> e <strong>Grupo</strong> logo após instalar.
              </p>
              <p className="text-[11px] text-slate-400">
                Por segurança do Android, um APK assinado não pode ter tokens diferentes embutidos no binário — por isso
                o link instala o APK oficial e configura o app automaticamente em seguida.
              </p>
              <pre className="max-w-full overflow-x-auto rounded-lg border border-slate-800 bg-sg-input p-2.5 font-mono text-[11px] text-emerald-300">
                {androidEnrollUrl}
              </pre>
            </div>
          </div>
        </div>
      )}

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

      <div className="sg-panel border-rose-500/30">
        <div className="sg-panel-header flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Trash2 size={16} className="text-rose-400" />
            <h3 className="text-sm font-semibold text-white">Remoção Completa e Limpeza (para nova instalação limpa)</h3>
          </div>
          <span className="sg-badge bg-rose-500/15 text-rose-300">Use em caso de erro</span>
        </div>
        <div className="space-y-4 p-4 text-xs text-slate-300">
          <p className="text-[11px] text-slate-400">
            Use os comandos abaixo caso o agente apresente erro de atualização, token antigo ou instalação corrompida.
            Eles encerram processos e tarefas agendadas, desinstalam o pacote e apagam todas as pastas, logs e
            configurações locais (<code>config.json</code>, <code>host_id</code> e temporários) para permitir uma
            instalação limpa.
          </p>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-200">Windows — PowerShell (executar como Administrador)</span>
              <button
                type="button"
                className="sg-btn sg-btn-sm border-rose-500/35 text-rose-300 hover:bg-rose-500/15"
                onClick={() => copy(winCleanCmd, "Comando de limpeza Windows copiado!")}
              >
                <Copy size={13} /> Copiar comando
              </button>
            </div>
            <pre className="overflow-x-auto rounded-lg border border-rose-500/25 bg-sg-input p-3 font-mono text-xs text-rose-200">
              {winCleanCmd}
            </pre>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-200">Linux — Bash (com sudo)</span>
              <button
                type="button"
                className="sg-btn sg-btn-sm border-rose-500/35 text-rose-300 hover:bg-rose-500/15"
                onClick={() => copy(linuxCleanCmd, "Comando de limpeza Linux copiado!")}
              >
                <Copy size={13} /> Copiar comando
              </button>
            </div>
            <pre className="overflow-x-auto rounded-lg border border-rose-500/25 bg-sg-input p-3 font-mono text-xs text-rose-200">
              {linuxCleanCmd}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
