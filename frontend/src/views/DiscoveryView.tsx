import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Copy, Download, Loader2, Radar, Search, Send, Trash2, X } from "lucide-react";
import { api } from "../api";
import { StatusBadge } from "../components/Charts";
import { type ColumnOption, ColumnPicker, useColumnVisibility } from "../components/ColumnPicker";
import type {
  DiscoveryIssueFilter,
  DiscoveryState,
  DiscoveryStatusFilter,
  Host,
  RemoteInstallResultItem,
  SettingsData,
} from "../types";
import { downloadTextFile, formatTime } from "../utils";

const DISCOVERY_COLUMNS: ColumnOption[] = [
  { key: "ip", label: "IP", defaultVisible: true },
  { key: "type", label: "Tipo", defaultVisible: true },
  { key: "hostname", label: "Hostname", defaultVisible: true },
  { key: "vendor", label: "Fabricante", defaultVisible: true },
  { key: "model", label: "Modelo", defaultVisible: true },
  { key: "domain", label: "Domínio", defaultVisible: true },
  { key: "group", label: "Grupo / Local", defaultVisible: true },
  { key: "subnet", label: "Sub-rede", defaultVisible: true },
  { key: "mac", label: "MAC", defaultVisible: true },
  { key: "latency", label: "Latência", defaultVisible: true },
  { key: "ports", label: "Portas", defaultVisible: true },
  { key: "http", label: "Serviço / Web", defaultVisible: true },
  { key: "created", label: "Criado em", defaultVisible: true },
  { key: "direct", label: "Últ. Scan Direto", defaultVisible: true },
  { key: "indirect", label: "Últ. Scan LAN", defaultVisible: true },
  { key: "agent", label: "Agente SonarGrid", defaultVisible: true },
];

type ScanRequestItem = {
  id: string;
  host_id: string;
  host_name: string;
  subnet: string;
  scan_ports: boolean;
  snmp_enabled: boolean;
  status: string;
  alive_count: number;
  error_msg?: string;
  created_at: number;
  finished_at?: number;
};

export function DiscoveryView({
  discovery,
  settings,
  onRefresh,
  onOpenHost,
  onToast,
  isV2 = false,
  statusFilter = "all",
  issueFilter = "",
  onClearSidebarFilters,
}: {
  discovery: DiscoveryState | null;
  settings: SettingsData | null;
  onRefresh: () => Promise<void>;
  onOpenHost: (id: string) => void;
  onToast: (msg: string) => void;
  isV2?: boolean;
  statusFilter?: DiscoveryStatusFilter;
  issueFilter?: DiscoveryIssueFilter;
  onClearSidebarFilters?: () => void;
}) {
  const [subnet, setSubnet] = useState("");
  const [scanPorts, setScanPorts] = useState(true);
  const [snmpEnabled, setSnmpEnabled] = useState(true);
  const [snmpCommunity, setSnmpCommunity] = useState("public");
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [agents, setAgents] = useState<Host[]>([]);
  const [scanRequests, setScanRequests] = useState<ScanRequestItem[]>([]);
  const [queueingScan, setQueueingScan] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [filterType, setFilterType] = useState("all");
  const [filterPort, setFilterPort] = useState("");
  const [selectedIps, setSelectedIps] = useState<Set<string>>(new Set());
  const [colFilter, setColFilter] = useState<Record<string, string>>({});
  const colVis = useColumnVisibility("sg_cols_discovery", DISCOVERY_COLUMNS);
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);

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

  const loadMeta = async () => {
    try {
      const [hRes, sRes] = await Promise.all([
        api<{ hosts?: Host[] }>("/api/hosts"),
        api<{ requests?: ScanRequestItem[] }>("/api/discovery/scan-requests?limit=8"),
      ]);
      const list = (hRes.hosts || []).filter(
        (h) => h.has_agent && String(h.os_name || "").toLowerCase() !== "android"
      );
      setAgents(list);
      if (!selectedAgentId && list.length > 0) {
        const online = list.find((h) => h.status === "online") || list[0];
        setSelectedAgentId(online.id);
      }
      setScanRequests(sRes.requests || []);
    } catch {
      // silencioso
    }
  };

  useEffect(() => {
    loadMeta();
    const id = window.setInterval(loadMeta, 12000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const allRows = discovery?.results || [];
  const deviceTypes = useMemo(
    () => Array.from(new Set(allRows.map((r) => r.device_type || "").filter(Boolean))).sort(),
    [allRows]
  );
  const rows = useMemo(() => {
    const portNum = filterPort.trim();
    const nowSec = Date.now() / 1000;
    return allRows.filter((r) => {
      if (filterType !== "all" && (r.device_type || "") !== filterType) return false;
      if (portNum && !(r.open_ports || []).some((p) => String(p) === portNum)) return false;
      if (isV2 && statusFilter !== "all") {
        const ts = Number(r.last_indirect_scan || r.discovered_at || 0);
        const maxAge = statusFilter === "24h" ? 86400 : 7 * 86400;
        if (!ts || nowSec - ts > maxAge) return false;
      }
      if (isV2 && issueFilter) {
        if ((r.scan_issue || "") !== issueFilter) return false;
      }
      if (isV2) {
        const checks: [string, string][] = [
          ["ip", r.ip_address || ""],
          ["type", r.device_type || ""],
          ["hostname", r.hostname || ""],
          ["vendor", r.vendor || ""],
          ["model", r.model || ""],
          ["domain", r.domain || ""],
          ["group", r.group_location || ""],
          ["subnet", r.subnet || ""],
          ["mac", r.mac_address || ""],
          ["latency", r.latency_ms != null ? `${r.latency_ms} ms` : ""],
          ["ports", (r.open_ports || []).join(", ")],
          ["http", r.http_title || ""],
          ["created", r.first_discovered_at ? formatTime(r.first_discovered_at) : ""],
          ["direct", r.last_direct_scan ? formatTime(r.last_direct_scan) : ""],
          ["indirect", r.last_indirect_scan || r.discovered_at ? formatTime(r.last_indirect_scan || r.discovered_at!) : ""],
          ["agent", r.has_agent ? `online ${r.agent_hostname || ""}` : "sem agente"],
        ];
        for (const [k, val] of checks) {
          const q = (colFilter[k] || "").trim().toLowerCase();
          if (q && !val.toLowerCase().includes(q)) return false;
        }
      }
      return true;
    });
  }, [allRows, filterType, filterPort, isV2, statusFilter, issueFilter, colFilter]);

  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const visibleRows = isV2 ? rows.slice(startIdx, startIdx + pageSize) : rows;

  const exportDelimited = (sep: string, ext: string) => {
    const header = ["IP", "Tipo", "Hostname", "Fabricante", "Modelo", "MAC", "Latência (ms)", "Portas", "Web/Título", "Agente"].join(sep);
    const lines = rows.map((r) =>
      [
        r.ip_address,
        r.device_type || "",
        r.hostname || "",
        r.vendor || "",
        r.model || "",
        r.mac_address || "",
        r.latency_ms ?? "",
        (r.open_ports || []).join(","),
        r.http_title || "",
        r.has_agent ? "Instalado" : "Sem agente",
      ]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(sep)
    );
    downloadTextFile(`net-scan.${ext}`, [header, ...lines].join("\r\n"), "text/csv;charset=utf-8");
    onToast(`Exportado ${rows.length} dispositivo(s)!`);
  };

  const startAgentNetScan = async () => {
    if (!subnet.trim()) {
      onToast("Informe uma sub-rede privada (ex.: 192.168.1.0/24).");
      return;
    }
    setQueueingScan(true);
    try {
      await api("/api/discovery/request-agent-scan", {
        method: "POST",
        body: JSON.stringify({
          host_id: selectedAgentId || undefined,
          subnet: subnet.trim(),
          scan_ports: scanPorts,
          snmp_enabled: snmpEnabled,
          snmp_community: snmpCommunity.trim() || "public",
        }),
      });
      onToast("Net Scan agendado! O agente executará no próximo heartbeat (~30s).");
      await loadMeta();
    } catch (e) {
      onToast(`Erro: ${(e as Error).message}`);
    } finally {
      setQueueingScan(false);
    }
  };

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

  const clearDiscovery = async () => {
    if (
      !window.confirm(
        "Excluir TODOS os dispositivos da Descoberta de Rede?\n\nHosts com agente instalado e ativos editados manualmente serão preservados."
      )
    ) {
      return;
    }
    setClearing(true);
    try {
      const res = await api<{ removed_discovery?: number; removed_disc_hosts?: number }>("/api/discovery/clear", {
        method: "POST",
      });
      setSelectedIps(new Set());
      onToast(
        `Descoberta limpa: ${res.removed_discovery ?? 0} registro(s) e ${res.removed_disc_hosts ?? 0} host(s) sem agente removido(s).`
      );
      await onRefresh();
      await loadMeta();
    } catch (e) {
      onToast(`Erro ao limpar descoberta: ${(e as Error).message}`);
    } finally {
      setClearing(false);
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
            Portas TCP
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={snmpEnabled}
              onChange={(e) => setSnmpEnabled(e.target.checked)}
              className="accent-emerald-500"
            />
            SNMP leitura (v2c)
          </label>
          {snmpEnabled && (
            <input
              className="sg-input w-28 py-1.5 font-mono text-xs"
              placeholder="public"
              title="Comunidade SNMP somente leitura"
              value={snmpCommunity}
              onChange={(e) => setSnmpCommunity(e.target.value)}
            />
          )}
          <select
            className="sg-input w-56 py-1.5 text-xs"
            value={selectedAgentId}
            onChange={(e) => setSelectedAgentId(e.target.value)}
            disabled={agents.length === 0}
            title="Agente dentro da LAN que executará o Net Scan"
          >
            {agents.length === 0 ? (
              <option value="">Nenhum agente nesta organização</option>
            ) : (
              <option value="">Auto (primeiro agente online)</option>
            )}
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.alias || a.hostname} ({a.status === "online" ? "online" : "offline"})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="sg-btn-primary"
            disabled={queueingScan || agents.length === 0}
            onClick={startAgentNetScan}
            title={agents.length === 0 ? "Instale um agente nesta organização para executar o Net Scan" : undefined}
          >
            <Radar size={14} /> {queueingScan ? "Agendando..." : "Net Scan via Agente"}
          </button>
          {!discovery?.is_cloud && (
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              disabled={discovery?.scan_running}
              onClick={startScan}
              title="Varredura local direta pelo servidor (quando hospedado na mesma LAN)"
            >
              {discovery?.scan_running ? "Varrendo..." : "Scan Local (Servidor)"}
            </button>
          )}
        </div>
        {agents.length === 0 && (
          <div className="border-t border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            <strong>Nenhum agente vinculado a esta organização.</strong> O Net Scan na rede local precisa ser executado por um
            agente Windows (<code>.msi</code>) ou Android (<code>.apk</code>) instalado na mesma LAN usando o{" "}
            <strong>Token do Agente exclusivo desta organização</strong> (aba <em>Agente (MSI / APK)</em>).
          </div>
        )}
        {scanRequests.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 px-4 py-2 text-[11px] text-slate-400">
            <span className="font-semibold text-slate-300">Últimos Net Scans:</span>
            {scanRequests.slice(0, 4).map((sr) => {
              const cls =
                sr.status === "completed"
                  ? "bg-emerald-500/15 text-emerald-300"
                  : sr.status === "failed"
                  ? "bg-rose-500/15 text-rose-300"
                  : sr.status === "running"
                  ? "bg-sky-500/15 text-sky-300"
                  : "bg-amber-500/15 text-amber-300";
              const label =
                sr.status === "completed"
                  ? `${sr.alive_count} disp.`
                  : sr.status === "failed"
                  ? "erro"
                  : sr.status === "running"
                  ? "executando"
                  : "aguardando";
              return (
                <span key={sr.id} className={`sg-badge ${cls}`} title={sr.error_msg || `${sr.host_name} · ${sr.subnet}`}>
                  {sr.host_name}: {sr.subnet} ({label})
                </span>
              );
            })}
          </div>
        )}
        {discovery?.latest_scan && (
          <div className="border-t border-slate-800/80 px-4 py-2 text-xs text-slate-400">
            Última varredura do servidor: {discovery.latest_scan.subnet} · {discovery.latest_scan.alive_count} hosts ativos de{" "}
            {discovery.latest_scan.total_ips} IPs (
            {formatTime(discovery.latest_scan.finished_at || discovery.latest_scan.started_at)}).
          </div>
        )}
      </div>

      <div className="sg-panel">
        <div className="sg-panel-header flex-wrap gap-2">
          <h2 className="text-sm font-semibold text-white">Dispositivos Descobertos</h2>
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="sg-input w-40 py-1 text-xs"
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
            >
              <option value="all">Todos os tipos</option>
              {deviceTypes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <input
              className="sg-input w-24 py-1 text-xs font-mono"
              placeholder="Porta..."
              value={filterPort}
              onChange={(e) => setFilterPort(e.target.value)}
            />
            <button type="button" className="sg-btn sg-btn-sm" onClick={() => exportDelimited(";", "csv")}>
              <Download size={13} /> CSV
            </button>
            <button type="button" className="sg-btn sg-btn-sm" onClick={() => exportDelimited("\t", "xls")}>
              <Download size={13} /> XLS
            </button>
            <button
              type="button"
              className="sg-btn sg-btn-sm border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
              disabled={clearing || allRows.length === 0}
              onClick={clearDiscovery}
              title="Excluir todos os dispositivos da Descoberta de Rede (preserva agentes instalados)"
            >
              <Trash2 size={13} /> {clearing ? "Limpando..." : "Limpar todos"}
            </button>
            <span className="sg-badge bg-slate-800 text-slate-300">{selectedIps.size} selecionado(s)</span>
            <button
              type="button"
              className="sg-btn-primary sg-btn-sm"
              disabled={selectedIps.size === 0}
              onClick={() => openModal(Array.from(selectedIps))}
            >
              <Send size={13} /> Instalar / Atualizar via Rede
            </button>
            <ColumnPicker
              options={DISCOVERY_COLUMNS}
              order={colVis.order}
              visibleKeys={colVis.visibleKeys}
              defaultOrder={colVis.defaultOrder}
              defaultVisible={colVis.defaultVisible}
              onSave={colVis.saveConfig}
            />
            <span className="sg-badge bg-sky-500/15 text-sky-400">{rows.length} dispositivos</span>
          </div>
        </div>
        {isV2 && (statusFilter !== "all" || issueFilter) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/25 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-100">
            <span>
              Filtro lateral ativo:{" "}
              <strong>
                {statusFilter === "24h"
                  ? "Varredos nas últimas 24h"
                  : statusFilter === "7d"
                    ? "Varredos nos últimos 7 dias"
                    : ""}
                {statusFilter !== "all" && issueFilter ? " · " : ""}
                {issueFilter || ""}
              </strong>
            </span>
            {onClearSidebarFilters && (
              <button type="button" className="sg-btn sg-btn-sm" onClick={onClearSidebarFilters}>
                <X size={12} /> Limpar filtro lateral
              </button>
            )}
          </div>
        )}
        {isV2 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-2 text-xs text-slate-400">
            <div>
              Exibindo{" "}
              <strong className="text-slate-200">
                {rows.length === 0 ? 0 : startIdx + 1}-{Math.min(startIdx + pageSize, rows.length)}
              </strong>{" "}
              de <strong className="text-slate-200">{rows.length}</strong> dispositivos
            </div>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1.5">
                <span>Exibir:</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="sg-input py-1 px-2 text-xs w-20"
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={250}>250</option>
                </select>
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="sg-btn sg-btn-sm px-2"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft size={14} /> Anterior
                </button>
                <span className="px-2 font-mono text-slate-300">
                  {safePage}/{totalPages}
                </span>
                <button
                  type="button"
                  className="sg-btn sg-btn-sm px-2"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Próxima <ChevronRight size={14} />
                </button>
              </div>
            </div>
          </div>
        )}
        <div className="sg-table-wrap overflow-x-auto">
          <table className={`w-full ${isV2 ? "min-w-[1650px]" : "min-w-[1150px]"} text-left text-xs`}>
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
                {colVis.visibleKeys.map((key) => {
                  const labels: Record<string, string> = {
                    ip: "IP",
                    type: "Tipo",
                    hostname: "Hostname",
                    vendor: "Fabricante",
                    model: "Modelo",
                    domain: "Domínio",
                    group: "Grupo / Local",
                    subnet: "Sub-rede",
                    mac: "MAC",
                    latency: "Latência",
                    ports: "Portas",
                    http: "Serviço / Web",
                    created: "Criado em",
                    direct: "Últ. Scan Direto",
                    indirect: "Últ. Scan LAN",
                    agent: "Agente SonarGrid",
                  };
                  return (
                    <th key={key} className="px-3 py-2.5 whitespace-nowrap">
                      {labels[key] || key}
                    </th>
                  );
                })}
              </tr>
              {isV2 && (
                <tr className="border-t border-slate-800/80 bg-slate-950/60 normal-case">
                  <th />
                  {colVis.visibleKeys.map((key) => (
                    <th key={key} className="px-2 py-1.5 font-normal">
                      <div className="relative">
                        <Search size={11} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500" />
                        <input
                          type="text"
                          value={colFilter[key] || ""}
                          onChange={(e) => {
                            setColFilter((f) => ({ ...f, [key]: e.target.value }));
                            setPage(1);
                          }}
                          placeholder="Filtrar..."
                          className="w-full min-w-[76px] rounded border border-slate-800 bg-sg-bg py-1 pl-5 pr-1.5 text-[11px] text-slate-200 placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none"
                        />
                      </div>
                    </th>
                  ))}
                </tr>
              )}
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {!visibleRows.length ? (
                <tr>
                  <td colSpan={colVis.visibleKeys.length + 1} className="px-4 py-8 text-center text-slate-500">
                    Nenhum dispositivo encontrado para os filtros aplicados.
                  </td>
                </tr>
              ) : (
                visibleRows.map((r) => (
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
                    {colVis.visibleKeys.map((key) => {
                      if (key === "ip")
                        return (
                          <td key={key} className="px-3 py-2.5 font-mono font-semibold text-white">
                            {r.ip_address}
                          </td>
                        );
                      if (key === "type")
                        return (
                          <td key={key} className="px-3 py-2.5">
                            {r.device_type ? (
                              <span className="sg-badge bg-sky-500/15 text-sky-400">{r.device_type}</span>
                            ) : (
                              "—"
                            )}
                          </td>
                        );
                      if (key === "hostname")
                        return (
                          <td key={key} className="px-3 py-2.5 text-slate-200">
                            {r.hostname || "—"}
                          </td>
                        );
                      if (key === "vendor")
                        return (
                          <td key={key} className="px-3 py-2.5 text-slate-300">
                            {r.vendor || "—"}
                          </td>
                        );
                      if (key === "model")
                        return (
                          <td key={key} className="px-3 py-2.5 text-slate-300">
                            {r.model || "—"}
                          </td>
                        );
                      if (key === "domain")
                        return (
                          <td key={key} className="px-3 py-2.5 text-slate-300">
                            {r.domain || "—"}
                          </td>
                        );
                      if (key === "group")
                        return (
                          <td key={key} className="px-3 py-2.5 text-slate-300">
                            {r.group_location || "—"}
                          </td>
                        );
                      if (key === "subnet")
                        return (
                          <td key={key} className="px-3 py-2.5 font-mono text-slate-400">
                            {r.subnet || "—"}
                          </td>
                        );
                      if (key === "mac")
                        return (
                          <td key={key} className="px-3 py-2.5 font-mono text-slate-400">
                            {r.mac_address || "—"}
                          </td>
                        );
                      if (key === "latency")
                        return (
                          <td key={key} className="px-3 py-2.5 text-slate-300">
                            {r.latency_ms != null ? `${r.latency_ms} ms` : "—"}
                          </td>
                        );
                      if (key === "ports")
                        return (
                          <td key={key} className="px-3 py-2.5">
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
                        );
                      if (key === "http")
                        return (
                          <td key={key} className="max-w-[180px] truncate px-3 py-2.5 text-slate-400" title={r.http_title || ""}>
                            {r.http_title || "—"}
                          </td>
                        );
                      if (key === "created")
                        return (
                          <td key={key} className="whitespace-nowrap px-3 py-2.5 text-slate-400">
                            {r.first_discovered_at ? formatTime(r.first_discovered_at) : "—"}
                          </td>
                        );
                      if (key === "direct")
                        return (
                          <td key={key} className="whitespace-nowrap px-3 py-2.5 text-slate-400">
                            {r.last_direct_scan ? formatTime(r.last_direct_scan) : "—"}
                          </td>
                        );
                      if (key === "indirect")
                        return (
                          <td key={key} className="whitespace-nowrap px-3 py-2.5 text-slate-400">
                            {r.last_indirect_scan || r.discovered_at
                              ? formatTime(r.last_indirect_scan || r.discovered_at!)
                              : "—"}
                          </td>
                        );
                      if (key === "agent")
                        return (
                          <td key={key} className="px-3 py-2.5">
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
                        );
                      return null;
                    })}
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
