import { colorForPct } from "../utils";

export function StatusBadge({ status }: { status?: string | null }) {
  const s = (status || "").toLowerCase();
  if (s === "online" || s === "success" || s === "completed") {
    return (
      <span className="sg-badge bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
        {status === "online" ? "Online" : status}
      </span>
    );
  }
  if (s === "running" || s === "pending") {
    return <span className="sg-badge bg-sky-500/15 text-sky-400 border border-sky-500/30">{status}</span>;
  }
  if (s === "offline" || s === "failed" || s === "timeout") {
    return (
      <span className="sg-badge bg-rose-500/15 text-rose-400 border border-rose-500/30">
        <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
        {status === "offline" ? "Offline" : status}
      </span>
    );
  }
  return <span className="sg-badge bg-slate-700/60 text-slate-300">{status || "—"}</span>;
}

export function PerfBadge({ label }: { label?: string }) {
  const lbl = label || "1-Adequado";
  if (lbl.startsWith("3")) {
    return <span className="sg-badge bg-rose-500/15 text-rose-400">● {lbl}</span>;
  }
  if (lbl.startsWith("2")) {
    return <span className="sg-badge bg-amber-500/15 text-amber-400">▲ {lbl}</span>;
  }
  return <span className="sg-badge bg-emerald-500/15 text-emerald-400">✓ {lbl}</span>;
}

export function MetricBar({ value }: { value?: number }) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  const color = colorForPct(v);
  return (
    <div className="flex min-w-[76px] items-center gap-2">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
        <div className="h-full rounded-full transition-all" style={{ width: `${v}%`, backgroundColor: color }} />
      </div>
      <span className="w-9 text-right font-mono text-[11px] text-slate-300">{v.toFixed(0)}%</span>
    </div>
  );
}

export interface DonutSegment {
  label: string;
  value: number;
  color: string;
}

export function SvgDonut({
  segments,
  centerValue,
  centerLabel,
}: {
  segments: DonutSegment[];
  centerValue: string | number;
  centerLabel: string;
}) {
  const total = segments.reduce((acc, s) => acc + s.value, 0);
  if (!total) {
    return <div className="py-8 text-center text-sm text-slate-500">Sem dados para exibir.</div>;
  }
  const r = 46;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  return (
    <div className="flex flex-wrap items-center justify-center gap-6">
      <svg viewBox="0 0 124 124" width="144" height="144" aria-hidden="true">
        <circle cx="62" cy="62" r={r} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="18" />
        {segments
          .filter((s) => s.value > 0)
          .map((s) => {
            const len = (s.value / total) * circ;
            const curOffset = offset;
            offset += len;
            return (
              <circle
                key={s.label}
                cx="62"
                cy="62"
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth="18"
                strokeDasharray={`${len.toFixed(2)} ${circ.toFixed(2)}`}
                strokeDashoffset={(-curOffset).toFixed(2)}
                transform="rotate(-90 62 62)"
              >
                <title>
                  {s.label}: {s.value} ({Math.round((s.value / total) * 100)}%)
                </title>
              </circle>
            );
          })}
        <text x="62" y="60" textAnchor="middle" fill="#eef2f6" fontSize="22" fontWeight="700">
          {centerValue}
        </text>
        <text x="62" y="76" textAnchor="middle" fill="#94a3b8" fontSize="9.5">
          {centerLabel}
        </text>
      </svg>
      <div className="flex min-w-[165px] flex-col gap-2">
        {segments.map((s) => {
          const pct = Math.round((s.value / total) * 100);
          return (
            <div key={s.label} className="flex items-center justify-between gap-3 text-xs text-slate-300">
              <span className="flex items-center gap-2">
                <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: s.color }} />
                {s.label}
              </span>
              <strong className="font-mono">
                {s.value} <span className="font-normal text-slate-500">({pct}%)</span>
              </strong>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function SvgGauge({ pct, label, color }: { pct: number; label: string; color: string }) {
  const val = Math.max(0, Math.min(100, Number(pct) || 0));
  const angle = -135 + (val / 100) * 270;
  const strokeColor = val >= 85 ? "#f43f5e" : val >= 65 ? "#f59e0b" : color;
  return (
    <svg viewBox="0 0 140 110" width="140" height="110" aria-hidden="true">
      <circle
        cx="70"
        cy="68"
        r="46"
        fill="none"
        stroke="rgba(255,255,255,0.08)"
        strokeWidth="10"
        strokeDasharray="216 300"
        strokeLinecap="round"
        transform="rotate(135 70 68)"
      />
      <circle
        cx="70"
        cy="68"
        r="46"
        fill="none"
        stroke={strokeColor}
        strokeWidth="10"
        strokeDasharray={`${((216 * val) / 100).toFixed(1)} 300`}
        strokeLinecap="round"
        transform="rotate(135 70 68)"
      />
      <g transform={`rotate(${angle} 70 68)`}>
        <line x1="70" y1="68" x2="70" y2="30" stroke="#eef2f6" strokeWidth="2.5" strokeLinecap="round" />
      </g>
      <circle cx="70" cy="68" r="5" fill="#eef2f6" />
      <text x="70" y="96" textAnchor="middle" fill="#eef2f6" fontSize="16" fontWeight="700">
        {val.toFixed(0)}%
      </text>
      <text x="70" y="50" textAnchor="middle" fill="#94a3b8" fontSize="11">
        {label}
      </text>
    </svg>
  );
}

export function SvgDonutFree({ freePct }: { freePct: number }) {
  const val = Math.max(0, Math.min(100, Number(freePct) || 0));
  const circ = 2 * Math.PI * 38;
  const dash = (val / 100) * circ;
  return (
    <svg viewBox="0 0 120 110" width="120" height="110" aria-hidden="true">
      <circle cx="60" cy="55" r="38" fill="none" stroke="rgba(255,255,255,0.09)" strokeWidth="14" />
      <circle
        cx="60"
        cy="55"
        r="38"
        fill="none"
        stroke="#06d6c7"
        strokeWidth="14"
        strokeDasharray={`${dash.toFixed(1)} ${circ.toFixed(1)}`}
        transform="rotate(-90 60 55)"
      />
      <text x="60" y="60" textAnchor="middle" fill="#eef2f6" fontSize="15" fontWeight="700">
        {val.toFixed(0)}%
      </text>
    </svg>
  );
}

export function SvgGroupedBarChart({
  items,
  height = 170,
}: {
  items: { label: string; cpu: number; ram: number }[];
  height?: number;
}) {
  if (!items.length) return <div className="py-6 text-center text-sm text-slate-500">Sem amostras.</div>;
  const w = Math.max(360, items.length * 26);
  const padL = 28;
  const padB = 26;
  const plotH = height - padB - 10;
  const slotW = (w - padL - 10) / items.length;
  const barW = Math.max(4, Math.min(11, slotW * 0.36));

  return (
    <div className="overflow-x-auto">
      <svg viewBox={`0 0 ${w} ${height}`} width="100%" height={height}>
        {[0, 25, 50, 75, 100].map((v) => {
          const y = 10 + plotH - (v / 100) * plotH;
          return (
            <g key={v}>
              <line x1={padL} y1={y} x2={w - 8} y2={y} stroke="rgba(148,184,224,0.08)" />
              <text x={padL - 4} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9">
                {v}
              </text>
            </g>
          );
        })}
        {items.map((it, idx) => {
          const x0 = padL + idx * slotW + 2;
          const hCpu = (Math.min(100, it.cpu) / 100) * plotH;
          const hRam = (Math.min(100, it.ram) / 100) * plotH;
          return (
            <g key={`${it.label}-${idx}`}>
              <rect x={x0} y={10 + plotH - hCpu} width={barW} height={hCpu} fill="#2997ff" rx="1.5">
                <title>
                  {it.label} CPU: {it.cpu}%
                </title>
              </rect>
              <rect x={x0 + barW + 2} y={10 + plotH - hRam} width={barW} height={hRam} fill="#06d6c7" rx="1.5">
                <title>
                  {it.label} RAM: {it.ram}%
                </title>
              </rect>
              {(items.length <= 12 || idx % 3 === 0) && (
                <text x={x0 + barW} y={height - 8} textAnchor="middle" fill="#64748b" fontSize="9.5">
                  {it.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
