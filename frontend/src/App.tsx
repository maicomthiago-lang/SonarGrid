import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw, RotateCcw, ShieldAlert, Sparkles } from "lucide-react";
import { ApiError, api } from "./api";
import { type AuthStatus, LoginScreen, PasswordSetupModal } from "./components/AuthGate";
import { DEFAULT_DASHBOARD_CONFIG } from "./components/DashboardCustomPanel";
import { FloatingScrollbar } from "./components/FloatingScrollbar";
import { type DiscoveryCounts, Sidebar } from "./components/Sidebar";
import type {
  AppConfig,
  BillingStatus,
  CustomReportTemplate,
  DashboardCustomConfig,
  DiscoveryIssueFilter,
  DiscoveryState,
  DiscoveryStatusFilter,
  Host,
  OverviewStats,
  SettingsData,
  SoftwareCatalogItem,
  SoftwareCategoryFilter,
  TaskItem,
  TenantAddonsState,
  ViewId,
} from "./types";
import { exportRowsCsv, exportRowsExcel, exportRowsXml } from "./utils/exportData";
import { AddonsView } from "./views/AddonsView";
import { AdminView } from "./views/AdminView";
import { AgentView } from "./views/AgentView";
import { AssetView } from "./views/AssetView";
import { BillingView } from "./views/BillingView";
import { ComputersView } from "./views/ComputersView";
import { DashboardView } from "./views/DashboardView";
import { DiscoveryView } from "./views/DiscoveryView";
import { OverviewView } from "./views/OverviewView";
import { ReportsView } from "./views/ReportsView";
import { SoftwareView } from "./views/SoftwareView";
import { TasksView } from "./views/TasksView";
import { UpdatesView } from "./views/UpdatesView";

const AUTO_REFRESH_MS = 15 * 60 * 1000; // 15 minutos
const UI_MODE_STORAGE_KEY = "sg_ui_mode";

const VIEW_META: Record<ViewId, [string, string]> = {
  overview: ["Visão Geral", "Varredura inteligente e inventário completo da sua rede."],
  dashboard: ["Dashboard Executivo", "Indicadores, gráficos de saúde e conformidade em tempo real."],
  hosts: ["Computadores", "Enxergue cada ativo conectado à sua infraestrutura, com filtros e exportação."],
  software: ["Software", "Catálogo consolidado de aplicativos, SOs, antivírus e servidores SQL."],
  updates: ["Update de Softwares", "Verifique versões nos equipamentos, atualize direto do fabricante (winget/APT) ou via File Server local."],
  asset: ["Computadores - Edição", "Ficha completa: cadastro, garantia, softwares, processos, performance e dossiê."],
  discovery: ["Descoberta de Rede", "Varredura ativa na LAN por pulsos ICMP/ARP/TCP e instalação remota."],
  reports: ["Reports Personalizados", "Crie tabelas dinâmicas, aplique filtros, salve modelos e exporte em múltiplos formatos."],
  tasks: ["Tarefas & Deploy", "Histórico de comandos e automações remotas."],
  agent: ["Agente (MSI / APK)", "Baixe o instalador Windows (.msi), Android (.apk) ou copie os comandos."],
  addons: ["Add-ons & Módulos", "Compliance LGPD, Licenças (SAM), Help Desk, Alertas Proativos, Custódia Digital, Endpoints, Produtividade e Acesso Remoto."],
  admin: ["Administração (Dono do Software)", "Gestão de todos os tenants, onboarding de clientes, logins, tokens e assinaturas."],
  billing: ["Assinatura & Faturamento", "Controle de planos, limites do SaaS, período de carência e webhooks de pagamento (Asaas/Stripe)."],
};

export function App() {
  const [uiMode, setUiMode] = useState<"classic" | "v2">(() => {
    try {
      return window.localStorage.getItem(UI_MODE_STORAGE_KEY) === "v2" ? "v2" : "classic";
    } catch {
      return "classic";
    }
  });
  const [view, setView] = useState<ViewId>("overview");
  const [activeHostId, setActiveHostId] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [passwordModalMode, setPasswordModalMode] = useState<"setup" | "change" | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [config, setConfig] = useState<AppConfig | null>(null);
  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [discovery, setDiscovery] = useState<DiscoveryState | null>(null);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [settings, setSettings] = useState<SettingsData | null>(null);
  const [billingStatus, setBillingStatus] = useState<BillingStatus | null>(null);
  const [lastRefresh, setLastRefresh] = useState("Atualizado agora");
  const [toast, setToast] = useState<string | null>(null);

  // Nova Interface (v2) states
  const [softwareItems, setSoftwareItems] = useState<SoftwareCatalogItem[]>([]);
  const [softwareLoading, setSoftwareLoading] = useState(false);
  const [softwareCategory, setSoftwareCategory] = useState<SoftwareCategoryFilter>("all");
  const [softwareHostFilter, setSoftwareHostFilter] = useState<{
    name: string;
    version?: string;
    hostIds: string[];
  } | null>(null);
  const [discoveryStatusFilter, setDiscoveryStatusFilter] = useState<DiscoveryStatusFilter>("all");
  const [discoveryIssueFilter, setDiscoveryIssueFilter] = useState<DiscoveryIssueFilter>("");
  const [dashboardConfig, setDashboardConfig] = useState<DashboardCustomConfig>(DEFAULT_DASHBOARD_CONFIG);
  const [reportTemplates, setReportTemplates] = useState<CustomReportTemplate[]>([]);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [selectedAddonId, setSelectedAddonId] = useState<string>("security_compliance");
  const [selectedAddonTenantId, setSelectedAddonTenantId] = useState<string>("");
  const [adminInitialTab, setAdminInitialTab] = useState<"tenants" | "addons" | "billing">("tenants");
  const [addonsCount, setAddonsCount] = useState<number>(0);
  const [unreadTicketsCount, setUnreadTicketsCount] = useState<number>(0);

  const handleAddonsStateChange = useCallback((state: TenantAddonsState) => {
    setAddonsCount(state.enabled_ids.length);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 3600);
  }, []);

  const toggleUiMode = useCallback(() => {
    setUiMode((prev) => {
      const next = prev === "classic" ? "v2" : "classic";
      try {
        window.localStorage.setItem(UI_MODE_STORAGE_KEY, next);
      } catch {}
      if (next === "classic" && (view === "software" || view === "reports")) {
        setView("overview");
      }
      showToast(
        next === "v2"
          ? "Nova Interface ativada! Você pode voltar à Clássica a qualquer momento."
          : "Interface Clássica restaurada.",
      );
      return next;
    });
  }, [showToast, view]);

  const checkAuth = useCallback(async () => {
    try {
      const st = await api<AuthStatus>("/api/auth/status");
      setAuthStatus(st);
      return st;
    } catch {
      return null;
    } finally {
      setAuthChecking(false);
    }
  }, []);

  const refreshDiscovery = useCallback(async () => {
    try {
      const d = await api<DiscoveryState>("/api/discovery");
      setDiscovery(d);
    } catch {}
  }, []);

  const refreshV2Extras = useCallback(async () => {
    setSoftwareLoading(true);
    try {
      const [swRes, dcRes, repRes] = await Promise.all([
        api<{ items: SoftwareCatalogItem[] }>("/api/software").catch(() => ({ items: [] })),
        api<{ config: DashboardCustomConfig | null }>("/api/dashboard/config").catch(() => ({ config: null })),
        api<{ templates: CustomReportTemplate[] }>("/api/reports/templates").catch(() => ({ templates: [] })),
      ]);
      setSoftwareItems(swRes.items || []);
      if (dcRes.config) {
        setDashboardConfig({
          ...DEFAULT_DASHBOARD_CONFIG,
          ...dcRes.config,
          kpiLabels: {
            ...DEFAULT_DASHBOARD_CONFIG.kpiLabels,
            ...(dcRes.config.kpiLabels || {}),
          },
          customFields: dcRes.config.customFields || [],
        });
      }
      setReportTemplates(repRes.templates || []);
    } finally {
      setSoftwareLoading(false);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const [cfg, ov, hs, st, ts, bil] = await Promise.all([
        api<AppConfig>("/api/config"),
        api<OverviewStats>("/api/overview"),
        api<{ hosts: Host[] }>("/api/hosts?refresh=true"),
        api<SettingsData>("/api/settings"),
        api<{ tasks: TaskItem[] }>("/api/tasks").catch(() => ({ tasks: [] })),
        api<BillingStatus>("/api/billing/status").catch(() => null),
      ]);
      setConfig(cfg);
      setOverview(ov);
      setHosts(hs.hosts || []);
      setSettings(st);
      setTasks(ts.tasks || []);
      if (bil) {
        setBillingStatus(bil);
        if (Array.isArray(bil.enabled_addons)) {
          setAddonsCount(bil.enabled_addons.length);
        }
      }
      setLastRefresh(`Atualizado às ${new Date().toLocaleTimeString("pt-BR")} · auto 15 min`);
      await refreshDiscovery();
      await refreshV2Extras();
    } catch (e) {
      if (e instanceof ApiError && e.status === 402) {
        api<BillingStatus>("/api/billing/status")
          .then((bil) => setBillingStatus(bil))
          .catch(() => {});
        if (authStatus?.is_superadmin) {
          setView("admin");
        }
      } else if (!(e instanceof ApiError && e.status === 401)) {
        showToast(`Erro ao atualizar dados: ${(e as Error).message}`);
      }
    } finally {
      setRefreshing(false);
    }
  }, [refreshDiscovery, refreshV2Extras, showToast]);

  useEffect(() => {
    const onAuthReq = () => {
      checkAuth();
    };
    window.addEventListener("sg:auth-required", onAuthReq);
    return () => window.removeEventListener("sg:auth-required", onAuthReq);
  }, [checkAuth]);

  useEffect(() => {
    let timerId: number | undefined;
    checkAuth().then((st) => {
      if (!st || st.authenticated) {
        refreshAll();
        timerId = window.setInterval(refreshAll, AUTO_REFRESH_MS);
      }
    });
    return () => {
      if (timerId) window.clearInterval(timerId);
    };
  }, [checkAuth, refreshAll]);

  useEffect(() => {
    const hdEnabled = Boolean(billingStatus?.enabled_addons?.includes("helpdesk_tickets"));
    if (!hdEnabled) {
      setUnreadTicketsCount(0);
      return;
    }
    let active = true;
    const pollUnread = () => {
      api<{ summary?: { unread_admin_count?: number } }>("/api/addons/tickets?status=all")
        .then((res) => {
          if (!active) return;
          const cnt = Number(res?.summary?.unread_admin_count || 0);
          setUnreadTicketsCount((prev) => {
            if (cnt > prev) {
              showToast(`🔔 Você tem ${cnt} chamado(s)/resposta(s) não lido(s) no Help Desk!`);
            }
            return cnt;
          });
        })
        .catch(() => {});
    };
    pollUnread();
    const id = window.setInterval(pollUnread, 30000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [billingStatus?.enabled_addons, showToast]);

  const discoveryCounts: DiscoveryCounts = useMemo(() => {
    const list = discovery?.results || [];
    const nowSec = Date.now() / 1000;
    const c: DiscoveryCounts = {
      all: list.length,
      last7d: 0,
      last24h: 0,
      never_scanned_os: 0,
      dns_error: 0,
      access_denied: 0,
      offline_firewall: 0,
      other_issue: 0,
    };
    for (const r of list) {
      const ts = Number(r.last_indirect_scan || r.discovered_at || 0);
      if (ts && nowSec - ts <= 7 * 86400) c.last7d++;
      if (ts && nowSec - ts <= 86400) c.last24h++;
      if (r.scan_issue === "never_scanned_os") c.never_scanned_os++;
      else if (r.scan_issue === "dns_error") c.dns_error++;
      else if (r.scan_issue === "access_denied") c.access_denied++;
      else if (r.scan_issue === "offline_firewall") c.offline_firewall++;
      else if (r.scan_issue === "other_issue") c.other_issue++;
    }
    return c;
  }, [discovery]);

  const handleDiscoveryPing = async () => {
    try {
      const res = await api<{ ok: boolean; message: string }>("/api/discovery/ping", {
        method: "POST",
        body: JSON.stringify({ subnet: discovery?.default_subnet || "" }),
      });
      showToast(res.message || (res.ok ? "Ping agendado!" : "Não foi possível agendar o ping."));
    } catch (e) {
      showToast(`Erro no ping: ${(e as Error).message}`);
    }
  };

  const handleDiscoveryExport = (fmt: "xls" | "csv" | "xml") => {
    const list = discovery?.results || [];
    if (!window.confirm(`Deseja baixar o relatório de Descoberta de Rede (${list.length} dispositivo(s)) em formato ${fmt.toUpperCase()}?`)) {
      return;
    }
    const headers = ["IP", "Tipo", "Hostname", "Fabricante", "Modelo", "Dominio", "Grupo_Local", "Subrede", "MAC", "Latencia_ms", "Agente", "Problema"];
    const rows = list.map((r) => [
      r.ip_address,
      r.device_type || "",
      r.hostname || "",
      r.vendor || "",
      r.model || "",
      r.domain || "",
      r.group_location || "",
      r.subnet || "",
      r.mac_address || "",
      r.latency_ms ?? "",
      r.has_agent ? "Instalado" : "Sem agente",
      r.scan_issue || "",
    ]);
    if (fmt === "xls") exportRowsExcel("sonargrid_descoberta.xls", "Descoberta", headers, rows);
    else if (fmt === "csv") exportRowsCsv("sonargrid_descoberta.csv", headers, rows);
    else exportRowsXml("sonargrid_descoberta.xml", "dispositivos", "dispositivo", headers, rows);
    showToast(`Exportado ${rows.length} dispositivo(s) em ${fmt.toUpperCase()}.`);
  };

  const handleDeleteReportTemplate = async (id: string, name: string) => {
    if (!window.confirm(`Deseja excluir o relatório "${name}"?`)) return;
    try {
      const res = await api<{ ok: boolean; templates: CustomReportTemplate[] }>(
        `/api/reports/templates/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      setReportTemplates(res.templates || []);
      if (selectedReportId === id) setSelectedReportId(null);
      showToast(`Relatório "${name}" excluído.`);
    } catch (e) {
      showToast(`Erro ao excluir relatório: ${(e as Error).message}`);
    }
  };

  const handleLogout = async () => {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } catch {}
    await checkAuth();
  };

  if (authChecking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-sg-bg text-sm text-slate-400">
        Carregando console SonarGrid...
      </div>
    );
  }

  if (authStatus && authStatus.enforced && !authStatus.authenticated) {
    return (
      <LoginScreen
        setupRequired={authStatus.setup_required}
        defaultUsername={authStatus.username}
        onAuthenticated={async () => {
          await checkAuth();
          await refreshAll();
        }}
      />
    );
  }

  const openHost = (id: string) => {
    setActiveHostId(id);
    setView("asset");
  };

  const isSuperadmin = authStatus ? Boolean(authStatus.is_superadmin) : false;
  const [defaultTitle, defaultSubtitle] = VIEW_META[view];
  const title = uiMode === "v2" && view === "dashboard" ? dashboardConfig.title || defaultTitle : defaultTitle;
  const subtitle =
    uiMode === "v2" && view === "dashboard" ? dashboardConfig.subtitle || defaultSubtitle : defaultSubtitle;
  const activeHostObj = activeHostId ? hosts.find((h) => h.id === activeHostId) : null;

  return (
    <div className="flex min-h-screen flex-col bg-sg-bg text-slate-100 lg:flex-row">
      <Sidebar
        currentView={view}
        onSelect={setView}
        showTasks={Boolean(config?.enable_remote_tasks)}
        isSuperadmin={isSuperadmin}
        tenantName={authStatus?.tenant_name}
        lastRefresh={lastRefresh}
        authEnforced={Boolean(authStatus?.enforced)}
        setupRequired={Boolean(authStatus?.setup_required)}
        username={authStatus?.username}
        onOpenPasswordModal={() =>
          setPasswordModalMode(authStatus?.setup_required ? "setup" : "change")
        }
        onLogout={authStatus?.enforced ? handleLogout : undefined}
        uiMode={uiMode}
        onToggleUiMode={toggleUiMode}
        softwareCategory={softwareCategory}
        onSelectSoftwareCategory={setSoftwareCategory}
        discoveryCounts={discoveryCounts}
        discoveryStatusFilter={discoveryStatusFilter}
        discoveryIssueFilter={discoveryIssueFilter}
        onSelectDiscoveryStatus={setDiscoveryStatusFilter}
        onSelectDiscoveryIssue={setDiscoveryIssueFilter}
        onDiscoveryPing={handleDiscoveryPing}
        onDiscoveryExport={handleDiscoveryExport}
        reportTemplates={reportTemplates}
        selectedReportId={selectedReportId}
        onSelectReport={setSelectedReportId}
        onDeleteReport={handleDeleteReportTemplate}
        addonsCount={addonsCount}
        selectedAddonId={selectedAddonId}
        onSelectAddon={setSelectedAddonId}
        unreadTicketsCount={unreadTicketsCount}
      />

      <main className="min-w-0 flex-1 p-4 pb-12 lg:p-6">
        {isSuperadmin && authStatus?.setup_required && (
          <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/35 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-100">
            <div className="flex items-center gap-2">
              <ShieldAlert size={15} className="shrink-0 text-sky-400" />
              <span>
                <strong>Segurança recomendada:</strong> ative uma senha de administrador para proteger o acesso ao console web.
              </span>
            </div>
            <button
              type="button"
              className="sg-btn sg-btn-sm border-sky-400/40 text-sky-200 hover:bg-sky-500/20"
              onClick={() => setPasswordModalMode("setup")}
            >
              Configurar Senha
            </button>
          </div>
        )}

        {billingStatus && (!billingStatus.allowed || billingStatus.in_grace_period) && (
          <div
            className={`no-print mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2.5 text-sm ${
              !billingStatus.allowed
                ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
                : "border-amber-500/40 bg-amber-500/15 text-amber-200"
            }`}
          >
            <div>
              <strong>{!billingStatus.allowed ? "Acesso suspenso:" : "Aviso de pagamento:"}</strong>{" "}
              {isSuperadmin
                ? billingStatus.message
                : !billingStatus.allowed
                  ? "O acesso deste ambiente está temporariamente suspenso. Entre em contato com o administrador do software."
                  : "Há uma pendência administrativa neste ambiente. Entre em contato com o suporte."}
            </div>
            {isSuperadmin && (
              <button type="button" className="sg-btn-primary sg-btn-sm" onClick={() => setView("admin")}>
                Abrir Administração
              </button>
            )}
          </div>
        )}

        <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-white">
              {view === "asset" && activeHostObj
                ? `Computadores - ${activeHostObj.alias || activeHostObj.hostname}`
                : title}
            </h1>
            <p className="text-sm text-slate-400">{subtitle}</p>
          </div>
          <div className="no-print flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={toggleUiMode}
              className={`sg-btn ${
                uiMode === "v2"
                  ? "border-amber-500/40 text-amber-200 hover:bg-amber-500/15"
                  : "border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/15"
              }`}
            >
              {uiMode === "v2" ? (
                <>
                  <RotateCcw size={14} /> Interface Clássica
                </>
              ) : (
                <>
                  <Sparkles size={14} /> Nova Interface
                </>
              )}
            </button>
            <button type="button" className="sg-btn" disabled={refreshing} onClick={refreshAll}>
              <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />{" "}
              {refreshing ? "Atualizando..." : "Atualizar"}
            </button>
          </div>
        </header>

        {view === "overview" && (
          <OverviewView
            overview={overview}
            hosts={hosts}
            showTasks={Boolean(config?.enable_remote_tasks)}
            onOpenHost={openHost}
          />
        )}
        {view === "dashboard" && (
          <DashboardView
            hosts={hosts}
            overview={overview}
            onOpenHost={openHost}
            customConfig={uiMode === "v2" ? dashboardConfig : null}
            onCustomConfigChange={uiMode === "v2" ? setDashboardConfig : undefined}
            onToast={showToast}
          />
        )}
        {view === "hosts" && (
          <ComputersView
            hosts={hosts}
            onOpenHost={openHost}
            onRefresh={refreshAll}
            onToast={showToast}
            softwareFilter={uiMode === "v2" ? softwareHostFilter : null}
            onClearSoftwareFilter={() => setSoftwareHostFilter(null)}
            onBackToSoftware={() => setView("software")}
          />
        )}
        {view === "software" && uiMode === "v2" && (
          <SoftwareView
            items={softwareItems}
            loading={softwareLoading}
            category={softwareCategory}
            onRefresh={refreshV2Extras}
            onSelectSoftware={(item) => {
              setSoftwareHostFilter({
                name: item.name,
                version: item.version,
                hostIds: item.host_ids,
              });
              setView("hosts");
            }}
          />
        )}
        {view === "updates" && (
          <UpdatesView onToast={showToast} onOpenHost={openHost} />
        )}
        {view === "asset" && activeHostId && (
          <AssetView
            hostId={activeHostId}
            hosts={hosts}
            onSelectHost={openHost}
            onBack={() => setView("hosts")}
            onSaved={refreshAll}
            onToast={showToast}
          />
        )}
        {view === "discovery" && (
          <DiscoveryView
            discovery={discovery}
            settings={settings}
            onRefresh={refreshDiscovery}
            onOpenHost={openHost}
            onToast={showToast}
            isV2={uiMode === "v2"}
            statusFilter={discoveryStatusFilter}
            issueFilter={discoveryIssueFilter}
            onClearSidebarFilters={() => {
              setDiscoveryStatusFilter("all");
              setDiscoveryIssueFilter("");
            }}
          />
        )}
        {view === "reports" && uiMode === "v2" && (
          <ReportsView
            hosts={hosts}
            software={softwareItems}
            discovery={discovery?.results || []}
            templates={reportTemplates}
            selectedTemplateId={selectedReportId}
            onTemplatesChange={setReportTemplates}
            onToast={showToast}
          />
        )}
        {view === "tasks" && <TasksView tasks={tasks} />}
        {view === "agent" && (
          <AgentView settings={settings} onSettingsChange={setSettings} onToast={showToast} />
        )}
        {view === "addons" && (
          <AddonsView
            hosts={hosts}
            isSuperadmin={isSuperadmin}
            selectedAddonId={selectedAddonId}
            onSelectAddon={setSelectedAddonId}
            selectedTenantId={selectedAddonTenantId}
            onSelectTenantId={setSelectedAddonTenantId}
            onOpenHost={openHost}
            onOpenAdminAddons={(tid) => {
              setSelectedAddonTenantId(tid);
              setAdminInitialTab("addons");
              setView("admin");
            }}
            onAddonsStateChange={handleAddonsStateChange}
            onToast={showToast}
          />
        )}
        {view === "admin" && isSuperadmin && (
          <AdminView
            billingStatus={billingStatus}
            onBillingStatusChange={setBillingStatus}
            initialTab={adminInitialTab}
            initialAddonTenantId={selectedAddonTenantId || undefined}
            onOpenAddonModule={(aid, tid) => {
              setSelectedAddonId(aid);
              setSelectedAddonTenantId(tid);
              setView("addons");
            }}
            onToast={showToast}
          />
        )}
        {view === "billing" && isSuperadmin && (
          <BillingView status={billingStatus} onStatusChange={setBillingStatus} onToast={showToast} />
        )}
      </main>

      <FloatingScrollbar />

      {passwordModalMode && (
        <PasswordSetupModal
          mode={passwordModalMode}
          prefilledAgentToken={settings?.agent_token}
          defaultUsername={authStatus?.username || "admin"}
          onClose={() => setPasswordModalMode(null)}
          onSuccess={async (msg) => {
            setPasswordModalMode(null);
            showToast(msg);
            await checkAuth();
          }}
        />
      )}

      {toast && (
        <div className="no-print fixed bottom-6 right-6 z-50 rounded-lg border border-slate-700/80 border-l-[3px] border-l-emerald-500 bg-sg-elevated px-4 py-2.5 text-sm text-white shadow-2xl">
          {toast}
        </div>
      )}
    </div>
  );
}
