import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowUpCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FolderSync,
  Globe,
  RefreshCw,
  Save,
  Search,
  Server,
} from "lucide-react";
import { api } from "../api";
import { type ColumnOption, ColumnPicker, useColumnVisibility } from "../components/ColumnPicker";
import type { TaskItem } from "../types";
import { formatTime } from "../utils";

export interface UpdatesConfig {
  mode: "vendor" | "fileserver";
  file_server_url: string;
  file_server_user: string;
  file_server_path_pattern: string;
  auto_check: boolean;
  package_overrides?: Record<string, { winget_id?: string; apt_pkg?: string; vendor_url?: string; local_file?: string }>;
}

export interface UpdateHostRef {
  id: string;
  name: string;
  os_name: string;
  status: string;
  has_agent: boolean;
}

export interface UpdateItem {
  key: string;
  name: string;
  version: string;
  publisher: string;
  type: string;
  platform: string;
  total: number;
  winget_id: string;
  apt_pkg: string;
  vendor_url: string;
  local_file: string;
  latest_version: string;
  update_status: "outdated" | "updating" | "tracked" | "up_to_date" | "unknown";
  hosts: UpdateHostRef[];
  host_ids: string[];
}

interface UpdatesOverviewResponse {
  config: UpdatesConfig;
  items: UpdateItem[];
  tasks: TaskItem[];
  summary: {
    total: number;
    outdated: number;
    tracked: number;
    up_to_date: number;
    updating: number;
  };
}

const UPDATE_COLUMNS: ColumnOption[] = [
  { key: "name", label: "Software", defaultVisible: true },
  { key: "version", label: "Versão Instalada", defaultVisible: true },
  { key: "latest_version", label: "Versão Atual", defaultVisible: true },
  { key: "publisher", label: "Fabricante / Pacote", defaultVisible: true },
  { key: "status", label: "Status", defaultVisible: true },
  { key: "total", label: "Total Hosts", defaultVisible: true },
  { key: "action", label: "Update", defaultVisible: true },
];

const STATUS_BADGE: Record<UpdateItem["update_status"], { label: string; cls: string }> = {
  outdated: { label: "Desatualizado", cls: "border-rose-500/40 bg-rose-500/15 text-rose-300" },
  updating: { label: "Atualizando", cls: "border-amber-500/40 bg-amber-500/15 text-amber-300" },
  tracked: { label: "Pronto p/ Update", cls: "border-sky-500/35 bg-sky-500/15 text-sky-300" },
  up_to_date: { label: "Atualizado", cls: "border-emerald-500/35 bg-emerald-500/15 text-emerald-300" },
  unknown: { label: "Não verificado", cls: "border-slate-700 bg-slate-800/70 text-slate-400" },
};

export function UpdatesView({
  onToast,
  onOpenHost,
}: {
  onToast: (msg: string) => void;
  onOpenHost: (id: string) => void;
}) {
  const [data, setData] = useState<UpdatesOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [savingCfg, setSavingCfg] = useState(false);
  const [showFileServerCfg, setShowFileServerCfg] = useState(false);
  const [onlyOutdated, setOnlyOutdated] = useState(true);
  const [colFilter, setColFilter] = useState<Record<string, string>>({});
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  const colVis = useColumnVisibility("sg_cols_updates_v3", UPDATE_COLUMNS);

  // Drill-down: software selecionado -> lista de hosts para escolher quais atualizar
  const [selectedSoftwareKey, setSelectedSoftwareKey] = useState<string | null>(null);
  const [selectedHostIds, setSelectedHostIds] = useState<Set<string>>(new Set());
  const [hostSearch, setHostSearch] = useState("");
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

  const [cfgDraft, setCfgDraft] = useState<UpdatesConfig>({
    mode: "vendor",
    file_server_url: "",
    file_server_user: "",
    file_server_path_pattern: "{software}/{software}.exe",
    auto_check: false,
  });

  const loadUpdates = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<UpdatesOverviewResponse>("/api/updates");
      setData(res);
      setCfgDraft(res.config);
      // Se ainda não houver softwares desatualizados detectados, mostra todos para não parecer vazio
      if ((res.summary?.outdated || 0) === 0 && onlyOutdated) {
        setOnlyOutdated(false);
      }
    } catch (e) {
      onToast(`Erro ao carregar updates: ${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [onToast, onlyOutdated]);

  useEffect(() => {
    loadUpdates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedSoftware = useMemo(() => {
    if (!selectedSoftwareKey) return null;
    return (data?.items || []).find((i) => i.key === selectedSoftwareKey) || null;
  }, [data, selectedSoftwareKey]);

  const openSoftwareHosts = (item: UpdateItem) => {
    setSelectedSoftwareKey(item.key);
    setHostSearch("");
    // Pré-seleciona os hosts que possuem agente instalado
    setSelectedHostIds(new Set(item.hosts.filter((h) => h.has_agent).map((h) => h.id)));
  };

  const saveConfig = async (nextCfg: UpdatesConfig) => {
    setSavingCfg(true);
    try {
      const res = await api<{ ok: boolean; config: UpdatesConfig }>("/api/updates/config", {
        method: "POST",
        body: JSON.stringify({ config: nextCfg }),
      });
      setCfgDraft(res.config);
      setData((d) => (d ? { ...d, config: res.config } : d));
      onToast("Configuração de Update / File Server salva!");
    } catch (e) {
      onToast(`Erro ao salvar configuração: ${(e as Error).message}`);
    } finally {
      setSavingCfg(false);
    }
  };

  const handleCheckUpdates = async () => {
    setChecking(true);
    try {
      const res = await api<{ ok: boolean; message: string }>("/api/updates/check", {
        method: "POST",
        body: JSON.stringify({}),
      });
      onToast(res.message);
      await loadUpdates();
    } catch (e) {
      onToast(`Erro ao verificar atualizações: ${(e as Error).message}`);
    } finally {
      setChecking(false);
    }
  };

  const handleApplyToSelectedHosts = async () => {
    if (!selectedSoftware) return;
    const hostIds = Array.from(selectedHostIds);
    if (!hostIds.length) {
      onToast("Selecione pelo menos um computador para atualizar.");
      return;
    }
    const modeLabel =
      cfgDraft.mode === "fileserver" ? "File Server Local" : "Site do Fabricante (winget/APT)";
    const ok = window.confirm(
      `Confirmar update de "${selectedSoftware.name}" em ${hostIds.length} computador(es) selecionado(s) usando: ${modeLabel}?`,
    );
    if (!ok) return;

    setApplying(true);
    try {
      const res = await api<{ ok: boolean; message: string }>("/api/updates/apply", {
        method: "POST",
        body: JSON.stringify({
          software_name: selectedSoftware.name,
          host_ids: hostIds,
          source: cfgDraft.mode,
          winget_id: selectedSoftware.winget_id,
          apt_pkg: selectedSoftware.apt_pkg,
          local_file: selectedSoftware.local_file,
          file_server_url: cfgDraft.file_server_url,
        }),
      });
      onToast(res.message);
      await loadUpdates();
    } catch (e) {
      onToast(`Erro ao agendar update: ${(e as Error).message}`);
    } finally {
      setApplying(false);
    }
  };

  const handleQuickUpdateRow = async (item: UpdateItem) => {
    const agentHosts = item.hosts.filter((h) => h.has_agent).map((h) => h.id);
    if (!agentHosts.length) {
      onToast("Nenhum host com agente instalado para este software.");
      return;
    }
    const modeLabel =
      cfgDraft.mode === "fileserver" ? "File Server Local" : "Site do Fabricante (winget/APT)";
    if (
      !window.confirm(
        `Atualizar "${item.name}" em todos os ${agentHosts.length} host(s) via ${modeLabel}?`,
      )
    ) {
      return;
    }
    setApplyingKey(item.key);
    try {
      const res = await api<{ ok: boolean; message: string }>("/api/updates/apply", {
        method: "POST",
        body: JSON.stringify({
          software_name: item.name,
          host_ids: agentHosts,
          source: cfgDraft.mode,
          winget_id: item.winget_id,
          apt_pkg: item.apt_pkg,
          local_file: item.local_file,
          file_server_url: cfgDraft.file_server_url,
        }),
      });
      onToast(res.message);
      await loadUpdates();
    } catch (e) {
      onToast(`Erro ao agendar update: ${(e as Error).message}`);
    } finally {
      setApplyingKey(null);
    }
  };

  const filteredItems = useMemo(() => {
    return (data?.items || []).filter((item) => {
      if (onlyOutdated && item.update_status !== "outdated" && item.update_status !== "updating") {
        return false;
      }
      const checks: [string, string][] = [
        ["name", item.name],
        ["version", item.version],
        ["latest_version", item.latest_version],
        ["publisher", `${item.publisher} ${item.winget_id} ${item.apt_pkg}`],
        ["status", STATUS_BADGE[item.update_status]?.label || item.update_status],
        ["total", String(item.total)],
      ];
      for (const [k, val] of checks) {
        const q = (colFilter[k] || "").trim().toLowerCase();
        if (q && !val.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [data, onlyOutdated, colFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const pageItems = filteredItems.slice(startIdx, startIdx + pageSize);

  const summary = data?.summary || { total: 0, outdated: 0, tracked: 0, up_to_date: 0, updating: 0 };

  const visibleHostsForSelected = useMemo(() => {
    if (!selectedSoftware) return [];
    const q = hostSearch.trim().toLowerCase();
    if (!q) return selectedSoftware.hosts;
    return selectedSoftware.hosts.filter((h) =>
      `${h.name} ${h.os_name} ${h.status}`.toLowerCase().includes(q),
    );
  }, [selectedSoftware, hostSearch]);

  const selectableHosts = visibleHostsForSelected.filter((h) => h.has_agent);
  const allSelectableChecked =
    selectableHosts.length > 0 && selectableHosts.every((h) => selectedHostIds.has(h.id));

  return (
    <div className="space-y-4">
      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="sg-panel p-3.5">
          <div className="text-[11px] font-semibold uppercase text-slate-400">Softwares Inventariados</div>
          <div className="mt-1 text-2xl font-bold text-white">{summary.total}</div>
        </div>
        <div className="sg-panel border-rose-500/25 p-3.5">
          <div className="text-[11px] font-semibold uppercase text-rose-400">Desatualizados</div>
          <div className="mt-1 text-2xl font-bold text-rose-300">{summary.outdated}</div>
        </div>
        <div className="sg-panel border-sky-500/25 p-3.5">
          <div className="text-[11px] font-semibold uppercase text-sky-400">Rastreados (Fabricante)</div>
          <div className="mt-1 text-2xl font-bold text-sky-300">{summary.tracked}</div>
        </div>
        <div className="sg-panel border-amber-500/25 p-3.5">
          <div className="text-[11px] font-semibold uppercase text-amber-400">Atualizando</div>
          <div className="mt-1 text-2xl font-bold text-amber-300">{summary.updating}</div>
        </div>
      </div>

      {/* Mode Selector + File Server */}
      <div className="sg-card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-slate-300">Origem do Update:</span>
            <button
              type="button"
              onClick={() => {
                const next = { ...cfgDraft, mode: "vendor" as const };
                setCfgDraft(next);
                saveConfig(next);
              }}
              className={`sg-btn sg-btn-sm ${
                cfgDraft.mode === "vendor"
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                  : ""
              }`}
            >
              <Globe size={13} /> Fabricante (Direto)
            </button>
            <button
              type="button"
              onClick={() => {
                const next = { ...cfgDraft, mode: "fileserver" as const };
                setCfgDraft(next);
                setShowFileServerCfg(true);
                saveConfig(next);
              }}
              className={`sg-btn sg-btn-sm ${
                cfgDraft.mode === "fileserver"
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                  : ""
              }`}
            >
              <Server size={13} /> File Server Local
            </button>
            <button
              type="button"
              onClick={() => setShowFileServerCfg((v) => !v)}
              className="sg-btn sg-btn-sm"
            >
              <FolderSync size={13} /> {showFileServerCfg ? "Ocultar File Server" : "Configurar File Server"}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              disabled={checking}
              onClick={handleCheckUpdates}
            >
              <RefreshCw size={13} className={checking ? "animate-spin" : ""} />{" "}
              {checking ? "Verificando..." : "Verificar Atualizações"}
            </button>
          </div>
        </div>

        {showFileServerCfg && (
          <div className="space-y-3 rounded-xl border border-sky-500/30 bg-slate-900/70 p-3.5">
            <div className="text-xs font-semibold text-sky-300">
              Configuração do File Server Local (Atualização Offline / LAN)
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <label className="text-xs">
                <span className="mb-1 block text-slate-400">URL HTTP ou Caminho SMB (UNC)</span>
                <input
                  type="text"
                  value={cfgDraft.file_server_url}
                  onChange={(e) => setCfgDraft({ ...cfgDraft, file_server_url: e.target.value })}
                  placeholder="\\SERVIDOR\Updates ou http://192.168.1.10/updates"
                  className="sg-input w-full font-mono text-xs"
                />
              </label>
              <label className="text-xs">
                <span className="mb-1 block text-slate-400">Padrão de Caminho do Instalador</span>
                <input
                  type="text"
                  value={cfgDraft.file_server_path_pattern}
                  onChange={(e) => setCfgDraft({ ...cfgDraft, file_server_path_pattern: e.target.value })}
                  placeholder="{software}/{software}.exe"
                  className="sg-input w-full font-mono text-xs"
                />
              </label>
              <label className="text-xs">
                <span className="mb-1 block text-slate-400">Usuário SMB (opcional)</span>
                <input
                  type="text"
                  value={cfgDraft.file_server_user}
                  onChange={(e) => setCfgDraft({ ...cfgDraft, file_server_user: e.target.value })}
                  placeholder="DOMINIO\usuario"
                  className="sg-input w-full text-xs"
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                Com <strong className="text-sky-300">File Server Local</strong> ativo, os agentes baixarão e instalarão silenciosamente (<code>.msi</code> / <code>.exe</code> / <code>.deb</code>) direto desse servidor interno.
              </span>
              <button
                type="button"
                className="sg-btn-primary sg-btn-sm"
                disabled={savingCfg}
                onClick={() => saveConfig(cfgDraft)}
              >
                <Save size={13} /> {savingCfg ? "Salvando..." : "Salvar File Server"}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ================================================================= */}
      {/* PASSO 2: LISTA DE COMPUTADORES DO SOFTWARE SELECIONADO            */}
      {/* ================================================================= */}
      {selectedSoftware ? (
        <div className="sg-card space-y-3 p-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-slate-900/60 px-4 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                className="sg-btn sg-btn-sm"
                onClick={() => {
                  setSelectedSoftwareKey(null);
                  setSelectedHostIds(new Set());
                }}
              >
                <ArrowLeft size={13} /> Voltar para Softwares
              </button>
              <div>
                <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-white">
                  <span>{selectedSoftware.name}</span>
                  <span
                    className={`inline-flex rounded border px-2 py-0.5 text-[10px] ${
                      (STATUS_BADGE[selectedSoftware.update_status] || STATUS_BADGE.unknown).cls
                    }`}
                  >
                    {(STATUS_BADGE[selectedSoftware.update_status] || STATUS_BADGE.unknown).label}
                  </span>
                </div>
                <div className="text-xs text-slate-400">
                  Versão atual: <span className="font-mono text-slate-200">{selectedSoftware.version || "—"}</span>
                  {selectedSoftware.latest_version && (
                    <>
                      {" "}→ Última versão:{" "}
                      <span className="font-mono text-emerald-300">{selectedSoftware.latest_version}</span>
                    </>
                  )}
                  {selectedSoftware.vendor_url && (
                    <>
                      {" "}·{" "}
                      <a
                        href={selectedSoftware.vendor_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                      >
                        Site do fabricante <ExternalLink size={11} />
                      </a>
                    </>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              className="sg-btn-primary sg-btn-sm"
              disabled={applying || selectedHostIds.size === 0}
              onClick={handleApplyToSelectedHosts}
            >
              <ArrowUpCircle size={14} />{" "}
              {applying
                ? "Enviando update..."
                : `Fazer Update (${selectedHostIds.size} host${selectedHostIds.size === 1 ? "" : "s"})`}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-1 text-xs">
            <div className="relative w-full max-w-xs">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={hostSearch}
                onChange={(e) => setHostSearch(e.target.value)}
                placeholder="Filtrar computador ou sistema..."
                className="sg-input h-8 w-full pl-7 pr-2 text-xs"
              />
            </div>
            <div className="text-slate-400">
              Selecione os equipamentos abaixo e clique em <strong className="text-emerald-300">Fazer Update</strong>.
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-y border-slate-800 bg-slate-900/50 text-slate-300">
                <tr>
                  <th className="w-10 px-4 py-2.5">
                    <input
                      type="checkbox"
                      checked={allSelectableChecked}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedHostIds(new Set(selectableHosts.map((h) => h.id)));
                        } else {
                          setSelectedHostIds(new Set());
                        }
                      }}
                      className="accent-emerald-500"
                    />
                  </th>
                  <th className="px-3 py-2.5 font-semibold">Computador / Host</th>
                  <th className="px-3 py-2.5 font-semibold">Sistema Operacional</th>
                  <th className="px-3 py-2.5 font-semibold">Status Agente</th>
                  <th className="px-3 py-2.5 font-semibold">Versão Instalada</th>
                  <th className="px-3 py-2.5 font-semibold">Versão Atual</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Ficha</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {visibleHostsForSelected.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                      Nenhum computador encontrado para este filtro.
                    </td>
                  </tr>
                ) : (
                  visibleHostsForSelected.map((h) => {
                    const checked = selectedHostIds.has(h.id);
                    return (
                      <tr
                        key={h.id}
                        className={`transition ${
                          checked ? "bg-emerald-500/8" : "hover:bg-slate-800/35"
                        }`}
                      >
                        <td className="px-4 py-2.5">
                          <input
                            type="checkbox"
                            disabled={!h.has_agent}
                            checked={checked}
                            onChange={(e) => {
                              const next = new Set(selectedHostIds);
                              if (e.target.checked) next.add(h.id);
                              else next.delete(h.id);
                              setSelectedHostIds(next);
                            }}
                            className="accent-emerald-500 disabled:opacity-40"
                          />
                        </td>
                        <td className="px-3 py-2.5 font-medium text-white">{h.name}</td>
                        <td className="px-3 py-2.5 text-slate-300">{h.os_name || "—"}</td>
                        <td className="px-3 py-2.5">
                          {!h.has_agent ? (
                            <span className="sg-badge bg-slate-800 text-slate-400">Sem agente</span>
                          ) : h.status === "online" ? (
                            <span className="sg-badge bg-emerald-500/15 text-emerald-300">Online</span>
                          ) : (
                            <span className="sg-badge bg-rose-500/15 text-rose-300">Offline</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-slate-300">
                          {selectedSoftware.version || "—"}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-emerald-300">
                          {selectedSoftware.latest_version || "—"}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            className="sg-btn sg-btn-sm"
                            onClick={() => onOpenHost(h.id)}
                          >
                            Abrir ativo
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* ================================================================= */
        /* PASSO 1: LISTA DE SOFTWARES (IGUAL A COMPUTADORES > SOFTWARE)     */
        /* ================================================================= */
        <div className="sg-card overflow-hidden p-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-2.5 text-xs text-slate-400">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setOnlyOutdated(true);
                  setPage(1);
                }}
                className={`sg-btn sg-btn-sm ${
                  onlyOutdated ? "border-rose-500/40 bg-rose-500/15 text-rose-300" : ""
                }`}
              >
                Somente desatualizados ({summary.outdated})
              </button>
              <button
                type="button"
                onClick={() => {
                  setOnlyOutdated(false);
                  setPage(1);
                }}
                className={`sg-btn sg-btn-sm ${
                  !onlyOutdated ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300" : ""
                }`}
              >
                Todos os softwares ({summary.total})
              </button>
              <span className="ml-1 hidden text-[11px] text-slate-500 sm:inline">
                Clique em um software para listar os computadores e escolher quais atualizar.
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <ColumnPicker
                options={UPDATE_COLUMNS}
                order={colVis.order}
                visibleKeys={colVis.visibleKeys}
                defaultOrder={colVis.defaultOrder}
                defaultVisible={colVis.defaultVisible}
                onSave={colVis.saveConfig}
              />
              <label className="flex items-center gap-1.5">
                <span>Exibir:</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="sg-input w-20 px-2 py-1 text-xs"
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

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-slate-900/70 text-slate-300">
                <tr className="border-b border-slate-800">
                  {colVis.visibleKeys.map((key) => {
                    const labels: Record<string, string> = {
                      name: "Software",
                      version: "Versão Instalada",
                      latest_version: "Versão Atual",
                      publisher: "Fabricante / Pacote",
                      status: "Status",
                      total: "Total Hosts",
                      action: "Update",
                    };
                    return (
                      <th
                        key={key}
                        className={`px-4 py-2.5 font-semibold ${key === "total" || key === "action" ? "text-right" : ""}`}
                      >
                        {labels[key] || key}
                      </th>
                    );
                  })}
                </tr>
                <tr className="border-b border-slate-800/80 bg-slate-950/60">
                  {colVis.visibleKeys.map((key) => {
                    if (key === "action") return <th key={key} />;
                    return (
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
                            className="w-full min-w-[78px] rounded border border-slate-800 bg-sg-bg py-1 pl-5 pr-1.5 text-[11px] text-slate-200 placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none"
                          />
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {loading && (
                  <tr>
                    <td colSpan={colVis.visibleKeys.length} className="px-4 py-8 text-center text-slate-400">
                      Carregando softwares...
                    </td>
                  </tr>
                )}
                {!loading && pageItems.length === 0 && (
                  <tr>
                    <td colSpan={colVis.visibleKeys.length} className="px-4 py-8 text-center text-slate-400">
                      {onlyOutdated
                        ? "Nenhum software desatualizado detectado ainda. Clique em 'Verificar Atualizações' ou alterne para 'Todos os softwares'."
                        : "Nenhum software encontrado para os filtros aplicados."}
                    </td>
                  </tr>
                )}
                {!loading &&
                  pageItems.map((item) => {
                    const st = STATUS_BADGE[item.update_status] || STATUS_BADGE.unknown;
                    return (
                      <tr
                        key={item.key}
                        onClick={() => openSoftwareHosts(item)}
                        className="cursor-pointer transition hover:bg-emerald-500/10"
                        title={`Clique para selecionar quais dos ${item.total} host(s) atualizar`}
                      >
                        {colVis.visibleKeys.map((key) => {
                          if (key === "name")
                            return (
                              <td key={key} className="px-4 py-2.5 font-medium text-emerald-300 hover:underline">
                                {item.name}
                              </td>
                            );
                          if (key === "version")
                            return (
                              <td key={key} className="px-4 py-2.5 font-mono text-slate-300">
                                {item.version || "—"}
                              </td>
                            );
                          if (key === "latest_version")
                            return (
                              <td key={key} className="px-4 py-2.5 font-mono text-emerald-300">
                                {item.latest_version || "—"}
                              </td>
                            );
                          if (key === "publisher")
                            return (
                              <td key={key} className="px-4 py-2.5">
                                <div className="flex items-center gap-1.5 text-slate-300">
                                  <span>{item.publisher || item.winget_id || item.apt_pkg || "—"}</span>
                                  {item.vendor_url && (
                                    <a
                                      href={item.vendor_url}
                                      target="_blank"
                                      rel="noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      title="Abrir site oficial do fabricante"
                                      className="text-sky-400 hover:text-sky-300"
                                    >
                                      <ExternalLink size={12} />
                                    </a>
                                  )}
                                </div>
                              </td>
                            );
                          if (key === "status")
                            return (
                              <td key={key} className="px-4 py-2.5">
                                <span className={`inline-flex rounded border px-2 py-0.5 text-[11px] ${st.cls}`}>
                                  {st.label}
                                </span>
                              </td>
                            );
                          if (key === "total")
                            return (
                              <td key={key} className="px-4 py-2.5 text-right font-mono font-bold text-white">
                                {item.total}
                              </td>
                            );
                          if (key === "action") {
                            const isAndroidOnly =
                              item.platform === "android" ||
                              (item.hosts.length > 0 && item.hosts.every((h) => h.os_name.toLowerCase().includes("android")));
                            if (isAndroidOnly && item.vendor_url) {
                              return (
                                <td key={key} className="px-4 py-2.5 text-right whitespace-nowrap">
                                  <a
                                    href={item.vendor_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="sg-btn sg-btn-sm inline-flex items-center gap-1"
                                    title="Abrir app na Google Play Store"
                                  >
                                    <ExternalLink size={12} /> Play Store
                                  </a>
                                </td>
                              );
                            }
                            return (
                              <td key={key} className="px-4 py-2.5 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  disabled={applyingKey === item.key}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleQuickUpdateRow(item);
                                  }}
                                  className="sg-btn-primary sg-btn-sm"
                                  title="Atualizar todos os hosts com este software"
                                >
                                  <ArrowUpCircle size={13} />{" "}
                                  {applyingKey === item.key ? "Agendando..." : "Update"}
                                </button>
                              </td>
                            );
                          }
                          return null;
                        })}
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Recent Update Tasks */}
      <div className="sg-card">
        <div className="mb-2 flex items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wide text-slate-300">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={14} className="text-emerald-400" />
            <span>Histórico de Tarefas de Update ({data?.tasks?.length || 0})</span>
          </div>
          <span className="text-[10px] font-normal normal-case text-slate-500">
            Clique em uma tarefa para ver a saída / erro
          </span>
        </div>
        {!data?.tasks?.length ? (
          <div className="text-xs text-slate-500">Nenhuma verificação ou atualização executada ainda.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-slate-400">
                <tr>
                  <th className="py-1.5 pr-3">Tarefa</th>
                  <th className="py-1.5 pr-3">Equipamento</th>
                  <th className="py-1.5 pr-3">Status</th>
                  <th className="py-1.5">Data</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {data.tasks.slice(0, 15).flatMap((t) => {
                  const isOpen = expandedTaskId === t.id;
                  const row = (
                    <tr
                      key={t.id}
                      onClick={() => setExpandedTaskId(isOpen ? null : t.id)}
                      className="cursor-pointer transition hover:bg-slate-800/40"
                    >
                      <td className="py-1.5 pr-3 text-slate-200">{t.title}</td>
                      <td className="py-1.5 pr-3 text-slate-300">{t.host_name || t.host_id}</td>
                      <td className="py-1.5 pr-3">
                        <span
                          className={`sg-badge ${
                            t.status === "success"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : t.status === "failed" || t.status === "timeout"
                                ? "bg-rose-500/15 text-rose-300"
                                : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          {t.status}
                        </span>
                      </td>
                      <td className="py-1.5 text-slate-400">{formatTime(t.created_at)}</td>
                    </tr>
                  );
                  if (!isOpen) return [row];
                  return [
                    row,
                    <tr key={`${t.id}-detail`} className="bg-slate-950/60">
                      <td colSpan={4} className="space-y-1.5 px-3 py-2.5 text-[11px]">
                        <div className="flex flex-wrap gap-3 text-slate-400">
                          <span>ID: <code className="text-slate-300">{t.id}</code></span>
                          {t.exit_code !== null && t.exit_code !== undefined && (
                            <span>Exit code: <code className="text-slate-200">{t.exit_code}</code></span>
                          )}
                        </div>
                        {t.stderr && (
                          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded border border-rose-500/25 bg-rose-950/30 p-2 font-mono text-[11px] text-rose-200">
                            {t.stderr}
                          </pre>
                        )}
                        {t.stdout && (
                          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded border border-slate-700/70 bg-slate-900/80 p-2 font-mono text-[11px] text-slate-200">
                            {t.stdout}
                          </pre>
                        )}
                        {!t.stderr && !t.stdout && (
                          <div className="text-slate-500">
                            {t.status === "pending"
                              ? "Aguardando o agente buscar e executar a tarefa no próximo heartbeat (requer agente v3.4.16+)."
                              : "Nenhuma saída registrada para esta tarefa."}
                          </div>
                        )}
                      </td>
                    </tr>,
                  ];
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
