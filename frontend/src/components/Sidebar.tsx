import { useState } from "react";
import {
  ArrowUpCircle,
  BarChart3,
  Building2,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Globe,
  KeyRound,
  LayoutGrid,
  LogOut,
  Monitor,
  Package,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import sonargridIcon from "../assets/sonargrid-icon.svg";
import type {
  CustomReportTemplate,
  DiscoveryIssueFilter,
  DiscoveryStatusFilter,
  SoftwareCategoryFilter,
  ViewId,
} from "../types";

export interface DiscoveryCounts {
  all: number;
  last7d: number;
  last24h: number;
  never_scanned_os: number;
  dns_error: number;
  access_denied: number;
  offline_firewall: number;
  other_issue: number;
}

interface SidebarProps {
  currentView: ViewId;
  onSelect: (view: ViewId) => void;
  showTasks: boolean;
  isSuperadmin?: boolean;
  tenantName?: string;
  lastRefresh: string;
  authEnforced?: boolean;
  setupRequired?: boolean;
  username?: string;
  onOpenPasswordModal?: () => void;
  onLogout?: () => void;
  // Nova Interface toggle
  uiMode: "classic" | "v2";
  onToggleUiMode: () => void;
  // v2 props
  softwareCategory?: SoftwareCategoryFilter;
  onSelectSoftwareCategory?: (cat: SoftwareCategoryFilter) => void;
  discoveryCounts?: DiscoveryCounts;
  discoveryStatusFilter?: DiscoveryStatusFilter;
  discoveryIssueFilter?: DiscoveryIssueFilter;
  onSelectDiscoveryStatus?: (s: DiscoveryStatusFilter) => void;
  onSelectDiscoveryIssue?: (issue: DiscoveryIssueFilter) => void;
  onDiscoveryPing?: () => void;
  onDiscoveryExport?: (fmt: "xls" | "csv" | "xml") => void;
  reportTemplates?: CustomReportTemplate[];
  selectedReportId?: string | null;
  onSelectReport?: (id: string | null) => void;
  onDeleteReport?: (id: string, name: string) => void;
  // Add-ons
  addonsCount?: number;
  selectedAddonId?: string;
  onSelectAddon?: (addonId: string) => void;
  unreadTicketsCount?: number;
}

const SW_CATS: { id: SoftwareCategoryFilter; label: string }[] = [
  { id: "all", label: "Todos os softwares" },
  { id: "windows", label: "Softwares Windows" },
  { id: "linux", label: "Softwares Linux" },
  { id: "mac", label: "Softwares Apple Mac" },
  { id: "android", label: "Apps Android" },
  { id: "antivirus", label: "Antivírus detectados" },
  { id: "os", label: "Sistemas Operacionais" },
  { id: "sql", label: "Servidores SQL" },
];

export function Sidebar({
  currentView,
  onSelect,
  showTasks,
  isSuperadmin = false,
  tenantName,
  lastRefresh,
  authEnforced,
  setupRequired,
  username,
  onOpenPasswordModal,
  onLogout,
  uiMode,
  onToggleUiMode,
  softwareCategory = "all",
  onSelectSoftwareCategory,
  discoveryCounts,
  discoveryStatusFilter = "all",
  discoveryIssueFilter = "",
  onSelectDiscoveryStatus,
  onSelectDiscoveryIssue,
  onDiscoveryPing,
  onDiscoveryExport,
  reportTemplates = [],
  selectedReportId = null,
  onSelectReport,
  onDeleteReport,
  addonsCount = 0,
  selectedAddonId = "security_compliance",
  onSelectAddon,
  unreadTicketsCount = 0,
}: SidebarProps) {
  const [openComputers, setOpenComputers] = useState(false);
  const [openSoftware, setOpenSoftware] = useState(false);
  const [openDiscovery, setOpenDiscovery] = useState(false);
  const [openDiscReportOpts, setOpenDiscReportOpts] = useState(false);
  const [openDiscStatus, setOpenDiscStatus] = useState(false);
  const [openDiscIssues, setOpenDiscIssues] = useState(false);
  const [openReports, setOpenReports] = useState(false);
  const [openAddons, setOpenAddons] = useState(false);

  const items: { id: ViewId; label: string; icon: typeof LayoutGrid; hidden?: boolean }[] = [
    { id: "overview", label: "Visão Geral", icon: LayoutGrid },
    { id: "dashboard", label: "Dashboard", icon: BarChart3 },
    { id: "hosts", label: "Computadores", icon: Monitor },
    { id: "updates", label: "Update", icon: ArrowUpCircle },
    { id: "discovery", label: "Descoberta de Rede", icon: Globe },
    {
      id: "addons",
      label:
        unreadTicketsCount > 0
          ? `Add-ons (${unreadTicketsCount} novo)`
          : addonsCount > 0
            ? `Add-ons (${addonsCount})`
            : "Add-ons & Módulos",
      icon: Sparkles,
    },
    { id: "tasks", label: "Tarefas & Deploy", icon: Terminal, hidden: !showTasks },
    { id: "agent", label: "Agente (MSI / APK)", icon: Download },
    { id: "admin", label: "Administração", icon: Building2, hidden: !isSuperadmin },
  ];

  const isActive = (id: ViewId) =>
    currentView === id || (currentView === "asset" && id === "hosts");

  const btnCls = (active: boolean) =>
    `relative flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition text-left ${
      active
        ? "border border-emerald-500/25 bg-emerald-500/12 font-semibold text-emerald-400 before:absolute before:bottom-1.5 before:left-0 before:top-1.5 before:w-[3px] before:rounded-r before:bg-emerald-500"
        : "border border-transparent text-slate-400 hover:bg-sg-surface hover:text-slate-100"
    }`;

  return (
    <aside className="no-print flex flex-col border-b border-slate-800/80 bg-sg-sidebar p-4 lg:sticky lg:top-0 lg:h-screen lg:w-68 lg:shrink-0 lg:overflow-y-auto lg:border-b-0 lg:border-r">
      <div className="mb-4 flex items-center gap-3 px-1">
        <div className="h-10 w-10 shrink-0 overflow-hidden rounded-xl shadow-[0_4px_14px_rgba(2,8,20,0.5)]">
          <img src={sonargridIcon} alt="SonarGrid" width={40} height={40} className="block h-10 w-10" />
        </div>
        <div className="min-w-0">
          <div className="text-[17px] font-bold leading-tight tracking-tight text-[#edf4fc]">
            Sonar<span className="text-emerald-500">Grid</span>
          </div>
          <div className="truncate text-[11px] text-slate-400">
            {isSuperadmin ? "Varredura & Inventário" : tenantName || "Portal do Cliente"}
          </div>
        </div>
      </div>

      {/* Toggle Button: Nova Interface / Interface Clássica */}
      <button
        type="button"
        onClick={onToggleUiMode}
        className={`mb-4 flex w-full items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
          uiMode === "v2"
            ? "border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
            : "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
        }`}
      >
        {uiMode === "v2" ? (
          <>
            <RotateCcw size={14} /> Voltar à Interface Clássica
          </>
        ) : (
          <>
            <Sparkles size={14} /> Nova Interface (Beta)
          </>
        )}
      </button>

      <nav className="flex flex-1 flex-row flex-wrap gap-1 lg:flex-col lg:flex-nowrap">
        {uiMode === "classic" ? (
          items
            .filter((i) => !i.hidden)
            .map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect(item.id)}
                  className={btnCls(isActive(item.id))}
                >
                  <Icon size={17} />
                  <span>{item.label}</span>
                </button>
              );
            })
        ) : (
          <>
            <button type="button" onClick={() => onSelect("overview")} className={btnCls(isActive("overview"))}>
              <LayoutGrid size={17} />
              <span>Visão Geral</span>
            </button>

            <button type="button" onClick={() => onSelect("dashboard")} className={btnCls(isActive("dashboard"))}>
              <BarChart3 size={17} />
              <span className="flex-1">Dashboard</span>
              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">Editável</span>
            </button>

            {/* COMPUTADORES com SOFTWARE dentro (1 clique expand/collapse) */}
            <div className="w-full">
              <button
                type="button"
                onClick={() => {
                  onSelect("hosts");
                  setOpenComputers((v) => !v);
                }}
                className={btnCls(currentView === "hosts" || currentView === "asset" || currentView === "software")}
              >
                <Monitor size={17} />
                <span className="flex-1">Computadores</span>
                {openComputers ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
              {openComputers && (
                <div className="ml-3 mt-1 space-y-1 border-l border-slate-800 pl-2.5">
                  <button
                    type="button"
                    onClick={() => onSelect("hosts")}
                    className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition ${
                      currentView === "hosts" || currentView === "asset"
                        ? "bg-slate-800/80 font-semibold text-white"
                        : "text-slate-400 hover:bg-slate-800/40 hover:text-slate-100"
                    }`}
                  >
                    <Monitor size={13} />
                    <span>Ativos / Computadores</span>
                  </button>

                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        onSelect("software");
                        setOpenSoftware((v) => !v);
                      }}
                      className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs font-medium transition ${
                        currentView === "software"
                          ? "bg-emerald-500/12 text-emerald-300"
                          : "text-slate-400 hover:bg-slate-800/40 hover:text-slate-100"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <Package size={13} /> Software
                      </span>
                      {openSoftware ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </button>
                    {openSoftware && (
                      <div className="ml-2 mt-0.5 space-y-0.5 border-l border-slate-800/80 pl-2">
                        {SW_CATS.map((cat) => (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() => {
                              onSelectSoftwareCategory?.(cat.id);
                              onSelect("software");
                            }}
                            className={`block w-full rounded px-2 py-1 text-left text-[11px] transition ${
                              currentView === "software" && softwareCategory === cat.id
                                ? "bg-emerald-500/15 font-semibold text-emerald-300"
                                : "text-slate-400 hover:bg-slate-800/40 hover:text-slate-200"
                            }`}
                          >
                            {cat.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* UPDATE (Fabricante ou File Server Local) */}
            <button type="button" onClick={() => onSelect("updates")} className={btnCls(isActive("updates"))}>
              <ArrowUpCircle size={17} />
              <span>Update</span>
            </button>

            {/* DESCOBERTA DE REDE com os 3 grupos recolhíveis em 1 clique */}
            <div className="w-full">
              <button
                type="button"
                onClick={() => {
                  onSelect("discovery");
                  setOpenDiscovery((v) => !v);
                }}
                className={btnCls(isActive("discovery"))}
              >
                <Globe size={17} />
                <span className="flex-1">Descoberta de Rede</span>
                {openDiscovery ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
              {openDiscovery && (
                <div className="ml-3 mt-1 space-y-1.5 border-l border-slate-800 pl-2.5 text-[11px]">
                  {/* Grupo 1: Opções de Relatório */}
                  <div>
                    <button
                      type="button"
                      onClick={() => setOpenDiscReportOpts((v) => !v)}
                      className="flex w-full items-center justify-between px-1.5 py-1 font-semibold uppercase tracking-wide text-slate-300 hover:text-white"
                    >
                      <span>Opções de Relatório</span>
                      {openDiscReportOpts ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </button>
                    {openDiscReportOpts && (
                      <div className="mt-0.5 space-y-0.5 pl-1">
                        <button
                          type="button"
                          onClick={() => {
                            onSelect("discovery");
                            onDiscoveryPing?.();
                          }}
                          className="flex w-full items-center justify-between rounded px-2 py-1 text-slate-400 hover:bg-slate-800/50 hover:text-emerald-300"
                        >
                          <span className="flex items-center gap-1.5">
                            <Zap size={12} /> Ping nos ativos
                          </span>
                          <span className="text-[10px] text-emerald-400">Testar</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDiscoveryExport?.("xls")}
                          className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-slate-400 hover:bg-slate-800/50 hover:text-slate-100"
                        >
                          <Download size={12} /> Exportar Excel (.xls)
                        </button>
                        <button
                          type="button"
                          onClick={() => onDiscoveryExport?.("csv")}
                          className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-slate-400 hover:bg-slate-800/50 hover:text-slate-100"
                        >
                          <Download size={12} /> Exportar CSV (.csv)
                        </button>
                        <button
                          type="button"
                          onClick={() => onDiscoveryExport?.("xml")}
                          className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-slate-400 hover:bg-slate-800/50 hover:text-slate-100"
                        >
                          <Download size={12} /> Exportar XML (.xml)
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Grupo 2: Status de Varredura */}
                  <div>
                    <button
                      type="button"
                      onClick={() => setOpenDiscStatus((v) => !v)}
                      className="flex w-full items-center justify-between px-1.5 py-1 font-semibold uppercase tracking-wide text-slate-300 hover:text-white"
                    >
                      <span>Status de Varredura</span>
                      {openDiscStatus ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </button>
                    {openDiscStatus && (
                      <div className="mt-0.5 space-y-0.5 pl-1">
                        {([
                          ["all", "Todos os dispositivos", discoveryCounts?.all ?? 0],
                          ["7d", "Varredos últimos 7 dias", discoveryCounts?.last7d ?? 0],
                          ["24h", "Varredos últimas 24h", discoveryCounts?.last24h ?? 0],
                        ] as [DiscoveryStatusFilter, string, number][]).map(([id, label, count]) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => {
                              onSelectDiscoveryStatus?.(id);
                              onSelectDiscoveryIssue?.("");
                              onSelect("discovery");
                            }}
                            className={`flex w-full items-center justify-between rounded px-2 py-1 transition ${
                              currentView === "discovery" && discoveryStatusFilter === id && !discoveryIssueFilter
                                ? "bg-emerald-500/15 font-semibold text-emerald-300"
                                : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-100"
                            }`}
                          >
                            <span>{label}</span>
                            <span className="font-mono text-[10px] text-slate-300">{count}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Grupo 3: Problemas de Varredura */}
                  <div>
                    <button
                      type="button"
                      onClick={() => setOpenDiscIssues((v) => !v)}
                      className="flex w-full items-center justify-between px-1.5 py-1 font-semibold uppercase tracking-wide text-slate-300 hover:text-white"
                    >
                      <span>Problemas de Varredura</span>
                      {openDiscIssues ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </button>
                    {openDiscIssues && (
                      <div className="mt-0.5 space-y-0.5 pl-1">
                        {([
                          ["never_scanned_os", "Sem Agente / SO não ident.", discoveryCounts?.never_scanned_os ?? 0],
                          ["dns_error", "Erros de DNS (sem nome)", discoveryCounts?.dns_error ?? 0],
                          ["access_denied", "Acesso negado (SNMP/WinRM)", discoveryCounts?.access_denied ?? 0],
                          ["offline_firewall", "Offline ou Firewall", discoveryCounts?.offline_firewall ?? 0],
                          ["other_issue", "Outros problemas de scan", discoveryCounts?.other_issue ?? 0],
                        ] as [DiscoveryIssueFilter, string, number][]).map(([id, label, count]) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => {
                              onSelectDiscoveryIssue?.(id);
                              onSelectDiscoveryStatus?.("all");
                              onSelect("discovery");
                            }}
                            className={`flex w-full items-center justify-between gap-1 rounded px-2 py-1 text-left transition ${
                              currentView === "discovery" && discoveryIssueFilter === id
                                ? "bg-rose-500/15 font-semibold text-rose-300"
                                : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-100"
                            }`}
                          >
                            <span className="truncate">{label}</span>
                            <span className="font-mono text-[10px] text-rose-300">{count}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* REPORTS (Criador de Tabelas e Relatórios Personalizados) */}
            <div className="w-full">
              <button
                type="button"
                onClick={() => {
                  onSelect("reports");
                  setOpenReports((v) => !v);
                }}
                className={btnCls(isActive("reports"))}
              >
                <FileSpreadsheet size={17} />
                <span className="flex-1">Reports</span>
                {openReports ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
              {openReports && (
                <div className="ml-3 mt-1 space-y-1 border-l border-slate-800 pl-2.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectReport?.(null);
                      onSelect("reports");
                    }}
                    className="flex w-full items-center gap-1.5 rounded px-2 py-1 font-medium text-emerald-300 hover:bg-emerald-500/10"
                  >
                    <Plus size={12} /> Criar Nova Tabela / Report
                  </button>
                  {reportTemplates.map((tpl) => (
                    <div key={tpl.id} className="group flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectReport?.(tpl.id);
                          onSelect("reports");
                        }}
                        className={`flex-1 truncate rounded px-2 py-1 text-left transition ${
                          currentView === "reports" && selectedReportId === tpl.id
                            ? "bg-emerald-500/15 font-semibold text-emerald-300"
                            : "text-slate-400 hover:bg-slate-800/40 hover:text-slate-100"
                        }`}
                      >
                        {tpl.name}
                      </button>
                      {onDeleteReport && (
                        <button
                          type="button"
                          onClick={() => onDeleteReport(tpl.id, tpl.name)}
                          title="Excluir relatório"
                          className="rounded p-1 text-slate-500 opacity-70 hover:bg-rose-500/15 hover:text-rose-300 hover:opacity-100"
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* ADD-ONS & MÓDULOS */}
            <div className="w-full">
              <button
                type="button"
                onClick={() => {
                  onSelect("addons");
                  setOpenAddons((v) => !v);
                }}
                className={btnCls(isActive("addons"))}
              >
                <Sparkles size={17} />
                <span className="flex-1">Add-ons &amp; Módulos</span>
                {unreadTicketsCount > 0 ? (
                  <span className="rounded bg-amber-500/25 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
                    {unreadTicketsCount}
                  </span>
                ) : addonsCount > 0 ? (
                  <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                    {addonsCount}
                  </span>
                ) : null}
                {openAddons ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
              {openAddons && (
                <div className="ml-3 mt-1 space-y-0.5 border-l border-slate-800 pl-2.5 text-[11px]">
                  {[
                    ["security_compliance", "Compliance LGPD"],
                    ["license_management", "Licenças & SAM"],
                    ["helpdesk_tickets", "Help Desk"],
                    ["proactive_alerts", "Alertas Proativos"],
                    ["asset_custody", "Custódia Digital"],
                    ["endpoint_control", "Controle Endpoints"],
                    ["productivity_usage", "Produtividade"],
                    ["remote_access", "Acesso Remoto"],
                  ].map(([aid, label]) => (
                    <button
                      key={aid}
                      type="button"
                      onClick={() => {
                        onSelectAddon?.(aid);
                        onSelect("addons");
                      }}
                      className={`flex w-full items-center justify-between rounded px-2 py-1 text-left transition ${
                        currentView === "addons" && selectedAddonId === aid
                          ? "bg-emerald-500/15 font-semibold text-emerald-300"
                          : "text-slate-400 hover:bg-slate-800/40 hover:text-slate-200"
                      }`}
                    >
                      <span>{label}</span>
                      {aid === "helpdesk_tickets" && unreadTicketsCount > 0 && (
                        <span className="rounded bg-amber-500/25 px-1.5 py-0.5 text-[9.5px] font-bold text-amber-200">
                          {unreadTicketsCount}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {showTasks && (
              <button type="button" onClick={() => onSelect("tasks")} className={btnCls(isActive("tasks"))}>
                <Terminal size={17} />
                <span>Tarefas & Deploy</span>
              </button>
            )}
            <button type="button" onClick={() => onSelect("agent")} className={btnCls(isActive("agent"))}>
              <Download size={17} />
              <span>Agente (MSI / APK)</span>
            </button>
            {isSuperadmin && (
              <button type="button" onClick={() => onSelect("admin")} className={btnCls(isActive("admin"))}>
                <Building2 size={17} />
                <span>Administração</span>
              </button>
            )}
          </>
        )}
      </nav>

      <div className="mt-4 hidden space-y-2 lg:block">
        {setupRequired && onOpenPasswordModal && (
          <button
            type="button"
            onClick={onOpenPasswordModal}
            className="flex w-full items-center gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-left text-xs text-amber-200 transition hover:bg-amber-500/20"
          >
            <ShieldAlert size={15} className="shrink-0 text-amber-400" />
            <span>Definir senha do console</span>
          </button>
        )}

        {authEnforced && (
          <div className="flex items-center justify-between rounded-xl border border-slate-800/80 bg-sg-surface/70 px-3 py-2 text-xs text-slate-300">
            <span className="truncate font-medium">{username || "admin"}</span>
            <div className="flex items-center gap-1">
              {onOpenPasswordModal && (
                <button
                  type="button"
                  onClick={onOpenPasswordModal}
                  title="Alterar senha"
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                >
                  <KeyRound size={13} />
                </button>
              )}
              {onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  title="Sair do console"
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                >
                  <LogOut size={13} />
                </button>
              )}
            </div>
          </div>
        )}

        <div className="rounded-xl border border-slate-800/80 bg-sg-surface/90 p-3 text-xs text-slate-400">
          <div className="mb-1 flex items-center gap-2 font-semibold text-slate-200">
            <span className="sg-sonar-dot h-2 w-2 rounded-full bg-emerald-500" />
            <span>Monitoramento Ativo</span>
          </div>
          <div className="text-[11.5px] text-slate-500">{lastRefresh}</div>
        </div>
      </div>
    </aside>
  );
}
