import { useMemo, useState } from "react";
import { Download, Printer, RefreshCw } from "lucide-react";
import { PerfBadge, StatusBadge } from "../components/Charts";
import type { Host } from "../types";
import { SITUACOES, downloadTextFile, formatTime } from "../utils";

export function ComputersView({
  hosts,
  onOpenHost,
  onRefresh,
  onToast,
}: {
  hosts: Host[];
  onOpenHost: (id: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const [filterLocal, setFilterLocal] = useState("all");
  const [selectedSituacoes, setSelectedSituacoes] = useState<Set<string>>(new Set());
  const [colFilters, setColFilters] = useState<Record<string, string>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pageSize, setPageSize] = useState(25);
  const [currentPage, setCurrentPage] = useState(1);

  const locals = useMemo(
    () => Array.from(new Set(hosts.map((h) => h.local_nome || h.group_name || "Geral"))).sort(),
    [hosts]
  );

  const filtered = useMemo(() => {
    return hosts.filter((h) => {
      const local = h.local_nome || h.group_name || "Geral";
      if (filterLocal !== "all" && local !== filterLocal) return false;
      const sit = h.situacao || "Novo";
      if (selectedSituacoes.size > 0 && !selectedSituacoes.has(sit)) return false;

      const checks: [string, string][] = [
        ["nome", h.alias || h.hostname || ""],
        ["classe", h.classe || "DESKTOP"],
        ["local", local],
        ["ip", h.ip_address || ""],
        ["manufacturer", h.manufacturer || ""],
        ["model", h.model || ""],
        ["os", h.os_name || ""],
      ];
      for (const [k, val] of checks) {
        const f = (colFilters[k] || "").trim().toLowerCase();
        if (f && !val.toLowerCase().includes(f)) return false;
      }
      return true;
    });
  }, [hosts, filterLocal, selectedSituacoes, colFilters]);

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
    const header = ["Situação", "Nome", "Classe", "Local", "IP", "Fabricante", "Modelo", "Serial", "SO", "Status"].join(sep);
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
      ]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(sep)
    );
    downloadTextFile(`computadores.${ext}`, [header, ...lines].join("\r\n"), "text/csv;charset=utf-8");
    onToast(`Exportado ${filtered.length} registro(s)!`);
  };

  return (
    <div className="space-y-3">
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
                <th className="px-3 py-2.5">Situação</th>
                <th className="px-3 py-2.5">Nome</th>
                <th className="px-3 py-2.5">Classe</th>
                <th className="px-3 py-2.5">Performance</th>
                <th className="px-3 py-2.5">Último inventário</th>
                <th className="px-3 py-2.5">Local</th>
                <th className="px-3 py-2.5">IP</th>
                <th className="px-3 py-2.5">Fabricante</th>
                <th className="px-3 py-2.5">Modelo</th>
                <th className="px-3 py-2.5">SO</th>
                <th className="px-3 py-2.5">Agente</th>
              </tr>
              <tr className="bg-slate-950/60 normal-case">
                <th />
                <th />
                <th className="p-1.5">
                  <input
                    className="sg-input py-1 text-[11px]"
                    placeholder="Filtrar nome"
                    value={colFilters.nome || ""}
                    onChange={(e) => setColFilters({ ...colFilters, nome: e.target.value })}
                  />
                </th>
                <th className="p-1.5">
                  <input
                    className="sg-input py-1 text-[11px]"
                    placeholder="Classe"
                    value={colFilters.classe || ""}
                    onChange={(e) => setColFilters({ ...colFilters, classe: e.target.value })}
                  />
                </th>
                <th />
                <th />
                <th className="p-1.5">
                  <input
                    className="sg-input py-1 text-[11px]"
                    placeholder="Local"
                    value={colFilters.local || ""}
                    onChange={(e) => setColFilters({ ...colFilters, local: e.target.value })}
                  />
                </th>
                <th className="p-1.5">
                  <input
                    className="sg-input py-1 text-[11px]"
                    placeholder="IP"
                    value={colFilters.ip || ""}
                    onChange={(e) => setColFilters({ ...colFilters, ip: e.target.value })}
                  />
                </th>
                <th className="p-1.5">
                  <input
                    className="sg-input py-1 text-[11px]"
                    placeholder="Fabricante"
                    value={colFilters.manufacturer || ""}
                    onChange={(e) => setColFilters({ ...colFilters, manufacturer: e.target.value })}
                  />
                </th>
                <th className="p-1.5">
                  <input
                    className="sg-input py-1 text-[11px]"
                    placeholder="Modelo"
                    value={colFilters.model || ""}
                    onChange={(e) => setColFilters({ ...colFilters, model: e.target.value })}
                  />
                </th>
                <th className="p-1.5">
                  <input
                    className="sg-input py-1 text-[11px]"
                    placeholder="SO"
                    value={colFilters.os || ""}
                    onChange={(e) => setColFilters({ ...colFilters, os: e.target.value })}
                  />
                </th>
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {!pageItems.length ? (
                <tr>
                  <td colSpan={12} className="px-4 py-8 text-center text-slate-500">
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
                    <td className="px-3 py-2.5">
                      <span className="sg-badge bg-slate-800 text-slate-300">{h.situacao || "Novo"}</span>
                    </td>
                    <td className="px-3 py-2.5">
                      <button
                        type="button"
                        onClick={() => onOpenHost(h.id)}
                        className="font-semibold text-emerald-400 hover:underline"
                      >
                        {h.alias || h.hostname}
                      </button>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="sg-badge bg-sky-500/15 text-sky-400">{h.classe || "DESKTOP"}</span>
                    </td>
                    <td className="px-3 py-2.5">
                      <PerfBadge label={h.performance_label} />
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-slate-400">{formatTime(h.last_seen)}</td>
                    <td className="px-3 py-2.5 text-slate-300">{h.local_nome || h.group_name || "—"}</td>
                    <td className="px-3 py-2.5 font-mono text-slate-200">{h.ip_address || "—"}</td>
                    <td className="px-3 py-2.5 text-slate-300">{h.manufacturer || "—"}</td>
                    <td className="px-3 py-2.5 text-slate-300">{h.model || "—"}</td>
                    <td className="px-3 py-2.5 text-slate-300">{h.os_name || "—"}</td>
                    <td className="px-3 py-2.5">
                      {h.has_agent ? (
                        <StatusBadge status={h.status} />
                      ) : (
                        <span className="sg-badge bg-slate-800 text-slate-400">Sem agente</span>
                      )}
                    </td>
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
    </div>
  );
}
