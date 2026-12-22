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
  refreshTimer: null,
};

const VIEW_META = {
  overview: ["Visão Geral", "Inventário consolidado dos hosts monitorados e descoberta de rede."],
  hosts: ["Hosts & Inventário", "Hardware, sistema operacional, rede e softwares coletados pelos agentes."],
  discovery: ["Descoberta de Rede", "Localize dispositivos ativos na rede local (varredura do servidor ou enviada pelo agente)."],
  tasks: ["Tarefas & Deploy", "Execute scripts, atualizações e instalações de subsistemas remotamente nos hosts."],
  agent: ["Agente (MSI / Instalação)", "Baixe o instalador Windows .msi ou instale o agente nas máquinas da rede."],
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
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove("show"), 2600);
}

async function api(path, options = {}) {
  const opts = {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  };
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || `Erro HTTP ${res.status}`);
  }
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

// -------------------------
// Navegação
// -------------------------

function switchView(view) {
  state.currentView = view;
  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === view);
  });
  document.querySelectorAll(".view").forEach((v) => {
    v.classList.toggle("active", v.id === `view-${view}`);
  });
  const [title, sub] = VIEW_META[view] || VIEW_META.overview;
  document.getElementById("page-heading").textContent = title;
  document.getElementById("page-subtitle").textContent = sub;

  if (view === "agent") renderAgentCommands();
  if (view === "tasks") renderTaskChecklist();
  if (view === "discovery") refreshDiscovery();
}

// -------------------------
// Renderização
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
    alertsEl.innerHTML = ov.alerts
      .map(
        (a) => `
      <div class="alert-item">
        <div>
          <span class="dot ${a.severity === "critical" ? "dot-offline" : "dot-warn"}" style="margin-right:6px;"></span>
          <strong>${esc(a.host_name)}</strong>
          <span style="color:var(--text-secondary);margin-left:6px;">${esc(a.message)}</span>
        </div>
        <button class="btn btn-sm" onclick="openHostModal('${esc(a.host_id)}')">Inspecionar</button>
      </div>`
      )
      .join("");
  }

  const osEl = document.getElementById("overview-os");
  const osEntries = Object.entries(ov.os_breakdown || {});
  if (!osEntries.length) {
    osEl.innerHTML = `<div class="empty-state">Aguardando primeiro agente conectado.</div>`;
  } else {
    osEl.innerHTML = osEntries
      .map(
        ([name, count]) => `
      <div class="os-row">
        <span>${esc(name)}</span>
        <span class="badge badge-info">${count} host${count === 1 ? "" : "s"}</span>
      </div>`
      )
      .join("");
  }

  const tbody = document.getElementById("overview-hosts-tbody");
  if (!state.hosts.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state">Nenhum host registrado ainda. Vá em "Agente (Alunos)" para instalar nas máquinas.</td></tr>`;
    return;
  }

  tbody.innerHTML = state.hosts
    .slice(0, 8)
    .map(
      (h) => `
    <tr>
      <td><strong>${esc(h.alias || h.hostname)}</strong><div style="font-size:11.5px;color:var(--text-muted)">${esc(h.group_name)}</div></td>
      <td><div class="mono">${esc(h.ip_address || "-")}</div><div style="font-size:11.5px;color:var(--text-muted)">${esc(h.os_name)} ${esc(h.os_version)}</div></td>
      <td>${statusBadgeHtml(h.status)}</td>
      <td>${metricBarHtml(h.last_cpu_pct)}</td>
      <td>${metricBarHtml(h.last_ram_pct)}</td>
      <td>${metricBarHtml(h.last_disk_pct)}</td>
      <td><button class="btn btn-sm" onclick="openHostModal('${esc(h.id)}')">Detalhes</button></td>
    </tr>`
    )
    .join("");
}

function renderHosts() {
  const query = (document.getElementById("hosts-search").value || "").toLowerCase().trim();
  const statusFilter = document.getElementById("hosts-status-filter").value;

  const filtered = state.hosts.filter((h) => {
    if (statusFilter !== "all" && h.status !== statusFilter) return false;
    if (!query) return true;
    const hay = `${h.alias || ""} ${h.hostname} ${h.ip_address} ${h.group_name} ${h.os_name} ${h.mac_address}`.toLowerCase();
    return hay.includes(query);
  });

  const tbody = document.getElementById("hosts-tbody");
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="empty-state">Nenhum host corresponde aos filtros.</td></tr>`;
  } else {
    tbody.innerHTML = filtered
      .map(
        (h) => `
      <tr>
        <td><input type="checkbox" class="host-row-check" data-id="${esc(h.id)}" ${state.selectedHostIds.has(h.id) ? "checked" : ""}></td>
        <td><strong>${esc(h.alias || h.hostname)}</strong><div style="font-size:11.5px;color:var(--text-muted)">${esc(h.group_name)} · v${esc(h.agent_version || "1.0")}</div></td>
        <td><div class="mono">${esc(h.ip_address || "-")}</div><div class="mono" style="font-size:11px;color:var(--text-muted)">${esc(h.mac_address || "")}</div></td>
        <td>${esc(h.os_name)}<div style="font-size:11.5px;color:var(--text-muted)">${esc(h.arch || "")}</div></td>
        <td>${statusBadgeHtml(h.status)}</td>
        <td>${metricBarHtml(h.last_cpu_pct)}</td>
        <td>${metricBarHtml(h.last_ram_pct, h.ram_total_mb ? `${(h.ram_total_mb / 1024).toFixed(1)}G` : "")}</td>
        <td>${metricBarHtml(h.last_disk_pct, h.disk_total_gb ? `${h.disk_total_gb.toFixed(0)}G` : "")}</td>
        <td style="font-size:12px;color:var(--text-secondary)">${formatAge(h.seconds_since_seen)}</td>
        <td>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-sm" onclick="openHostModal('${esc(h.id)}')">Detalhes</button>
            <button class="btn btn-sm btn-danger" onclick="removeHost('${esc(h.id)}')">Remover</button>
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
  updateSelectionUi();
}

function updateSelectionUi() {
  const count = state.selectedHostIds.size;
  document.getElementById("selected-count-label").textContent = `${count} selecionado${count === 1 ? "" : "s"}`;
  document.getElementById("btn-deploy-selected").disabled = count === 0;
}

function renderDiscovery() {
  const d = state.discovery;
  if (!d) return;

  const subnetInput = document.getElementById("scan-subnet");
  if (!subnetInput.value && d.default_subnet) {
    subnetInput.value = d.default_subnet;
  }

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
  document.getElementById("discovery-count-badge").textContent = `${results.length} dispositivo${results.length === 1 ? "" : "s"}`;
  const tbody = document.getElementById("discovery-tbody");
  if (!results.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">Nenhum dispositivo descoberto ainda. Clique em "Iniciar Varredura".</td></tr>`;
    return;
  }

  tbody.innerHTML = results
    .map((r) => {
      const ports = (r.open_ports || []).length
        ? r.open_ports.map((p) => `<span class="badge badge-muted mono" style="margin-right:3px;">${p}</span>`).join("")
        : `<span style="color:var(--text-muted)">—</span>`;
      const agentHtml = r.has_agent
        ? `<button class="btn btn-sm" onclick="openHostModal('${esc(r.agent_host_id)}')">${statusBadgeHtml(r.agent_status)} ${esc(r.agent_hostname || "")}</button>`
        : `<button class="btn btn-sm" onclick="switchView('agent')">Sem agente · Instalar</button>`;
      return `
      <tr>
        <td class="mono"><strong>${esc(r.ip_address)}</strong></td>
        <td>${esc(r.hostname || "—")}</td>
        <td class="mono">${esc(r.mac_address || "—")}</td>
        <td>${r.latency_ms != null ? `${r.latency_ms} ms` : "—"}</td>
        <td>${ports}</td>
        <td>${agentHtml}</td>
      </tr>`;
    })
    .join("");
}

function renderTemplates() {
  const container = document.getElementById("task-templates");
  container.innerHTML = state.templates
    .map(
      (t) => `<button type="button" class="btn btn-sm" data-tpl="${esc(t.id)}" title="${esc(t.description)}">${esc(t.name)}</button>`
    )
    .join("");
  container.querySelectorAll("[data-tpl]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tpl = state.templates.find((x) => x.id === btn.dataset.tpl);
      if (!tpl) return;
      document.getElementById("task-title").value = tpl.name;
      document.getElementById("task-shell").value = tpl.shell;
      document.getElementById("task-command").value = tpl.command;
      showToast(`Template aplicado: ${tpl.name}`);
    });
  });
}

function renderTaskChecklist() {
  const el = document.getElementById("task-hosts-checklist");
  if (!state.hosts.length) {
    el.innerHTML = `<span style="color:var(--text-muted);font-size:12.5px;">Nenhum host cadastrado ainda.</span>`;
    return;
  }
  el.innerHTML = state.hosts
    .map((h) => {
      const checked = state.selectedHostIds.has(h.id);
      return `
      <label class="host-chip ${checked ? "selected" : ""}">
        <input type="checkbox" value="${esc(h.id)}" ${checked ? "checked" : ""}>
        <span class="dot ${h.status === "online" ? "dot-online" : "dot-offline"}"></span>
        <span>${esc(h.alias || h.hostname)}</span>
      </label>`;
    })
    .join("");
  el.querySelectorAll("input[type=checkbox]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const id = e.target.value;
      if (e.target.checked) state.selectedHostIds.add(id);
      else state.selectedHostIds.delete(id);
      e.target.closest(".host-chip").classList.toggle("selected", e.target.checked);
      updateSelectionUi();
    });
  });
}

function renderTasks() {
  const tbody = document.getElementById("tasks-tbody");
  if (!state.tasks.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state">Nenhuma tarefa enviada ainda.</td></tr>`;
    return;
  }
  tbody.innerHTML = state.tasks
    .map(
      (t) => `
    <tr>
      <td><strong>${esc(t.title)}</strong><div class="mono" style="color:var(--text-muted);max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(t.command)}</div></td>
      <td>${esc(t.host_name || t.host_id)}<div class="mono" style="font-size:11px;color:var(--text-muted)">${esc(t.host_ip || "")}</div></td>
      <td><span class="badge badge-muted mono">${esc(t.shell)}</span></td>
      <td>${statusBadgeHtml(t.status)}</td>
      <td class="mono">${t.exit_code ?? "—"}</td>
      <td style="font-size:12px;color:var(--text-secondary)">${formatTime(t.created_at)}</td>
      <td><button class="btn btn-sm" onclick="openTaskModal('${esc(t.id)}')">Ver Saída</button></td>
    </tr>`
    )
    .join("");
}

function renderAgentCommands() {
  const urlEl = document.getElementById("setting-server-url");
  const tokenEl = document.getElementById("setting-agent-token");
  const groupEl = document.getElementById("setting-group-name");
  const scanEl = document.getElementById("setting-scan-local");

  const serverUrl = (urlEl.value || state.settings?.server_url || window.location.origin).replace(/\/+$/, "");
  const token = state.settings?.agent_token || "";
  const group = (groupEl.value || "Geral").trim();
  const scanLocal = scanEl && scanEl.checked ? "true" : "false";

  if (!urlEl.value && state.settings?.server_url) urlEl.value = state.settings.server_url;
  tokenEl.value = token;

  const msiEl = document.getElementById("cmd-msi");
  if (msiEl) {
    msiEl.textContent =
      `msiexec /i SonarGridAgent.msi /qn SERVER_URL="${serverUrl}" AGENT_TOKEN="${token}" GROUP_NAME="${group}" SCAN_LOCAL="${scanLocal}"`;
  }

  document.getElementById("cmd-linux").textContent =
    `curl -sSL ${serverUrl}/download/install_linux.sh | sudo bash -s -- "${serverUrl}" "${token}" "${group}"`;

  document.getElementById("cmd-windows").textContent =
    `irm "${serverUrl}/download/install_windows.ps1" -OutFile install_windows.ps1; .\\install_windows.ps1 -ServerUrl "${serverUrl}" -Token "${token}" -Group "${group}"`;
}

// -------------------------
// Gráficos SVG nativos
// -------------------------

function buildSparklineSvg(values, color) {
  const w = 260;
  const h = 68;
  if (!values.length) {
    return `<div style="height:${h}px;display:grid;place-items:center;color:var(--text-muted);font-size:11.5px;">Sem histórico</div>`;
  }
  const pad = 4;
  const pts = values.map((v, i) => {
    const x = values.length === 1 ? w / 2 : (i / (values.length - 1)) * (w - pad * 2) + pad;
    const clamped = Math.max(0, Math.min(100, Number(v) || 0));
    const y = h - pad - (clamped / 100) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const areaPts = `${pad},${h - pad} ${pts.join(" ")} ${w - pad},${h - pad}`;
  return `
    <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" aria-hidden="true">
      <line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" stroke="rgba(255,255,255,0.06)" stroke-dasharray="3,3" />
      <polygon points="${areaPts}" fill="${color}" fill-opacity="0.14" />
      <polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
    </svg>
  `;
}

// -------------------------
// Modais e Ações
// -------------------------

async function openHostModal(hostId) {
  const modal = document.getElementById("host-modal");
  const body = document.getElementById("host-modal-body");
  modal.classList.add("open");
  body.innerHTML = `<div class="empty-state">Carregando detalhes do host...</div>`;

  try {
    const [host, metricsRes] = await Promise.all([
      api(`/api/hosts/${encodeURIComponent(hostId)}`),
      api(`/api/hosts/${encodeURIComponent(hostId)}/metrics?limit=50`),
    ]);
    const metrics = metricsRes.metrics || [];
    document.getElementById("host-modal-title").textContent = `${host.alias || host.hostname} (${host.ip_address || "sem IP"})`;

    const cpuSeries = metrics.map((m) => m.cpu_pct);
    const ramSeries = metrics.map((m) => m.ram_pct);
    const diskSeries = metrics.map((m) => m.disk_pct);
    const inv = host.inventory || {};
    const disks = inv.disks || [];
    const ifaces = inv.interfaces || [];
    const softwares = inv.installed_software || [];
    const services = inv.running_services || [];

    const disksHtml = disks.length
      ? `<div class="table-wrap"><table><thead><tr><th>Dispositivo</th><th>Ponto</th><th>FS</th><th>Usado / Total</th><th>Uso</th></tr></thead><tbody>${disks
          .map(
            (d) =>
              `<tr><td class="mono">${esc(d.device)}</td><td class="mono">${esc(d.mountpoint)}</td><td>${esc(d.fstype || "-")}</td><td>${Number(d.used_gb || 0).toFixed(1)} / ${Number(d.total_gb || 0).toFixed(1)} GB</td><td>${metricBarHtml(d.percent)}</td></tr>`
          )
          .join("")}</tbody></table></div>`
      : `<div class="empty-state">Sem detalhes de partições.</div>`;

    const ifacesHtml = ifaces.length
      ? `<div class="table-wrap"><table><thead><tr><th>Interface</th><th>IPv4</th><th>Máscara</th><th>MAC</th><th>Status</th></tr></thead><tbody>${ifaces
          .map(
            (i) =>
              `<tr><td><strong>${esc(i.name)}</strong></td><td class="mono">${esc(i.ip || "-")}</td><td class="mono">${esc(i.netmask || "-")}</td><td class="mono">${esc(i.mac || "-")}</td><td>${statusBadgeHtml(i.is_up ? "online" : "offline")}</td></tr>`
          )
          .join("")}</tbody></table></div>`
      : `<div class="empty-state">Sem interfaces registradas.</div>`;

    const renderSwRows = (list) =>
      list.length
        ? list
            .map(
              (s) =>
                `<tr><td><strong>${esc(s.name)}</strong></td><td class="mono">${esc(s.version || "-")}</td><td style="color:var(--text-secondary)">${esc(s.publisher || "-")}</td></tr>`
            )
            .join("")
        : `<tr><td colspan="3" class="empty-state">Nenhum software encontrado.</td></tr>`;

    const remoteCmdPanel = state.config.enable_remote_tasks
      ? `
      <div class="panel" style="margin-bottom:0;">
        <div class="panel-header"><h3 class="panel-title">Comando Rápido neste Host</h3></div>
        <div class="panel-body">
          <div class="form-grid" style="margin-bottom:10px;">
            <div class="field"><label>Título</label><input class="input" id="quick-cmd-title" value="Diagnóstico rápido"></div>
            <div class="field">
              <label>Shell</label>
              <select class="select" id="quick-cmd-shell">
                <option value="auto">Auto</option>
                <option value="bash">Bash</option>
                <option value="powershell">PowerShell</option>
                <option value="cmd">CMD</option>
              </select>
            </div>
          </div>
          <textarea class="textarea" id="quick-cmd-text" placeholder="Ex: uname -a ou Get-ComputerInfo"></textarea>
          <div style="display:flex;justify-content:flex-end;margin-top:10px;">
            <button class="btn btn-primary btn-sm" id="btn-send-quick-cmd">Enviar para ${esc(host.alias || host.hostname)}</button>
          </div>
        </div>
      </div>`
      : "";

    body.innerHTML = `
      <div class="charts-grid">
        <div class="chart-card">
          <div class="chart-title"><span>CPU</span><strong>${host.last_cpu_pct.toFixed(1)}%</strong></div>
          ${buildSparklineSvg(cpuSeries, "#38bdf8")}
        </div>
        <div class="chart-card">
          <div class="chart-title"><span>Memória RAM</span><strong>${host.last_ram_pct.toFixed(1)}%</strong></div>
          ${buildSparklineSvg(ramSeries, "#10b981")}
        </div>
        <div class="chart-card">
          <div class="chart-title"><span>Disco</span><strong>${host.last_disk_pct.toFixed(1)}%</strong></div>
          ${buildSparklineSvg(diskSeries, "#f59e0b")}
        </div>
      </div>

      <div class="info-grid">
        <div class="info-box"><span>Status</span><strong>${host.status.toUpperCase()} (${formatAge(host.seconds_since_seen)})</strong></div>
        <div class="info-box"><span>Sistema</span><strong>${esc(host.os_name)} ${esc(host.os_version)} (${esc(host.arch)})</strong></div>
        <div class="info-box"><span>Fabricante / Modelo</span><strong>${esc([host.manufacturer, host.model].filter(Boolean).join(" ") || "-")}</strong></div>
        <div class="info-box"><span>Nº de Série / BIOS</span><strong class="mono">${esc(host.serial_number || "-")}</strong></div>
        <div class="info-box"><span>Domínio / Workgroup</span><strong>${esc(host.domain || "-")}</strong></div>
        <div class="info-box"><span>Usuário Logado</span><strong>${esc(host.logged_user || "-")}</strong></div>
        <div class="info-box"><span>CPU</span><strong>${esc(host.cpu_model || "-")} (${host.cpu_cores} cores)</strong></div>
        <div class="info-box"><span>RAM Total</span><strong>${(host.ram_total_mb / 1024).toFixed(2)} GB</strong></div>
        <div class="info-box"><span>Disco Total</span><strong>${host.disk_total_gb.toFixed(1)} GB</strong></div>
        <div class="info-box"><span>MAC Address</span><strong class="mono">${esc(host.mac_address || "-")}</strong></div>
        <div class="info-box"><span>Uptime</span><strong>${formatUptime(host.uptime_seconds)}</strong></div>
        <div class="info-box"><span>Softwares Coletados</span><strong>${host.software_count || softwares.length}</strong></div>
      </div>

      <div class="panel" style="margin-bottom:14px;">
        <div class="panel-header"><h3 class="panel-title">Identificação</h3></div>
        <div class="panel-body">
          <div class="form-grid" style="margin-bottom:10px;">
            <div class="field"><label>Apelido</label><input class="input" id="edit-alias" value="${esc(host.alias || "")}" placeholder="Ex: PC-05"></div>
            <div class="field"><label>Grupo / Organização</label><input class="input" id="edit-group" value="${esc(host.group_name || "")}"></div>
          </div>
          <button class="btn btn-sm btn-primary" id="btn-save-host-meta">Salvar Identificação</button>
        </div>
      </div>

      <div class="panel" style="margin-bottom:14px;">
        <div class="panel-header"><h3 class="panel-title">Partições de Disco (${disks.length})</h3></div>
        ${disksHtml}
      </div>

      <div class="panel" style="margin-bottom:14px;">
        <div class="panel-header"><h3 class="panel-title">Interfaces de Rede (${ifaces.length})</h3></div>
        ${ifacesHtml}
      </div>

      <div class="panel" style="margin-bottom:14px;">
        <div class="panel-header">
          <h3 class="panel-title">Softwares Instalados (${softwares.length})</h3>
          <input type="search" class="input" id="host-sw-search" placeholder="Filtrar software..." style="width:200px;padding:5px 9px;">
        </div>
        <div class="table-wrap" style="max-height:240px;overflow-y:auto;">
          <table><thead><tr><th>Nome</th><th>Versão</th><th>Fabricante / Publicador</th></tr></thead>
          <tbody id="host-sw-tbody">${renderSwRows(softwares)}</tbody></table>
        </div>
      </div>

      <div class="panel" style="margin-bottom:${remoteCmdPanel ? "14px" : "0"};">
        <div class="panel-header"><h3 class="panel-title">Serviços em Execução (${services.length})</h3></div>
        <div class="table-wrap" style="max-height:190px;overflow-y:auto;">
          <table><thead><tr><th>Serviço</th><th>Descrição</th><th>Status</th></tr></thead>
          <tbody>${
            services.length
              ? services
                  .map(
                    (s) =>
                      `<tr><td class="mono">${esc(s.name)}</td><td style="color:var(--text-secondary)">${esc(s.display_name || "-")}</td><td><span class="badge badge-online">${esc(s.status || "running")}</span></td></tr>`
                  )
                  .join("")
              : `<tr><td colspan="3" class="empty-state">Sem serviços coletados.</td></tr>`
          }</tbody></table>
        </div>
      </div>

      ${remoteCmdPanel}
    `;

    const swSearchEl = document.getElementById("host-sw-search");
    if (swSearchEl) {
      swSearchEl.addEventListener("input", (e) => {
        const q = (e.target.value || "").toLowerCase().trim();
        const filtered = q
          ? softwares.filter((s) => `${s.name} ${s.version} ${s.publisher}`.toLowerCase().includes(q))
          : softwares;
        document.getElementById("host-sw-tbody").innerHTML = renderSwRows(filtered);
      });
    }

    document.getElementById("btn-save-host-meta").onclick = async () => {
      await api(`/api/hosts/${encodeURIComponent(host.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          alias: document.getElementById("edit-alias").value,
          group_name: document.getElementById("edit-group").value,
        }),
      });
      showToast("Host atualizado com sucesso.");
      await refreshAll();
    };

    const quickBtn = document.getElementById("btn-send-quick-cmd");
    if (quickBtn) {
      quickBtn.onclick = async () => {
        const cmd = document.getElementById("quick-cmd-text").value.trim();
        if (!cmd) return showToast("Digite um comando.");
        await api("/api/tasks", {
          method: "POST",
          body: JSON.stringify({
            host_ids: [host.id],
            title: document.getElementById("quick-cmd-title").value.trim() || "Comando rápido",
            shell: document.getElementById("quick-cmd-shell").value,
            command: cmd,
          }),
        });
        showToast("Tarefa enviada para a fila do agente!");
        modal.classList.remove("open");
        switchView("tasks");
        await refreshAll();
      };
    }
  } catch (e) {
    body.innerHTML = `<div class="empty-state">Erro ao carregar: ${esc(e.message)}</div>`;
  }
}

function openTaskModal(taskId) {
  const t = state.tasks.find((x) => x.id === taskId);
  if (!t) return;
  document.getElementById("task-modal-title").textContent = t.title;
  document.getElementById("task-modal-body").innerHTML = `
    <div class="info-grid">
      <div class="info-box"><span>Host</span><strong>${esc(t.host_name || t.host_id)}</strong></div>
      <div class="info-box"><span>Status</span><strong>${esc(t.status)} (exit: ${t.exit_code ?? "—"})</strong></div>
      <div class="info-box"><span>Shell</span><strong class="mono">${esc(t.shell)}</strong></div>
      <div class="info-box"><span>Finalizada em</span><strong>${formatTime(t.finished_at)}</strong></div>
    </div>
    <div class="field" style="margin-bottom:12px;">
      <label>Comando Executado</label>
      <div class="code-block">${esc(t.command)}</div>
    </div>
    <div class="field" style="margin-bottom:12px;">
      <label>Saída Padrão (stdout)</label>
      <div class="code-block">${esc(t.stdout || "(vazio)")}</div>
    </div>
    <div class="field">
      <label>Erros (stderr)</label>
      <div class="code-block">${esc(t.stderr || "(vazio)")}</div>
    </div>
  `;
  document.getElementById("task-modal").classList.add("open");
}

async function removeHost(hostId) {
  if (!confirm("Remover este host e seu histórico de métricas?")) return;
  try {
    await api(`/api/hosts/${encodeURIComponent(hostId)}`, { method: "DELETE" });
    state.selectedHostIds.delete(hostId);
    showToast("Host removido.");
    await refreshAll();
  } catch (e) {
    showToast(`Erro: ${e.message}`);
  }
}

// -------------------------
// Carregamento de dados
// -------------------------

async function refreshDiscovery() {
  try {
    state.discovery = await api("/api/discovery");
    renderDiscovery();
  } catch {}
}

async function refreshAll() {
  try {
    const [cfg, ov, hostsRes, tasksRes, tplRes, settingsRes] = await Promise.all([
      api("/api/config").catch(() => ({ mode: "inventory", enable_remote_tasks: false })),
      api("/api/overview"),
      api("/api/hosts"),
      api("/api/tasks?limit=100"),
      state.templates.length ? Promise.resolve({ templates: state.templates }) : api("/api/templates"),
      api("/api/settings"),
    ]);

    state.config = cfg;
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

    state.overview = ov;
    state.hosts = hostsRes.hosts || [];
    state.tasks = tasksRes.tasks || [];
    state.templates = tplRes.templates || [];
    state.settings = settingsRes;

    // Limpa IDs selecionados que não existem mais
    const validIds = new Set(state.hosts.map((h) => h.id));
    for (const id of [...state.selectedHostIds]) {
      if (!validIds.has(id)) state.selectedHostIds.delete(id);
    }

    renderOverview();
    renderHosts();
    renderTemplates();
    renderTaskChecklist();
    renderTasks();
    renderAgentCommands();

    if (state.currentView === "discovery" || state.discovery?.scan_running) {
      await refreshDiscovery();
    }

    document.getElementById("last-refresh-label").textContent =
      `Atualizado às ${new Date().toLocaleTimeString("pt-BR")}`;
  } catch (e) {
    showToast(`Falha ao atualizar: ${e.message}`);
  }
}

// -------------------------
// Inicialização e eventos
// -------------------------

document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  document.querySelectorAll("[data-goto]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.goto));
  });

  document.getElementById("btn-refresh").addEventListener("click", () => refreshAll());
  document.getElementById("btn-refresh-tasks").addEventListener("click", () => refreshAll());
  document.getElementById("btn-quick-task").addEventListener("click", () => switchView("tasks"));

  document.getElementById("hosts-search").addEventListener("input", renderHosts);
  document.getElementById("hosts-status-filter").addEventListener("change", renderHosts);

  document.getElementById("hosts-select-all").addEventListener("change", (e) => {
    if (e.target.checked) state.hosts.forEach((h) => state.selectedHostIds.add(h.id));
    else state.selectedHostIds.clear();
    renderHosts();
  });

  document.getElementById("btn-deploy-selected").addEventListener("click", () => {
    switchView("tasks");
    renderTaskChecklist();
  });

  document.getElementById("btn-select-all-online").addEventListener("click", () => {
    state.selectedHostIds.clear();
    state.hosts.filter((h) => h.status === "online").forEach((h) => state.selectedHostIds.add(h.id));
    renderTaskChecklist();
    updateSelectionUi();
  });

  document.getElementById("task-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const hostIds = [...state.selectedHostIds];
    if (!hostIds.length) return showToast("Selecione pelo menos um host alvo.");
    try {
      const res = await api("/api/tasks", {
        method: "POST",
        body: JSON.stringify({
          host_ids: hostIds,
          title: document.getElementById("task-title").value.trim(),
          shell: document.getElementById("task-shell").value,
          command: document.getElementById("task-command").value,
          timeout_seconds: Number(document.getElementById("task-timeout").value) || 120,
        }),
      });
      showToast(`${res.count} tarefa(s) enviada(s) para a fila!`);
      document.getElementById("task-command").value = "";
      await refreshAll();
    } catch (err) {
      showToast(`Erro: ${err.message}`);
    }
  });

  document.getElementById("btn-start-scan").addEventListener("click", async () => {
    const subnet = document.getElementById("scan-subnet").value.trim();
    const scanPorts = document.getElementById("scan-ports").checked;
    try {
      await api("/api/discovery/scan", {
        method: "POST",
        body: JSON.stringify({ subnet, scan_ports: scanPorts }),
      });
      showToast("Varredura de rede iniciada...");
      await refreshDiscovery();
    } catch (err) {
      showToast(`Erro: ${err.message}`);
    }
  });

  document.getElementById("btn-rotate-token").addEventListener("click", async () => {
    if (!confirm("Gerar novo token? Os agentes já instalados precisarão ser atualizados com o novo token.")) return;
    try {
      const res = await api("/api/settings/rotate-token", { method: "POST" });
      state.settings.agent_token = res.agent_token;
      renderAgentCommands();
      showToast("Novo token gerado com sucesso!");
    } catch (err) {
      showToast(`Erro: ${err.message}`);
    }
  });

  ["setting-server-url", "setting-group-name"].forEach((id) => {
    document.getElementById(id).addEventListener("input", renderAgentCommands);
  });
  const scanToggle = document.getElementById("setting-scan-local");
  if (scanToggle) scanToggle.addEventListener("change", renderAgentCommands);

  document.querySelectorAll("[data-copy-target]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const txt = document.getElementById(btn.dataset.copyTarget).textContent;
      try {
        await navigator.clipboard.writeText(txt);
        showToast("Comando copiado!");
      } catch {
        showToast("Selecione e copie manualmente.");
      }
    });
  });

  document.getElementById("btn-close-host-modal").addEventListener("click", () => {
    document.getElementById("host-modal").classList.remove("open");
  });
  document.getElementById("btn-close-task-modal").addEventListener("click", () => {
    document.getElementById("task-modal").classList.remove("open");
  });
  document.querySelectorAll(".modal-backdrop").forEach((m) => {
    m.addEventListener("click", (e) => {
      if (e.target === m) m.classList.remove("open");
    });
  });

  refreshAll();
  state.refreshTimer = setInterval(refreshAll, 5000);
});
