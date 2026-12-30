import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Download, Package, Search } from "lucide-react";
import { type ColumnOption, ColumnPicker, useColumnVisibility } from "../components/ColumnPicker";
import type { SoftwareCatalogItem, SoftwareCategoryFilter } from "../types";
import { exportRowsCsv, exportRowsExcel, exportRowsXml } from "../utils/exportData";

const SOFTWARE_COLUMNS: ColumnOption[] = [
  { key: "name", label: "Software", defaultVisible: true },
  { key: "version", label: "Versão Instalada", defaultVisible: true },
  { key: "latest_version", label: "Versão Atual", defaultVisible: true },
  { key: "publisher", label: "Fabricante (Publisher)", defaultVisible: true },
  { key: "type", label: "Tipo", defaultVisible: true },
  { key: "platform", label: "Plataforma", defaultVisible: false },
  { key: "total", label: "Total", defaultVisible: true },
  { key: "hosts", label: "Hosts", defaultVisible: false },
];

interface SoftwareViewProps {
  items: SoftwareCatalogItem[];
  loading: boolean;
  category: SoftwareCategoryFilter;
  onSelectSoftware: (item: SoftwareCatalogItem) => void;
  onRefresh: () => void;
}

type SortKey = "name" | "version" | "latest_version" | "publisher" | "type" | "total";

const CATEGORY_LABELS: Record<SoftwareCategoryFilter, string> = {
  all: "Todos os softwares",
  windows: "Softwares Windows",
  linux: "Softwares Linux",
  mac: "Softwares Apple Mac",
  android: "Apps Android",
  antivirus: "Antivírus detectados",
  os: "Sistemas Operacionais",
  sql: "Servidores SQL",
};

export function SoftwareView({
  items,
  loading,
  category,
  onSelectSoftware,
  onRefresh,
}: SoftwareViewProps) {
  const [colFilter, setColFilter] = useState({
    name: "",
    version: "",
    latest_version: "",
    publisher: "",
    type: "",
    platform: "",
    total: "",
    hosts: "",
  });
  const colVis = useColumnVisibility("sg_cols_software_v2", SOFTWARE_COLUMNS);
  const [sortKey, setSortKey] = useState<SortKey>("total");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir(key === "total" ? "desc" : "asc");
    }
    setPage(1);
  };

  const filtered = useMemo(() => {
    const byCat = items.filter((item) => {
      if (category === "all") return true;
      if (category === "windows" || category === "linux" || category === "mac" || category === "android") {
        return item.platform === category;
      }
      return item.category === category;
    });

    const searched = byCat.filter((item) => {
      if (colFilter.name && !item.name.toLowerCase().includes(colFilter.name.toLowerCase())) return false;
      if (colFilter.version && !item.version.toLowerCase().includes(colFilter.version.toLowerCase())) return false;
      if (
        colFilter.latest_version &&
        !String(item.latest_version || "").toLowerCase().includes(colFilter.latest_version.toLowerCase())
      )
        return false;
      if (colFilter.publisher && !item.publisher.toLowerCase().includes(colFilter.publisher.toLowerCase())) return false;
      if (colFilter.type && !item.type.toLowerCase().includes(colFilter.type.toLowerCase())) return false;
      if (colFilter.platform && !item.platform.toLowerCase().includes(colFilter.platform.toLowerCase())) return false;
      if (colFilter.total && !String(item.total).includes(colFilter.total)) return false;
      if (colFilter.hosts && !item.host_names.join(", ").toLowerCase().includes(colFilter.hosts.toLowerCase())) return false;
      return true;
    });

    searched.sort((a, b) => {
      const av = sortKey === "total" ? a.total : String(a[sortKey] || "").toLowerCase();
      const bv = sortKey === "total" ? b.total : String(b[sortKey] || "").toLowerCase();
      if (av < bv) return sortDir === "asc" ? -1 : 1;
      if (av > bv) return sortDir === "asc" ? 1 : -1;
      return 0;
    });
    return searched;
  }, [items, category, colFilter, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const pageItems = filtered.slice(startIdx, startIdx + pageSize);

  const exportHeaders = ["Software", "Versao_Instalada", "Versao_Atual", "Fabricante", "Tipo", "Plataforma", "Total_Hosts"];
  const buildRows = () =>
    filtered.map((x) => [x.name, x.version, x.latest_version || "", x.publisher, x.type, x.platform, x.total]);

  const SortIcon = ({ col }: { col: SortKey }) =>
    sortKey === col ? (
      sortDir === "asc" ? <ArrowUp size={12} className="inline ml-1 text-emerald-400" /> : <ArrowDown size={12} className="inline ml-1 text-emerald-400" />
    ) : null;

  return (
    <div className="space-y-4">
      <div className="sg-card flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/25 bg-emerald-500/10 text-emerald-400">
            <Package size={18} />
          </div>
          <div>
            <div className="text-sm font-semibold text-white">{CATEGORY_LABELS[category]}</div>
            <div className="text-xs text-slate-400">
              Clique em qualquer software para filtrar todos os computadores que o possuem instalado.
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ColumnPicker
            options={SOFTWARE_COLUMNS}
            order={colVis.order}
            visibleKeys={colVis.visibleKeys}
            defaultOrder={colVis.defaultOrder}
            defaultVisible={colVis.defaultVisible}
            onSave={colVis.saveConfig}
          />
          <button
            type="button"
            className="sg-btn sg-btn-sm"
            onClick={() => {
              if (window.confirm(`Deseja baixar o relatório de Softwares (${filtered.length} registro(s)) em Excel (.xls)?`)) {
                exportRowsExcel("sonargrid_softwares.xls", "Softwares", exportHeaders, buildRows());
              }
            }}
          >
            <Download size={13} /> Excel (.xls)
          </button>
          <button
            type="button"
            className="sg-btn sg-btn-sm"
            onClick={() => {
              if (window.confirm(`Deseja baixar o relatório de Softwares (${filtered.length} registro(s)) em CSV?`)) {
                exportRowsCsv("sonargrid_softwares.csv", exportHeaders, buildRows());
              }
            }}
          >
            <Download size={13} /> CSV
          </button>
          <button
            type="button"
            className="sg-btn sg-btn-sm"
            onClick={() => {
              if (window.confirm(`Deseja baixar o relatório de Softwares (${filtered.length} registro(s)) em XML?`)) {
                exportRowsXml("sonargrid_softwares.xml", "softwares", "software", exportHeaders, buildRows());
              }
            }}
          >
            <Download size={13} /> XML
          </button>
          <button type="button" className="sg-btn sg-btn-sm" onClick={onRefresh}>
            Recarregar
          </button>
        </div>
      </div>

      <div className="sg-card p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-2.5 text-xs text-slate-400">
          <div>
            Exibindo{" "}
            <strong className="text-slate-200">
              {filtered.length === 0 ? 0 : startIdx + 1}-{Math.min(startIdx + pageSize, filtered.length)}
            </strong>{" "}
            de <strong className="text-slate-200">{filtered.length}</strong> softwares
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

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-slate-900/60 text-slate-300">
              <tr className="border-b border-slate-800">
                {colVis.visibleKeys.map((key) => {
                  const meta: Record<string, { label: string; sort?: SortKey; cls?: string }> = {
                    name: { label: "Software", sort: "name", cls: "px-4 py-2.5" },
                    version: { label: "Versão Instalada", sort: "version", cls: "px-3 py-2.5" },
                    latest_version: { label: "Versão Atual", sort: "latest_version", cls: "px-3 py-2.5" },
                    publisher: { label: "Fabricante (Publisher)", sort: "publisher", cls: "px-3 py-2.5" },
                    type: { label: "Tipo", sort: "type", cls: "px-3 py-2.5" },
                    platform: { label: "Plataforma", cls: "px-3 py-2.5" },
                    total: { label: "Total", sort: "total", cls: "px-4 py-2.5 text-right" },
                    hosts: { label: "Hosts", cls: "px-3 py-2.5" },
                  };
                  const m = meta[key];
                  if (!m) return null;
                  return (
                    <th
                      key={key}
                      className={`${m.sort ? "cursor-pointer" : ""} ${m.cls || "px-3 py-2.5"} font-semibold`}
                      onClick={() => m.sort && toggleSort(m.sort)}
                    >
                      {m.label} {m.sort && <SortIcon col={m.sort} />}
                    </th>
                  );
                })}
              </tr>
              <tr className="border-b border-slate-800/80 bg-slate-950/50">
                {colVis.visibleKeys.map((field) => (
                  <th key={field} className="px-2 py-1.5 font-normal">
                    <div className="relative">
                      <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500" />
                      <input
                        type="text"
                        value={colFilter[field as keyof typeof colFilter] || ""}
                        onChange={(e) => {
                          setColFilter((f) => ({ ...f, [field]: e.target.value }));
                          setPage(1);
                        }}
                        placeholder="Filtrar..."
                        className="w-full rounded border border-slate-800 bg-sg-bg py-1 pl-6 pr-2 text-xs text-slate-200 placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none"
                      />
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {loading && (
                <tr>
                  <td colSpan={colVis.visibleKeys.length} className="px-4 py-8 text-center text-slate-400">
                    Carregando catálogo de softwares...
                  </td>
                </tr>
              )}
              {!loading && pageItems.length === 0 && (
                <tr>
                  <td colSpan={colVis.visibleKeys.length} className="px-4 py-8 text-center text-slate-400">
                    Nenhum software encontrado para os filtros selecionados.
                  </td>
                </tr>
              )}
              {!loading &&
                pageItems.map((item) => (
                  <tr
                    key={item.key}
                    onClick={() => onSelectSoftware(item)}
                    className="cursor-pointer transition hover:bg-emerald-500/10"
                    title={`Clique para listar os ${item.total} host(s) com ${item.name}`}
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
                          <td key={key} className="px-3 py-2.5 font-mono text-slate-300">
                            {item.version || "—"}
                          </td>
                        );
                      if (key === "latest_version")
                        return (
                          <td key={key} className="px-3 py-2.5 font-mono">
                            {item.latest_version ? (
                              <span
                                className={
                                  item.latest_version !== item.version
                                    ? "font-semibold text-amber-300"
                                    : "text-emerald-300"
                                }
                              >
                                {item.latest_version}
                              </span>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>
                        );
                      if (key === "publisher")
                        return (
                          <td key={key} className="px-3 py-2.5 text-slate-300">
                            {item.publisher || "—"}
                          </td>
                        );
                      if (key === "type")
                        return (
                          <td key={key} className="px-3 py-2.5">
                            <span className="inline-flex rounded border border-slate-700/80 bg-slate-800/60 px-2 py-0.5 text-[11px] text-slate-200">
                              {item.type}
                            </span>
                          </td>
                        );
                      if (key === "platform")
                        return (
                          <td key={key} className="px-3 py-2.5 capitalize text-slate-300">
                            {item.platform || "—"}
                          </td>
                        );
                      if (key === "total")
                        return (
                          <td key={key} className="px-4 py-2.5 text-right font-mono font-bold text-white">
                            {item.total}
                          </td>
                        );
                      if (key === "hosts")
                        return (
                          <td key={key} className="max-w-[260px] truncate px-3 py-2.5 text-slate-400" title={item.host_names.join(", ")}>
                            {item.host_names.join(", ") || "—"}
                          </td>
                        );
                      return null;
                    })}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
