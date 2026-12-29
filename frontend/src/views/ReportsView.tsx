import { useMemo, useState } from "react";
import { Download, FileSpreadsheet, Plus, Printer, Save, Search, Trash2 } from "lucide-react";
import { api } from "../api";
import type {
  CustomReportTemplate,
  DiscoveryResult,
  Host,
  ReportFilterRule,
  ReportRuleOp,
  ReportSource,
  SoftwareCatalogItem,
} from "../types";
import { exportRowsCsv, exportRowsExcel, exportRowsJson, exportRowsXml } from "../utils/exportData";

interface ReportsViewProps {
  hosts: Host[];
  software: SoftwareCatalogItem[];
  discovery: DiscoveryResult[];
  templates: CustomReportTemplate[];
  selectedTemplateId: string | null;
  onTemplatesChange: (next: CustomReportTemplate[]) => void;
  onToast: (msg: string) => void;
}

interface ColDef {
  key: string;
  label: string;
  getValue: (row: Record<string, unknown>) => string | number;
}

const SOURCE_LABELS: Record<ReportSource, string> = {
  hosts: "Computadores & Ativos",
  software: "Softwares Instalados",
  discovery: "Descoberta de Rede",
};

const SOURCE_COLS: Record<ReportSource, ColDef[]> = {
  hosts: [
    { key: "hostname", label: "Hostname / Alias", getValue: (r) => String(r.alias || r.hostname || "") },
    { key: "ip_address", label: "IP", getValue: (r) => String(r.ip_address || "") },
    { key: "mac_address", label: "MAC", getValue: (r) => String(r.mac_address || "") },
    { key: "status", label: "Status", getValue: (r) => String(r.status || "") },
    { key: "os_name", label: "Sistema Operacional", getValue: (r) => String(r.os_name || "") },
    { key: "os_version", label: "Versão SO", getValue: (r) => String(r.os_version || "") },
    { key: "domain", label: "Domínio", getValue: (r) => String(r.domain || "") },
    { key: "group_name", label: "Grupo", getValue: (r) => String(r.group_name || "") },
    { key: "local_nome", label: "Local", getValue: (r) => String(r.local_nome || "") },
    { key: "manufacturer", label: "Fabricante", getValue: (r) => String(r.manufacturer || "") },
    { key: "model", label: "Modelo", getValue: (r) => String(r.model || "") },
    { key: "logged_user", label: "Usuário Logado", getValue: (r) => String(r.logged_user || "") },
    { key: "agent_version", label: "Versão Agente", getValue: (r) => String(r.agent_version || "") },
    { key: "last_cpu_pct", label: "CPU (%)", getValue: (r) => Number(r.last_cpu_pct ?? 0) },
    { key: "last_ram_pct", label: "RAM (%)", getValue: (r) => Number(r.last_ram_pct ?? 0) },
    { key: "last_disk_pct", label: "Disco (%)", getValue: (r) => Number(r.last_disk_pct ?? 0) },
    { key: "patrimonio", label: "Patrimônio", getValue: (r) => String(r.patrimonio || "") },
  ],
  software: [
    { key: "name", label: "Software", getValue: (r) => String(r.name || "") },
    { key: "version", label: "Versão", getValue: (r) => String(r.version || "") },
    { key: "publisher", label: "Fabricante", getValue: (r) => String(r.publisher || "") },
    { key: "type", label: "Tipo", getValue: (r) => String(r.type || "") },
    { key: "platform", label: "Plataforma", getValue: (r) => String(r.platform || "") },
    { key: "total", label: "Total de Hosts", getValue: (r) => Number(r.total ?? 0) },
    { key: "hosts", label: "Hosts", getValue: (r) => ((r.host_names as string[]) || []).join(", ") },
  ],
  discovery: [
    { key: "hostname", label: "Hostname", getValue: (r) => String(r.hostname || "") },
    { key: "ip_address", label: "IP", getValue: (r) => String(r.ip_address || "") },
    { key: "device_type", label: "Tipo", getValue: (r) => String(r.device_type || "") },
    { key: "vendor", label: "Fabricante", getValue: (r) => String(r.vendor || "") },
    { key: "model", label: "Modelo", getValue: (r) => String(r.model || "") },
    { key: "domain", label: "Domínio", getValue: (r) => String(r.domain || "") },
    { key: "group_location", label: "Grupo / Local", getValue: (r) => String(r.group_location || "") },
    { key: "subnet", label: "Sub-rede", getValue: (r) => String(r.subnet || "") },
    { key: "mac_address", label: "MAC", getValue: (r) => String(r.mac_address || "") },
    { key: "latency_ms", label: "Latência (ms)", getValue: (r) => Number(r.latency_ms ?? 0) },
    { key: "is_alive", label: "Ativo", getValue: (r) => (r.is_alive ? "Sim" : "Não") },
    { key: "has_agent", label: "Com Agente", getValue: (r) => (r.has_agent ? "Sim" : "Não") },
    { key: "scan_issue", label: "Problema Scan", getValue: (r) => String(r.scan_issue || "") },
  ],
};

function matchesRule(raw: string | number, rule: ReportFilterRule): boolean {
  const val = String(raw ?? "").toLowerCase();
  const target = (rule.value || "").toLowerCase();
  if (!target && rule.op !== "eq" && rule.op !== "neq") return true;
  if (rule.op === "contains") return val.includes(target);
  if (rule.op === "eq") return val === target;
  if (rule.op === "neq") return val !== target;
  const nRaw = Number(raw);
  const nTarget = Number(rule.value);
  if (Number.isNaN(nRaw) || Number.isNaN(nTarget)) return false;
  if (rule.op === "gt") return nRaw > nTarget;
  if (rule.op === "lt") return nRaw < nTarget;
  return true;
}

export function ReportsView({
  hosts,
  software,
  discovery,
  templates,
  selectedTemplateId,
  onTemplatesChange,
  onToast,
}: ReportsViewProps) {
  const activeTpl = templates.find((t) => t.id === selectedTemplateId) || null;
  const [editingId, setEditingId] = useState<string | null>(activeTpl?.id || null);
  const [name, setName] = useState(activeTpl?.name || "");
  const [description, setDescription] = useState(activeTpl?.description || "");
  const [source, setSource] = useState<ReportSource>(activeTpl?.source || "hosts");
  const [selectedCols, setSelectedCols] = useState<string[]>(
    activeTpl?.columns?.length ? activeTpl.columns : SOURCE_COLS[activeTpl?.source || "hosts"].slice(0, 7).map((c) => c.key),
  );
  const [rules, setRules] = useState<ReportFilterRule[]>(activeTpl?.rules || []);
  const [colSearch, setColSearch] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const loadTemplate = (tpl: CustomReportTemplate | null) => {
    if (!tpl) {
      setEditingId(null);
      setName("");
      setDescription("");
      setSource("hosts");
      setSelectedCols(SOURCE_COLS.hosts.slice(0, 7).map((c) => c.key));
      setRules([]);
      setColSearch({});
      return;
    }
    setEditingId(tpl.id);
    setName(tpl.name);
    setDescription(tpl.description || "");
    setSource(tpl.source || "hosts");
    setSelectedCols(
      tpl.columns?.length ? tpl.columns : SOURCE_COLS[tpl.source || "hosts"].slice(0, 7).map((c) => c.key),
    );
    setRules(tpl.rules || []);
    setColSearch({});
  };

  // Sync when clicked from sidebar
  const [lastPropId, setLastPropId] = useState<string | null>(selectedTemplateId);
  if (selectedTemplateId !== lastPropId) {
    setLastPropId(selectedTemplateId);
    loadTemplate(templates.find((t) => t.id === selectedTemplateId) || null);
  }

  const allCols = SOURCE_COLS[source];
  const visibleCols = allCols.filter((c) => selectedCols.includes(c.key));

  const rawRows: Record<string, unknown>[] = useMemo(() => {
    if (source === "hosts") return hosts as unknown as Record<string, unknown>[];
    if (source === "software") return software as unknown as Record<string, unknown>[];
    return discovery as unknown as Record<string, unknown>[];
  }, [source, hosts, software, discovery]);

  const filteredRows = useMemo(() => {
    return rawRows.filter((row) => {
      for (const r of rules) {
        const col = allCols.find((c) => c.key === r.field);
        if (col && !matchesRule(col.getValue(row), r)) return false;
      }
      for (const col of visibleCols) {
        const q = (colSearch[col.key] || "").trim().toLowerCase();
        if (q && !String(col.getValue(row) ?? "").toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [rawRows, rules, allCols, visibleCols, colSearch]);

  const toggleCol = (key: string) => {
    setSelectedCols((cur) => {
      if (cur.includes(key)) {
        if (cur.length <= 1) return cur;
        return cur.filter((k) => k !== key);
      }
      return [...cur, key];
    });
  };

  const addRule = () => {
    setRules((cur) => [
      ...cur,
      { id: `r_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`, field: allCols[0].key, op: "contains", value: "" },
    ]);
  };

  const handleSave = async () => {
    if (!name.trim()) {
      onToast("Informe um nome para salvar o relatório.");
      return;
    }
    setSaving(true);
    try {
      const res = await api<{ ok: boolean; template: CustomReportTemplate; templates: CustomReportTemplate[] }>(
        "/api/reports/templates",
        {
          method: "POST",
          body: JSON.stringify({
            id: editingId || undefined,
            name: name.trim(),
            description: description.trim(),
            source,
            columns: selectedCols,
            rules,
          }),
        },
      );
      onTemplatesChange(res.templates || []);
      setEditingId(res.template.id);
      onToast(`Relatório "${res.template.name}" salvo com sucesso.`);
    } catch (e) {
      onToast(`Erro ao salvar relatório: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string, tplName: string) => {
    if (!window.confirm(`Deseja excluir o relatório "${tplName}"?`)) return;
    try {
      const res = await api<{ ok: boolean; templates: CustomReportTemplate[] }>(
        `/api/reports/templates/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      onTemplatesChange(res.templates || []);
      if (editingId === id) loadTemplate(null);
      onToast(`Relatório "${tplName}" excluído.`);
    } catch (e) {
      onToast(`Erro ao excluir relatório: ${(e as Error).message}`);
    }
  };

  const exportHeaders = visibleCols.map((c) => c.label);
  const exportMatrix = () => filteredRows.map((row) => visibleCols.map((c) => c.getValue(row)));
  const safeFile = (name.trim() || `report_${source}`).toLowerCase().replace(/[^a-z0-9_-]+/g, "_");

  return (
    <div className="space-y-4">
      {/* Saved templates quick strip */}
      <div className="sg-card">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <FileSpreadsheet size={16} className="text-emerald-400" />
            <span>Modelos Salvos ({templates.length})</span>
          </div>
          <button type="button" className="sg-btn sg-btn-sm" onClick={() => loadTemplate(null)}>
            <Plus size={13} /> Novo Relatório
          </button>
        </div>
        {templates.length === 0 ? (
          <div className="text-xs text-slate-400">
            Nenhum relatório personalizado salvo ainda. Monte sua tabela abaixo e clique em{" "}
            <strong className="text-slate-200">Salvar Modelo</strong>.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {templates.map((t) => (
              <div
                key={t.id}
                className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs transition ${
                  editingId === t.id
                    ? "border-emerald-500/50 bg-emerald-500/10"
                    : "border-slate-800 bg-slate-900/50 hover:border-slate-700"
                }`}
              >
                <button
                  type="button"
                  onClick={() => loadTemplate(t)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="truncate font-semibold text-slate-100">{t.name}</div>
                  <div className="truncate text-[11px] text-slate-400">
                    {SOURCE_LABELS[t.source] || t.source} · {t.columns.length} colunas
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(t.id, t.name)}
                  title="Excluir relatório"
                  className="rounded p-1.5 text-slate-400 transition hover:bg-rose-500/15 hover:text-rose-300"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Builder */}
      <div className="sg-card space-y-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="text-xs">
            <span className="mb-1 block text-slate-400">Nome do Relatório / Tabela</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex: Estações Windows sem espaço em disco"
              className="sg-input w-full"
            />
          </label>
          <label className="text-xs">
            <span className="mb-1 block text-slate-400">Fonte de Dados</span>
            <select
              value={source}
              onChange={(e) => {
                const next = e.target.value as ReportSource;
                setSource(next);
                setSelectedCols(SOURCE_COLS[next].slice(0, 7).map((c) => c.key));
                setRules([]);
                setColSearch({});
              }}
              className="sg-input w-full"
            >
              <option value="hosts">Computadores & Ativos ({hosts.length})</option>
              <option value="software">Softwares Instalados ({software.length})</option>
              <option value="discovery">Descoberta de Rede ({discovery.length})</option>
            </select>
          </label>
          <label className="text-xs">
            <span className="mb-1 block text-slate-400">Descrição (opcional)</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Finalidade ou periodicidade..."
              className="sg-input w-full"
            />
          </label>
        </div>

        {/* Column toggles */}
        <div>
          <div className="mb-1.5 text-xs font-semibold text-slate-300">Colunas da Tabela</div>
          <div className="flex flex-wrap gap-1.5">
            {allCols.map((col) => {
              const on = selectedCols.includes(col.key);
              return (
                <button
                  key={col.key}
                  type="button"
                  onClick={() => toggleCol(col.key)}
                  className={`rounded-md border px-2.5 py-1 text-xs transition ${
                    on
                      ? "border-emerald-500/40 bg-emerald-500/15 font-medium text-emerald-300"
                      : "border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {on ? "✓ " : ""}{col.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Conditional filter rules */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-300">Regras de Filtro</span>
            <button type="button" className="sg-btn sg-btn-sm" onClick={addRule}>
              <Plus size={13} /> Adicionar Regra
            </button>
          </div>
          {rules.length === 0 ? (
            <div className="text-xs text-slate-500">Nenhuma regra condicional aplicada.</div>
          ) : (
            <div className="space-y-2">
              {rules.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center gap-2">
                  <select
                    value={r.field}
                    onChange={(e) =>
                      setRules((cur) => cur.map((x) => (x.id === r.id ? { ...x, field: e.target.value } : x)))
                    }
                    className="sg-input text-xs"
                  >
                    {allCols.map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={r.op}
                    onChange={(e) =>
                      setRules((cur) =>
                        cur.map((x) => (x.id === r.id ? { ...x, op: e.target.value as ReportRuleOp } : x)),
                      )
                    }
                    className="sg-input text-xs"
                  >
                    <option value="contains">Contém</option>
                    <option value="eq">Igual a</option>
                    <option value="neq">Diferente de</option>
                    <option value="gt">Maior que</option>
                    <option value="lt">Menor que</option>
                  </select>
                  <input
                    type="text"
                    value={r.value}
                    onChange={(e) =>
                      setRules((cur) => cur.map((x) => (x.id === r.id ? { ...x, value: e.target.value } : x)))
                    }
                    placeholder="Valor..."
                    className="sg-input text-xs flex-1 min-w-[140px]"
                  />
                  <button
                    type="button"
                    onClick={() => setRules((cur) => cur.filter((x) => x.id !== r.id))}
                    className="sg-btn sg-btn-sm text-rose-300 border-rose-500/30 hover:bg-rose-500/15"
                    title="Excluir regra"
                  >
                    <Trash2 size={13} /> Excluir
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="sg-btn-primary sg-btn-sm" disabled={saving} onClick={handleSave}>
              <Save size={13} /> {saving ? "Salvando..." : editingId ? "Atualizar Modelo" : "Salvar Modelo"}
            </button>
            {editingId && (
              <button
                type="button"
                className="sg-btn sg-btn-sm border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                onClick={() => handleDelete(editingId, name || "modelo")}
              >
                <Trash2 size={13} /> Excluir Modelo
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              onClick={() => {
                if (window.confirm(`Deseja baixar o relatório "${name.trim() || source}" (${filteredRows.length} registro(s)) em Excel (.xls)?`)) {
                  exportRowsExcel(`${safeFile}.xls`, name || "Report", exportHeaders, exportMatrix());
                }
              }}
            >
              <Download size={13} /> Excel (.xls)
            </button>
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              onClick={() => {
                if (window.confirm(`Deseja baixar o relatório "${name.trim() || source}" (${filteredRows.length} registro(s)) em CSV?`)) {
                  exportRowsCsv(`${safeFile}.csv`, exportHeaders, exportMatrix());
                }
              }}
            >
              <Download size={13} /> CSV
            </button>
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              onClick={() => {
                if (window.confirm(`Deseja baixar o relatório "${name.trim() || source}" (${filteredRows.length} registro(s)) em XML?`)) {
                  exportRowsXml(`${safeFile}.xml`, "report", "item", exportHeaders, exportMatrix());
                }
              }}
            >
              <Download size={13} /> XML
            </button>
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              onClick={() => {
                if (window.confirm(`Deseja baixar o relatório "${name.trim() || source}" (${filteredRows.length} registro(s)) em JSON?`)) {
                  exportRowsJson(
                    `${safeFile}.json`,
                    filteredRows.map((row) =>
                      Object.fromEntries(visibleCols.map((c) => [c.label, c.getValue(row)])),
                    ),
                  );
                }
              }}
            >
              <Download size={13} /> JSON
            </button>
            <button type="button" className="sg-btn sg-btn-sm" onClick={() => window.print()}>
              <Printer size={13} /> Imprimir / PDF
            </button>
          </div>
        </div>
      </div>

      {/* Live Preview Table */}
      <div className="sg-card p-0 overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-2.5 text-xs text-slate-400">
          <span>
            Prévia ao vivo: <strong className="text-slate-200">{filteredRows.length}</strong> registro(s) ·{" "}
            <strong className="text-slate-200">{visibleCols.length}</strong> coluna(s)
          </span>
          <span className="text-[11px]">{SOURCE_LABELS[source]}</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-slate-900/60 text-slate-300">
              <tr className="border-b border-slate-800">
                {visibleCols.map((c) => (
                  <th key={c.key} className="whitespace-nowrap px-3 py-2 font-semibold">
                    {c.label}
                  </th>
                ))}
              </tr>
              <tr className="border-b border-slate-800/80 bg-slate-950/50">
                {visibleCols.map((c) => (
                  <th key={c.key} className="px-2 py-1.5 font-normal">
                    <div className="relative">
                      <Search size={11} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500" />
                      <input
                        type="text"
                        value={colSearch[c.key] || ""}
                        onChange={(e) => setColSearch((s) => ({ ...s, [c.key]: e.target.value }))}
                        placeholder="Filtrar..."
                        className="w-full min-w-[90px] rounded border border-slate-800 bg-sg-bg py-1 pl-5 pr-1.5 text-xs text-slate-200 placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none"
                      />
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={visibleCols.length} className="px-4 py-8 text-center text-slate-400">
                    Nenhum registro corresponde aos filtros definidos.
                  </td>
                </tr>
              ) : (
                filteredRows.slice(0, 200).map((row, idx) => (
                  <tr key={idx} className="hover:bg-slate-800/35">
                    {visibleCols.map((c) => (
                      <td key={c.key} className="whitespace-nowrap px-3 py-2 text-slate-200">
                        {String(c.getValue(row) ?? "—") || "—"}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
