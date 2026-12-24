import { useState } from "react";
import { MetricBar, PerfBadge } from "../components/Charts";
import type { Host, OverviewStats } from "../types";

export function OverviewView({
  overview,
  hosts,
  showTasks,
  onOpenHost,
}: {
  overview: OverviewStats | null;
  hosts: Host[];
  showTasks: boolean;
  onOpenHost: (id: string) => void;
}) {
  const [showAllAlerts, setShowAllAlerts] = useState(false);
  const [showAllOs, setShowAllOs] = useState(false);

  const alerts = overview?.alerts || [];
  const visibleAlerts = showAllAlerts ? alerts : alerts.slice(0, 5);
  const osEntries = Object.entries(overview?.os_breakdown || {});
  const visibleOs = showAllOs ? osEntries : osEntries.slice(0, 5);

  return (
    <div className="space-y-4">
      <div className={`grid grid-cols-2 gap-3 ${showTasks ? "lg:grid-cols-5" : "lg:grid-cols-4"}`}>
        <div className="sg-panel p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Hosts Online</span>
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
          </div>
          <div className="mt-1 text-3xl font-bold text-white">{overview?.hosts_online ?? 0}</div>
          <div className="text-xs text-slate-500">de {overview?.hosts_total ?? 0} cadastrados</div>
        </div>
        <div className="sg-panel p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Hosts Offline</span>
            <span className="h-2 w-2 rounded-full bg-rose-400" />
          </div>
          <div className="mt-1 text-3xl font-bold text-white">{overview?.hosts_offline ?? 0}</div>
          <div className="text-xs text-slate-500">{overview?.discovered_count ?? 0} encontrados na rede</div>
        </div>
        <div className="sg-panel p-4">
          <div className="text-xs text-slate-400">CPU Média</div>
          <div className="mt-1 text-3xl font-bold text-white">{overview?.avg_cpu_pct ?? 0}%</div>
          <div className="text-xs text-slate-500">Hosts online</div>
        </div>
        <div className="sg-panel p-4">
          <div className="text-xs text-slate-400">RAM Média</div>
          <div className="mt-1 text-3xl font-bold text-white">{overview?.avg_ram_pct ?? 0}%</div>
          <div className="text-xs text-slate-500">Hosts online</div>
        </div>
        {showTasks && (
          <div className="sg-panel p-4">
            <div className="text-xs text-slate-400">Tarefas Pendentes</div>
            <div className="mt-1 text-3xl font-bold text-white">{overview?.pending_tasks ?? 0}</div>
            <div className="text-xs text-slate-500">{overview?.total_tasks ?? 0} no total</div>
          </div>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="sg-panel">
          <div className="sg-panel-header">
            <h2 className="text-sm font-semibold text-white">Alertas Ativos</h2>
            <span className={`sg-badge ${alerts.length ? "bg-amber-500/15 text-amber-400" : "bg-slate-800 text-slate-400"}`}>
              {alerts.length} alerta{alerts.length === 1 ? "" : "s"}
            </span>
          </div>
          <div className="p-4 space-y-2">
            {!alerts.length ? (
              <div className="py-6 text-center text-sm text-slate-500">Nenhum alerta ativo no momento.</div>
            ) : (
              <>
                {visibleAlerts.map((a, i) => (
                  <div
                    key={`${a.host_id}-${i}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-sg-input/70 px-3 py-2 text-sm"
                  >
                    <div className="min-w-0">
                      <span
                        className={`mr-2 inline-block h-2 w-2 rounded-full ${
                          a.severity === "critical" ? "bg-rose-400" : "bg-amber-400"
                        }`}
                      />
                      <strong className="text-slate-100">{a.host_name}</strong>
                      <span className="ml-2 text-xs text-slate-400">{a.message}</span>
                    </div>
                    <button type="button" className="sg-btn sg-btn-sm shrink-0" onClick={() => onOpenHost(a.host_id)}>
                      Abrir
                    </button>
                  </div>
                ))}
                {alerts.length > 5 && (
                  <div className="pt-1 text-center">
                    <button type="button" className="sg-btn sg-btn-sm" onClick={() => setShowAllAlerts((v) => !v)}>
                      {showAllAlerts ? "Mostrar menos" : `Ver todos (${alerts.length})`}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <div className="sg-panel">
          <div className="sg-panel-header">
            <h2 className="text-sm font-semibold text-white">Distribuição por Sistema Operacional</h2>
          </div>
          <div className="p-4">
            {!osEntries.length ? (
              <div className="py-6 text-center text-sm text-slate-500">Aguardando primeiro agente conectado.</div>
            ) : (
              <>
                {visibleOs.map(([name, count]) => (
                  <div
                    key={name}
                    className="flex items-center justify-between border-b border-slate-800/80 py-2.5 text-sm last:border-b-0"
                  >
                    <span className="text-slate-200">{name}</span>
                    <span className="sg-badge bg-sky-500/15 text-sky-400">
                      {count} host{count === 1 ? "" : "s"}
                    </span>
                  </div>
                ))}
                {osEntries.length > 5 && (
                  <div className="pt-2 text-center">
                    <button type="button" className="sg-btn sg-btn-sm" onClick={() => setShowAllOs((v) => !v)}>
                      {showAllOs ? "Mostrar menos" : `Ver todos (${osEntries.length})`}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <div className="sg-panel">
        <div className="sg-panel-header">
          <h2 className="text-sm font-semibold text-white">Computadores (Resumo — 5 primeiros)</h2>
        </div>
        <div className="sg-table-wrap overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 bg-slate-900/60 text-xs uppercase text-slate-400">
              <tr>
                <th className="px-4 py-2.5">Host</th>
                <th className="px-4 py-2.5">IP / SO</th>
                <th className="px-4 py-2.5">Situação</th>
                <th className="px-4 py-2.5">Performance</th>
                <th className="px-4 py-2.5">CPU</th>
                <th className="px-4 py-2.5">RAM</th>
                <th className="px-4 py-2.5">Disco</th>
                <th className="px-4 py-2.5">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {!hosts.length ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    Nenhum computador registrado ainda.
                  </td>
                </tr>
              ) : (
                hosts.slice(0, 5).map((h) => (
                  <tr key={h.id} className="hover:bg-slate-800/40">
                    <td className="px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => onOpenHost(h.id)}
                        className="font-semibold text-emerald-400 hover:underline"
                      >
                        {h.alias || h.hostname}
                      </button>
                      <div className="text-xs text-slate-500">{h.local_nome || h.group_name || ""}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-mono text-xs text-slate-200">{h.ip_address || "—"}</div>
                      <div className="text-xs text-slate-500">
                        {h.os_name} {h.os_version}
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="sg-badge bg-slate-800 text-slate-300">{h.situacao || "Novo"}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <PerfBadge label={h.performance_label} />
                    </td>
                    <td className="px-4 py-2.5">
                      <MetricBar value={h.last_cpu_pct} />
                    </td>
                    <td className="px-4 py-2.5">
                      <MetricBar value={h.last_ram_pct} />
                    </td>
                    <td className="px-4 py-2.5">
                      <MetricBar value={h.last_disk_pct} />
                    </td>
                    <td className="px-4 py-2.5">
                      <button type="button" className="sg-btn sg-btn-sm" onClick={() => onOpenHost(h.id)}>
                        Detalhes
                      </button>
                    </td>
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
