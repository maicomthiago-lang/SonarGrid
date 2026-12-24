import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { api } from "./api";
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
  billing: ["Assinatura & Faturamento", "Controle de planos, limites do SaaS, período de carência e webhooks de pagamento (Asaas/Stripe)."],
};

export function App() {
  const [view, setView] = useState<ViewId>("overview");
  const [activeHostId, setActiveHostId] = useState<string | null>(null);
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
    }, 3200);
  }, []);

  const refreshDiscovery = useCallback(async () => {
    try {
      const d = await api<DiscoveryState>("/api/discovery");
      setDiscovery(d);
    } catch {}
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const [cfg, ov, hs, st, ts, bil] = await Promise.all([
        api<AppConfig>("/api/config"),
        api<OverviewStats>("/api/overview"),
        api<{ hosts: Host[] }>("/api/hosts"),
        api<SettingsData>("/api/settings"),
        api<{ tasks: TaskItem[] }>("/api/tasks"),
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
      showToast(`Erro ao atualizar dados: ${(e as Error).message}`);
    }
  }, [refreshDiscovery, showToast]);

  useEffect(() => {
    refreshAll();
    const id = window.setInterval(refreshAll, AUTO_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [refreshAll]);

  const openHost = (id: string) => {
    setActiveHostId(id);
    setView("asset");
  };

  const [title, subtitle] = VIEW_META[view];
  const activeHostObj = activeHostId ? hosts.find((h) => h.id === activeHostId) : null;

  return (
    <div className="flex min-h-screen flex-col bg-sg-bg text-slate-100 lg:flex-row">
      <Sidebar
        currentView={view}
        onSelect={setView}
        showTasks={Boolean(config?.enable_remote_tasks)}
        lastRefresh={lastRefresh}
      />

      <main className="min-w-0 flex-1 p-4 pb-12 lg:p-6">
        {billingStatus && (!billingStatus.allowed || billingStatus.in_grace_period) && (
          <div
            className={`no-print mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2.5 text-sm ${
              !billingStatus.allowed
                ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
                : "border-amber-500/40 bg-amber-500/15 text-amber-200"
            }`}
          >
            <div>
              <strong>{!billingStatus.allowed ? "Acesso bloqueado:" : "Aviso de pagamento:"}</strong>{" "}
              {billingStatus.message}
            </div>
            <button type="button" className="sg-btn-primary sg-btn-sm" onClick={() => setView("billing")}>
              {!billingStatus.allowed ? "Renovar Agora" : "Regularizar"}
            </button>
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
          <button type="button" className="no-print sg-btn" onClick={refreshAll}>
            <RefreshCw size={14} /> Atualizar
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
        {view === "billing" && (
          <BillingView status={billingStatus} onStatusChange={setBillingStatus} onToast={showToast} />
        )}
      </main>

      <FloatingScrollbar />

      {toast && (
        <div className="no-print fixed bottom-6 right-6 z-50 rounded-lg border border-slate-700/80 border-l-[3px] border-l-emerald-500 bg-sg-elevated px-4 py-2.5 text-sm text-white shadow-2xl">
          {toast}
        </div>
      )}
    </div>
  );
}
