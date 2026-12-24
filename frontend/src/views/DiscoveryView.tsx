import { useEffect, useRef, useState } from "react";
import { Copy, Loader2, Radar, Send, X } from "lucide-react";
import { api } from "../api";
import { StatusBadge } from "../components/Charts";
import type { DiscoveryState, RemoteInstallResultItem, SettingsData } from "../types";
import { formatTime } from "../utils";

export function DiscoveryView({
  discovery,
  settings,
  onRefresh,
  onOpenHost,
  onToast,
}: {
  discovery: DiscoveryState | null;
  settings: SettingsData | null;
  onRefresh: () => Promise<void>;
  onOpenHost: (id: string) => void;
  onToast: (msg: string) => void;
}) {
  const [subnet, setSubnet] = useState("");
  const [scanPorts, setScanPorts] = useState(true);
  const [selectedIps, setSelectedIps] = useState<Set<string>>(new Set());

  // Modal instalação remota
  const [modalOpen, setModalOpen] = useState(false);
  const [modalTargets, setModalTargets] = useState<string[]>([]);
  const [method, setMethod] = useState<"command" | "ssh" | "winrm" | "winrm_msi">("command");
  const [group, setGroup] = useState("Geral");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [scanLocal, setScanLocal] = useState(false);
  const [sending, setSending] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [results, setResults] = useState<RemoteInstallResultItem[]>([]);
  const [hbText, setHbText] = useState("");
  const timerRef = useRef<number | null>(null);
  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    if (!subnet && discovery?.default_subnet) {
      setSubnet(discovery.default_subnet);
    }
  }, [discovery?.default_subnet, subnet]);

  const stopTimers = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (pollRef.current) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  useEffect(() => () => stopTimers(), []);

  const rows = discovery?.results || [];

  const startScan = async () => {
    try {
      await api("/api/discovery/scan", {
        method: "POST",
        body: JSON.stringify({ subnet: subnet.trim(), scan_ports: scanPorts }),
      });
      onToast("Varredura iniciada...");
      await onRefresh();
    } catch (e) {
      onToast(`Erro: ${(e as Error).message}`);
    }
  };

  const openModal = (ips: string[]) => {
    stopTimers();
    setModalTargets(ips);
    setResults([]);
    setHbText("");
    setElapsed(0);
    setPassword("");
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    stopTimers();
    setSending(true);
    setElapsed(0);
    setResults([]);
    setHbText("");
    const startTs = Date.now();
    timerRef.current = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - startTs) / 1000));
    }, 1000);

    try {
      const res = await api<{ results: RemoteInstallResultItem[] }>("/api/discovery/remote-install", {
        method: "POST",
        body: JSON.stringify({
          targets: modalTargets,
          method,
          username: username.trim(),
          password,
          server_url: settings?.server_url || "",
          group_name: group.trim() || "Geral",
          scan_local: scanLocal,
        }),
      });
      setPassword("");
      const items = res.results || [];
      setResults(items);

      const allFailed = items.length > 0 && items.every((x) => x.status === "failed");
      if (!allFailed) {
        const watch = new Set(items.filter((x) => x.status !== "failed").map((x) => x.ip));
        let attempts = 0;
        setHbText("Aguardando 1º heartbeat do agente...");
        pollRef.current = window.setInterval(async () => {
          attempts += 1;
          await onRefresh();
          const curRows = discovery?.results || [];
          const matched = curRows.filter((r) => watch.has(r.ip_address) && r.has_agent);
          if (matched.length >= watch.size) {
            setHbText("Agente conectado!");
            stopTimers();
          } else if (attempts >= 22) {
            setHbText("Sem heartbeat ainda — verifique o host.");
            stopTimers();
          }
        }, 4000);
      }
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    } finally {
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setSending(false);
    }
  };

  const allFailed = results.length > 0 && results.every((x) => x.status === "failed");
  const allManual = results.length > 0 && results.every((x) => x.status === "manual_required");
  const hasSuccess = results.some((x) => x.status === "success");

  return (
    <div className="space-y-4">
      <div className="sg-panel">
        <div className="sg-panel-header">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Radar size={16} className="text-emerald-400" /> Varredura da Rede Local
          </h2>
          <span
            className={`sg-badge ${
              discovery?.scan_running ? "bg-sky-500/15 text-sky-400" : "bg-slate-800 text-slate-300"
            }`}
          >
            {discovery?.scan_running ? "Varrendo rede..." : discovery?.latest_scan?.status || "Aguardando"}
          </span>
        </div>
        <div className="grid gap-4 p-4 md:grid-cols-[1fr_auto_auto] md:items-end">
          <div>
            <label className="mb-1 block text-xs text-slate-400">Sub-rede (CIDR)</label>
            <input
              className="sg-input font-mono"
              value={subnet}
              onChange={(e) => setSubnet(e.target.value)}
              placeholder="192.168.1.0/24"
            />
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 pb-2 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={scanPorts}
              onChange={(e) => setScanPorts(e.target.checked)}
              className="accent-emerald-500"
            />
            Verificar portas comuns
          </label>
          <button type="button" className="sg-btn-primary" disabled={discovery?.scan_running} onClick={startScan}>
            {discovery?.scan_running ? "Varrendo..." : "Iniciar Varredura"}
          </button>
        </div>
        {discovery?.latest_scan && (
          <div className="border-t border-slate-800/80 px-4 py-2 text-xs text-slate-400">
            Última varredura: {discovery.latest_scan.subnet} · {discovery.latest_scan.alive_count} hosts ativos de{" "}
            {discovery.latest_scan.total_ips} IPs (
            {formatTime(discovery.latest_scan.finished_at || discovery.latest_scan.started_at)}).
          </div>
        )}
      </div>

      <div className="sg-panel">
        <div className="sg-panel-header">
          <h2 className="text-sm font-semibold text-white">Dispositivos Descobertos</h2>
          <div className="flex flex-wrap items-center gap-2">
            <span className="sg-badge bg-slate-800 text-slate-300">{selectedIps.size} selecionado(s)</span>
            <button
              type="button"
              className="sg-btn-primary sg-btn-sm"
              disabled={selectedIps.size === 0}
              onClick={() => openModal(Array.from(selectedIps))}
            >
              <Send size={13} /> Instalar / Atualizar via Rede
            </button>
            <span className="sg-badge bg-sky-500/15 text-sky-400">{rows.length} dispositivos</span>
          </div>
        </div>
        <div className="sg-table-wrap overflow-x-auto">
          <table className="w-full min-w-[1150px] text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/70 uppercase text-slate-400">
              <tr>
                <th className="w-9 px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={rows.length > 0 && selectedIps.size === rows.length}
                    onChange={(e) =>
                      setSelectedIps(e.target.checked ? new Set(rows.map((r) => r.ip_address)) : new Set())
                    }
                    className="accent-emerald-500"
                  />
                </th>
                <th className="px-3 py-2.5">IP</th>
                <th className="px-3 py-2.5">Tipo</th>
                <th className="px-3 py-2.5">Hostname</th>
                <th className="px-3 py-2.5">Fabricante</th>
                <th className="px-3 py-2.5">MAC</th>
                <th className="px-3 py-2.5">Latência</th>
                <th className="px-3 py-2.5">Portas</th>
                <th className="px-3 py-2.5">Serviço / Web</th>
                <th className="px-3 py-2.5">Agente SonarGrid</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {!rows.length ? (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-slate-500">
                    Nenhum dispositivo descoberto ainda.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.ip_address} className="hover:bg-slate-800/40">
                    <td className="px-3 py-2.5">
                      <input
                        type="checkbox"
                        checked={selectedIps.has(r.ip_address)}
                        onChange={(e) => {
                          const next = new Set(selectedIps);
                          if (e.target.checked) next.add(r.ip_address);
                          else next.delete(r.ip_address);
                          setSelectedIps(next);
                        }}
                        className="accent-emerald-500"
                      />
                    </td>
                    <td className="px-3 py-2.5 font-mono font-semibold text-white">{r.ip_address}</td>
                    <td className="px-3 py-2.5">
                      {r.device_type ? (
                        <span className="sg-badge bg-sky-500/15 text-sky-400">{r.device_type}</span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-slate-200">{r.hostname || "—"}</td>
                    <td className="px-3 py-2.5 text-slate-300">{r.vendor || "—"}</td>
                    <td className="px-3 py-2.5 font-mono text-slate-400">{r.mac_address || "—"}</td>
                    <td className="px-3 py-2.5 text-slate-300">
                      {r.latency_ms != null ? `${r.latency_ms} ms` : "—"}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {(r.open_ports || []).length
                          ? r.open_ports.map((p) => (
                              <span key={p} className="sg-badge bg-slate-800 font-mono text-[10px] text-slate-300">
                                {p}
                              </span>
                            ))
                          : "—"}
                      </div>
                    </td>
                    <td className="max-w-[180px] truncate px-3 py-2.5 text-slate-400" title={r.http_title || ""}>
                      {r.http_title || "—"}
                    </td>
                    <td className="px-3 py-2.5">
                      {r.has_agent && r.agent_host_id ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            className="sg-btn sg-btn-sm"
                            onClick={() => onOpenHost(r.agent_host_id!)}
                          >
                            <StatusBadge status={r.agent_status} /> {r.agent_hostname || ""}
                          </button>
                          <button
                            type="button"
                            className="sg-btn sg-btn-sm"
                            onClick={() => openModal([r.ip_address])}
                          >
                            Atualizar
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {r.asset_host_id && (
                            <button
                              type="button"
                              className="sg-btn sg-btn-sm"
                              onClick={() => onOpenHost(r.asset_host_id!)}
                            >
                              Editar ativo
                            </button>
                          )}
                          <button
                            type="button"
                            className="sg-btn sg-btn-sm"
                            onClick={() => openModal([r.ip_address])}
                          >
                            Instalar
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => {
            stopTimers();
            setModalOpen(false);
          }}
        >
          <div
            className="sg-panel w-full max-w-2xl max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sg-panel-header">
              <h3 className="text-sm font-semibold text-white">
                Instalar Agente via Rede ({modalTargets.length} host{modalTargets.length === 1 ? "" : "s"})
              </h3>
              <button
                type="button"
                className="sg-btn sg-btn-sm"
                onClick={() => {
                  stopTimers();
                  setModalOpen(false);
                }}
              >
                <X size={14} /> Fechar
              </button>
            </div>
            <form onSubmit={handleSubmit} className="space-y-4 p-4">
              <div>
                <div className="mb-1 text-xs text-slate-400">Hosts selecionados</div>
                <div className="flex flex-wrap gap-1.5">
                  {modalTargets.map((ip) => (
                    <span key={ip} className="sg-badge bg-sky-500/15 font-mono text-sky-400">
                      {ip}
                    </span>
                  ))}
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-slate-400">Método de envio</label>
                  <select
                    className="sg-input"
                    value={method}
                    onChange={(e) => setMethod(e.target.value as typeof method)}
                  >
                    <option value="command">Apenas gerar comando (copiar e rodar)</option>
                    <option value="ssh">Linux / SSH (porta 22)</option>
                    <option value="winrm">Windows / WinRM (PowerShell + Python)</option>
                    <option value="winrm_msi">Windows / WinRM (MSI silencioso, sem Python)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-400">Grupo</label>
                  <input className="sg-input" value={group} onChange={(e) => setGroup(e.target.value)} />
                </div>
              </div>

              {method !== "command" && (
                <div className="grid gap-3 md:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs text-slate-400">Usuário</label>
                    <input
                      className="sg-input"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Ex: Admin ou root"
                      autoComplete="off"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-slate-400">Senha (não é salva)</label>
                    <input
                      type="password"
                      className="sg-input"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-300">
                  <input
                    type="checkbox"
                    checked={scanLocal}
                    onChange={(e) => setScanLocal(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  Ativar varredura LAN (--scan-local)
                </label>
                <button type="submit" className="sg-btn-primary" disabled={sending}>
                  {sending ? (
                    <>
                      <Loader2 size={14} className="animate-spin" /> Enviando ({elapsed}s)...
                    </>
                  ) : method === "command" ? (
                    "Gerar Comando"
                  ) : (
                    "Enviar Instalação"
                  )}
                </button>
              </div>

              {results.length > 0 && (
                <div className="space-y-2 border-t border-slate-800 pt-3">
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${
                      allFailed || allManual
                        ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    }`}
                  >
                    <strong>
                      {allFailed
                        ? "Finalizado com falhas"
                        : allManual
                        ? "Ação manual necessária"
                        : hasSuccess
                        ? "Instalação enviada com sucesso"
                        : "Comandos prontos"}{" "}
                      ({elapsed}s)
                    </strong>
                    {hbText && <span className="text-xs text-slate-300">{hbText}</span>}
                  </div>
                  {results.map((it) => (
                    <div key={it.ip} className="rounded-lg border border-slate-800 bg-sg-input p-3 text-xs">
                      <div className="mb-1 flex items-center justify-between">
                        <strong className="font-mono text-white">{it.ip}</strong>
                        <StatusBadge status={it.status} />
                      </div>
                      <div className="mb-2 text-slate-400">{it.message}</div>
                      {it.output && (
                        <>
                          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-emerald-300">
                            {it.output}
                          </pre>
                          <button
                            type="button"
                            className="sg-btn sg-btn-sm mt-2"
                            onClick={async () => {
                              await navigator.clipboard.writeText(it.output || "");
                              onToast("Comando copiado!");
                            }}
                          >
                            <Copy size={12} /> Copiar
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
