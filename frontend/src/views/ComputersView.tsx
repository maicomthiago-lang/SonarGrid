import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpCircle, Download, Pencil, Printer, RefreshCw, Trash2, X } from "lucide-react";
import { api } from "../api";
import { PerfBadge, StatusBadge } from "../components/Charts";
import { type ColumnOption, ColumnPicker, useColumnVisibility } from "../components/ColumnPicker";
import type { Host } from "../types";
import { ASSET_CLASSES, SITUACOES, downloadTextFile, formatTime } from "../utils";

const COMPUTER_COLUMNS: ColumnOption[] = [
  { key: "situacao", label: "Situação", defaultVisible: true },
  { key: "nome", label: "Nome", defaultVisible: true },
  { key: "classe", label: "Classe", defaultVisible: true },
  { key: "performance", label: "Performance", defaultVisible: true },
  { key: "last_seen", label: "Último inventário", defaultVisible: true },
  { key: "local", label: "Local", defaultVisible: true },
  { key: "ip", label: "IP", defaultVisible: true },
  { key: "manufacturer", label: "Fabricante", defaultVisible: true },
  { key: "model", label: "Modelo", defaultVisible: true },
  { key: "os", label: "SO", defaultVisible: true },
  { key: "agent", label: "Agente", defaultVisible: true },
  { key: "version", label: "Versão", defaultVisible: true },
  { key: "mac", label: "MAC", defaultVisible: false },
  { key: "domain", label: "Domínio", defaultVisible: false },
  { key: "user", label: "Usuário logado", defaultVisible: false },
  { key: "patrimonio", label: "Patrimônio", defaultVisible: false },
  { key: "serial", label: "Serial", defaultVisible: false },
  { key: "cpu", label: "CPU (%)", defaultVisible: false },
  { key: "ram", label: "RAM (%)", defaultVisible: false },
  { key: "disk", label: "Disco (%)", defaultVisible: false },
  { key: "acoes", label: "Ações", defaultVisible: true },
];

function parseSemver(ver?: string | null): [number, number, number] {
  const cleaned = String(ver || "")
    .trim()
    .replace(/^[vV]/, "")
    .split("-")[0];
  const parts = cleaned.match(/\d+/g) || [];
  return [Number(parts[0] || 0), Number(parts[1] || 0), Number(parts[2] || 0)];
}

function isVersionOutdated(current?: string | null, latest?: string | null): boolean {
  if (!current || !latest) return false;
  const c = parseSemver(current);
  const l = parseSemver(latest);
  for (let i = 0; i < 3; i++) {
    if (c[i] < l[i]) return true;
    if (c[i] > l[i]) return false;
  }
  return false;
}

type EditFormState = {
  alias: string;
  situacao: string;
  classe: string;
  local_nome: string;
  patrimonio: string;
  responsavel: string;
  observacoes: string;
};

export function ComputersView({
  hosts,
  onOpenHost,
  onRefresh,
  onToast,
  softwareFilter,
  onClearSoftwareFilter,
  onBackToSoftware,
}: {
  hosts: Host[];
  onOpenHost: (id: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
  softwareFilter?: { name: string; version?: string; hostIds: string[] } | null;
  onClearSoftwareFilter?: () => void;
  onBackToSoftware?: () => void;
}) {
  const [filterLocal, setFilterLocal] = useState("all");
  const [selectedSituacoes, setSelectedSituacoes] = useState<Set<string>>(new Set());
  const [colFilters, setColFilters] = useState<Record<string, string>>({});
  const colVis = useColumnVisibility("sg_cols_computers", COMPUTER_COLUMNS);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pageSize, setPageSize] = useState(25);
  const [currentPage, setCurrentPage] = useState(1);
  const [latestVersion, setLatestVersion] = useState<string>("");
  const [editingHost, setEditingHost] = useState<Host | null>(null);
  const [editForm, setEditForm] = useState<EditFormState>({
    alias: "",
    situacao: "Novo",
    classe: "DESKTOP",
    local_nome: "",
    patrimonio: "",
    responsavel: "",
    observacoes: "",
  });
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [updatingAll, setUpdatingAll] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  useEffect(() => {
    api<{ version?: string; tag?: string }>("/api/agent/latest")
      .then((res) => {
        const v = String(res?.version || res?.tag || "").replace(/^[vV]/, "").trim();
        if (v) setLatestVersion(v);
      })
      .catch(() => {
        // silencioso se offline
      });
  }, [hosts]);

  const outdatedCount = useMemo(() => {
    if (!latestVersion) return 0;
    return hosts.filter((h) => h.has_agent && isVersionOutdated(h.agent_version, latestVersion)).length;
  }, [hosts, latestVersion]);

  const handleUpdateOutdated = async () => {
    setUpdatingAll(true);
    try {
      const res = await api<{ outdated_count?: number; latest_version?: string }>("/api/agent/trigger-update", {
        method: "POST",
        body: JSON.stringify({}),
      });
      const ver = String(res?.latest_version || latestVersion || "").replace(/^[vV]/, "").trim();
      if (ver) setLatestVersion(ver);
      const count = res?.outdated_count ?? outdatedCount;
      if (count > 0) {
        onToast(`Atualização v${ver || "mais recente"} enviada para ${count} agente(s) desatualizado(s)!`);
      } else {
        onToast(`Todos os agentes já estão atualizados${ver ? ` (v${ver})` : ""}!`);
      }
      onRefresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Erro ao disparar atualização dos agentes.");
    } finally {
      setUpdatingAll(false);
    }
  };

  const handleDeduplicate = async () => {
    setCleaning(true);
    try {
      const res = await api<{ removed?: number }>("/api/hosts/deduplicate", { method: "POST" });
      const n = Number(res?.removed || 0);
      if (n > 0) {
        onToast(`Limpeza concluída: ${n} duplicata(s) / IP(s) inválido(s) removido(s)!`);
      } else {
        onToast("Nenhuma duplicata encontrada.");
      }
      onRefresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Erro ao limpar duplicatas.");
    } finally {
      setCleaning(false);
    }
  };

  const locals = useMemo(
    () => Array.from(new Set(hosts.map((h) => h.local_nome || h.group_name || "Geral"))).sort(),
    [hosts]
  );

  const filtered = useMemo(() => {
    const swHostSet = softwareFilter ? new Set(softwareFilter.hostIds) : null;
    return hosts.filter((h) => {
      if (swHostSet && !swHostSet.has(h.id)) return false;
      const local = h.local_nome || h.group_name || "Geral";
      if (filterLocal !== "all" && local !== filterLocal) return false;
      const sit = h.situacao || "Novo";
      if (selectedSituacoes.size > 0 && !selectedSituacoes.has(sit)) return false;

      const checks: [string, string][] = [
        ["situacao", sit],
        ["nome", h.alias || h.hostname || ""],
        ["classe", h.classe || "DESKTOP"],
        ["performance", h.performance_label || ""],
        ["last_seen", h.last_seen ? formatTime(h.last_seen) : ""],
        ["local", local],
        ["ip", h.ip_address || ""],
        ["manufacturer", h.manufacturer || ""],
        ["model", h.model || ""],
        ["os", h.os_name || ""],
        ["agent", h.has_agent ? (h.status === "online" ? "online" : "offline") : "sem agente"],
        ["version", h.has_agent ? (h.agent_version || "") : ""],
        ["mac", h.mac_address || ""],
        ["domain", h.domain || ""],
        ["user", h.logged_user || ""],
        ["patrimonio", h.patrimonio || ""],
        ["serial", h.serial_number || ""],
        ["cpu", h.last_cpu_pct != null ? `${h.last_cpu_pct}%` : ""],
        ["ram", h.last_ram_pct != null ? `${h.last_ram_pct}%` : ""],
        ["disk", h.last_disk_pct != null ? `${h.last_disk_pct}%` : ""],
      ];
      for (const [k, val] of checks) {
        const f = (colFilters[k] || "").trim().toLowerCase();
        if (f && !val.toLowerCase().includes(f)) return false;
      }
      return true;
    });
  }, [hosts, filterLocal, selectedSituacoes, colFilters, softwareFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const pageItems = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  const toggleSit = (sit: string) => {
    const next = new Set(selectedSituacoes);
    if (next.has(sit)) next.delete(sit);
    else next.add(sit);
    setSelectedSituacoes(next);
    setCurrentPage(1);
  };

  const toggleAll = (checked: boolean) => {
    if (checked) setSelectedIds(new Set(filtered.map((h) => h.id)));
    else setSelectedIds(new Set());
  };

  const exportDelimited = (sep: string, ext: string) => {
    const header = ["Situação", "Nome", "Classe", "Local", "IP", "Fabricante", "Modelo", "Serial", "SO", "Status", "Versão"].join(sep);
    const lines = filtered.map((h) =>
      [
        h.situacao || "Novo",
        h.alias || h.hostname,
        h.classe || "DESKTOP",
        h.local_nome || h.group_name || "",
        h.ip_address || "",
        h.manufacturer || "",
        h.model || "",
        h.serial_number || "",
        h.os_name || "",
        h.has_agent ? h.status : "sem agente",
        h.has_agent ? (h.agent_version || "") : "",
      ]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(sep)
    );
    downloadTextFile(`computadores.${ext}`, [header, ...lines].join("\r\n"), "text/csv;charset=utf-8");
    onToast(`Exportado ${filtered.length} registro(s)!`);
  };

  const openEditModal = (h: Host) => {
    setEditingHost(h);
    setEditForm({
      alias: h.alias || h.hostname || "",
      situacao: h.situacao || "Novo",
      classe: h.classe || "DESKTOP",
      local_nome: h.local_nome || h.group_name || "",
      patrimonio: h.patrimonio || "",
      responsavel: h.responsavel || "",
      observacoes: h.observacoes || "",
    });
  };

  const saveEdit = async () => {
    if (!editingHost) return;
    setSaving(true);
    try {
      await api(`/api/hosts/${encodeURIComponent(editingHost.id)}/asset`, {
        method: "PUT",
        body: JSON.stringify({
          alias: editForm.alias.trim(),
          situacao: editForm.situacao,
          classe: editForm.classe,
          local_nome: editForm.local_nome.trim(),
          group_name: editForm.local_nome.trim() || undefined,
          patrimonio: editForm.patrimonio.trim(),
          responsavel: editForm.responsavel.trim(),
          observacoes: editForm.observacoes.trim(),
        }),
      });
      onToast(`Host "${editForm.alias.trim() || editingHost.hostname}" atualizado!`);
      setEditingHost(null);
      onRefresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Erro ao atualizar host.");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteHost = async (h: Host) => {
    const label = h.alias || h.hostname;
    if (!window.confirm(`Tem certeza que deseja excluir o host "${label}"?\n\nTodo o histórico e inventário serão removidos.`)) {
      return;
    }
    setDeletingId(h.id);
    try {
      await api(`/api/hosts/${encodeURIComponent(h.id)}`, { method: "DELETE" });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(h.id);
        return next;
      });
      onToast(`Host "${label}" excluído.`);
      onRefresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Erro ao excluir host.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    if (!window.confirm(`Excluir ${ids.length} host(s) selecionado(s)?\n\nEssa ação não pode ser desfeita.`)) {
      return;
    }
    setBulkDeleting(true);
    let okCount = 0;
    try {
      for (const id of ids) {
        await api(`/api/hosts/${encodeURIComponent(id)}`, { method: "DELETE" });
        okCount++;
      }
      setSelectedIds(new Set());
      onToast(`${okCount} host(s) excluído(s).`);
      onRefresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Erro ao excluir hosts selecionados.");
      onRefresh();
    } finally {
      setBulkDeleting(false);
    }
  };

  return (
    <div className="space-y-3">
      {softwareFilter && (
        <div className="no-print flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-100">
          <div>
            Filtrando ativos com o software:{" "}
            <strong className="text-white">{softwareFilter.name}</strong>
            {softwareFilter.version ? ` (v${softwareFilter.version})` : ""} —{" "}
            <strong>{softwareFilter.hostIds.length}</strong> host(s)
          </div>
          <div className="flex items-center gap-2">
            {onBackToSoftware && (
              <button type="button" className="sg-btn sg-btn-sm" onClick={onBackToSoftware}>
                ← Voltar para Softwares
              </button>
            )}
            {onClearSoftwareFilter && (
              <button
                type="button"
                className="sg-btn sg-btn-sm border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/20"
                onClick={onClearSoftwareFilter}
              >
                <X size={13} /> Mostrar todos
              </button>
            )}
          </div>
        </div>
      )}
      <div className="no-print flex flex-wrap items-center gap-2">
        <button type="button" className="sg-btn" onClick={onRefresh}>
          <RefreshCw size={14} /> Recarregar
        </button>
        <button type="button" className="sg-btn" onClick={() => exportDelimited(";", "csv")}>
          <Download size={14} /> CSV
        </button>
        <button type="button" className="sg-btn" onClick={() => exportDelimited("\t", "xls")}>
          <Download size={14} /> XLS
        </button>
        <button type="button" className="sg-btn" onClick={() => window.print()}>
          <Printer size={14} /> Imprimir
        </button>
        <button
          type="button"
          className={outdatedCount > 0 ? "sg-btn-primary" : "sg-btn"}
          disabled={updatingAll}
          onClick={handleUpdateOutdated}
          title={
            outdatedCount > 0
              ? `Enviar atualização v${latestVersion} em 1 clique para ${outdatedCount} agente(s) desatualizado(s)`
              : "Verificar e enviar a última versão para agentes desatualizados em 1 clique"
          }
        >
          <ArrowUpCircle size={14} />{" "}
          {updatingAll
            ? "Enviando..."
            : outdatedCount > 0
            ? `Atualizar desatualizados (${outdatedCount})`
            : "Atualizar agentes"}
        </button>
        <button
          type="button"
          className="sg-btn"
          disabled={cleaning}
          onClick={handleDeduplicate}
          title="Remove agentes duplicados, IPs inválidos (169.254.x.x) e descobertas sem MAC/hostname/portas"
        >
          <RefreshCw size={14} /> {cleaning ? "Limpando..." : "Limpar duplicados"}
        </button>
        <ColumnPicker
          options={COMPUTER_COLUMNS}
          visibleKeys={colVis.visibleKeys}
          onToggle={colVis.toggle}
          onShowAll={colVis.showAll}
          onReset={colVis.reset}
        />
        {selectedIds.size > 0 && (
          <button
            type="button"
            className="sg-btn border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
            disabled={bulkDeleting}
            onClick={handleBulkDelete}
          >
            <Trash2 size={14} /> {bulkDeleting ? "Excluindo..." : `Excluir selecionados (${selectedIds.size})`}
          </button>
        )}
        <span className="sg-badge ml-auto bg-slate-800 text-slate-300">{selectedIds.size} selecionado(s)</span>
      </div>

      <div className="no-print sg-panel flex flex-wrap items-center gap-4 px-4 py-3 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-200">Local:</span>
          <select
            className="sg-input w-44 py-1 text-xs"
            value={filterLocal}
            onChange={(e) => {
              setFilterLocal(e.target.value);
              setCurrentPage(1);
            }}
          >
            <option value="all">&lt;Todos&gt;</option>
            {locals.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {SITUACOES.map((sit) => {
            const count = hosts.filter((h) => (h.situacao || "Novo") === sit).length;
            return (
              <label key={sit} className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={selectedSituacoes.has(sit)}
                  onChange={() => toggleSit(sit)}
                  className="accent-emerald-500"
                />
                <span>
                  {sit} <strong className="text-white">({count})</strong>
                </span>
              </label>
            );
          })}
        </div>
      </div>

      <div className="sg-panel">
        <div className="sg-table-wrap overflow-x-auto">
          <table className="w-full min-w-[1100px] text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/70 uppercase text-slate-400">
              <tr>
                <th className="w-9 px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={filtered.length > 0 && selectedIds.size === filtered.length}
                    onChange={(e) => toggleAll(e.target.checked)}
                    className="accent-emerald-500"
                  />
                </th>
                {colVis.isVisible("situacao") && <th className="px-3 py-2.5">Situação</th>}
                {colVis.isVisible("nome") && <th className="px-3 py-2.5">Nome</th>}
                {colVis.isVisible("classe") && <th className="px-3 py-2.5">Classe</th>}
                {colVis.isVisible("performance") && <th className="px-3 py-2.5">Performance</th>}
                {colVis.isVisible("last_seen") && <th className="px-3 py-2.5">Último inventário</th>}
                {colVis.isVisible("local") && <th className="px-3 py-2.5">Local</th>}
                {colVis.isVisible("ip") && <th className="px-3 py-2.5">IP</th>}
                {colVis.isVisible("manufacturer") && <th className="px-3 py-2.5">Fabricante</th>}
                {colVis.isVisible("model") && <th className="px-3 py-2.5">Modelo</th>}
                {colVis.isVisible("os") && <th className="px-3 py-2.5">SO</th>}
                {colVis.isVisible("agent") && <th className="px-3 py-2.5">Agente</th>}
                {colVis.isVisible("version") && <th className="px-3 py-2.5">Versão</th>}
                {colVis.isVisible("mac") && <th className="px-3 py-2.5">MAC</th>}
                {colVis.isVisible("domain") && <th className="px-3 py-2.5">Domínio</th>}
                {colVis.isVisible("user") && <th className="px-3 py-2.5">Usuário</th>}
                {colVis.isVisible("patrimonio") && <th className="px-3 py-2.5">Patrimônio</th>}
                {colVis.isVisible("serial") && <th className="px-3 py-2.5">Serial</th>}
                {colVis.isVisible("cpu") && <th className="px-3 py-2.5">CPU</th>}
                {colVis.isVisible("ram") && <th className="px-3 py-2.5">RAM</th>}
                {colVis.isVisible("disk") && <th className="px-3 py-2.5">Disco</th>}
                {colVis.isVisible("acoes") && <th className="no-print px-3 py-2.5 text-right">Ações</th>}
              </tr>
              <tr className="bg-slate-950/60 normal-case">
                <th />
                {colVis.isVisible("situacao") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Situação"
                      value={colFilters.situacao || ""}
                      onChange={(e) => setColFilters({ ...colFilters, situacao: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("nome") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Filtrar nome"
                      value={colFilters.nome || ""}
                      onChange={(e) => setColFilters({ ...colFilters, nome: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("classe") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Classe"
                      value={colFilters.classe || ""}
                      onChange={(e) => setColFilters({ ...colFilters, classe: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("performance") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Performance"
                      value={colFilters.performance || ""}
                      onChange={(e) => setColFilters({ ...colFilters, performance: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("last_seen") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Data/hora"
                      value={colFilters.last_seen || ""}
                      onChange={(e) => setColFilters({ ...colFilters, last_seen: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("local") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Local"
                      value={colFilters.local || ""}
                      onChange={(e) => setColFilters({ ...colFilters, local: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("ip") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="IP"
                      value={colFilters.ip || ""}
                      onChange={(e) => setColFilters({ ...colFilters, ip: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("manufacturer") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Fabricante"
                      value={colFilters.manufacturer || ""}
                      onChange={(e) => setColFilters({ ...colFilters, manufacturer: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("model") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Modelo"
                      value={colFilters.model || ""}
                      onChange={(e) => setColFilters({ ...colFilters, model: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("os") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="SO"
                      value={colFilters.os || ""}
                      onChange={(e) => setColFilters({ ...colFilters, os: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("agent") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Agente"
                      value={colFilters.agent || ""}
                      onChange={(e) => setColFilters({ ...colFilters, agent: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("version") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Versão"
                      value={colFilters.version || ""}
                      onChange={(e) => setColFilters({ ...colFilters, version: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("mac") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="MAC"
                      value={colFilters.mac || ""}
                      onChange={(e) => setColFilters({ ...colFilters, mac: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("domain") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Domínio"
                      value={colFilters.domain || ""}
                      onChange={(e) => setColFilters({ ...colFilters, domain: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("user") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Usuário"
                      value={colFilters.user || ""}
                      onChange={(e) => setColFilters({ ...colFilters, user: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("patrimonio") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Patrimônio"
                      value={colFilters.patrimonio || ""}
                      onChange={(e) => setColFilters({ ...colFilters, patrimonio: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("serial") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Serial"
                      value={colFilters.serial || ""}
                      onChange={(e) => setColFilters({ ...colFilters, serial: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("cpu") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="CPU %"
                      value={colFilters.cpu || ""}
                      onChange={(e) => setColFilters({ ...colFilters, cpu: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("ram") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="RAM %"
                      value={colFilters.ram || ""}
                      onChange={(e) => setColFilters({ ...colFilters, ram: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("disk") && (
                  <th className="p-1.5">
                    <input
                      className="sg-input py-1 text-[11px]"
                      placeholder="Disco %"
                      value={colFilters.disk || ""}
                      onChange={(e) => setColFilters({ ...colFilters, disk: e.target.value })}
                    />
                  </th>
                )}
                {colVis.isVisible("acoes") && <th className="no-print" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {!pageItems.length ? (
                <tr>
                  <td colSpan={colVis.visibleKeys.length + 1} className="px-4 py-8 text-center text-slate-500">
                    Nenhum ativo encontrado com os filtros atuais.
                  </td>
                </tr>
              ) : (
                pageItems.map((h) => (
                  <tr key={h.id} className="hover:bg-slate-800/40">
                    <td className="px-3 py-2.5">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(h.id)}
                        onChange={(e) => {
                          const next = new Set(selectedIds);
                          if (e.target.checked) next.add(h.id);
                          else next.delete(h.id);
                          setSelectedIds(next);
                        }}
                        className="accent-emerald-500"
                      />
                    </td>
                    {colVis.isVisible("situacao") && (
                      <td className="px-3 py-2.5">
                        <span className="sg-badge bg-slate-800 text-slate-300">{h.situacao || "Novo"}</span>
                      </td>
                    )}
                    {colVis.isVisible("nome") && (
                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => onOpenHost(h.id)}
                          className="font-semibold text-emerald-400 hover:underline"
                        >
                          {h.alias || h.hostname}
                        </button>
                      </td>
                    )}
                    {colVis.isVisible("classe") && (
                      <td className="px-3 py-2.5">
                        <span className="sg-badge bg-sky-500/15 text-sky-400">{h.classe || "DESKTOP"}</span>
                      </td>
                    )}
                    {colVis.isVisible("performance") && (
                      <td className="px-3 py-2.5">
                        <PerfBadge label={h.performance_label} />
                      </td>
                    )}
                    {colVis.isVisible("last_seen") && (
                      <td className="px-3 py-2.5 whitespace-nowrap text-slate-400">{formatTime(h.last_seen)}</td>
                    )}
                    {colVis.isVisible("local") && (
                      <td className="px-3 py-2.5 text-slate-300">{h.local_nome || h.group_name || "—"}</td>
                    )}
                    {colVis.isVisible("ip") && (
                      <td className="px-3 py-2.5 font-mono text-slate-200">{h.ip_address || "—"}</td>
                    )}
                    {colVis.isVisible("manufacturer") && (
                      <td className="px-3 py-2.5 text-slate-300">{h.manufacturer || "—"}</td>
                    )}
                    {colVis.isVisible("model") && (
                      <td className="px-3 py-2.5 text-slate-300">{h.model || "—"}</td>
                    )}
                    {colVis.isVisible("os") && (
                      <td className="px-3 py-2.5 text-slate-300">{h.os_name || "—"}</td>
                    )}
                    {colVis.isVisible("agent") && (
                      <td className="px-3 py-2.5">
                        {h.has_agent ? (
                          <StatusBadge status={h.status} />
                        ) : (
                          <span className="sg-badge bg-slate-800 text-slate-400">Sem agente</span>
                        )}
                      </td>
                    )}
                    {colVis.isVisible("version") && (
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        {!h.has_agent || !h.agent_version ? (
                          <span className="text-slate-500">—</span>
                        ) : (() => {
                          const outdated = isVersionOutdated(h.agent_version, latestVersion);
                          const hasLatest = Boolean(latestVersion);
                          const effectiveStatus =
                            h.update_status ||
                            (!hasLatest ? null : outdated ? "outdated" : "up_to_date");

                          if (effectiveStatus === "up_to_date") {
                            return (
                              <span
                                className="sg-badge inline-flex items-center gap-1 bg-emerald-500/15 font-mono text-emerald-300"
                                title={`Atualizado — agente respondeu na última versão (v${latestVersion || h.agent_version})`}
                              >
                                v{h.agent_version}
                                <ArrowUp size={13} className="text-emerald-400" strokeWidth={2.5} />
                              </span>
                            );
                          }
                          if (effectiveStatus === "pending") {
                            return (
                              <span
                                className="sg-badge inline-flex items-center gap-1 border border-orange-500/30 bg-orange-500/15 font-mono text-orange-300"
                                title={`Atualização v${latestVersion} enviada — aguardando confirmação do agente`}
                              >
                                v{h.agent_version}
                                <ArrowUp size={13} className="text-orange-400" strokeWidth={2.5} />
                              </span>
                            );
                          }
                          if (effectiveStatus === "outdated") {
                            return (
                              <span
                                className="sg-badge inline-flex items-center gap-1 border border-rose-500/30 bg-rose-500/15 font-mono text-rose-300"
                                title={`Versão ultrapassada — precisa atualizar para v${latestVersion}`}
                              >
                                v{h.agent_version}
                                <ArrowDown size={13} className="text-rose-400" strokeWidth={2.5} />
                              </span>
                            );
                          }
                          return (
                            <span className="sg-badge bg-slate-800 font-mono text-slate-300" title={h.agent_version}>
                              v{h.agent_version}
                            </span>
                          );
                        })()}
                      </td>
                    )}
                    {colVis.isVisible("mac") && (
                      <td className="px-3 py-2.5 font-mono text-slate-400">{h.mac_address || "—"}</td>
                    )}
                    {colVis.isVisible("domain") && (
                      <td className="px-3 py-2.5 text-slate-300">{h.domain || "—"}</td>
                    )}
                    {colVis.isVisible("user") && (
                      <td className="px-3 py-2.5 text-slate-300">{h.logged_user || "—"}</td>
                    )}
                    {colVis.isVisible("patrimonio") && (
                      <td className="px-3 py-2.5 text-slate-300">{h.patrimonio || "—"}</td>
                    )}
                    {colVis.isVisible("serial") && (
                      <td className="px-3 py-2.5 font-mono text-slate-400">{h.serial_number || "—"}</td>
                    )}
                    {colVis.isVisible("cpu") && (
                      <td className="px-3 py-2.5 font-mono text-slate-300">
                        {h.last_cpu_pct != null ? `${h.last_cpu_pct}%` : "—"}
                      </td>
                    )}
                    {colVis.isVisible("ram") && (
                      <td className="px-3 py-2.5 font-mono text-slate-300">
                        {h.last_ram_pct != null ? `${h.last_ram_pct}%` : "—"}
                      </td>
                    )}
                    {colVis.isVisible("disk") && (
                      <td className="px-3 py-2.5 font-mono text-slate-300">
                        {h.last_disk_pct != null ? `${h.last_disk_pct}%` : "—"}
                      </td>
                    )}
                    {colVis.isVisible("acoes") && (
                      <td className="no-print px-3 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          className="sg-btn sg-btn-sm"
                          title="Editar host"
                          onClick={() => openEditModal(h)}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          className="sg-btn sg-btn-sm border-rose-500/30 text-rose-300 hover:bg-rose-500/15"
                          title="Excluir host"
                          disabled={deletingId === h.id}
                          onClick={() => handleDeleteHost(h)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-4 py-2.5 text-xs text-slate-400">
          <div className="flex items-center gap-2">
            <span>Exibir:</span>
            <select
              className="sg-input w-20 py-1 text-xs"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setCurrentPage(1);
              }}
            >
              {[10, 25, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <span>de {filtered.length} ativo(s)</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              disabled={safePage <= 1}
              onClick={() => setCurrentPage((p) => p - 1)}
            >
              Anterior
            </button>
            <span className="px-2">
              {safePage} / {totalPages}
            </span>
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              disabled={safePage >= totalPages}
              onClick={() => setCurrentPage((p) => p + 1)}
            >
              Próxima
            </button>
          </div>
        </div>
      </div>

      {editingHost && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => !saving && setEditingHost(null)}
        >
          <div
            className="sg-panel w-full max-w-lg border border-slate-700 bg-slate-900 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-white">Editar host</h3>
                <p className="text-xs text-slate-400">
                  {editingHost.hostname} {editingHost.ip_address ? `· ${editingHost.ip_address}` : ""}
                </p>
              </div>
              <button
                type="button"
                className="sg-btn sg-btn-sm"
                onClick={() => setEditingHost(null)}
                disabled={saving}
              >
                <X size={14} />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <label className="block sm:col-span-2">
                <span className="mb-1 block text-slate-400">Nome / Apelido</span>
                <input
                  className="sg-input w-full"
                  value={editForm.alias}
                  onChange={(e) => setEditForm({ ...editForm, alias: e.target.value })}
                />
              </label>

              <label className="block">
                <span className="mb-1 block text-slate-400">Situação</span>
                <select
                  className="sg-input w-full"
                  value={editForm.situacao}
                  onChange={(e) => setEditForm({ ...editForm, situacao: e.target.value })}
                >
                  {SITUACOES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="mb-1 block text-slate-400">Classe</span>
                <select
                  className="sg-input w-full"
                  value={editForm.classe}
                  onChange={(e) => setEditForm({ ...editForm, classe: e.target.value })}
                >
                  {ASSET_CLASSES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="mb-1 block text-slate-400">Local / Grupo</span>
                <input
                  className="sg-input w-full"
                  value={editForm.local_nome}
                  onChange={(e) => setEditForm({ ...editForm, local_nome: e.target.value })}
                />
              </label>

              <label className="block">
                <span className="mb-1 block text-slate-400">Patrimônio</span>
                <input
                  className="sg-input w-full"
                  value={editForm.patrimonio}
                  onChange={(e) => setEditForm({ ...editForm, patrimonio: e.target.value })}
                />
              </label>

              <label className="block sm:col-span-2">
                <span className="mb-1 block text-slate-400">Responsável</span>
                <input
                  className="sg-input w-full"
                  value={editForm.responsavel}
                  onChange={(e) => setEditForm({ ...editForm, responsavel: e.target.value })}
                />
              </label>

              <label className="block sm:col-span-2">
                <span className="mb-1 block text-slate-400">Observações</span>
                <textarea
                  className="sg-input w-full"
                  rows={2}
                  value={editForm.observacoes}
                  onChange={(e) => setEditForm({ ...editForm, observacoes: e.target.value })}
                />
              </label>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2 border-t border-slate-800 pt-3">
              <button
                type="button"
                className="sg-btn"
                onClick={() => setEditingHost(null)}
                disabled={saving}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="sg-btn sg-btn-primary"
                onClick={saveEdit}
                disabled={saving}
              >
                {saving ? "Salvando..." : "Salvar alterações"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
