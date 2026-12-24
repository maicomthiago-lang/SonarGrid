const SITUACOES = ["Novo", "Ativo", "Em estoque", "Em manutenção", "Inativo", "Desativado"];
const SITUACAO_PLURAL = {
  "Novo": "Novos",
  "Ativo": "Ativos",
  "Em estoque": "Em estoque",
  "Em manutenção": "Em manutenção",
  "Inativo": "Inativos",
  "Desativado": "Desativados",
};

const state = {
  currentView: "overview",
  config: { mode: "inventory", enable_remote_tasks: false },
  hosts: [],
  overview: null,
  tasks: [],
  templates: [],
  discovery: null,
  settings: null,
  selectedHostIds: new Set(),
  selectedDiscoveryIps: new Set(),
  // Filtros de Computadores (Print 1)
  filterLocal: "all",
  selectedSituacoes: new Set(),
  colFilters: {},
  pageSize: 25,
  currentPage: 1,
  // Estado da tela de Edição do Ativo (Prints 2-5)
  activeHostId: null,
  activeHost: null,
  activeAssetTab: "principal",
  activeSoftwares: [],
  activeOccurrences: [],
  activePerf: null,
  perfLast15Days: false,
  swColFilters: {},
  dossierOpts: { softwares: false, ocorrencias: false, processos: false },
  billing: null,
  billingPlans: [],
  billingEvents: [],
  refreshTimer: null,
};

const VIEW_META = {
  overview: ["Visão Geral", "Inventário consolidado dos ativos monitorados e descoberta de rede."],
  dashboard: ["Dashboard Executivo", "Indicadores, gráficos de saúde, distribuição de ativos e conformidade da rede em tempo real."],
  hosts: ["Computadores", "Gerencie todos os ativos inventariados, filtros por situação, colunas e exportação."],
  asset: ["Computadores - Edição", "Ficha completa do ativo: dados cadastrais, ocorrências, softwares, processos, performance e dossiê."],
  discovery: ["Descoberta de Rede", "Localize dispositivos ativos na rede local (servidor ou enviado pelos agentes LAN)."],
  tasks: ["Tarefas & Deploy", "Execute scripts, atualizações e instalações de subsistemas remotamente nos hosts."],
  agent: ["Agente (MSI / Instalação)", "Baixe o instalador Windows .msi ou instale o agente nas máquinas da rede."],
  billing: ["Assinatura & Faturamento", "Controle de planos, limites do SaaS, período de carência e webhooks de pagamento (Asaas/Stripe)."],
};

// -------------------------
// Utilitários
// -------------------------

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove("show"), 2800);
}

async function api(path, options = {}) {
  const opts = {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  };
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `Erro HTTP ${res.status}`);
  return data;
}

function formatAge(sec) {
  if (sec < 5) return "agora";
  if (sec < 60) return `${Math.round(sec)}s atrás`;
  if (sec < 3600) return `${Math.round(sec / 60)}m atrás`;
  if (sec < 86400) return `${Math.round(sec / 3600)}h atrás`;
  return `${Math.round(sec / 86400)}d atrás`;
}

function formatTime(ts) {
  if (!ts) return "-";
  return new Date(ts * 1000).toLocaleString("pt-BR");
}

function formatUptime(sec) {
  if (!sec || sec <= 0) return "-";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function barClass(pct) {
  if (pct >= 90) return "crit";
  if (pct >= 75) return "warn";
  return "";
}

function metricBarHtml(pct, extra = "") {
  const val = Math.max(0, Math.min(100, Number(pct) || 0));
  return `
    <div class="metric-cell">
      <div class="metric-top">
        <span>${val.toFixed(1)}%</span>
        ${extra ? `<span style="color:var(--text-muted)">${esc(extra)}</span>` : ""}
      </div>
      <div class="bar-track">
        <div class="bar-fill ${barClass(val)}" style="width:${val}%"></div>
      </div>
    </div>
  `;
}

function statusBadgeHtml(status) {
  const map = {
    online: ["badge-online", "Online"],
    offline: ["badge-offline", "Offline"],
    pending: ["badge-pending", "Pendente"],
    running: ["badge-running", "Executando"],
    success: ["badge-success", "Concluída"],
    failed: ["badge-failed", "Falhou"],
    timeout: ["badge-timeout", "Timeout"],
  };
  const [cls, label] = map[status] || ["badge-muted", status];
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

function perfBadgeHtml(label) {
  const lbl = label || "1-Adequado";
  if (lbl.startsWith("3")) return `<span class="perf-pill-crit">● ${esc(lbl)}</span>`;
  if (lbl.startsWith("2")) return `<span class="perf-pill-warn">▲ ${esc(lbl)}</span>`;
  return `<span class="perf-pill-ok">✓ ${esc(lbl)}</span>`;
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob(["\uFEFF" + content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// -------------------------
// Navegação
// -------------------------

function switchView(view) {
  if (state.billing && state.billing.allowed === false && view !== "billing") {
    showToast("Assinatura pendente/cancelada. Renove seu plano para acessar esta área.");
    view = "billing";
  }
  state.currentView = view;
  document.querySelectorAll(".nav-btn").forEach((b) => {
    const active = b.dataset.view === view || (view === "asset" && b.dataset.view === "hosts");
    b.classList.toggle("active", active);
  });
  document.querySelectorAll(".view").forEach((v) => {
    v.classList.toggle("active", v.id === `view-${view}`);
  });
  const [title, sub] = VIEW_META[view] || VIEW_META.overview;
  document.getElementById("page-heading").textContent =
    view === "asset" && state.activeHost
      ? `Computadores - ${state.activeHost.alias || state.activeHost.hostname}`
      : title;
  document.getElementById("page-subtitle").textContent = sub;

  if (view === "dashboard") renderDashboard();
  if (view === "agent") renderAgentCommands();
  if (view === "tasks") renderTaskChecklist();
  if (view === "discovery") refreshDiscovery();
  if (view === "billing") refreshBilling();
}

// -------------------------
// Dashboard Executivo Profissional (SVG puro)
// -------------------------

function _dashColorForPct(pct) {
  const v = Number(pct) || 0;
  if (v >= 85) return "#f43f5e";
  if (v >= 65) return "#f59e0b";
  return "#10b981";
}

function _dashSvgDonut(segments, centerValue, centerLabel) {
  const total = segments.reduce((acc, s) => acc + s.value, 0);
  if (!total) return `<div class="empty-state">Sem dados para exibir.</div>`;
  const r = 46;
  const circ = 2 * Math.PI * r;
  let offset = 0;
  const circles = segments
    .filter((s) => s.value > 0)
    .map((s) => {
      const len = (s.value / total) * circ;
      const el = `<circle cx="62" cy="62" r="${r}" fill="none" stroke="${s.color}" stroke-width="18"
        stroke-dasharray="${len.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}"
        transform="rotate(-90 62 62)"><title>${esc(s.label)}: ${s.value} (${Math.round((s.value / total) * 100)}%)</title></circle>`;
      offset += len;
      return el;
    })
    .join("");

  const legend = segments
    .map((s) => {
      const pct = total ? Math.round((s.value / total) * 100) : 0;
      return `<div class="dash-legend-item">
        <span><span class="dash-legend-dot" style="background:${s.color};"></span>${esc(s.label)}</span>
        <strong class="mono">${s.value} <span style="color:var(--text-muted);font-weight:400;">(${pct}%)</span></strong>
      </div>`;
    })
    .join("");

  return `<div class="dash-donut-wrap">
    <svg viewBox="0 0 124 124" width="142" height="142" aria-hidden="true">
      <circle cx="62" cy="62" r="${r}" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="18" />
      ${circles}
      <text x="62" y="60" text-anchor="middle" fill="#eef2f6" font-size="22" font-weight="700">${esc(centerValue)}</text>
      <text x="62" y="76" text-anchor="middle" fill="#94a3b8" font-size="9.5">${esc(centerLabel)}</text>
    </svg>
    <div class="dash-legend">${legend}</div>
  </div>`;
}

function renderDashboard() {
  const kpisEl = document.getElementById("dash-kpis");
  if (!kpisEl) return;

  const groupSel = document.getElementById("dash-filter-group");
  const allHosts = state.hosts || [];
  const groups = [...new Set(allHosts.map((h) => h.local_nome || h.group_name || "Geral"))].sort();
  if (groupSel) {
    const cur = groupSel.value || "all";
    groupSel.innerHTML = `<option value="all">&lt;Todos&gt;</option>` + groups.map((g) => `<option value="${esc(g)}" ${cur === g ? "selected" : ""}>${esc(g)}</option>`).join("");
  }
  const activeGroup = groupSel ? groupSel.value : "all";
  const hosts = activeGroup === "all" ? allHosts : allHosts.filter((h) => (h.local_nome || h.group_name || "Geral") === activeGroup);

  const total = hosts.length;
  const withAgent = hosts.filter((h) => h.has_agent);
  const onlineAgent = withAgent.filter((h) => h.status === "online");
  const offlineAgent = withAgent.filter((h) => h.status !== "online");
  const discOnly = hosts.filter((h) => !h.has_agent);
  const availPct = withAgent.length ? Math.round((onlineAgent.length / withAgent.length) * 100) : 0;
  const covPct = total ? Math.round((withAgent.length / total) * 100) : 0;

  const avgOf = (arr, key) => (arr.length ? Math.round((arr.reduce((s, h) => s + (Number(h[key]) || 0), 0) / arr.length) * 10) / 10 : 0);
  const avgCpu = avgOf(withAgent, "last_cpu_pct");
  const avgRam = avgOf(withAgent, "last_ram_pct");
  const avgDisk = avgOf(withAgent, "last_disk_pct");
  const alertsCount = (state.overview && state.overview.alerts ? state.overview.alerts.length : 0);

  const upd = document.getElementById("dash-updated-badge");
  if (upd) upd.textContent = `Atualizado às ${new Date().toLocaleTimeString("pt-BR")}`;
  const ftb = document.getElementById("dash-fleet-total-badge");
  if (ftb) ftb.textContent = `${total} ativo${total === 1 ? "" : "s"}`;
  const covb = document.getElementById("dash-agent-cov-badge");
  if (covb) covb.textContent = `${covPct}% com agente`;

  kpisEl.innerHTML = `
    <div class="dash-kpi-card">
      <div class="dash-kpi-title">Total de Ativos</div>
      <div class="dash-kpi-num">${total}</div>
      <div class="dash-kpi-sub">${withAgent.length} com agente · ${discOnly.length} descobertos</div>
      <div class="dash-kpi-bar"><span style="width:${covPct}%;background:#38bdf8;"></span></div>
    </div>
    <div class="dash-kpi-card">
      <div class="dash-kpi-title">Disponibilidade</div>
      <div class="dash-kpi-num" style="color:${availPct >= 80 ? "#10b981" : availPct >= 50 ? "#f59e0b" : "#f43f5e"};">${availPct}%</div>
      <div class="dash-kpi-sub">${onlineAgent.length} online de ${withAgent.length} monitorados</div>
      <div class="dash-kpi-bar"><span style="width:${availPct}%;background:${availPct >= 80 ? "#10b981" : availPct >= 50 ? "#f59e0b" : "#f43f5e"};"></span></div>
    </div>
    <div class="dash-kpi-card">
      <div class="dash-kpi-title">CPU Média</div>
      <div class="dash-kpi-num">${avgCpu}%</div>
      <div class="dash-kpi-sub">Hosts com agente</div>
      <div class="dash-kpi-bar"><span style="width:${Math.min(100, avgCpu)}%;background:${_dashColorForPct(avgCpu)};"></span></div>
    </div>
    <div class="dash-kpi-card">
      <div class="dash-kpi-title">RAM Média</div>
      <div class="dash-kpi-num">${avgRam}%</div>
      <div class="dash-kpi-sub">Hosts com agente</div>
      <div class="dash-kpi-bar"><span style="width:${Math.min(100, avgRam)}%;background:${_dashColorForPct(avgRam)};"></span></div>
    </div>
    <div class="dash-kpi-card">
      <div class="dash-kpi-title">Disco Médio</div>
      <div class="dash-kpi-num">${avgDisk}%</div>
      <div class="dash-kpi-sub">Capacidade utilizada</div>
      <div class="dash-kpi-bar"><span style="width:${Math.min(100, avgDisk)}%;background:${_dashColorForPct(avgDisk)};"></span></div>
    </div>
    <div class="dash-kpi-card">
      <div class="dash-kpi-title">Alertas Ativos</div>
      <div class="dash-kpi-num" style="color:${alertsCount > 0 ? "#f59e0b" : "#10b981"};">${alertsCount}</div>
      <div class="dash-kpi-sub">${alertsCount > 0 ? "Requerem verificação" : "Tudo operacional"}</div>
      <div class="dash-kpi-bar"><span style="width:${alertsCount > 0 ? 100 : 10}%;background:${alertsCount > 0 ? "#f59e0b" : "#10b981"};"></span></div>
    </div>
  `;

  // Donut 1: Status da frota
  document.getElementById("dash-chart-status").innerHTML = _dashSvgDonut(
    [
      { label: "Online (agente)", value: onlineAgent.length, color: "#10b981" },
      { label: "Offline (agente)", value: offlineAgent.length, color: "#f43f5e" },
      { label: "Descobertos (sem agente)", value: discOnly.length, color: "#38bdf8" },
    ],
    total,
    "ativos"
  );

  // Donut 2: Classes
  const classPalette = ["#38bdf8", "#10b981", "#a78bfa", "#f59e0b", "#f43f5e", "#22d3ee", "#94a3b8"];
  const classMap = {};
  hosts.forEach((h) => {
    const c = (h.classe || "DESKTOP").toUpperCase();
    classMap[c] = (classMap[c] || 0) + 1;
  });
  const classEntries = Object.entries(classMap).sort((a, b) => b[1] - a[1]);
  const ccb = document.getElementById("dash-class-count-badge");
  if (ccb) ccb.textContent = `${classEntries.length} classe${classEntries.length === 1 ? "" : "s"}`;
  document.getElementById("dash-chart-classes").innerHTML = _dashSvgDonut(
    classEntries.slice(0, 7).map(([label, value], i) => ({ label, value, color: classPalette[i % classPalette.length] })),
    classEntries.length,
    "classes"
  );

  // Barras horizontais: SO
  const osMap = {};
  hosts.forEach((h) => {
    const o = h.os_name || "Desconhecido";
    osMap[o] = (osMap[o] || 0) + 1;
  });
  const osEntries = Object.entries(osMap).sort((a, b) => b[1] - a[1]).slice(0, 6);
  document.getElementById("dash-chart-os").innerHTML = osEntries.length
    ? osEntries.map(([name, cnt], idx) => {
        const pct = total ? Math.round((cnt / total) * 100) : 0;
        const col = classPalette[idx % classPalette.length];
        return `<div class="dash-hbar-row">
          <span title="${esc(name)}" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(name)}</span>
          <div class="dash-hbar-track"><div class="dash-hbar-fill" style="width:${pct}%;background:${col};"></div></div>
          <span class="mono" style="text-align:right;color:var(--text-secondary);">${cnt} (${pct}%)</span>
        </div>`;
      }).join("")
    : `<div class="empty-state">Sem dados de sistema operacional.</div>`;

  // Barras agrupadas: Recursos por Host (CPU / RAM / Disco)
  const resEl = document.getElementById("dash-chart-resources");
  if (!withAgent.length) {
    resEl.innerHTML = `<div class="empty-state">Nenhum host com agente instalado neste filtro.</div>`;
  } else {
    const list = withAgent.slice(0, 8);
    const w = Math.max(360, list.length * 76);
    const hSvg = 185;
    const padL = 30;
    const padB = 34;
    const plotH = hSvg - padB - 14;
    const slotW = (w - padL - 10) / list.length;
    const bw = Math.max(8, Math.min(18, slotW * 0.24));
    const grid = [0, 25, 50, 75, 100].map((v) => {
      const y = 12 + plotH - (v / 100) * plotH;
      return `<line x1="${padL}" y1="${y}" x2="${w - 8}" y2="${y}" stroke="rgba(255,255,255,0.06)" /><text x="${padL - 5}" y="${y + 3}" text-anchor="end" fill="#6c7a8d" font-size="9">${v}%</text>`;
    }).join("");
    const bars = list.map((host, i) => {
      const xBase = padL + i * slotW + (slotW - (bw * 3 + 6)) / 2;
      const cpu = Math.min(100, Number(host.last_cpu_pct) || 0);
      const ram = Math.min(100, Number(host.last_ram_pct) || 0);
      const dsk = Math.min(100, Number(host.last_disk_pct) || 0);
      const hCpu = (cpu / 100) * plotH;
      const hRam = (ram / 100) * plotH;
      const hDsk = (dsk / 100) * plotH;
      const nm = String(host.alias || host.hostname).slice(0, 11);
      return `
        <rect x="${xBase.toFixed(1)}" y="${(12 + plotH - hCpu).toFixed(1)}" width="${bw}" height="${hCpu.toFixed(1)}" fill="#38bdf8" rx="2"><title>${esc(nm)} CPU: ${cpu}%</title></rect>
        <rect x="${(xBase + bw + 3).toFixed(1)}" y="${(12 + plotH - hRam).toFixed(1)}" width="${bw}" height="${hRam.toFixed(1)}" fill="#10b981" rx="2"><title>${esc(nm)} RAM: ${ram}%</title></rect>
        <rect x="${(xBase + bw * 2 + 6).toFixed(1)}" y="${(12 + plotH - hDsk).toFixed(1)}" width="${bw}" height="${hDsk.toFixed(1)}" fill="#f59e0b" rx="2"><title>${esc(nm)} Disco: ${dsk}%</title></rect>
        <text x="${(xBase + bw * 1.5 + 3).toFixed(1)}" y="${hSvg - 12}" text-anchor="middle" fill="#9aa7b8" font-size="9.5">${esc(nm)}</text>
      `;
    }).join("");
    resEl.innerHTML = `
      <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:6px;">
        <span style="color:#38bdf8;">■</span> CPU &nbsp; <span style="color:#10b981;">■</span> RAM &nbsp; <span style="color:#f59e0b;">■</span> Disco
      </div>
      <div style="overflow-x:auto;"><svg viewBox="0 0 ${w} ${hSvg}" width="100%" height="${hSvg}">${grid}${bars}</svg></div>
    `;
  }

  // Top 5 hosts por pressão de recursos
  const topEl = document.getElementById("dash-top-hosts");
  const ranked = [...withAgent].sort((a, b) => {
    const scoreA = (a.last_cpu_pct || 0) + (a.last_ram_pct || 0) + (a.last_disk_pct || 0);
    const scoreB = (b.last_cpu_pct || 0) + (b.last_ram_pct || 0) + (b.last_disk_pct || 0);
    return scoreB - scoreA;
  }).slice(0, 5);
  topEl.innerHTML = ranked.length
    ? ranked.map((h) => `
      <div class="dash-top-row">
        <div>
          <strong>${esc(h.alias || h.hostname)}</strong>
          <div style="font-size:11px;color:var(--text-muted);" class="mono">${esc(h.ip_address || "-")}</div>
        </div>
        <div><span style="font-size:10.5px;color:var(--text-muted);display:block;">CPU</span>${metricBarHtml(h.last_cpu_pct)}</div>
        <div><span style="font-size:10.5px;color:var(--text-muted);display:block;">RAM</span>${metricBarHtml(h.last_ram_pct)}</div>
        <div><span style="font-size:10.5px;color:var(--text-muted);display:block;">Disco</span>${metricBarHtml(h.last_disk_pct)}</div>
        <button class="btn btn-sm" onclick="openAssetView('${esc(h.id)}')">Abrir</button>
      </div>
    `).join("")
    : `<div class="empty-state">Aguardando hosts com agente para ranquear.</div>`;

  // Fabricantes / Inventário
  const vMap = {};
  hosts.forEach((h) => {
    const v = (h.manufacturer || "Não identificado").trim() || "Não identificado";
    vMap[v] = (vMap[v] || 0) + 1;
  });
  const vEntries = Object.entries(vMap).sort((a, b) => b[1] - a[1]).slice(0, 5);
  document.getElementById("dash-vendors").innerHTML = vEntries.length
    ? vEntries.map(([name, cnt], idx) => {
        const pct = total ? Math.round((cnt / total) * 100) : 0;
        return `<div class="dash-hbar-row">
          <span title="${esc(name)}" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(name)}</span>
          <div class="dash-hbar-track"><div class="dash-hbar-fill" style="width:${pct}%;background:${classPalette[idx % classPalette.length]};"></div></div>
          <span class="mono" style="text-align:right;color:var(--text-secondary);">${cnt} (${pct}%)</span>
        </div>`;
      }).join("")
    : `<div class="empty-state">Sem fabricantes identificados ainda.</div>`;
}

// -------------------------
// Visão Geral
// -------------------------

function renderOverview() {
  const ov = state.overview;
  if (!ov) return;

  document.getElementById("kpi-online").textContent = ov.hosts_online;
  document.getElementById("kpi-offline").textContent = ov.hosts_offline;
  document.getElementById("kpi-total-meta").textContent = `de ${ov.hosts_total} cadastrados`;
  document.getElementById("kpi-discovered-meta").textContent = `${ov.discovered_count} encontrados na rede`;
  document.getElementById("kpi-cpu").textContent = `${ov.avg_cpu_pct}%`;
  document.getElementById("kpi-ram").textContent = `${ov.avg_ram_pct}%`;
  document.getElementById("kpi-pending-tasks").textContent = ov.pending_tasks;
  document.getElementById("kpi-total-tasks-meta").textContent = `${ov.total_tasks} enviadas no total`;

  const alertsEl = document.getElementById("overview-alerts");
  const alertsBadge = document.getElementById("alerts-count-badge");
  alertsBadge.textContent = `${ov.alerts.length} alerta${ov.alerts.length === 1 ? "" : "s"}`;
  alertsBadge.className = `badge ${ov.alerts.length ? "badge-warn" : "badge-muted"}`;

  if (!ov.alerts.length) {
    alertsEl.innerHTML = `<div class="empty-state">Nenhum alerta ativo no momento. Tudo operando normalmente.</div>`;
  } else {
    const showAllAlerts = Boolean(state.overviewShowAllAlerts);
    const visibleAlerts = showAllAlerts ? ov.alerts : ov.alerts.slice(0, 5);
    alertsEl.innerHTML = visibleAlerts
      .map(
        (a) => `
      <div class="alert-item">
        <div>
          <span class="dot ${a.severity === "critical" ? "dot-offline" : "dot-warn"}" style="margin-right:6px;"></span>
          <strong>${esc(a.host_name)}</strong>
          <span style="color:var(--text-secondary);margin-left:6px;">${esc(a.message)}</span>
        </div>
        <button class="btn btn-sm" onclick="openAssetView('${esc(a.host_id)}')">Abrir</button>
      </div>`
      )
      .join("") + (ov.alerts.length > 5
        ? `<div style="margin-top:8px;text-align:center;"><button class="btn btn-sm" onclick="state.overviewShowAllAlerts=!state.overviewShowAllAlerts; renderOverview();">${showAllAlerts ? "Mostrar menos" : `Ver todos (${ov.alerts.length})`}</button></div>`
        : "");
  }

  const osEl = document.getElementById("overview-os");
  const osEntries = Object.entries(ov.os_breakdown || {});
  if (!osEntries.length) {
    osEl.innerHTML = `<div class="empty-state">Aguardando primeiro agente conectado.</div>`;
  } else {
    const showAllOs = Boolean(state.overviewShowAllOs);
    const visibleOs = showAllOs ? osEntries : osEntries.slice(0, 5);
    osEl.innerHTML = visibleOs
      .map(
        ([name, count]) => `
      <div class="os-row">
        <span>${esc(name)}</span>
        <span class="badge badge-info">${count} host${count === 1 ? "" : "s"}</span>
      </div>`
      )
      .join("") + (osEntries.length > 5
        ? `<div style="margin-top:8px;text-align:center;"><button class="btn btn-sm" onclick="state.overviewShowAllOs=!state.overviewShowAllOs; renderOverview();">${showAllOs ? "Mostrar menos" : `Ver todos (${osEntries.length})`}</button></div>`
        : "");
  }

  const tbody = document.getElementById("overview-hosts-tbody");
  if (!state.hosts.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-state">Nenhum computador registrado ainda. Vá em "Agente (MSI)" para instalar nas máquinas.</td></tr>`;
    return;
  }

  tbody.innerHTML = state.hosts
    .slice(0, 5)
    .map(
      (h) => `
    <tr>
      <td><a href="#" class="clickable-host" onclick="openAssetView('${esc(h.id)}'); return false;">${esc(h.alias || h.hostname)}</a><div style="font-size:11.5px;color:var(--text-muted)">${esc(h.local_nome || h.group_name || "")}</div></td>
      <td><div class="mono">${esc(h.ip_address || "-")}</div><div style="font-size:11.5px;color:var(--text-muted)">${esc(h.os_name)} ${esc(h.os_version)}</div></td>
      <td><span class="badge badge-muted">${esc(h.situacao || "Novo")}</span></td>
      <td>${perfBadgeHtml(h.performance_label)}</td>
      <td>${metricBarHtml(h.last_cpu_pct)}</td>
      <td>${metricBarHtml(h.last_ram_pct)}</td>
      <td>${metricBarHtml(h.last_disk_pct)}</td>
      <td><button class="btn btn-sm" onclick="openAssetView('${esc(h.id)}')">Detalhes</button></td>
    </tr>`
    )
    .join("");
}

// -------------------------
// Computadores (Print 1)
// -------------------------

function getHostDisplayField(h, col) {
  if (col === "nome") return h.alias || h.hostname || "";
  if (col === "ultimo_inventario") return formatTime(h.last_seen);
  if (col === "local_nome") return h.local_nome || h.group_name || "";
  if (col === "situacao") return h.situacao || "Novo";
  if (col === "classe") return h.classe || "DESKTOP";
  if (col === "performance_label") return h.performance_label || "1-Adequado";
  return String(h[col] ?? "");
}

function getFilteredComputers() {
  return state.hosts.filter((h) => {
    const localVal = h.local_nome || h.group_name || "";
    if (state.filterLocal !== "all" && localVal !== state.filterLocal) return false;
    const sit = h.situacao || "Novo";
    if (state.selectedSituacoes.size > 0 && !state.selectedSituacoes.has(sit)) return false;

    for (const [col, q] of Object.entries(state.colFilters)) {
      const needle = (q || "").trim().toLowerCase();
      if (!needle) continue;
      const hay = getHostDisplayField(h, col).toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

function renderLocalAndSituacaoBar() {
  const localSel = document.getElementById("filter-local");
  const locals = [...new Set(state.hosts.map((h) => h.local_nome || h.group_name).filter(Boolean))].sort();
  const prev = state.filterLocal;
  localSel.innerHTML = `<option value="all">&lt;Todos&gt;</option>` + locals.map((l) => `<option value="${esc(l)}">${esc(l)}</option>`).join("");
  localSel.value = locals.includes(prev) ? prev : "all";
  state.filterLocal = localSel.value;

  const counts = {};
  SITUACOES.forEach((s) => (counts[s] = 0));
  state.hosts.forEach((h) => {
    const s = h.situacao || "Novo";
    counts[s] = (counts[s] || 0) + 1;
  });

  const bar = document.getElementById("situacao-filters");
  bar.innerHTML = SITUACOES.map((s) => {
    const checked = state.selectedSituacoes.has(s) ? "checked" : "";
    return `
      <label class="situacao-check">
        <input type="checkbox" data-sit="${esc(s)}" ${checked}>
        <span>${esc(SITUACAO_PLURAL[s])} (<strong>${counts[s] || 0}</strong>)</span>
      </label>`;
  }).join("");

  bar.querySelectorAll("input[data-sit]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const sit = e.target.dataset.sit;
      if (e.target.checked) state.selectedSituacoes.add(sit);
      else state.selectedSituacoes.delete(sit);
      state.currentPage = 1;
      renderHosts();
    });
  });
}

function renderHosts() {
  renderLocalAndSituacaoBar();
  const filtered = getFilteredComputers();
  const totalPages = Math.max(1, Math.ceil(filtered.length / state.pageSize));
  if (state.currentPage > totalPages) state.currentPage = totalPages;
  const start = (state.currentPage - 1) * state.pageSize;
  const pageItems = filtered.slice(start, start + state.pageSize);

  const tbody = document.getElementById("hosts-tbody");
  if (!pageItems.length) {
    tbody.innerHTML = `<tr><td colspan="18" class="empty-state">Nenhum computador corresponde aos filtros.</td></tr>`;
  } else {
    tbody.innerHTML = pageItems
      .map(
        (h) => `
      <tr>
        <td><input type="checkbox" class="host-row-check" data-id="${esc(h.id)}" ${state.selectedHostIds.has(h.id) ? "checked" : ""}></td>
        <td><span class="badge badge-muted">${esc(h.situacao || "Novo")}</span></td>
        <td><a href="#" class="clickable-host" onclick="openAssetView('${esc(h.id)}'); return false;">${esc(h.alias || h.hostname)}</a></td>
        <td>${esc(h.classe || "DESKTOP")}</td>
        <td>${perfBadgeHtml(h.performance_label)}</td>
        <td style="font-size:12px;white-space:nowrap;">${formatTime(h.last_seen)}</td>
        <td>${esc(h.local_nome || h.group_name || "-")}</td>
        <td>${esc(h.departamento || "-")}</td>
        <td>${esc(h.pessoa || "-")}</td>
        <td class="mono">${esc(h.logged_user || "-")}</td>
        <td>${esc(h.responsavel || "-")}</td>
        <td>${esc(h.local_fisico || "-")}</td>
        <td>${statusBadgeHtml(h.status)}</td>
        <td>${esc(h.manufacturer || "-")}</td>
        <td>${esc(h.model || "-")}</td>
        <td class="mono">${esc(h.serial_number || "-")}</td>
        <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(h.cpu_model || "")}">${esc(h.cpu_model || "-")}</td>
        <td>
          <div style="display:flex;gap:5px;">
            <button class="btn btn-sm" onclick="openAssetView('${esc(h.id)}')">Editar</button>
            <button class="btn btn-sm btn-danger" onclick="removeHost('${esc(h.id)}')">Excluir</button>
          </div>
        </td>
      </tr>`
      )
      .join("");

    tbody.querySelectorAll(".host-row-check").forEach((chk) => {
      chk.addEventListener("change", (e) => {
        const id = e.target.dataset.id;
        if (e.target.checked) state.selectedHostIds.add(id);
        else state.selectedHostIds.delete(id);
        updateSelectionUi();
      });
    });
  }

  document.getElementById("comp-total-label").textContent = `· ${filtered.length} registro(s)`;
  const pag = document.getElementById("comp-pagination");
  let btns = `<button class="page-btn" ${state.currentPage <= 1 ? "disabled" : ""} data-pg="${state.currentPage - 1}">Anterior</button>`;
  for (let p = 1; p <= totalPages; p++) {
    if (totalPages > 8 && p > 3 && p < totalPages - 1 && Math.abs(p - state.currentPage) > 1) continue;
    btns += `<button class="page-btn ${p === state.currentPage ? "active" : ""}" data-pg="${p}">${p}</button>`;
  }
  btns += `<button class="page-btn" ${state.currentPage >= totalPages ? "disabled" : ""} data-pg="${state.currentPage + 1}">Próxima</button>`;
  pag.innerHTML = btns;
  pag.querySelectorAll("[data-pg]").forEach((b) => {
    b.addEventListener("click", () => {
      const target = Number(b.dataset.pg);
      if (target >= 1 && target <= totalPages) {
        state.currentPage = target;
        renderHosts();
      }
    });
  });

  updateSelectionUi();
}

function updateSelectionUi() {
  const count = state.selectedHostIds.size;
  const lbl = document.getElementById("selected-count-label");
  if (lbl) lbl.textContent = `${count} selecionado${count === 1 ? "" : "s"}`;
  const dep = document.getElementById("btn-deploy-selected");
  if (dep) dep.disabled = count === 0;
  const occ = document.getElementById("btn-comp-batch-occ");
  if (occ) occ.disabled = count === 0;
}

function exportComputers(sep = ";", ext = "csv") {
  const rows = getFilteredComputers();
  const headers = [
    "Situação", "Nome", "Classe", "Performance", "Último inventário", "Local",
    "Departamento", "Pessoa", "Logon", "Responsável", "Local Físico", "Status",
    "Fabricante", "Modelo", "Série", "CPU", "SO", "IP", "MAC", "RAM (GB)", "HD Total (GB)",
  ];
  const lines = [headers.join(sep)];
  rows.forEach((h) => {
    const vals = [
      h.situacao || "Novo", h.alias || h.hostname, h.classe || "DESKTOP",
      h.performance_label || "1-Adequado", formatTime(h.last_seen),
      h.local_nome || h.group_name || "", h.departamento || "", h.pessoa || "",
      h.logged_user || "", h.responsavel || "", h.local_fisico || "",
      h.status, h.manufacturer || "", h.model || "", h.serial_number || "",
      h.cpu_model || "", `${h.os_name || ""} ${h.os_version || ""}`.trim(),
      h.ip_address || "", h.mac_address || "", (h.ram_total_mb / 1024).toFixed(2),
      (h.disk_total_gb || 0).toFixed(2),
    ].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`);
    lines.push(vals.join(sep));
  });
  downloadFile(
    `sonargrid_computadores.${ext}`,
    lines.join("\r\n"),
    ext === "xls" ? "application/vnd.ms-excel;charset=utf-8" : "text/csv;charset=utf-8"
  );
  showToast(`Exportado: sonargrid_computadores.${ext}`);
}

// -------------------------
// Tela Computadores - Edição (6 Abas dos Prints 2, 3, 4 e 5)
// -------------------------

async function openAssetView(hostId, tab = "principal") {
  state.activeHostId = hostId;
  state.activeAssetTab = tab;
  state.swColFilters = {};
  switchView("asset");
  const container = document.getElementById("asset-tab-content");
  container.innerHTML = `<div class="empty-state">Carregando dados do computador...</div>`;

  try {
    state.activeHost = await api(`/api/hosts/${encodeURIComponent(hostId)}`);
    document.getElementById("page-heading").textContent = `Computadores - ${state.activeHost.alias || state.activeHost.hostname}`;
    const badge = document.getElementById("asset-header-badge");
    badge.className = `badge ${state.activeHost.status === "online" ? "badge-online" : "badge-offline"}`;
    badge.textContent = `${state.activeHost.status === "online" ? "Online" : "Offline"} · ${state.activeHost.situacao || "Novo"}`;
    await switchAssetTab(tab);
  } catch (e) {
    container.innerHTML = `<div class="empty-state">Erro ao carregar computador: ${esc(e.message)}</div>`;
  }
}

async function switchAssetTab(tab) {
  state.activeAssetTab = tab;
  document.querySelectorAll(".asset-tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.assetTab === tab);
  });
  const saveBtn = document.getElementById("btn-asset-save");
  if (saveBtn) saveBtn.style.display = tab === "principal" ? "" : "none";

  const host = state.activeHost;
  if (!host) return;
  const container = document.getElementById("asset-tab-content");

  if (tab === "principal") {
    renderAssetPrincipal(container, host);
  } else if (tab === "ocorrencias") {
    const res = await api(`/api/hosts/${encodeURIComponent(host.id)}/occurrences`);
    state.activeOccurrences = res.occurrences || [];
    renderAssetOcorrencias(container, host);
  } else if (tab === "softwares") {
    const res = await api(`/api/hosts/${encodeURIComponent(host.id)}/softwares`);
    state.activeSoftwares = res.softwares || [];
    renderAssetSoftwares(container, host);
  } else if (tab === "processos") {
    renderAssetProcessos(container, host);
  } else if (tab === "performance") {
    const days = state.perfLast15Days ? 15 : 90;
    state.activePerf = await api(`/api/hosts/${encodeURIComponent(host.id)}/performance?days=${days}`);
    renderAssetPerformance(container, host, state.activePerf);
  } else if (tab === "dossie") {
    const [swRes, occRes] = await Promise.all([
      api(`/api/hosts/${encodeURIComponent(host.id)}/softwares`).catch(() => ({ softwares: [] })),
      api(`/api/hosts/${encodeURIComponent(host.id)}/occurrences`).catch(() => ({ occurrences: [] })),
    ]);
    state.activeSoftwares = swRes.softwares || [];
    state.activeOccurrences = occRes.occurrences || [];
    renderAssetDossie(container, host);
  }
}

// Aba 1: PRINCIPAL (Print 2)
function renderAssetPrincipal(container, h) {
  const inv = h.inventory || {};
  const disks = inv.disks || [];
  const d1 = disks[0] || {};
  const d2 = disks[1] || {};
  const d1Free = d1.free_gb != null ? Number(d1.free_gb).toFixed(2) : ((h.disk_total_gb || 0) * (1 - (h.last_disk_pct || 0) / 100)).toFixed(2);
  const d2Total = d2.total_gb != null ? Number(d2.total_gb).toFixed(2) : "";
  const d2Free = d2.free_gb != null ? Number(d2.free_gb).toFixed(2) : "";

  container.innerHTML = `
    <form id="asset-edit-form" class="asset-form-grid">
      <div class="asset-section-box">
        <h3>Identificação &amp; Gestão do Ativo</h3>
        <div class="kv-form-row"><label class="req">Nome</label><input class="input" name="alias" value="${esc(h.alias || h.hostname)}"></div>
        <div class="kv-form-row"><label>Data de inclusão</label><input class="input" value="${esc(formatTime(h.first_seen))}" readonly></div>
        <div class="kv-form-row"><label>Último inventário</label><div style="display:flex;gap:8px;align-items:center;"><input class="input" value="${esc(formatTime(h.last_seen))}" readonly><select class="select" name="situacao" style="width:140px;">${SITUACOES.map((s) => `<option ${h.situacao === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></div></div>
        <div class="kv-form-row"><label class="req">Classe</label><select class="select" name="classe">${["NOTEBOOK", "DESKTOP", "SERVIDOR", "VM", "CAMERA", "ROTEADOR", "IMPRESSORA", "MOBILE", "SMART_TV", "IOT", "NAS"].concat(h.classe && !["NOTEBOOK", "DESKTOP", "SERVIDOR", "VM", "CAMERA", "ROTEADOR", "IMPRESSORA", "MOBILE", "SMART_TV", "IOT", "NAS"].includes(h.classe) ? [h.classe] : []).map((c) => `<option ${(h.classe || "DESKTOP") === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></div>
        <div class="kv-form-row"><label>Patrimônio</label><input class="input" name="patrimonio" value="${esc(h.patrimonio || "")}"></div>
        <div class="kv-form-row"><label>Código QR</label><input class="input" name="codigo_qr" value="${esc(h.codigo_qr || "")}"></div>
        <div class="kv-form-row"><label>Código de barras</label><input class="input" name="codigo_barras" value="${esc(h.codigo_barras || "")}"></div>
        <div class="kv-form-row"><label>Código RFID</label><input class="input" name="codigo_rfid" value="${esc(h.codigo_rfid || "")}"></div>
        <div class="kv-form-row"><label class="req">Local</label><input class="input" name="local_nome" value="${esc(h.local_nome || h.group_name || "")}" placeholder="Ex: Matriz / Filial SP"></div>
        <div class="kv-form-row"><label>Departamento</label><input class="input" name="departamento" value="${esc(h.departamento || "")}"></div>
        <div class="kv-form-row"><label>Subdepartamento</label><input class="input" name="subdepartamento" value="${esc(h.subdepartamento || "")}"></div>
        <div class="kv-form-row"><label>Pessoa</label><input class="input" name="pessoa" value="${esc(h.pessoa || "")}"></div>
        <div class="kv-form-row"><label>Vínculo</label><select class="select" name="vinculo"><option ${h.vinculo !== "Manual" ? "selected" : ""}>Automático</option><option ${h.vinculo === "Manual" ? "selected" : ""}>Manual</option></select></div>
        <div class="kv-form-row"><label>Responsável</label><input class="input" name="responsavel" value="${esc(h.responsavel || "")}"></div>
        <div class="kv-form-row"><label>Local Físico (Cidade)</label><input class="input" name="local_fisico" value="${esc(h.local_fisico || "")}"></div>
        <div class="kv-form-row"><label>Status</label><input class="input" name="asset_status" value="${esc(h.asset_status || "")}" placeholder="Ex: Em uso, Disponível"></div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:16px;margin-bottom:8px;flex-wrap:wrap;">
          <h3 style="margin:0;">Aquisição &amp; Garantia</h3>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm" id="btn-import-warranty">Importar texto</button>
            <button type="button" class="btn btn-sm" id="btn-warranty-lookup" ${!(h.serial_number || h.manufacturer) ? "disabled" : ""}>Consultar Garantia</button>
          </div>
        </div>
        <div class="kv-form-row"><label>Data de compra</label><input class="input" name="data_compra" id="inp-data-compra" value="${esc(h.data_compra || "")}" placeholder="DD/MM/AAAA"></div>
        <div class="kv-form-row"><label>Nota fiscal</label><input class="input" name="nota_fiscal" value="${esc(h.nota_fiscal || "")}"></div>
        <div class="kv-form-row"><label>Valor compra / Anual</label><div class="kv-pair-inline"><input class="input" name="valor_compra" id="inp-valor-compra" value="${esc(h.valor_compra || "")}" placeholder="R$ Compra"><input class="input" name="custo_anual" id="inp-custo-anual" value="${esc(h.custo_anual || "")}" placeholder="R$ Anual"></div></div>
        <div class="kv-form-row"><label>Depreciação / Resíduo</label><div class="kv-pair-inline"><input class="input" name="meses_depreciacao" id="inp-meses-depr" type="number" min="1" value="${esc(h.meses_depreciacao ?? 36)}" placeholder="Meses"><input class="input" name="residuo" id="inp-residuo" value="${esc(h.residuo || "")}" placeholder="Resíduo R$"></div></div>
        <div id="depreciation-preview" style="margin:8px 0 12px;padding:10px 12px;border-radius:8px;background:rgba(56,189,248,0.06);border:1px solid rgba(56,189,248,0.22);font-size:12px;"></div>
        <div class="kv-form-row"><label>Garantia / Estendida</label><div class="kv-pair-inline"><input class="input" name="data_garantia" value="${esc(h.data_garantia || "")}" placeholder="DD/MM/AAAA"><input class="input" name="garantia_estendida" value="${esc(h.garantia_estendida || "")}" placeholder="Estendida"></div></div>
        <div class="kv-form-row"><label>Observações</label><textarea class="textarea" name="observacoes" style="min-height:68px;font-family:inherit;">${esc(h.observacoes || "")}</textarea></div>
      </div>

      <div class="asset-section-box">
        <h3>Hardware &amp; Rede (Coletado pelo Agente)</h3>
        <div class="kv-form-row"><label>Fabricante</label><input class="input" value="${esc(h.manufacturer || "-")}" readonly></div>
        <div class="kv-form-row"><label>Modelo</label><input class="input" value="${esc(h.model || "-")}" readonly></div>
        <div class="kv-form-row"><label>Série</label><input class="input mono" value="${esc(h.serial_number || "-")}" readonly></div>
        <div class="kv-form-row"><label>CPU</label><input class="input" value="${esc(h.cpu_model || "-")}" readonly></div>
        <div class="kv-form-row"><label>SO</label><input class="input" value="${esc(`${h.os_name || ""} ${h.os_version || ""}`.trim())}" readonly></div>
        <div class="kv-form-row"><label>Plataforma / RAM (GB)</label><div class="kv-pair-inline"><input class="input" value="${esc(h.os_name || "-")}" readonly><input class="input mono" value="${((h.ram_total_mb || 0) / 1024).toFixed(2)} GB" readonly></div></div>
        <div class="kv-form-row"><label>HD total / livre (GB)</label><div class="kv-pair-inline"><input class="input mono" value="${(h.disk_total_gb || 0).toFixed(2)} GB" readonly><input class="input mono" value="${d1Free} GB" readonly></div></div>
        <div class="kv-form-row"><label>HD2 total / livre (GB)</label><div class="kv-pair-inline"><input class="input mono" value="${d2Total}" readonly><input class="input mono" value="${d2Free}" readonly></div></div>
        <div class="kv-form-row"><label>Host</label><input class="input mono" value="${esc(h.hostname)}" readonly></div>
        <div class="kv-form-row"><label>Domínio</label><input class="input" value="${esc(h.domain || "-")}" readonly></div>
        <div class="kv-form-row"><label>Logon</label><input class="input mono" value="${esc(h.logged_user || "-")}" readonly></div>
        <div class="kv-form-row"><label>MAC</label><input class="input mono" value="${esc(h.mac_address || "-")}" readonly></div>
        <div class="kv-form-row"><label>TCP/IP</label><input class="input mono" value="${esc(h.ip_address || "-")}" readonly></div>
        <div class="kv-form-row"><label>IP Externo</label><input class="input mono" value="${esc(h.external_ip || "-")}" readonly></div>
        <div class="kv-form-row"><label>Gateway</label><input class="input mono" value="${esc(inv.gateway || "-")}" readonly></div>
        <div class="kv-form-row"><label>Antivírus</label><input class="input" value="${esc(inv.antivirus || "-")}" readonly></div>
        <div class="kv-form-row"><label>Bateria</label><input class="input" value="${esc(inv.battery || "N/A")}" readonly></div>
        <div class="kv-form-row"><label>Versão Agente</label><input class="input mono" value="${esc(h.agent_version || "2.0.0")}" readonly></div>
      </div>
    </form>
  `;

  // Importador rápido genérico de texto copiado da página de garantia do fabricante
  const impBtn = document.getElementById("btn-import-warranty");
  if (impBtn) {
    impBtn.addEventListener("click", () => {
      const raw = prompt("Cole aqui o texto copiado da página de garantia do fabricante (Ctrl+A, Ctrl+C):");
      if (!raw || !raw.trim()) return;
      const monthsPt = {
        janeiro: "01", fevereiro: "02", "março": "03", marco: "03", abril: "04",
        maio: "05", junho: "06", julho: "07", agosto: "08",
        setembro: "09", outubro: "10", novembro: "11", dezembro: "12",
      };
      const parsePtDate = (txt) => {
        if (!txt) return "";
        const m1 = txt.match(/([a-zç]+)\s+(\d{1,2}),?\s+(\d{4})/i);
        if (m1 && monthsPt[m1[1].toLowerCase()]) {
          return `${String(m1[2]).padStart(2, "0")}/${monthsPt[m1[1].toLowerCase()]}/${m1[3]}`;
        }
        const m2 = txt.match(/(\d{1,2})\s+de\s+([a-zç]+)\s+de\s+(\d{4})/i);
        if (m2 && monthsPt[m2[2].toLowerCase()]) {
          return `${String(m2[1]).padStart(2, "0")}/${monthsPt[m2[2].toLowerCase()]}/${m2[3]}`;
        }
        const m3 = txt.match(/(\d{2}\/\d{2}\/\d{4})/);
        return m3 ? m3[1] : "";
      };
      const startMatch = raw.match(/(?:Data\s+de\s+(?:envio|in[ií]cio)|Start\s+Date|Ship\s+Date)\s*[:\-]?\s*([^\r\n]+)/i);
      const endMatch = raw.match(/(?:Data\s+de\s+t[ée]rmino|End\s+Date|Expiration\s+Date|Vencimento)\s*[:\-]?\s*([^\r\n]+)/i);
      const expMatch = raw.match(/(?:C[óo]digo\s+de\s+servi[çc]o\s+expresso|Express\s+Service\s+Code)\s*[:\-]?\s*(\d{6,16})/i);
      const planMatch = raw.match(/(?:Planejar|Plano|Plan|Service\s+Level)\s*[:\-]?\s*([^\r\n]+)/i);
      const dtStart = parsePtDate(startMatch ? startMatch[1] : "");
      const dtEnd = parsePtDate(endMatch ? endMatch[1] : "");
      const applied = [];
      if (dtStart) {
        const el = document.getElementById("inp-data-compra");
        if (el) el.value = dtStart;
        applied.push(`Compra/Envio: ${dtStart}`);
      }
      if (dtEnd) {
        const el = document.querySelector('input[name="data_garantia"]');
        if (el) el.value = dtEnd;
        applied.push(`Garantia: ${dtEnd}`);
      }
      const notes = [];
      if (expMatch) notes.push(`Express: ${expMatch[1]}`);
      if (planMatch) notes.push(`Plano: ${planMatch[1].trim()}`);
      if (dtEnd) notes.push(`Término garantia: ${dtEnd}`);
      if (notes.length) {
        const obsEl = document.querySelector('textarea[name="observacoes"]');
        if (obsEl) {
          const line = notes.join(" | ");
          obsEl.value = obsEl.value.trim() ? `${obsEl.value.trim()}\n${line}` : line;
        }
        applied.push("Observações");
      }
      if (applied.length) {
        document.getElementById("inp-data-compra")?.dispatchEvent(new Event("input"));
        showToast(`Importado (${applied.join(", ")}). Clique em Salvar Alterações!`);
      } else {
        showToast("Não encontrei datas no texto colado. Copie a seção 'Dados dos serviços de suporte'.");
      }
    });
  }

  // Botão Consultar Garantia: tenta buscar automaticamente no backend; só abre o site se o automático falhar
  const wBtn = document.getElementById("btn-warranty-lookup");
  if (wBtn) {
    wBtn.addEventListener("click", async () => {
      const origText = wBtn.textContent;
      wBtn.disabled = true;
      wBtn.textContent = "Consultando...";
      try {
        const res = await api(`/api/hosts/${encodeURIComponent(h.id)}/warranty-lookup`, { method: "POST" });
        if (res.found && res.data) {
          if (res.data.data_compra) {
            const el = document.getElementById("inp-data-compra");
            if (el) el.value = res.data.data_compra;
          }
          if (res.data.data_garantia) {
            const el = document.querySelector('input[name="data_garantia"]');
            if (el) el.value = res.data.data_garantia;
          }
          if (res.host) state.activeHost = res.host;
          document.getElementById("inp-data-compra")?.dispatchEvent(new Event("input"));
          showToast(res.message || "Garantia preenchida automaticamente!");
          return;
        }
        const serial = String(res.serial_number || h.serial_number || "").trim();
        if (serial) {
          try { await navigator.clipboard.writeText(serial); } catch {}
        }
        showToast(res.message || "Consulta automática bloqueada — abrindo página oficial (serial copiado).");
        if (res.warranty_url) window.open(res.warranty_url, "_blank", "noopener");
      } catch (err) {
        showToast(`Erro na consulta: ${err.message}`);
      } finally {
        wBtn.disabled = !(h.serial_number || h.manufacturer);
        wBtn.textContent = origText;
      }
    });
  }

  // Calculadora automática de depreciação linear (sempre mantendo todos os campos editáveis)
  const parseMoney = (val) => {
    const s = String(val || "").replace(/[^\d.,-]/g, "").trim();
    if (!s) return NaN;
    if (s.includes(",") && s.includes(".")) return parseFloat(s.replace(/\./g, "").replace(",", "."));
    if (s.includes(",")) return parseFloat(s.replace(",", "."));
    return parseFloat(s);
  };
  const parseDateBR = (val) => {
    const s = String(val || "").trim();
    const br = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (br) return new Date(Number(br[3]), Number(br[2]) - 1, Number(br[1]));
    const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return null;
  };
  const fmtBRL = (n) => Number(n || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  const updateDepreciation = () => {
    const box = document.getElementById("depreciation-preview");
    if (!box) return;
    const price = parseMoney(document.getElementById("inp-valor-compra")?.value);
    const monthsTotal = Math.max(1, parseInt(document.getElementById("inp-meses-depr")?.value || "36", 10) || 36);
    const purchaseDate = parseDateBR(document.getElementById("inp-data-compra")?.value);

    if (!Number.isFinite(price) || price <= 0) {
      box.innerHTML = `<span style="color:var(--text-secondary);">Informe o <strong>Valor de compra</strong> e a <strong>Data de compra</strong> (DD/MM/AAAA) para estimar a depreciação automaticamente. Todos os campos continuam editáveis.</span>`;
      return;
    }

    const monthlyDepr = price / monthsTotal;
    const annualDepr = monthlyDepr * 12;
    let monthsUsed = 0;
    if (purchaseDate && !Number.isNaN(purchaseDate.getTime())) {
      const now = new Date();
      monthsUsed = Math.max(0, (now.getFullYear() - purchaseDate.getFullYear()) * 12 + (now.getMonth() - purchaseDate.getMonth()));
    }
    const cappedMonths = Math.min(monthsUsed, monthsTotal);
    const accumulated = purchaseDate ? cappedMonths * monthlyDepr : 0;
    const pct = Math.min(100, Math.round((accumulated / price) * 100));
    const currentEst = Math.max(0, price - accumulated);
    const fmtPlain = (n) => n.toFixed(2).replace(".", ",");

    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;flex-wrap:wrap;gap:6px;">
        <strong style="color:var(--accent-sky);">Estimativa de Depreciação Linear (${monthsTotal} meses)</strong>
        <span style="color:var(--text-secondary);">${purchaseDate ? `${monthsUsed} mês(es) de uso · ${pct}% depreciado` : "Informe a data de compra para calcular tempo de uso"}</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin-bottom:8px;">
        <div><span style="color:var(--text-muted);display:block;font-size:11px;">Mensal</span><strong>${fmtBRL(monthlyDepr)}</strong></div>
        <div><span style="color:var(--text-muted);display:block;font-size:11px;">Anual</span><strong>${fmtBRL(annualDepr)}</strong></div>
        <div><span style="color:var(--text-muted);display:block;font-size:11px;">Acumulada</span><strong style="color:#f59e0b;">${fmtBRL(accumulated)}</strong></div>
        <div><span style="color:var(--text-muted);display:block;font-size:11px;">Valor atual est.</span><strong style="color:var(--accent-emerald);">${fmtBRL(currentEst)}</strong></div>
      </div>
      <div style="height:6px;background:rgba(255,255,255,0.08);border-radius:4px;overflow:hidden;margin-bottom:8px;">
        <div style="height:100%;width:${pct}%;background:${pct >= 100 ? "#f43f5e" : "#38bdf8"};"></div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm" id="btn-apply-annual">Sugerir Anual (${fmtBRL(annualDepr)})</button>
        <button type="button" class="btn btn-sm" id="btn-apply-residual">Aplicar no Resíduo (${fmtBRL(currentEst)})</button>
      </div>
    `;

    document.getElementById("btn-apply-annual")?.addEventListener("click", () => {
      const el = document.getElementById("inp-custo-anual");
      if (el) el.value = fmtPlain(annualDepr);
      showToast("Custo anual preenchido (você ainda pode editar e salvar).");
    });
    document.getElementById("btn-apply-residual")?.addEventListener("click", () => {
      const el = document.getElementById("inp-residuo");
      if (el) el.value = fmtPlain(currentEst);
      showToast("Valor estimado aplicado no Resíduo (clique em Salvar Alterações).");
    });
  };

  ["inp-data-compra", "inp-valor-compra", "inp-meses-depr", "inp-residuo"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", updateDepreciation);
  });
  updateDepreciation();
}

// Aba 2: OCORRÊNCIAS
function renderAssetOcorrencias(container, h) {
  const rows = state.activeOccurrences
    .map(
      (o) => `<tr>
      <td style="white-space:nowrap;font-size:12px;">${formatTime(o.created_at)}</td>
      <td><span class="badge badge-info">${esc(o.tipo)}</span></td>
      <td><strong>${esc(o.titulo)}</strong><div style="font-size:12px;color:var(--text-secondary);">${esc(o.descricao || "")}</div></td>
      <td>${esc(o.autor)}</td>
    </tr>`
    )
    .join("");

  container.innerHTML = `
    <div class="panel">
      <div class="panel-header"><h3 class="panel-title">Nova Ocorrência para ${esc(h.alias || h.hostname)}</h3></div>
      <div class="panel-body">
        <form id="single-occ-form">
          <div class="form-grid">
            <div class="field"><label>Tipo</label><select class="select" id="s-occ-tipo"><option>Informação</option><option>Manutenção</option><option>Troca de equipamento</option><option>Incidente</option><option>Auditoria</option></select></div>
            <div class="field"><label>Título</label><input class="input" id="s-occ-titulo" placeholder="Descreva resumidamente" required></div>
          </div>
          <div class="field" style="margin-bottom:10px;"><label>Descrição</label><textarea class="textarea" id="s-occ-desc" style="min-height:66px;font-family:inherit;"></textarea></div>
          <button class="btn btn-primary btn-sm" type="submit">Registrar Ocorrência</button>
        </form>
      </div>
    </div>
    <div class="panel">
      <div class="panel-header"><h3 class="panel-title">Histórico de Ocorrências (${state.activeOccurrences.length})</h3></div>
      <div class="table-wrap"><table><thead><tr><th>Data</th><th>Tipo</th><th>Título / Descrição</th><th>Autor</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="4" class="empty-state">Nenhuma ocorrência registrada.</td></tr>`}</tbody></table></div>
    </div>
  `;

  document.getElementById("single-occ-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    await api("/api/occurrences", {
      method: "POST",
      body: JSON.stringify({
        host_ids: [h.id],
        tipo: document.getElementById("s-occ-tipo").value,
        titulo: document.getElementById("s-occ-titulo").value.trim(),
        descricao: document.getElementById("s-occ-desc").value.trim(),
      }),
    });
    showToast("Ocorrência registrada!");
    await switchAssetTab("ocorrencias");
  });
}

// Aba 3: SOFTWARES (Print 3)
function renderAssetSoftwares(container, h) {
  const applySwFilters = () => {
    return state.activeSoftwares.filter((s) => {
      for (const [k, q] of Object.entries(state.swColFilters)) {
        const needle = (q || "").trim().toLowerCase();
        if (!needle) continue;
        const val = k === "licenciado" ? (s.licenciado ? "sim" : "não") : String(s[k] ?? "");
        if (!val.toLowerCase().includes(needle)) return false;
      }
      return true;
    });
  };

  const renderRows = () => {
    const list = applySwFilters();
    const tb = document.getElementById("sw-table-body");
    if (!tb) return;
    if (!list.length) {
      tb.innerHTML = `<tr><td colspan="10" class="empty-state">Nenhum software encontrado.</td></tr>`;
      return;
    }
    tb.innerHTML = list
      .map(
        (s) => `
      <tr>
        <td><strong>${esc(s.software_name)}</strong>${s.version ? `<span style="color:var(--text-muted);margin-left:6px;font-size:11.5px;">${esc(s.version)}</span>` : ""}</td>
        <td>${esc(s.classe || "")}</td>
        <td>
          <select class="sw-inline-select" data-sw="${esc(s.software_name)}" data-field="classificacao">
            ${["Não gerenciado", "Grátis / Sistema", "Grátis / Open Source", "Sistema / Gratuito", "Padrão", "Proibido"].map((opt) => `<option ${s.classificacao === opt ? "selected" : ""}>${opt}</option>`).join("")}
          </select>
        </td>
        <td style="font-size:12px;">${esc(s.data_instalacao || "-")}</td>
        <td style="font-size:12px;">${esc(s.primeiro_inventario || "-")}</td>
        <td style="font-size:12px;">${esc(s.data_utilizacao || "-")}</td>
        <td style="font-size:12px;">${esc(s.nivel_uso || "0-Não detectado")}</td>
        <td>
          <select class="sw-inline-select" data-sw="${esc(s.software_name)}" data-field="licenciado">
            <option value="false" ${!s.licenciado ? "selected" : ""}>Não</option>
            <option value="true" ${s.licenciado ? "selected" : ""}>Sim</option>
          </select>
        </td>
        <td class="mono" style="font-size:11.5px;">${esc(s.pkey || "-")}</td>
        <td class="mono" style="font-size:11.5px;">${esc(s.pid || "-")}</td>
      </tr>`
      )
      .join("");

    tb.querySelectorAll(".sw-inline-select").forEach((sel) => {
      sel.addEventListener("change", async (e) => {
        const swName = e.target.dataset.sw;
        const field = e.target.dataset.field;
        const val = field === "licenciado" ? e.target.value === "true" : e.target.value;
        await api(`/api/hosts/${encodeURIComponent(h.id)}/softwares/${encodeURIComponent(swName)}`, {
          method: "PATCH",
          body: JSON.stringify({ [field]: val }),
        });
        const item = state.activeSoftwares.find((x) => x.software_name === swName);
        if (item) item[field] = val;
        showToast("Classificação de software salva!");
      });
    });
  };

  container.innerHTML = `
    <div class="itam-toolbar">
      <button class="btn btn-sm" id="btn-sw-csv">CSV</button>
      <span class="badge badge-info">Computador: ${esc(h.alias || h.hostname)}</span>
      <span class="badge badge-muted">Última data: ${formatTime(h.last_seen)}</span>
      <span class="badge badge-muted">${state.activeSoftwares.length} software(s)</span>
    </div>
    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Software</th><th>Classe</th><th>Classificação</th><th>Data instalação</th>
              <th>Primeiro inventário</th><th>Data utilização</th><th>Nível de uso</th>
              <th>Licenciado</th><th>PKey</th><th>PID</th>
            </tr>
            <tr class="col-filter-row" id="sw-col-filters">
              <th><input class="col-filter-input" data-swcol="software_name" placeholder="Filtrar software"></th>
              <th><input class="col-filter-input" data-swcol="classe" placeholder="Classe"></th>
              <th><input class="col-filter-input" data-swcol="classificacao" placeholder="Padrão..."></th>
              <th><input class="col-filter-input" data-swcol="data_instalacao" placeholder="Data"></th>
              <th><input class="col-filter-input" data-swcol="primeiro_inventario" placeholder="Data"></th>
              <th><input class="col-filter-input" data-swcol="data_utilizacao" placeholder="Data"></th>
              <th><input class="col-filter-input" data-swcol="nivel_uso" placeholder="Nível"></th>
              <th><input class="col-filter-input" data-swcol="licenciado" placeholder="Sim/Não"></th>
              <th><input class="col-filter-input" data-swcol="pkey" placeholder="PKey"></th>
              <th><input class="col-filter-input" data-swcol="pid" placeholder="PID"></th>
            </tr>
          </thead>
          <tbody id="sw-table-body"></tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById("sw-col-filters").querySelectorAll("input").forEach((inp) => {
    inp.addEventListener("input", (e) => {
      state.swColFilters[e.target.dataset.swcol] = e.target.value;
      renderRows();
    });
  });

  document.getElementById("btn-sw-csv").addEventListener("click", () => {
    const list = applySwFilters();
    const lines = ["Software;Versão;Classificação;Data instalação;Primeiro inventário;Licenciado;PKey;PID"];
    list.forEach((s) => {
      lines.push(
        [s.software_name, s.version, s.classificacao, s.data_instalacao, s.primeiro_inventario, s.licenciado ? "Sim" : "Não", s.pkey, s.pid]
          .map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`)
          .join(";")
      );
    });
    downloadFile(`softwares_${h.hostname}.csv`, lines.join("\r\n"), "text/csv;charset=utf-8");
  });

  renderRows();
}

// Aba 4: PROCESSOS
function renderAssetProcessos(container, h) {
  const inv = h.inventory || {};
  const procs = inv.processes || [];
  const svcs = inv.running_services || [];
  container.innerHTML = `
    <div class="grid-2">
      <div class="panel">
        <div class="panel-header"><h3 class="panel-title">Processos em Execução (${procs.length})</h3></div>
        <div class="table-wrap" style="max-height:460px;overflow-y:auto;">
          <table><thead><tr><th>PID</th><th>Processo</th><th>Usuário</th><th>CPU%</th><th>RAM (MB)</th></tr></thead>
          <tbody>${
            procs.length
              ? procs.map((p) => `<tr><td class="mono">${esc(p.pid)}</td><td><strong>${esc(p.name)}</strong></td><td>${esc(p.user || "-")}</td><td class="mono">${Number(p.cpu_pct || 0).toFixed(1)}%</td><td class="mono">${Number(p.ram_mb || 0).toFixed(1)}</td></tr>`).join("")
              : `<tr><td colspan="5" class="empty-state">Sem processos coletados ainda. Atualize o agente para v2.1.</td></tr>`
          }</tbody></table>
        </div>
      </div>
      <div class="panel">
        <div class="panel-header"><h3 class="panel-title">Serviços Ativos (${svcs.length})</h3></div>
        <div class="table-wrap" style="max-height:460px;overflow-y:auto;">
          <table><thead><tr><th>Serviço</th><th>Descrição</th><th>Status</th></tr></thead>
          <tbody>${
            svcs.length
              ? svcs.map((s) => `<tr><td class="mono">${esc(s.name)}</td><td style="color:var(--text-secondary)">${esc(s.display_name || "-")}</td><td><span class="badge badge-online">${esc(s.status)}</span></td></tr>`).join("")
              : `<tr><td colspan="3" class="empty-state">Sem serviços coletados.</td></tr>`
          }</tbody></table>
        </div>
      </div>
    </div>
  `;
}

// Aba 5: PERFORMANCE (Print 4 — Gauges radiais SVG + barras por hora e por dia!)
function svgGauge(pct, label, color) {
  const val = Math.max(0, Math.min(100, Number(pct) || 0));
  const angle = -135 + (val / 100) * 270;
  const strokeColor = val >= 85 ? "#f43f5e" : val >= 65 ? "#f59e0b" : color;
  return `
    <svg viewBox="0 0 140 110" width="140" height="110" aria-hidden="true">
      <circle cx="70" cy="68" r="46" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="10"
        stroke-dasharray="216 300" stroke-dashoffset="0" stroke-linecap="round"
        transform="rotate(135 70 68)" />
      <circle cx="70" cy="68" r="46" fill="none" stroke="${strokeColor}" stroke-width="10"
        stroke-dasharray="${(216 * val / 100).toFixed(1)} 300" stroke-dashoffset="0" stroke-linecap="round"
        transform="rotate(135 70 68)" />
      <g transform="rotate(${angle} 70 68)">
        <line x1="70" y1="68" x2="70" y2="30" stroke="#eef2f6" stroke-width="2.5" stroke-linecap="round" />
      </g>
      <circle cx="70" cy="68" r="5" fill="#eef2f6" />
      <text x="70" y="96" text-anchor="middle" fill="#eef2f6" font-size="16" font-weight="700">${val.toFixed(0)}%</text>
      <text x="70" y="50" text-anchor="middle" fill="#9aa7b8" font-size="11">${esc(label)}</text>
    </svg>
  `;
}

function svgDonutFree(freePct) {
  const val = Math.max(0, Math.min(100, Number(freePct) || 0));
  const circ = 2 * Math.PI * 38;
  const dash = (val / 100) * circ;
  return `
    <svg viewBox="0 0 120 110" width="120" height="110" aria-hidden="true">
      <circle cx="60" cy="55" r="38" fill="none" stroke="rgba(255,255,255,0.09)" stroke-width="14" />
      <circle cx="60" cy="55" r="38" fill="none" stroke="#10b981" stroke-width="14"
        stroke-dasharray="${dash.toFixed(1)} ${circ.toFixed(1)}" transform="rotate(-90 60 55)" />
      <text x="60" y="60" text-anchor="middle" fill="#eef2f6" font-size="15" font-weight="700">${val.toFixed(0)}%</text>
    </svg>
  `;
}

function svgGroupedBarChart(items, height = 160) {
  if (!items.length) return `<div class="empty-state">Sem amostras.</div>`;
  const w = Math.max(360, items.length * 26);
  const padL = 28;
  const padB = 26;
  const plotH = height - padB - 10;
  const slotW = (w - padL - 10) / items.length;
  const barW = Math.max(4, Math.min(11, slotW * 0.36));

  let bars = "";
  let labels = "";
  items.forEach((it, idx) => {
    const x0 = padL + idx * slotW + 2;
    const hCpu = (Math.min(100, it.cpu) / 100) * plotH;
    const hRam = (Math.min(100, it.ram) / 100) * plotH;
    bars += `<rect x="${x0.toFixed(1)}" y="${(10 + plotH - hCpu).toFixed(1)}" width="${barW.toFixed(1)}" height="${hCpu.toFixed(1)}" fill="#38bdf8" rx="1.5"><title>${esc(it.label)} CPU: ${it.cpu}%</title></rect>`;
    bars += `<rect x="${(x0 + barW + 2).toFixed(1)}" y="${(10 + plotH - hRam).toFixed(1)}" width="${barW.toFixed(1)}" height="${hRam.toFixed(1)}" fill="#10b981" rx="1.5"><title>${esc(it.label)} RAM: ${it.ram}%</title></rect>`;
    if (items.length <= 12 || idx % 3 === 0) {
      labels += `<text x="${(x0 + barW).toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="#6c7a8d" font-size="9.5">${esc(it.label)}</text>`;
    }
  });

  const grid = [0, 25, 50, 75, 100]
    .map((v) => {
      const y = 10 + plotH - (v / 100) * plotH;
      return `<line x1="${padL}" y1="${y}" x2="${w - 8}" y2="${y}" stroke="rgba(255,255,255,0.06)" /><text x="${padL - 4}" y="${y + 3}" text-anchor="end" fill="#6c7a8d" font-size="9">${v}</text>`;
    })
    .join("");

  return `<div style="overflow-x:auto;"><svg viewBox="0 0 ${w} ${height}" width="100%" height="${height}">${grid}${bars}${labels}</svg></div>`;
}

function renderAssetPerformance(container, h, perf) {
  const cls = perf.performance_label.startsWith("3")
    ? "perf-status-crit"
    : perf.performance_label.startsWith("2")
    ? "perf-status-warn"
    : "perf-status-ok";

  container.innerHTML = `
    <div class="perf-banner">
      <div>
        <div style="font-size:12px;color:var(--text-muted);text-transform:uppercase;">${esc(h.classe || "DESKTOP")}: ${esc(h.alias || h.hostname)}</div>
        <div style="font-size:20px;font-weight:700;margin-top:2px;">Performance relativa: <span class="${cls}">${esc(perf.performance_label.replace(/^\d-/, ""))}</span></div>
        <div style="font-size:13px;color:var(--text-secondary);margin-top:2px;">${esc(perf.performance_desc)} (${perf.samples} amostra(s) nos últimos ${perf.days} dias)</div>
      </div>
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;">
        <input type="checkbox" id="chk-perf-15" ${state.perfLast15Days ? "checked" : ""} style="accent-color:var(--accent-emerald);">
        Últimos 15 dias
      </label>
    </div>

    <div class="gauges-grid">
      <div class="gauge-card">
        <div class="gauge-title">Média CPU (%)</div>
        ${svgGauge(perf.avg_cpu_pct, "CPU", "#10b981")}
        <div class="gauge-sub">Últimos ${perf.days} dias</div>
      </div>
      <div class="gauge-card">
        <div class="gauge-title">Média RAM (%)</div>
        ${svgGauge(perf.avg_ram_pct, "RAM", "#38bdf8")}
        <div class="gauge-sub">Últimos ${perf.days} dias</div>
      </div>
      <div class="gauge-card">
        <div class="gauge-title">Saúde do disco (%)</div>
        <div style="font-size:34px;font-weight:700;color:var(--accent-emerald);padding:26px 0 22px;">${perf.disk_health_pct.toFixed(0)}%</div>
        <div class="gauge-sub">${perf.disk_health_pct >= 80 ? "Boa" : "Atenção"}</div>
      </div>
      <div class="gauge-card">
        <div class="gauge-title">HD livre (GB)</div>
        ${svgDonutFree(perf.disk_free_pct)}
        <div class="gauge-sub">${perf.disk_free_gb.toFixed(1)} GB livres de ${perf.disk_total_gb.toFixed(1)} GB</div>
      </div>
    </div>

    <div class="perf-charts-grid">
      <div class="panel">
        <div class="panel-header" style="flex-wrap:nowrap;">
          <h3 class="panel-title">CPU/RAM por Hora (%)</h3>
          <div style="font-size:11.5px;color:var(--text-secondary);white-space:nowrap;"><span style="color:#38bdf8;">■</span> CPU &nbsp;<span style="color:#10b981;">■</span> RAM</div>
        </div>
        <div class="panel-body">${svgGroupedBarChart(perf.hourly)}</div>
      </div>
      <div class="panel">
        <div class="panel-header" style="flex-wrap:nowrap;">
          <h3 class="panel-title">CPU/RAM por Dia (%)</h3>
          <div style="font-size:11.5px;color:var(--text-secondary);white-space:nowrap;"><span style="color:#38bdf8;">■</span> CPU &nbsp;<span style="color:#10b981;">■</span> RAM</div>
        </div>
        <div class="panel-body">${svgGroupedBarChart(perf.weekday)}</div>
      </div>
    </div>
  `;

  document.getElementById("chk-perf-15").addEventListener("change", async (e) => {
    state.perfLast15Days = e.target.checked;
    await switchAssetTab("performance");
  });
}

// Aba 6: DOSSIÊ (Print 5)
function renderAssetDossie(container, h) {
  const inv = h.inventory || {};
  const mb = inv.motherboard || {};
  const disks = inv.disks || [];
  const ramSlots = inv.ram_slots || [];
  const bootStr = inv.boot_time ? formatTime(inv.boot_time) : "-";
  const freePct = Math.max(0, 100 - (h.last_disk_pct || 0)).toFixed(1);

  const extraSections = [];
  if (state.dossierOpts.softwares) {
    extraSections.push(`
      <div class="dossier-block" style="grid-column:1/-1;">
        <h4>Softwares Instalados (${state.activeSoftwares.length})</h4>
        <div class="table-wrap"><table><thead><tr><th>Nome</th><th>Versão</th><th>Classificação</th><th>Instalação</th></tr></thead>
        <tbody>${state.activeSoftwares.map((s) => `<tr><td>${esc(s.software_name)}</td><td class="mono">${esc(s.version)}</td><td>${esc(s.classificacao)}</td><td>${esc(s.data_instalacao || "-")}</td></tr>`).join("")}</tbody></table></div>
      </div>`);
  }
  if (state.dossierOpts.ocorrencias) {
    extraSections.push(`
      <div class="dossier-block" style="grid-column:1/-1;">
        <h4>Ocorrências (${state.activeOccurrences.length})</h4>
        <div class="table-wrap"><table><thead><tr><th>Data</th><th>Tipo</th><th>Título</th><th>Autor</th></tr></thead>
        <tbody>${state.activeOccurrences.map((o) => `<tr><td>${formatTime(o.created_at)}</td><td>${esc(o.tipo)}</td><td>${esc(o.titulo)}</td><td>${esc(o.autor)}</td></tr>`).join("")}</tbody></table></div>
      </div>`);
  }
  if (state.dossierOpts.processos) {
    const procs = inv.processes || [];
    extraSections.push(`
      <div class="dossier-block" style="grid-column:1/-1;">
        <h4>Processos (${procs.length})</h4>
        <div class="table-wrap"><table><thead><tr><th>PID</th><th>Nome</th><th>CPU%</th><th>RAM (MB)</th></tr></thead>
        <tbody>${procs.map((p) => `<tr><td class="mono">${esc(p.pid)}</td><td>${esc(p.name)}</td><td>${p.cpu_pct}%</td><td>${p.ram_mb}</td></tr>`).join("")}</tbody></table></div>
      </div>`);
  }

  container.innerHTML = `
    <div class="itam-toolbar no-print">
      <label class="situacao-check"><input type="checkbox" id="dos-sw" ${state.dossierOpts.softwares ? "checked" : ""}> Incluir softwares</label>
      <label class="situacao-check"><input type="checkbox" id="dos-occ" ${state.dossierOpts.ocorrencias ? "checked" : ""}> Incluir ocorrências</label>
      <label class="situacao-check"><input type="checkbox" id="dos-proc" ${state.dossierOpts.processos ? "checked" : ""}> Incluir processos</label>
      <button class="btn btn-primary btn-sm" style="margin-left:auto;" onclick="window.print()">Imprimir Dossiê</button>
    </div>

    <div class="dossier-sheet">
      <h2 style="margin:0 0 4px;font-size:20px;">${esc(h.classe || "DESKTOP")}: ${esc(h.alias || h.hostname)}</h2>
      <div style="font-size:12px;color:var(--text-muted);">Emitido em ${new Date().toLocaleString("pt-BR")} · ID: ${esc(h.id)}</div>

      <div class="dossier-grid">
        <div class="dossier-block">
          <h4>Identificação</h4>
          <div class="dossier-kv">Nome: <strong>${esc(h.alias || h.hostname)}</strong></div>
          <div class="dossier-kv">Classe: <strong>${esc(h.classe || "DESKTOP")}</strong></div>
          <div class="dossier-kv">Patrimônio: <strong>${esc(h.patrimonio || "-")}</strong></div>
          <div class="dossier-kv">Local: <strong>${esc(h.local_nome || h.group_name || "-")}</strong></div>
          <div class="dossier-kv">Departamento: <strong>${esc(h.departamento || "-")}</strong></div>
          <div class="dossier-kv">Subdepartamento: <strong>${esc(h.subdepartamento || "-")}</strong></div>
          <div class="dossier-kv">Pessoa: <strong>${esc(h.pessoa || "-")}</strong></div>
          <div class="dossier-kv">Vínculo: <strong>${esc(h.vinculo || "Automático")}</strong></div>
        </div>

        <div class="dossier-block">
          <h4>Placa Mãe / BIOS</h4>
          <div class="dossier-kv">Fabricante: <strong>${esc(mb.manufacturer || h.manufacturer || "-")}</strong></div>
          <div class="dossier-kv">Modelo: <strong>${esc(mb.model || h.model || "-")}</strong></div>
          <div class="dossier-kv">Versão: <strong>${esc(mb.version || "-")}</strong></div>
          <div class="dossier-kv">Data da BIOS: <strong>${esc(mb.bios_date || "-")}</strong></div>
          <div class="dossier-kv">Série: <strong class="mono">${esc(mb.serial || h.serial_number || "-")}</strong></div>
          <div class="dossier-kv">BIOS: <strong class="mono">${esc(mb.bios || "-")}</strong></div>
        </div>

        <div class="dossier-block">
          <h4>Rede</h4>
          <div class="dossier-kv">Host: <strong class="mono">${esc(h.hostname)}</strong></div>
          <div class="dossier-kv">Domínio: <strong>${esc(h.domain || "-")}</strong></div>
          <div class="dossier-kv">Logon: <strong class="mono">${esc(h.logged_user || "-")}</strong></div>
          <div class="dossier-kv">MAC: <strong class="mono">${esc(h.mac_address || "-")}</strong></div>
          <div class="dossier-kv">Gateway: <strong class="mono">${esc(inv.gateway || "-")}</strong></div>
          <div class="dossier-kv">TCP/IP: <strong class="mono">${esc(h.ip_address || "-")}</strong></div>
          <div class="dossier-kv">IP Externo: <strong class="mono">${esc(h.external_ip || "-")}</strong></div>
        </div>

        <div class="dossier-block">
          <h4>CPU &amp; Sistema Interno</h4>
          <div class="dossier-kv">Fabricante: <strong>${esc(h.manufacturer || "-")}</strong></div>
          <div class="dossier-kv">Modelo: <strong>${esc(h.model || "-")}</strong></div>
          <div class="dossier-kv">Série: <strong class="mono">${esc(h.serial_number || "-")}</strong></div>
          <div class="dossier-kv">CPU: <strong>${esc(h.cpu_model || "-")}</strong></div>
          <div class="dossier-kv">Núcleos: <strong>${h.cpu_cores || 0}</strong></div>
        </div>

        <div class="dossier-block">
          <h4>Inventário</h4>
          <div class="dossier-kv">Situação: <strong>${esc(h.situacao || "Novo")}</strong></div>
          <div class="dossier-kv">Data de inclusão: <strong>${formatTime(h.first_seen)}</strong></div>
          <div class="dossier-kv">Último inventário: <strong>${formatTime(h.last_seen)}</strong></div>
          <div class="dossier-kv">Data de inicialização: <strong>${esc(bootStr)}</strong></div>
          <div class="dossier-kv">Versão do agente: <strong class="mono">${esc(h.agent_version || "2.0.0")}</strong></div>
          <div class="dossier-kv">Bateria: <strong>${esc(inv.battery || "N/A")}</strong></div>
        </div>

        <div class="dossier-block">
          <h4>SO &amp; Segurança</h4>
          <div class="dossier-kv">SO: <strong>${esc(h.os_name)} ${esc(h.os_version)} (${esc((() => { const a = String(h.arch || "").toUpperCase(); if (a === "AMD64" || a === "X86_64" || a === "X64") return "64 bits / x64"; if (a === "X86" || a === "I386" || a === "I686") return "32 bits / x86"; if (a === "ARM64" || a === "AARCH64") return "ARM 64 bits"; return h.arch || "-"; })())})</strong></div>
          <div class="dossier-kv">Antivírus: <strong>${esc(inv.antivirus || "-")}</strong></div>
          <div class="dossier-kv">HD Total (GB): <strong>${(h.disk_total_gb || 0).toFixed(1)} GB</strong></div>
          <div class="dossier-kv">HD Livre (%): <strong>${freePct}%</strong></div>
          <div class="dossier-kv">RAM Total: <strong>${((h.ram_total_mb || 0) / 1024).toFixed(2)} GB</strong></div>
          <div class="dossier-kv">Slots RAM: <strong>${ramSlots.length ? ramSlots.map((r) => `${r.size_gb}GB ${r.speed ? r.speed + "MHz" : ""}`).join(", ") : "-"}</strong></div>
        </div>

        <div class="dossier-block" style="grid-column:1/-1;">
          <h4>Armazenamento (Partições / Discos)</h4>
          <div class="table-wrap"><table><thead><tr><th>Dispositivo</th><th>Ponto</th><th>FS</th><th>Tamanho (GB)</th><th>Livre (GB)</th><th>Uso</th></tr></thead>
          <tbody>${
            disks.length
              ? disks.map((d) => `<tr><td class="mono">${esc(d.device)}</td><td class="mono">${esc(d.mountpoint)}</td><td>${esc(d.fstype || "-")}</td><td>${Number(d.total_gb || 0).toFixed(1)}</td><td>${Number(d.free_gb || 0).toFixed(1)}</td><td>${Number(d.percent || 0).toFixed(1)}%</td></tr>`).join("")
              : `<tr><td colspan="6" class="empty-state">Sem discos detalhados.</td></tr>`
          }</tbody></table></div>
        </div>

        ${extraSections.join("")}
      </div>
    </div>
  `;

  ["dos-sw", "dos-occ", "dos-proc"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("change", () => {
      state.dossierOpts.softwares = document.getElementById("dos-sw").checked;
      state.dossierOpts.ocorrencias = document.getElementById("dos-occ").checked;
      state.dossierOpts.processos = document.getElementById("dos-proc").checked;
      renderAssetDossie(container, h);
    });
  });
}

async function saveActiveAsset() {
  const form = document.getElementById("asset-edit-form");
  if (!form || !state.activeHostId) return;
  const payload = {};
  new FormData(form).forEach((v, k) => {
    payload[k] = k === "meses_depreciacao" ? (Number(v) || 36) : String(v);
  });
  try {
    const res = await api(`/api/hosts/${encodeURIComponent(state.activeHostId)}/asset`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
    state.activeHost = res.host;
    showToast("Alterações do computador salvas com sucesso!");
    await refreshAll();
    document.getElementById("page-heading").textContent = `Computadores - ${state.activeHost.alias || state.activeHost.hostname}`;
  } catch (e) {
    showToast(`Erro ao salvar: ${e.message}`);
  }
}

async function openHistoryModal() {
  if (!state.activeHostId) return;
  const modal = document.getElementById("history-modal");
  const body = document.getElementById("history-modal-body");
  modal.classList.add("open");
  body.innerHTML = `<div class="empty-state">Carregando histórico...</div>`;
  try {
    const res = await api(`/api/hosts/${encodeURIComponent(state.activeHostId)}/history`);
    const items = res.history || [];
    body.innerHTML = items.length
      ? `<div class="table-wrap"><table><thead><tr><th>Data</th><th>Campo</th><th>Anterior</th><th>Novo</th><th>Autor</th></tr></thead><tbody>${items
          .map((x) => `<tr><td style="font-size:12px;white-space:nowrap;">${formatTime(x.created_at)}</td><td><strong>${esc(x.campo)}</strong></td><td style="color:var(--text-muted)">${esc(x.valor_anterior || "-")}</td><td style="color:var(--accent-emerald)">${esc(x.valor_novo || "-")}</td><td>${esc(x.autor)}</td></tr>`)
          .join("")}</tbody></table></div>`
      : `<div class="empty-state">Nenhuma alteração registrada ainda.</div>`;
  } catch (e) {
    body.innerHTML = `<div class="empty-state">Erro: ${esc(e.message)}</div>`;
  }
}

// -------------------------
// Descoberta, Tarefas & Agente
// -------------------------

function renderDiscovery() {
  const d = state.discovery;
  if (!d) return;
  const subnetInput = document.getElementById("scan-subnet");
  if (!subnetInput.value && d.default_subnet) subnetInput.value = d.default_subnet;

  const badge = document.getElementById("discovery-status-badge");
  const btn = document.getElementById("btn-start-scan");
  if (d.scan_running) {
    badge.textContent = "Varrendo rede...";
    badge.className = "badge badge-running";
    btn.disabled = true;
    btn.textContent = "Varrendo...";
  } else {
    btn.disabled = false;
    btn.textContent = "Iniciar Varredura";
    if (d.latest_scan) {
      badge.textContent = d.latest_scan.status === "completed" ? "Concluída" : d.latest_scan.status;
      badge.className = `badge ${d.latest_scan.status === "completed" ? "badge-success" : "badge-muted"}`;
      document.getElementById("discovery-meta").textContent =
        `Última varredura: ${d.latest_scan.subnet} · ${d.latest_scan.alive_count} hosts ativos de ${d.latest_scan.total_ips} IPs (${formatTime(d.latest_scan.finished_at || d.latest_scan.started_at)}).`;
    }
  }

  const results = d.results || [];
  const selectableIps = new Set(results.map((r) => r.ip_address));
  [...state.selectedDiscoveryIps].forEach((ip) => {
    if (!selectableIps.has(ip)) state.selectedDiscoveryIps.delete(ip);
  });

  const selCountEl = document.getElementById("disc-selected-count");
  const btnInstall = document.getElementById("btn-disc-remote-install");
  const selectAllEl = document.getElementById("disc-select-all");
  if (selCountEl) selCountEl.textContent = `${state.selectedDiscoveryIps.size} selecionado(s)`;
  if (btnInstall) btnInstall.disabled = state.selectedDiscoveryIps.size === 0;
  if (selectAllEl) {
    selectAllEl.checked = selectableIps.size > 0 && state.selectedDiscoveryIps.size === selectableIps.size;
  }

  document.getElementById("discovery-count-badge").textContent = `${results.length} dispositivo${results.length === 1 ? "" : "s"}`;
  const tbody = document.getElementById("discovery-tbody");
  if (!results.length) {
    tbody.innerHTML = `<tr><td colspan="11" class="empty-state">Nenhum dispositivo descoberto ainda.</td></tr>`;
    return;
  }

  tbody.innerHTML = results
    .map((r) => {
      const cbCell = `<input type="checkbox" class="disc-select-cb" value="${esc(r.ip_address)}" ${state.selectedDiscoveryIps.has(r.ip_address) ? "checked" : ""} aria-label="Selecionar ${esc(r.ip_address)}" title="${r.has_agent ? "Selecionar para reinstalar/atualizar agente" : "Selecionar para instalar agente"}">`;
      const ports = (r.open_ports || []).length
        ? r.open_ports.map((p) => `<span class="badge badge-muted mono" style="margin-right:3px;">${p}</span>`).join("")
        : `<span style="color:var(--text-muted)">—</span>`;
      const origin = r.reported_by_host_id ? `Agente LAN` : `Servidor`;
      const dtype = r.device_type
        ? `<span class="badge badge-info">${esc(r.device_type)}</span>`
        : `<span style="color:var(--text-muted)">—</span>`;
      const webTitle = r.http_title
        ? `<span style="font-size:12px;color:var(--text-secondary);" title="${esc(r.http_title)}">${esc(r.http_title.slice(0, 42))}${r.http_title.length > 42 ? "…" : ""}</span>`
        : `<span style="color:var(--text-muted)">—</span>`;
      const agentHtml = r.has_agent
        ? `<div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;"><button class="btn btn-sm" onclick="openAssetView('${esc(r.agent_host_id)}')">${statusBadgeHtml(r.agent_status)} ${esc(r.agent_hostname || "")}</button><button class="btn btn-sm" onclick="openRemoteInstallModal(['${esc(r.ip_address)}'])" title="Reinstalar ou atualizar agente">Atualizar</button></div>`
        : r.asset_host_id
        ? `<div style="display:flex;gap:4px;flex-wrap:wrap;"><button class="btn btn-sm" onclick="openAssetView('${esc(r.asset_host_id)}')">Editar ativo</button><button class="btn btn-sm" onclick="openRemoteInstallModal(['${esc(r.ip_address)}'])">Instalar agente</button></div>`
        : `<button class="btn btn-sm" onclick="openRemoteInstallModal(['${esc(r.ip_address)}'])">Instalar agente</button>`;
      return `<tr><td>${cbCell}</td><td class="mono"><strong>${esc(r.ip_address)}</strong></td><td>${dtype}</td><td>${esc(r.hostname || "—")}</td><td>${esc(r.vendor || "—")}</td><td class="mono">${esc(r.mac_address || "—")}</td><td>${r.latency_ms != null ? `${r.latency_ms} ms` : "—"}</td><td>${ports}</td><td>${webTitle}</td><td><span class="badge badge-muted">${origin}</span></td><td>${agentHtml}</td></tr>`;
    })
    .join("");

  tbody.querySelectorAll(".disc-select-cb").forEach((cb) => {
    cb.addEventListener("change", (e) => {
      if (e.target.checked) state.selectedDiscoveryIps.add(e.target.value);
      else state.selectedDiscoveryIps.delete(e.target.value);
      const selCount = document.getElementById("disc-selected-count");
      const btn = document.getElementById("btn-disc-remote-install");
      if (selCount) selCount.textContent = `${state.selectedDiscoveryIps.size} selecionado(s)`;
      if (btn) btn.disabled = state.selectedDiscoveryIps.size === 0;
    });
  });
}

function openRemoteInstallModal(ips) {
  const targets = (ips || [...state.selectedDiscoveryIps]).filter(Boolean);
  if (!targets.length) return;
  targets.forEach((ip) => state.selectedDiscoveryIps.add(ip));
  const preview = document.getElementById("ri-targets-preview");
  preview.innerHTML = targets.map((ip) => `<span class="badge badge-info mono">${esc(ip)}</span>`).join("");
  document.getElementById("ri-modal-title").textContent = `Instalar Agente via Rede (${targets.length} host${targets.length === 1 ? "" : "s"})`;
  document.getElementById("ri-results-box").innerHTML = "";
  document.getElementById("ri-password").value = "";
  document.getElementById("remote-install-modal").classList.add("open");
}

function renderTemplates() {
  const container = document.getElementById("task-templates");
  if (!container) return;
  container.innerHTML = state.templates
    .map((t) => `<button type="button" class="btn btn-sm" data-tpl="${esc(t.id)}">${esc(t.name)}</button>`)
    .join("");
  container.querySelectorAll("[data-tpl]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tpl = state.templates.find((x) => x.id === btn.dataset.tpl);
      if (!tpl) return;
      document.getElementById("task-title").value = tpl.name;
      document.getElementById("task-shell").value = tpl.shell;
      document.getElementById("task-command").value = tpl.command;
    });
  });
}

function renderTaskChecklist() {
  const el = document.getElementById("task-hosts-checklist");
  if (!el) return;
  el.innerHTML = state.hosts
    .map((h) => `<label class="host-chip ${state.selectedHostIds.has(h.id) ? "selected" : ""}"><input type="checkbox" value="${esc(h.id)}" ${state.selectedHostIds.has(h.id) ? "checked" : ""}><span>${esc(h.alias || h.hostname)}</span></label>`)
    .join("");
}

function renderTasks() {
  const tbody = document.getElementById("tasks-tbody");
  if (!tbody) return;
  tbody.innerHTML = state.tasks.length
    ? state.tasks
        .map((t) => `<tr><td><strong>${esc(t.title)}</strong></td><td>${esc(t.host_name || t.host_id)}</td><td class="mono">${esc(t.shell)}</td><td>${statusBadgeHtml(t.status)}</td><td class="mono">${t.exit_code ?? "—"}</td><td>${formatTime(t.created_at)}</td><td><button class="btn btn-sm" onclick="openTaskModal('${esc(t.id)}')">Ver Saída</button></td></tr>`)
        .join("")
    : `<tr><td colspan="7" class="empty-state">Nenhuma tarefa enviada.</td></tr>`;
}

function openTaskModal(taskId) {
  const t = state.tasks.find((x) => x.id === taskId);
  if (!t) return;
  document.getElementById("task-modal-title").textContent = t.title;
  document.getElementById("task-modal-body").innerHTML = `<div class="code-block">${esc(t.command)}</div><h4 style="margin:12px 0 4px;">stdout</h4><div class="code-block">${esc(t.stdout || "(vazio)")}</div><h4 style="margin:12px 0 4px;">stderr</h4><div class="code-block">${esc(t.stderr || "(vazio)")}</div>`;
  document.getElementById("task-modal").classList.add("open");
}

function renderAgentCommands() {
  const urlEl = document.getElementById("setting-server-url");
  const tokenEl = document.getElementById("setting-agent-token");
  const groupEl = document.getElementById("setting-group-name");
  const scanEl = document.getElementById("setting-scan-local");

  const serverUrl = (urlEl.value || state.settings?.server_url || window.location.origin).replace(/\/+$/, "");
  const token = state.settings?.agent_token || "";
  const group = (groupEl.value || "Matriz").trim();
  const scanLocal = scanEl && scanEl.checked ? "true" : "false";

  if (!urlEl.value && state.settings?.server_url) urlEl.value = state.settings.server_url;
  tokenEl.value = token;

  document.getElementById("cmd-msi").textContent =
    `msiexec /i SonarGridAgent.msi /qn SERVER_URL="${serverUrl}" AGENT_TOKEN="${token}" GROUP_NAME="${group}" SCAN_LOCAL="${scanLocal}"`;
  document.getElementById("cmd-linux").textContent =
    `curl -sSL ${serverUrl}/download/install_linux.sh | sudo bash -s -- "${serverUrl}" "${token}" "${group}"`;
  document.getElementById("cmd-windows").textContent =
    `irm "${serverUrl}/download/install_windows.ps1" -OutFile install_windows.ps1; .\\install_windows.ps1 -ServerUrl "${serverUrl}" -Token "${token}" -Group "${group}"`;
}

async function removeHost(hostId) {
  if (!confirm("Remover este computador e todo o seu histórico?")) return;
  await api(`/api/hosts/${encodeURIComponent(hostId)}`, { method: "DELETE" });
  state.selectedHostIds.delete(hostId);
  showToast("Computador removido.");
  await refreshAll();
}

async function refreshDiscovery() {
  try {
    state.discovery = await api("/api/discovery");
    renderDiscovery();
  } catch {}
}

function formatBrl(cents) {
  if (!cents) return "Grátis";
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function billingStatusBadge(status) {
  const map = {
    active: ["badge-online", "Ativa"],
    trialing: ["badge-info", "Trial Grátis"],
    past_due: ["badge-warn", "Pagamento Pendente (Carência)"],
    canceled: ["badge-offline", "Cancelada / Bloqueada"],
  };
  const [cls, label] = map[status] || ["badge-muted", status];
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

function renderBillingBanner() {
  const banner = document.getElementById("billing-global-banner");
  if (!banner || !state.billing) return;
  const b = state.billing;
  if (!b.allowed) {
    banner.style.display = "flex";
    banner.className = "billing-banner crit";
    banner.innerHTML = `<div><strong>Acesso bloqueado:</strong> ${esc(b.message)}</div><button class="btn btn-sm btn-primary" onclick="switchView('billing')">Renovar Agora</button>`;
  } else if (b.in_grace_period) {
    banner.style.display = "flex";
    banner.className = "billing-banner warn";
    banner.innerHTML = `<div><strong>Aviso de pagamento:</strong> ${esc(b.message)}</div><button class="btn btn-sm btn-primary" onclick="switchView('billing')">Regularizar</button>`;
  } else {
    banner.style.display = "none";
  }
}

function renderBilling() {
  const b = state.billing;
  if (!b) return;
  const sub = b.subscription || {};
  const usage = b.usage || {};
  const limits = b.limits || {};
  const maxAssets = Number(limits.max_assets ?? -1);
  const assetsUsed = Number(usage.assets_count ?? 0);
  const usagePct = maxAssets > 0 ? Math.min(100, (assetsUsed / maxAssets) * 100) : 0;

  const badgeEl = document.getElementById("billing-status-badge");
  if (badgeEl) {
    badgeEl.outerHTML = `<span id="billing-status-badge">${billingStatusBadge(b.status)}</span>`;
  }

  const curBody = document.getElementById("billing-current-body");
  if (curBody) {
    const simButtons = b.allow_simulation
      ? `
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;padding-top:12px;border-top:1px solid var(--border-subtle);">
          <span style="font-size:12px;color:var(--text-muted);align-self:center;">Testar trava comercial:</span>
          <button class="btn btn-sm" onclick="simulateBilling('active', 30)">Simular Ativa (+30d)</button>
          <button class="btn btn-sm" onclick="simulateBilling('past_due', 2)">Simular Carência (past_due)</button>
          <button class="btn btn-sm btn-danger" onclick="simulateBilling('canceled', -1)">Simular Bloqueio (402)</button>
        </div>`
      : "";

    curBody.innerHTML = `
      <div class="info-grid">
        <div class="info-box"><span>Plano Atual</span><strong>${esc(sub.plan_name || "Nenhum")}</strong></div>
        <div class="info-box"><span>Valor</span><strong>${formatBrl(sub.price_cents || 0)} ${sub.billing_cycle === "yearly" ? "/ano" : sub.billing_cycle === "monthly" ? "/mês" : ""}</strong></div>
        <div class="info-box"><span>Vencimento</span><strong>${sub.current_period_end ? formatTime(sub.current_period_end) : "-"}</strong></div>
        <div class="info-box"><span>Carência</span><strong>${sub.grace_period_days ?? 5} dia(s) após vencimento</strong></div>
        <div class="info-box"><span>Ativos em uso</span><strong>${assetsUsed} / ${maxAssets < 0 ? "Ilimitado" : maxAssets}</strong></div>
        <div class="info-box"><span>Usuários permitidos</span><strong>${Number(limits.max_users ?? -1) < 0 ? "Ilimitado" : limits.max_users}</strong></div>
      </div>
      ${maxAssets > 0 ? `<div style="margin-top:10px;"><div class="metric-top"><span>Uso de ativos do plano</span><span>${usagePct.toFixed(0)}%</span></div><div class="bar-track"><div class="bar-fill ${barClass(usagePct)}" style="width:${usagePct}%"></div></div></div>` : ""}
      <p style="margin:12px 0 0;font-size:13px;color:var(--text-secondary);">${esc(b.message)}</p>
      ${simButtons}
    `;
  }

  const whEl = document.getElementById("billing-webhook-url");
  if (whEl) whEl.textContent = `${window.location.origin}/api/webhooks/payments`;

  const grid = document.getElementById("billing-plans-grid");
  if (grid) {
    grid.innerHTML = state.billingPlans
      .map((p) => {
        const isCurrent = sub.plan_id === p.id && b.status !== "canceled";
        const lim = p.limits || {};
        const cycleLabel = p.billing_cycle === "yearly" ? "/ano" : p.billing_cycle === "monthly" ? "/mês" : " (14 dias)";
        return `
        <div class="plan-card ${p.is_recommended ? "recommended" : ""} ${isCurrent ? "current" : ""}">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong style="font-size:16px;">${esc(p.name)}</strong>
            ${p.is_recommended ? `<span class="badge badge-online">Recomendado</span>` : isCurrent ? `<span class="badge badge-info">Atual</span>` : ""}
          </div>
          <div class="plan-price">${formatBrl(p.price_cents)}<small>${cycleLabel}</small></div>
          <p style="margin:0;font-size:12.5px;color:var(--text-secondary);">${esc(p.description)}</p>
          <ul class="plan-features">
            <li>${Number(lim.max_assets) < 0 ? "Ativos ilimitados" : `Até ${lim.max_assets} ativos monitorados`}</li>
            <li>${Number(lim.max_users) < 0 ? "Usuários ilimitados" : `Até ${lim.max_users} usuários`}</li>
            <li>Descoberta LAN &amp; Inventário completo</li>
            <li>${lim.priority_support ? "Suporte prioritário" : "Suporte padrão"}</li>
          </ul>
          <button class="btn ${p.is_recommended ? "btn-primary" : ""}" ${isCurrent ? "disabled" : ""} onclick="selectBillingPlan('${esc(p.id)}')">
            ${isCurrent ? "Plano Atual" : p.price_cents === 0 ? "Ativar Trial" : "Selecionar Plano"}
          </button>
        </div>`;
      })
      .join("");
  }

  const evBody = document.getElementById("billing-events-tbody");
  if (evBody) {
    evBody.innerHTML = state.billingEvents.length
      ? state.billingEvents
          .map(
            (ev) => `<tr><td style="font-size:12px;white-space:nowrap;">${formatTime(ev.created_at)}</td><td class="mono">${esc(ev.gateway)}</td><td class="mono">${esc(ev.event_type)}</td><td><span class="badge badge-muted">${esc(ev.status)}</span></td></tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="empty-state">Nenhum evento de pagamento registrado.</td></tr>`;
  }
}

async function refreshBilling() {
  try {
    const [status, plansRes, eventsRes] = await Promise.all([
      api("/api/billing/status"),
      api("/api/billing/plans"),
      api("/api/billing/events"),
    ]);
    state.billing = status;
    state.billingPlans = plansRes.plans || [];
    state.billingEvents = eventsRes.events || [];
    renderBillingBanner();
    renderBilling();
  } catch (e) {
    console.error(e);
  }
}

async function selectBillingPlan(planId) {
  try {
    const res = await api("/api/billing/change-plan", {
      method: "POST",
      body: JSON.stringify({ plan_id: planId, gateway: "manual" }),
    });
    state.billing = res;
    showToast("Plano atualizado com sucesso!");
    await refreshBilling();
    await refreshAll();
  } catch (e) {
    showToast(`Erro: ${e.message}`);
  }
}

async function simulateBilling(status, offsetDays) {
  try {
    const res = await api("/api/billing/simulate-status", {
      method: "POST",
      body: JSON.stringify({ status, period_offset_days: offsetDays }),
    });
    state.billing = res;
    showToast(`Status simulado: ${status}`);
    renderBillingBanner();
    await refreshBilling();
    if (res.allowed) await refreshAll();
    else switchView("billing");
  } catch (e) {
    showToast(`Erro: ${e.message}`);
  }
}

async function refreshAll() {
  try {
    const [cfg, billingStatus, settingsRes] = await Promise.all([
      api("/api/config").catch(() => ({ mode: "inventory", enable_remote_tasks: false })),
      api("/api/billing/status").catch(() => null),
      api("/api/settings"),
    ]);

    state.config = cfg;
    state.settings = settingsRes;
    if (billingStatus) {
      state.billing = billingStatus;
      renderBillingBanner();
    }

    const remoteEnabled = Boolean(cfg.enable_remote_tasks);
    const navTasks = document.getElementById("nav-tasks");
    const btnQuick = document.getElementById("btn-quick-task");
    const btnDeploy = document.getElementById("btn-deploy-selected");
    const kpiTasks = document.getElementById("kpi-card-tasks");
    if (navTasks) navTasks.style.display = remoteEnabled ? "" : "none";
    if (btnQuick) btnQuick.style.display = remoteEnabled ? "" : "none";
    if (btnDeploy) btnDeploy.style.display = remoteEnabled ? "" : "none";
    if (kpiTasks) kpiTasks.style.display = remoteEnabled ? "" : "none";
    if (!remoteEnabled && state.currentView === "tasks") switchView("overview");

    if (state.billing && state.billing.allowed === false) {
      await refreshBilling();
      if (state.currentView !== "billing") switchView("billing");
      return;
    }

    const [ov, hostsRes, tasksRes, tplRes] = await Promise.all([
      api("/api/overview"),
      api("/api/hosts"),
      api("/api/tasks?limit=100"),
      state.templates.length ? Promise.resolve({ templates: state.templates }) : api("/api/templates"),
    ]);

    state.overview = ov;
    state.hosts = hostsRes.hosts || [];
    state.tasks = tasksRes.tasks || [];
    state.templates = tplRes.templates || [];

    const validIds = new Set(state.hosts.map((h) => h.id));
    for (const id of [...state.selectedHostIds]) {
      if (!validIds.has(id)) state.selectedHostIds.delete(id);
    }

    renderOverview();
    renderDashboard();
    renderHosts();
    renderTemplates();
    renderTaskChecklist();
    renderTasks();
    renderAgentCommands();

    if (state.currentView === "discovery" || state.discovery?.scan_running) {
      await refreshDiscovery();
    }
    if (state.currentView === "billing") {
      await refreshBilling();
    }

    document.getElementById("last-refresh-label").textContent =
      `Atualizado às ${new Date().toLocaleTimeString("pt-BR")}`;
  } catch (e) {
    if (String(e.message || "").includes("402")) {
      await refreshBilling();
      switchView("billing");
    }
    console.error(e);
  }
}

// -------------------------
// Eventos
// -------------------------

document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".nav-btn").forEach((btn) => btn.addEventListener("click", () => switchView(btn.dataset.view)));
  document.querySelectorAll("[data-goto]").forEach((btn) => btn.addEventListener("click", () => switchView(btn.dataset.goto)));
  document.querySelectorAll(".asset-tab-btn").forEach((btn) => btn.addEventListener("click", () => switchAssetTab(btn.dataset.assetTab)));

  document.getElementById("dash-filter-group")?.addEventListener("change", renderDashboard);
  document.getElementById("btn-dash-print")?.addEventListener("click", () => window.print());
  document.getElementById("btn-refresh").addEventListener("click", refreshAll);
  document.getElementById("btn-comp-reload").addEventListener("click", refreshAll);
  document.getElementById("btn-comp-csv").addEventListener("click", () => exportComputers(";", "csv"));
  document.getElementById("btn-comp-xls").addEventListener("click", () => exportComputers("\t", "xls"));
  document.getElementById("btn-comp-print").addEventListener("click", () => window.print());
  document.getElementById("btn-comp-copy").addEventListener("click", async () => {
    const rows = getFilteredComputers().map((h) => [h.situacao || "Novo", h.alias || h.hostname, h.classe || "DESKTOP", h.local_nome || "", h.logged_user || "", h.manufacturer || "", h.model || "", h.serial_number || ""].join("\t"));
    try {
      await navigator.clipboard.writeText(rows.join("\n"));
      showToast("Tabela copiada!");
    } catch {
      showToast("Falha ao copiar.");
    }
  });

  document.getElementById("filter-local").addEventListener("change", (e) => {
    state.filterLocal = e.target.value;
    state.currentPage = 1;
    renderHosts();
  });

  document.getElementById("comp-page-size").addEventListener("change", (e) => {
    state.pageSize = Number(e.target.value) || 25;
    state.currentPage = 1;
    renderHosts();
  });

  document.getElementById("comp-col-filters").querySelectorAll("input").forEach((inp) => {
    inp.addEventListener("input", (e) => {
      state.colFilters[e.target.dataset.col] = e.target.value;
      state.currentPage = 1;
      renderHosts();
    });
  });

  document.getElementById("hosts-select-all").addEventListener("change", (e) => {
    if (e.target.checked) getFilteredComputers().forEach((h) => state.selectedHostIds.add(h.id));
    else state.selectedHostIds.clear();
    renderHosts();
  });

  document.getElementById("btn-comp-batch-occ").addEventListener("click", () => {
    document.getElementById("occ-modal-title").textContent = `Ocorrência em Lote (${state.selectedHostIds.size} computador(es))`;
    document.getElementById("occ-modal").classList.add("open");
  });

  document.getElementById("occ-batch-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await api("/api/occurrences", {
      method: "POST",
      body: JSON.stringify({
        host_ids: [...state.selectedHostIds],
        tipo: document.getElementById("occ-tipo").value,
        titulo: document.getElementById("occ-titulo").value.trim(),
        descricao: document.getElementById("occ-descricao").value.trim(),
      }),
    });
    document.getElementById("occ-modal").classList.remove("open");
    document.getElementById("occ-titulo").value = "";
    document.getElementById("occ-descricao").value = "";
    showToast(`Ocorrência registrada em ${res.count} computador(es)!`);
  });

  document.getElementById("btn-asset-back").addEventListener("click", () => switchView("hosts"));
  document.getElementById("btn-asset-save").addEventListener("click", saveActiveAsset);
  document.getElementById("btn-asset-history").addEventListener("click", openHistoryModal);
  document.getElementById("btn-asset-print").addEventListener("click", () => window.print());

  document.getElementById("btn-start-scan").addEventListener("click", async () => {
    try {
      await api("/api/discovery/scan", {
        method: "POST",
        body: JSON.stringify({
          subnet: document.getElementById("scan-subnet").value.trim(),
          scan_ports: document.getElementById("scan-ports").checked,
        }),
      });
      showToast("Varredura iniciada...");
      await refreshDiscovery();
    } catch (err) {
      showToast(`Erro: ${err.message}`);
    }
  });

  document.getElementById("btn-rotate-token").addEventListener("click", async () => {
    if (!confirm("Gerar novo token?")) return;
    const res = await api("/api/settings/rotate-token", { method: "POST" });
    state.settings.agent_token = res.agent_token;
    renderAgentCommands();
    showToast("Novo token gerado!");
  });

  ["setting-server-url", "setting-group-name"].forEach((id) => document.getElementById(id).addEventListener("input", renderAgentCommands));
  const scanToggle = document.getElementById("setting-scan-local");
  if (scanToggle) scanToggle.addEventListener("change", renderAgentCommands);

  document.querySelectorAll("[data-copy-target]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(document.getElementById(btn.dataset.copyTarget).textContent);
        showToast("Comando copiado!");
      } catch {
        showToast("Selecione e copie manualmente.");
      }
    });
  });

  document.getElementById("btn-close-occ-modal").addEventListener("click", () => document.getElementById("occ-modal").classList.remove("open"));
  document.getElementById("btn-close-history-modal").addEventListener("click", () => document.getElementById("history-modal").classList.remove("open"));
  document.getElementById("btn-close-task-modal").addEventListener("click", () => document.getElementById("task-modal").classList.remove("open"));
  document.getElementById("btn-close-ri-modal").addEventListener("click", () => document.getElementById("remote-install-modal").classList.remove("open"));
  document.querySelectorAll(".modal-backdrop").forEach((m) => m.addEventListener("click", (e) => { if (e.target === m) m.classList.remove("open"); }));

  document.getElementById("disc-select-all").addEventListener("change", (e) => {
    const results = (state.discovery && state.discovery.results) || [];
    if (e.target.checked) {
      results.forEach((r) => state.selectedDiscoveryIps.add(r.ip_address));
    } else {
      state.selectedDiscoveryIps.clear();
    }
    renderDiscovery();
  });

  document.getElementById("btn-disc-remote-install").addEventListener("click", () => {
    openRemoteInstallModal([...state.selectedDiscoveryIps]);
  });

  document.getElementById("ri-method").addEventListener("change", (e) => {
    const method = e.target.value;
    document.getElementById("ri-creds-box").style.display = method === "command" ? "none" : "grid";
    document.getElementById("btn-ri-submit").textContent = method === "command" ? "Gerar Comando" : "Enviar Instalação";
  });

  let _riElapsedTimer = null;
  let _riPollTimer = null;
  const stopRiTimers = () => {
    if (_riElapsedTimer) { clearInterval(_riElapsedTimer); _riElapsedTimer = null; }
    if (_riPollTimer) { clearInterval(_riPollTimer); _riPollTimer = null; }
  };
  document.getElementById("btn-close-ri-modal").addEventListener("click", stopRiTimers);

  document.getElementById("remote-install-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    stopRiTimers();
    const method = document.getElementById("ri-method").value;
    const submitBtn = document.getElementById("btn-ri-submit");
    const box = document.getElementById("ri-results-box");
    const targetIps = [...state.selectedDiscoveryIps];
    const startTs = Date.now();
    const methodLabel = method === "ssh" ? "SSH" : method === "winrm" ? "WinRM / PowerShell" : "Geração de Comando";

    submitBtn.disabled = true;
    submitBtn.textContent = method === "command" ? "Gerando..." : "Enviando...";

    const renderRunning = () => {
      const secs = Math.floor((Date.now() - startTs) / 1000);
      const timerEl = document.getElementById("ri-elapsed-label");
      if (timerEl) timerEl.textContent = `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`;
    };

    box.innerHTML = `
      <div class="ri-status-banner">
        <span class="sg-spinner"></span>
        <div style="flex:1;">
          <strong>Execução iniciada via ${esc(methodLabel)}</strong>
          <div style="font-size:12px;color:var(--text-secondary);">Enviando comando para ${targetIps.length} host(s)... aguarde a confirmação do destino.</div>
        </div>
        <span class="badge badge-running mono" id="ri-elapsed-label">00:00</span>
      </div>
      ${targetIps.map((ip) => `
        <div class="panel" style="margin-bottom:8px;">
          <div class="panel-header" style="padding:8px 12px;">
            <strong class="mono">${esc(ip)}</strong>
            <span class="badge badge-running" style="display:inline-flex;align-items:center;gap:6px;"><span class="sg-spinner" style="width:10px;height:10px;border-width:1.5px;"></span>Executando...</span>
          </div>
        </div>
      `).join("")}
    `;
    _riElapsedTimer = setInterval(renderRunning, 1000);

    try {
      const res = await api("/api/discovery/remote-install", {
        method: "POST",
        body: JSON.stringify({
          targets: targetIps,
          method,
          username: document.getElementById("ri-username").value.trim(),
          password: document.getElementById("ri-password").value,
          server_url: (document.getElementById("setting-server-url")?.value || "").trim(),
          group_name: document.getElementById("ri-group").value.trim() || "Geral",
          scan_local: document.getElementById("ri-scan-local").checked,
        }),
      });
      if (_riElapsedTimer) { clearInterval(_riElapsedTimer); _riElapsedTimer = null; }
      const totalSecs = Math.max(1, Math.round((Date.now() - startTs) / 1000));
      document.getElementById("ri-password").value = "";

      const statusLabelMap = {
        success: "Executado com sucesso",
        failed: "Falhou",
        manual_required: "Ação manual",
        command_ready: "Comando pronto",
      };
      const items = res.results || [];
      const hasSuccess = items.some((x) => x.status === "success");
      const allFailed = items.length > 0 && items.every((x) => x.status === "failed");
      const allManual = items.length > 0 && items.every((x) => x.status === "manual_required");
      const allCommandReady = items.length > 0 && items.every((x) => x.status === "command_ready");

      const bannerClass = allFailed || allManual ? "warn" : "";
      const bannerTitle = allFailed
        ? "Finalizado com falhas"
        : allManual
        ? "Ação manual necessária"
        : hasSuccess
        ? "Instalação enviada com sucesso"
        : allCommandReady
        ? "Comandos prontos para copiar e executar"
        : "Envio concluído";

      box.innerHTML = `
        <div class="ri-status-banner ${bannerClass}">
          <strong>${bannerTitle} (${totalSecs}s)</strong>
          <span id="ri-heartbeat-status" style="margin-left:auto;font-size:12px;color:var(--text-secondary);"></span>
        </div>
      ` + items
        .map((it, idx) => {
          const bCls = it.status === "success" ? "badge-success" : it.status === "failed" ? "badge-offline" : it.status === "manual_required" ? "badge-warning" : "badge-info";
          const outId = `ri-out-${idx}`;
          const copyBtn = it.output
            ? `<button type="button" class="btn btn-sm" style="margin-top:6px;" onclick="navigator.clipboard.writeText(document.getElementById('${outId}').textContent).then(()=>showToast('Comando copiado!'))">Copiar</button>`
            : "";
          return `<div class="panel" style="margin-bottom:8px;">
            <div class="panel-header" style="padding:8px 12px;">
              <strong class="mono">${esc(it.ip)}</strong>
              <span class="badge ${bCls}">${esc(statusLabelMap[it.status] || it.status)}</span>
            </div>
            <div class="panel-body" style="padding:8px 12px;">
              <div style="font-size:12.5px;margin-bottom:6px;color:var(--text-secondary);">${esc(it.message)}</div>
              ${it.output ? `<div class="code-block" id="${outId}" style="font-size:11.5px;white-space:pre-wrap;">${esc(it.output)}</div>${copyBtn}` : ""}
            </div>
          </div>`;
        })
        .join("");

      showToast(
        allManual
          ? "Ação manual necessária — veja a mensagem no modal."
          : allCommandReady
          ? "Comandos gerados!"
          : hasSuccess
          ? "Instalação enviada! Aguardando agente..."
          : "Envio concluído — verifique o resultado."
      );

      // Monitora chegada do 1º heartbeat por até 90s em qualquer caso (exceto quando todos falharam)
      if (!allFailed) {
        const watchIps = new Set(items.filter((x) => x.status !== "failed").map((x) => x.ip));
        let attempts = 0;
        const hbEl = document.getElementById("ri-heartbeat-status");
        if (hbEl) hbEl.textContent = "Aguardando 1º heartbeat do agente...";
        _riPollTimer = setInterval(async () => {
          attempts += 1;
          try {
            await refreshDiscovery();
            const foundOnline = ((state.discovery && state.discovery.results) || []).filter((r) => watchIps.has(r.ip_address) && r.has_agent);
            const curHb = document.getElementById("ri-heartbeat-status");
            if (foundOnline.length >= watchIps.size) {
              if (curHb) curHb.innerHTML = `<span class="badge badge-success">Agente conectado!</span>`;
              showToast(`Agente conectado em ${foundOnline.map((x) => x.ip_address).join(", ")}!`);
              clearInterval(_riPollTimer);
              _riPollTimer = null;
            } else if (foundOnline.length > 0 && curHb) {
              curHb.textContent = `${foundOnline.length}/${watchIps.size} agente(s) conectado(s)...`;
            } else if (attempts >= 22) {
              if (curHb) curHb.textContent = "Sem heartbeat ainda (verifique a execução no host).";
              clearInterval(_riPollTimer);
              _riPollTimer = null;
            }
          } catch {}
        }, 4000);
      }
    } catch (err) {
      if (_riElapsedTimer) { clearInterval(_riElapsedTimer); _riElapsedTimer = null; }
      box.innerHTML = `<div class="ri-status-banner warn"><strong>Erro no envio:</strong> ${esc(err.message)}</div>`;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = method === "command" ? "Gerar Comando" : "Enviar Instalação";
    }
  });

  refreshAll();
  state.refreshTimer = setInterval(refreshAll, 15 * 60 * 1000);
  initFloatingHorizontalScroll();
});

// Barra de rolagem horizontal flutuante (acompanha qualquer tabela larga visível na tela)
function initFloatingHorizontalScroll() {
  if (document.getElementById("floating-hscroll")) return;
  const bar = document.createElement("div");
  bar.id = "floating-hscroll";
  bar.className = "floating-hscroll";
  const inner = document.createElement("div");
  inner.className = "floating-hscroll-inner";
  bar.appendChild(inner);
  document.body.appendChild(bar);

  let activeWrap = null;
  let syncing = false;

  const findVisibleWideTable = () => {
    const wraps = [...document.querySelectorAll(".view.active .table-wrap")];
    for (const w of wraps) {
      const rect = w.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (w.scrollWidth <= w.clientWidth + 4) continue;
      // Mostra apenas se a tabela está visível na tela e o rodapé dela ainda não está colado na janela
      if (rect.top < window.innerHeight - 24 && rect.bottom > 100) {
        return w;
      }
    }
    return null;
  };

  const syncBar = () => {
    const w = findVisibleWideTable();
    if (!w) {
      bar.classList.remove("visible");
      activeWrap = null;
      return;
    }
    const rect = w.getBoundingClientRect();
    // Esconde apenas quando a barra nativa do próprio wrapper já está totalmente visível
    if (rect.bottom <= window.innerHeight + 2) {
      bar.classList.remove("visible");
      activeWrap = null;
      return;
    }
    if (activeWrap !== w) {
      if (activeWrap) activeWrap.removeEventListener("scroll", onWrapScroll);
      activeWrap = w;
      activeWrap.addEventListener("scroll", onWrapScroll, { passive: true });
    }
    bar.style.left = `${Math.max(0, rect.left)}px`;
    bar.style.width = `${rect.width}px`;
    inner.style.width = `${w.scrollWidth}px`;
    bar.scrollLeft = w.scrollLeft;
    bar.classList.add("visible");
  };

  const onWrapScroll = () => {
    if (syncing || !activeWrap) return;
    syncing = true;
    bar.scrollLeft = activeWrap.scrollLeft;
    syncing = false;
  };

  bar.addEventListener("scroll", () => {
    if (syncing || !activeWrap) return;
    syncing = true;
    activeWrap.scrollLeft = bar.scrollLeft;
    syncing = false;
  }, { passive: true });

  window.addEventListener("scroll", syncBar, { passive: true });
  window.addEventListener("resize", syncBar, { passive: true });
  setInterval(syncBar, 400);
}
