import { useCallback, useEffect, useState } from "react";
import { RefreshCw, ShieldAlert } from "lucide-react";
import { ApiError, api } from "./api";
import { type AuthStatus, LoginScreen, PasswordSetupModal } from "./components/AuthGate";
import { FloatingScrollbar } from "./components/FloatingScrollbar";
import { Sidebar } from "./components/Sidebar";
import type {
  AppConfig,
  BillingStatus,
  DiscoveryState,
  Host,
  OverviewStats,
  SettingsData,
  TaskItem,
  ViewId,
} from "./types";
import { AdminView } from "./views/AdminView";
import { AgentView } from "./views/AgentView";
import { AssetView } from "./views/AssetView";
import { BillingView } from "./views/BillingView";
import { ComputersView } from "./views/ComputersView";
import { DashboardView } from "./views/DashboardView";
import { DiscoveryView } from "./views/DiscoveryView";
import { OverviewView } from "./views/OverviewView";
import { TasksView } from "./views/TasksView";

const AUTO_REFRESH_MS = 15 * 60 * 1000; // 15 minutos

const VIEW_META: Record<ViewId, [string, string]> = {
  overview: ["Visão Geral", "Varredura inteligente e inventário completo da sua rede."],
  dashboard: ["Dashboard Executivo", "Indicadores, gráficos de saúde e conformidade em tempo real."],
  hosts: ["Computadores", "Enxergue cada ativo conectado à sua infraestrutura, com filtros e exportação."],
  asset: ["Computadores - Edição", "Ficha completa: cadastro, garantia, softwares, processos, performance e dossiê."],
  discovery: ["Descoberta de Rede", "Varredura ativa na LAN por pulsos ICMP/ARP/TCP e instalação remota."],
  tasks: ["Tarefas & Deploy", "Histórico de comandos e automações remotas."],
  agent: ["Agente (MSI / APK)", "Baixe o instalador Windows (.msi), Android (.apk) ou copie os comandos."],
  admin: ["Administração (Dono do Software)", "Gestão de todos os tenants, onboarding de clientes, logins, tokens e assinaturas."],
  billing: ["Assinatura & Faturamento", "Controle de planos, limites do SaaS, período de carência e webhooks de pagamento (Asaas/Stripe)."],
};

export function App() {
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

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 3600);
  }, []);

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
      if (bil) setBillingStatus(bil);
      setLastRefresh(`Atualizado às ${new Date().toLocaleTimeString("pt-BR")} · auto 15 min`);
      await refreshDiscovery();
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
  }, [refreshDiscovery, showToast]);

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
  const [title, subtitle] = VIEW_META[view];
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
          <button type="button" className="no-print sg-btn" disabled={refreshing} onClick={refreshAll}>
            <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />{" "}
            {refreshing ? "Atualizando..." : "Atualizar"}
          </button>
        </header>

        {view === "overview" && (
          <OverviewView
            overview={overview}
            hosts={hosts}
            showTasks={Boolean(config?.enable_remote_tasks)}
            onOpenHost={openHost}
          />
        )}
        {view === "dashboard" && <DashboardView hosts={hosts} overview={overview} onOpenHost={openHost} />}
        {view === "hosts" && (
          <ComputersView hosts={hosts} onOpenHost={openHost} onRefresh={refreshAll} onToast={showToast} />
        )}
        {view === "asset" && activeHostId && (
          <AssetView
            hostId={activeHostId}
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
          />
        )}
        {view === "tasks" && <TasksView tasks={tasks} />}
        {view === "agent" && (
          <AgentView settings={settings} onSettingsChange={setSettings} onToast={showToast} />
        )}
        {view === "admin" && isSuperadmin && (
          <AdminView
            billingStatus={billingStatus}
            onBillingStatusChange={setBillingStatus}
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
