import { useMemo, useState } from "react";
import { Printer } from "lucide-react";
import { MetricBar, SvgDonut } from "../components/Charts";
import { DashboardCustomPanel } from "../components/DashboardCustomPanel";
import type { DashboardCustomConfig, Host, OverviewStats } from "../types";
import { colorForPct } from "../utils";

const PALETTE = ["#2997ff", "#06d6c7", "#38bdf8", "#f59e0b", "#f43f5e", "#14b8a6", "#94a9c4"];

export function DashboardView({
  hosts: allHosts,
  overview,
  onOpenHost,
  customConfig,
  onCustomConfigChange,
  onToast,
}: {
  hosts: Host[];
  overview: OverviewStats | null;
  onOpenHost: (id: string) => void;
  customConfig?: DashboardCustomConfig | null;
  onCustomConfigChange?: (next: DashboardCustomConfig) => void;
  onToast?: (msg: string) => void;
}) {
  const [editingCustom, setEditingCustom] = useState(false);
  const [group, setGroup] = useState("all");

  const groups = useMemo(
    () => Array.from(new Set(allHosts.map((h) => h.local_nome || h.group_name || "Geral"))).sort(),
    [allHosts]
  );

  const hosts = useMemo(
    () =>
      group === "all"
        ? allHosts
        : allHosts.filter((h) => (h.local_nome || h.group_name || "Geral") === group),
    [allHosts, group]
  );

  const total = hosts.length;
  const withAgent = hosts.filter((h) => h.has_agent);
  const onlineAgent = withAgent.filter((h) => h.status === "online");
  const offlineAgent = withAgent.filter((h) => h.status !== "online");
  const discOnly = hosts.filter((h) => !h.has_agent);
  const availPct = withAgent.length ? Math.round((onlineAgent.length / withAgent.length) * 100) : 0;
  const covPct = total ? Math.round((withAgent.length / total) * 100) : 0;

  const avgOf = (arr: Host[], key: "last_cpu_pct" | "last_ram_pct" | "last_disk_pct") =>
    arr.length
      ? Math.round((arr.reduce((s, h) => s + (Number(h[key]) || 0), 0) / arr.length) * 10) / 10
      : 0;

  const avgCpu = avgOf(withAgent, "last_cpu_pct");
  const avgRam = avgOf(withAgent, "last_ram_pct");
  const avgDisk = avgOf(withAgent, "last_disk_pct");
  const alertsCount = overview?.alerts?.length || 0;

  const classEntries = useMemo(() => {
    const map: Record<string, number> = {};
    hosts.forEach((h) => {
      const c = (h.classe || "DESKTOP").toUpperCase();
      map[c] = (map[c] || 0) + 1;
    });
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [hosts]);

  const osEntries = useMemo(() => {
    const map: Record<string, number> = {};
    hosts.forEach((h) => {
      const o = h.os_name || "Desconhecido";
      map[o] = (map[o] || 0) + 1;
    });
    return Object.entries(map)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
  }, [hosts]);

  const vendorEntries = useMemo(() => {
    const map: Record<string, number> = {};
    hosts.forEach((h) => {
      const v = (h.manufacturer || "Não identificado").trim() || "Não identificado";
      map[v] = (map[v] || 0) + 1;
    });
    return Object.entries(map)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
  }, [hosts]);

  const topHosts = useMemo(
    () =>
      [...withAgent]
        .sort(
          (a, b) =>
            (b.last_cpu_pct || 0) +
            (b.last_ram_pct || 0) +
            (b.last_disk_pct || 0) -
            ((a.last_cpu_pct || 0) + (a.last_ram_pct || 0) + (a.last_disk_pct || 0))
        )
        .slice(0, 5),
    [withAgent]
  );

  const resourceList = withAgent.slice(0, 8);
  const resWidth = Math.max(360, resourceList.length * 76);
  const resHeight = 185;
  const padL = 30;
  const padB = 34;
  const plotH = resHeight - padB - 14;
  const slotW = resourceList.length ? (resWidth - padL - 10) / resourceList.length : 1;
  const bw = Math.max(8, Math.min(18, slotW * 0.24));

  return (
    <div className="space-y-4">
      <div className="no-print flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <label className="text-sm font-medium text-slate-300">Local / Grupo:</label>
          <select className="sg-input w-48" value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="all">&lt;Todos&gt;</option>
            {groups.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </div>
        <span className="sg-badge bg-sky-500/15 text-sky-400">
          Atualizado às {new Date().toLocaleTimeString("pt-BR")}
        </span>
        <button type="button" className="sg-btn ml-auto" onClick={() => window.print()}>
          <Printer size={15} /> Imprimir / PDF
        </button>
      </div>

      {customConfig && onCustomConfigChange && onToast && (
        <DashboardCustomPanel
          config={customConfig}
          onConfigChange={onCustomConfigChange}
          onToast={onToast}
          isEditing={editingCustom}
          onToggleEdit={() => setEditingCustom((v) => !v)}
        />
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        {[
          {
            title: customConfig?.kpiLabels?.online || "Total de Ativos",
            value: total,
            sub: `${withAgent.length} agente · ${discOnly.length} desc.`,
            pct: covPct,
            color: "#2997ff",
          },
          {
            title: customConfig?.kpiLabels?.availability || "Disponibilidade",
            value: `${availPct}%`,
            sub: `${onlineAgent.length} de ${withAgent.length} online`,
            pct: availPct,
            color: availPct >= (customConfig?.availabilityGoalPct ?? 80) ? "#06d6c7" : availPct >= 50 ? "#f59e0b" : "#f43f5e",
          },
          { title: customConfig?.kpiLabels?.cpu || "CPU Média", value: `${avgCpu}%`, sub: "Hosts com agente", pct: avgCpu, color: colorForPct(avgCpu) },
          { title: customConfig?.kpiLabels?.ram || "RAM Média", value: `${avgRam}%`, sub: "Hosts com agente", pct: avgRam, color: colorForPct(avgRam) },
          { title: customConfig?.kpiLabels?.disk || "Disco Médio", value: `${avgDisk}%`, sub: "Capacidade usada", pct: avgDisk, color: colorForPct(avgDisk) },
          {
            title: "Alertas Ativos",
            value: alertsCount,
            sub: alertsCount > 0 ? "Requer atenção" : "Operacional",
            pct: alertsCount > 0 ? 100 : 12,
            color: alertsCount > 0 ? "#f59e0b" : "#06d6c7",
          },
        ].map((k) => (
          <div key={k.title} className="sg-panel p-4">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{k.title}</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-white">{k.value}</div>
            <div className="mt-0.5 text-xs text-slate-400">{k.sub}</div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-800/80">
              <div className="h-full rounded-full" style={{ width: `${Math.min(100, k.pct)}%`, backgroundColor: k.color }} />
            </div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="sg-panel">
          <div className="sg-panel-header">
            <h3 className="text-sm font-semibold text-white">Status da Frota</h3>
            <span className="sg-badge bg-slate-800 text-slate-300">{total} ativos</span>
          </div>
          <div className="p-5">
            <SvgDonut
              segments={[
                { label: "Online (agente)", value: onlineAgent.length, color: "#06d6c7" },
                { label: "Offline (agente)", value: offlineAgent.length, color: "#f43f5e" },
                { label: "Descobertos (sem agente)", value: discOnly.length, color: "#2997ff" },
              ]}
              centerValue={total}
              centerLabel="ativos"
            />
          </div>
        </div>

        <div className="sg-panel">
          <div className="sg-panel-header">
            <h3 className="text-sm font-semibold text-white">Distribuição por Classe</h3>
            <span className="sg-badge bg-slate-800 text-slate-300">{classEntries.length} classes</span>
          </div>
          <div className="p-5">
            <SvgDonut
              segments={classEntries.slice(0, 7).map(([label, value], i) => ({
                label,
                value,
                color: PALETTE[i % PALETTE.length],
              }))}
              centerValue={classEntries.length}
              centerLabel="classes"
            />
          </div>
        </div>

        <div className="sg-panel">
          <div className="sg-panel-header">
            <h3 className="text-sm font-semibold text-white">Sistemas Operacionais</h3>
            <span className="sg-badge bg-slate-800 text-slate-400">Top 6</span>
          </div>
          <div className="space-y-3 p-5">
            {!osEntries.length ? (
              <div className="py-6 text-center text-sm text-slate-500">Sem dados de SO.</div>
            ) : (
              osEntries.map(([name, cnt], idx) => {
                const pct = total ? Math.round((cnt / total) * 100) : 0;
                return (
                  <div key={name} className="grid grid-cols-[130px_1fr_64px] items-center gap-3 text-xs">
                    <span className="truncate text-slate-200" title={name}>
                      {name}
                    </span>
                    <div className="h-2.5 overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${pct}%`, backgroundColor: PALETTE[idx % PALETTE.length] }}
                      />
                    </div>
                    <span className="text-right font-mono text-slate-400">
                      {cnt} ({pct}%)
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="sg-panel">
          <div className="sg-panel-header">
            <h3 className="text-sm font-semibold text-white">Recursos por Host (CPU / RAM / Disco)</h3>
            <span className="sg-badge bg-slate-800 text-slate-400">Com agente</span>
          </div>
          <div className="p-4">
            {!resourceList.length ? (
              <div className="py-8 text-center text-sm text-slate-500">Nenhum host com agente neste filtro.</div>
            ) : (
              <>
                <div className="mb-2 flex gap-4 text-xs text-slate-400">
                  <span>
                    <span className="text-sky-400">■</span> CPU
                  </span>
                  <span>
                    <span className="text-emerald-400">■</span> RAM
                  </span>
                  <span>
                    <span className="text-amber-400">■</span> Disco
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <svg viewBox={`0 0 ${resWidth} ${resHeight}`} width="100%" height={resHeight}>
                    {[0, 25, 50, 75, 100].map((v) => {
                      const y = 12 + plotH - (v / 100) * plotH;
                      return (
                        <g key={v}>
                          <line x1={padL} y1={y} x2={resWidth - 8} y2={y} stroke="rgba(255,255,255,0.06)" />
                          <text x={padL - 5} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9">
                            {v}%
                          </text>
                        </g>
                      );
                    })}
                    {resourceList.map((host, i) => {
                      const xBase = padL + i * slotW + (slotW - (bw * 3 + 6)) / 2;
                      const cpu = Math.min(100, Number(host.last_cpu_pct) || 0);
                      const ram = Math.min(100, Number(host.last_ram_pct) || 0);
                      const dsk = Math.min(100, Number(host.last_disk_pct) || 0);
                      const hCpu = (cpu / 100) * plotH;
                      const hRam = (ram / 100) * plotH;
                      const hDsk = (dsk / 100) * plotH;
                      const nm = String(host.alias || host.hostname).slice(0, 11);
                      return (
                        <g key={host.id}>
                          <rect x={xBase} y={12 + plotH - hCpu} width={bw} height={hCpu} fill="#2997ff" rx="2">
                            <title>
                              {nm} CPU: {cpu}%
                            </title>
                          </rect>
                          <rect x={xBase + bw + 3} y={12 + plotH - hRam} width={bw} height={hRam} fill="#06d6c7" rx="2">
                            <title>
                              {nm} RAM: {ram}%
                            </title>
                          </rect>
                          <rect x={xBase + bw * 2 + 6} y={12 + plotH - hDsk} width={bw} height={hDsk} fill="#f59e0b" rx="2">
                            <title>
                              {nm} Disco: {dsk}%
                            </title>
                          </rect>
                          <text x={xBase + bw * 1.5 + 3} y={resHeight - 12} textAnchor="middle" fill="#94a3b8" fontSize="9.5">
                            {nm}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="sg-panel">
          <div className="sg-panel-header">
            <h3 className="text-sm font-semibold text-white">Top 5 Hosts por Uso de Recursos</h3>
            <span className="sg-badge bg-amber-500/15 text-amber-400">Atenção</span>
          </div>
          <div className="divide-y divide-slate-800/80 px-4">
            {!topHosts.length ? (
              <div className="py-6 text-center text-sm text-slate-500">Aguardando hosts com agente.</div>
            ) : (
              topHosts.map((h) => (
                <div key={h.id} className="grid grid-cols-[1.2fr_1fr_1fr_1fr_auto] items-center gap-3 py-3 text-xs">
                  <div>
                    <div className="font-semibold text-slate-100">{h.alias || h.hostname}</div>
                    <div className="font-mono text-[11px] text-slate-500">{h.ip_address || "—"}</div>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500">CPU</span>
                    <MetricBar value={h.last_cpu_pct} />
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500">RAM</span>
                    <MetricBar value={h.last_ram_pct} />
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500">Disco</span>
                    <MetricBar value={h.last_disk_pct} />
                  </div>
                  <button type="button" className="sg-btn sg-btn-sm" onClick={() => onOpenHost(h.id)}>
                    Abrir
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="sg-panel">
          <div className="sg-panel-header">
            <h3 className="text-sm font-semibold text-white">Resumo de Inventário &amp; Fabricantes</h3>
            <span className="sg-badge bg-sky-500/15 text-sky-400">{covPct}% com agente</span>
          </div>
          <div className="space-y-3 p-5">
            {vendorEntries.map(([name, cnt], idx) => {
              const pct = total ? Math.round((cnt / total) * 100) : 0;
              return (
                <div key={name} className="grid grid-cols-[130px_1fr_64px] items-center gap-3 text-xs">
                  <span className="truncate text-slate-200" title={name}>
                    {name}
                  </span>
                  <div className="h-2.5 overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${pct}%`, backgroundColor: PALETTE[idx % PALETTE.length] }}
                    />
                  </div>
                  <span className="text-right font-mono text-slate-400">
                    {cnt} ({pct}%)
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
