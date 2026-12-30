import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpCircle,
  CheckCircle2,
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
  { key: "hosts", label: "Equipamentos", defaultVisible: true },
  { key: "version", label: "Versão Atual", defaultVisible: true },
  { key: "latest_version", label: "Última Versão", defaultVisible: true },
  { key: "package_id", label: "Pacote / Fabricante", defaultVisible: true },
  { key: "status", label: "Status", defaultVisible: true },
  { key: "actions", label: "Ações", defaultVisible: true },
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
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [savingCfg, setSavingCfg] = useState(false);
  const [showFileServerCfg, setShowFileServerCfg] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [colFilter, setColFilter] = useState<Record<string, string>>({});
  const colVis = useColumnVisibility("sg_cols_updates", UPDATE_COLUMNS);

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
    } catch (e) {
      onToast(`Erro ao carregar updates: ${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    loadUpdates();
  }, [loadUpdates]);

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

  const handleApplyUpdate = async (item: UpdateItem) => {
    const modeLabel = cfgDraft.mode === "fileserver" ? "File Server Local" : "Site do Fabricante (winget/APT)";
    const ok = window.confirm(
      `Confirmar update de "${item.name}" em ${item.hosts.length} equipamento(s) usando: ${modeLabel}?`,
    );
    if (!ok) return;
    setApplyingKey(item.key);
    try {
      const res = await api<{ ok: boolean; message: string }>("/api/updates/apply", {
        method: "POST",
        body: JSON.stringify({
          software_name: item.name,
          host_ids: item.host_ids,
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

  const handleBulkUpdate = async () => {
    const list = (data?.items || []).filter((i) => selectedKeys.has(i.key));
    if (!list.length) return;
    const modeLabel = cfgDraft.mode === "fileserver" ? "File Server Local" : "Site do Fabricante";
    if (!window.confirm(`Agendar update de ${list.length} software(s) via ${modeLabel}?`)) return;
    let count = 0;
    for (const item of list) {
      try {
        await api("/api/updates/apply", {
          method: "POST",
          body: JSON.stringify({
            software_name: item.name,
            host_ids: item.host_ids,
            source: cfgDraft.mode,
            winget_id: item.winget_id,
            apt_pkg: item.apt_pkg,
            local_file: item.local_file,
            file_server_url: cfgDraft.file_server_url,
          }),
        });
        count++;
      } catch {}
    }
    setSelectedKeys(new Set());
    onToast(`Update agendado para ${count} software(s).`);
    await loadUpdates();
  };

  const filteredItems = useMemo(() => {
    return (data?.items || []).filter((item) => {
      const checks: [string, string][] = [
        ["name", item.name],
        ["hosts", item.hosts.map((h) => h.name).join(", ")],
        ["version", item.version],
        ["latest_version", item.latest_version],
        ["package_id", `${item.winget_id} ${item.apt_pkg} ${item.publisher}`],
        ["status", STATUS_BADGE[item.update_status]?.label || item.update_status],
      ];
      for (const [k, val] of checks) {
        const q = (colFilter[k] || "").trim().toLowerCase();
        if (q && !val.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [data, colFilter]);

  const summary = data?.summary || { total: 0, outdated: 0, tracked: 0, up_to_date: 0, updating: 0 };

  return (
    <div className="space-y-4">
      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="sg-panel p-3.5">
          <div className="text-[11px] font-semibold uppercase text-slate-400">Softwares Inventariados</div>
          <div className="mt-1 text-2xl font-bold text-white">{summary.total}</div>
        </div>
        <div className="sg-panel p-3.5 border-rose-500/25">
          <div className="text-[11px] font-semibold uppercase text-rose-400">Desatualizados</div>
          <div className="mt-1 text-2xl font-bold text-rose-300">{summary.outdated}</div>
        </div>
        <div className="sg-panel p-3.5 border-sky-500/25">
          <div className="text-[11px] font-semibold uppercase text-sky-400">Rastreados (Fabricante)</div>
          <div className="mt-1 text-2xl font-bold text-sky-300">{summary.tracked}</div>
        </div>
        <div className="sg-panel p-3.5 border-amber-500/25">
          <div className="text-[11px] font-semibold uppercase text-amber-400">Atualizando</div>
          <div className="mt-1 text-2xl font-bold text-amber-300">{summary.updating}</div>
        </div>
      </div>

      {/* Mode Selector + Actions */}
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
              {checking ? "Agendando..." : "Verificar Atualizações"}
            </button>
            {selectedKeys.size > 0 && (
              <button type="button" className="sg-btn-primary sg-btn-sm" onClick={handleBulkUpdate}>
                <ArrowUpCircle size={13} /> Atualizar Selecionados ({selectedKeys.size})
              </button>
            )}
            <ColumnPicker
              options={UPDATE_COLUMNS}
              order={colVis.order}
              visibleKeys={colVis.visibleKeys}
              defaultOrder={colVis.defaultOrder}
              defaultVisible={colVis.defaultVisible}
              onSave={colVis.saveConfig}
            />
          </div>
        </div>

        {/* File Server Configuration Drawer */}
        {showFileServerCfg && (
          <div className="rounded-xl border border-sky-500/30 bg-slate-900/70 p-3.5 space-y-3">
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
                  className="sg-input w-full text-xs font-mono"
                />
              </label>
              <label className="text-xs">
                <span className="mb-1 block text-slate-400">Padrão de Caminho do Instalador</span>
                <input
                  type="text"
                  value={cfgDraft.file_server_path_pattern}
                  onChange={(e) => setCfgDraft({ ...cfgDraft, file_server_path_pattern: e.target.value })}
                  placeholder="{software}/{software}.exe"
                  className="sg-input w-full text-xs font-mono"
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
                Quando <strong className="text-sky-300">File Server Local</strong> estiver ativo, os agentes baixarão e instalarão silenciosamente os pacotes (<code>.msi</code> / <code>.exe</code> / <code>.deb</code>) direto desse endereço interno.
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

      {/* Software Update Table */}
      <div className="sg-card p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-slate-900/70 text-slate-300">
              <tr className="border-b border-slate-800">
                <th className="w-9 px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={filteredItems.length > 0 && selectedKeys.size === filteredItems.length}
                    onChange={(e) =>
                      setSelectedKeys(e.target.checked ? new Set(filteredItems.map((i) => i.key)) : new Set())
                    }
                    className="accent-emerald-500"
                  />
                </th>
                {colVis.visibleKeys.map((key) => {
                  const labels: Record<string, string> = {
                    name: "Software",
                    hosts: "Equipamentos",
                    version: "Versão Atual",
                    latest_version: "Última Versão",
                    package_id: "Pacote / Fabricante",
                    status: "Status",
                    actions: "Ações",
                  };
                  return (
                    <th key={key} className={`px-3 py-2.5 font-semibold ${key === "actions" ? "text-right" : ""}`}>
                      {labels[key] || key}
                    </th>
                  );
                })}
              </tr>
              <tr className="border-b border-slate-800/80 bg-slate-950/60">
                <th />
                {colVis.visibleKeys.map((key) => {
                  if (key === "actions") return <th key={key} />;
                  return (
                    <th key={key} className="px-2 py-1.5 font-normal">
                      <div className="relative">
                        <Search size={11} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500" />
                        <input
                          type="text"
                          value={colFilter[key] || ""}
                          onChange={(e) => setColFilter((f) => ({ ...f, [key]: e.target.value }))}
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
                  <td colSpan={colVis.visibleKeys.length + 1} className="px-4 py-8 text-center text-slate-400">
                    Carregando softwares e status de atualização...
                  </td>
                </tr>
              )}
              {!loading && filteredItems.length === 0 && (
                <tr>
                  <td colSpan={colVis.visibleKeys.length + 1} className="px-4 py-8 text-center text-slate-400">
                    Nenhum software encontrado. Clique em <strong>Verificar Atualizações</strong> para consultar os agentes.
                  </td>
                </tr>
              )}
              {!loading &&
                filteredItems.map((item) => {
                  const st = STATUS_BADGE[item.update_status] || STATUS_BADGE.unknown;
                  return (
                    <tr key={item.key} className="hover:bg-slate-800/35">
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={selectedKeys.has(item.key)}
                          onChange={(e) => {
                            const next = new Set(selectedKeys);
                            if (e.target.checked) next.add(item.key);
                            else next.delete(item.key);
                            setSelectedKeys(next);
                          }}
                          className="accent-emerald-500"
                        />
                      </td>
                      {colVis.visibleKeys.map((key) => {
                        if (key === "name")
                          return (
                            <td key={key} className="px-3 py-2.5 font-medium text-white">
                              <div>{item.name}</div>
                              {item.publisher && (
                                <div className="text-[11px] text-slate-400">{item.publisher}</div>
                              )}
                            </td>
                          );
                        if (key === "hosts")
                          return (
                            <td key={key} className="px-3 py-2.5">
                              <div className="flex flex-wrap gap-1">
                                {item.hosts.slice(0, 3).map((h) => (
                                  <button
                                    key={h.id}
                                    type="button"
                                    onClick={() => onOpenHost(h.id)}
                                    className="rounded border border-slate-700/80 bg-slate-800/70 px-1.5 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/15"
                                  >
                                    {h.name}
                                  </button>
                                ))}
                                {item.hosts.length > 3 && (
                                  <span className="text-[10px] text-slate-400">+{item.hosts.length - 3}</span>
                                )}
                              </div>
                            </td>
                          );
                        if (key === "version")
                          return (
                            <td key={key} className="px-3 py-2.5 font-mono text-slate-300">
                              {item.version || "—"}
                            </td>
                          );
                        if (key === "latest_version")
                          return (
                            <td key={key} className="px-3 py-2.5 font-mono text-emerald-300">
                              {item.latest_version || "—"}
                            </td>
                          );
                        if (key === "package_id")
                          return (
                            <td key={key} className="px-3 py-2.5">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono text-[11px] text-slate-300">
                                  {item.winget_id || item.apt_pkg || "Auto"}
                                </span>
                                {item.vendor_url && (
                                  <a
                                    href={item.vendor_url}
                                    target="_blank"
                                    rel="noreferrer"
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
                            <td key={key} className="px-3 py-2.5">
                              <span className={`inline-flex rounded border px-2 py-0.5 text-[11px] ${st.cls}`}>
                                {st.label}
                              </span>
                            </td>
                          );
                        if (key === "actions")
                          return (
                            <td key={key} className="px-3 py-2.5 text-right whitespace-nowrap">
                              <button
                                type="button"
                                className="sg-btn-primary sg-btn-sm"
                                disabled={applyingKey === item.key}
                                onClick={() => handleApplyUpdate(item)}
                              >
                                <ArrowUpCircle size={13} />{" "}
                                {applyingKey === item.key ? "Agendando..." : "Fazer Update"}
                              </button>
                            </td>
                          );
                        return null;
                      })}
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Update Tasks */}
      <div className="sg-card">
        <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-300">
          <CheckCircle2 size={14} className="text-emerald-400" />
          <span>Histórico de Tarefas de Update ({data?.tasks?.length || 0})</span>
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
                {data.tasks.slice(0, 15).map((t) => (
                  <tr key={t.id}>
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
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
