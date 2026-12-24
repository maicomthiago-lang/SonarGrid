import {
  Activity,
  BarChart3,
  CreditCard,
  Download,
  Globe,
  LayoutGrid,
  Monitor,
  Terminal,
} from "lucide-react";
import type { ViewId } from "../types";

interface SidebarProps {
  currentView: ViewId;
  onSelect: (view: ViewId) => void;
  showTasks: boolean;
  lastRefresh: string;
}

export function Sidebar({ currentView, onSelect, showTasks, lastRefresh }: SidebarProps) {
  const items: { id: ViewId; label: string; icon: typeof LayoutGrid; hidden?: boolean }[] = [
    { id: "overview", label: "Visão Geral", icon: LayoutGrid },
    { id: "dashboard", label: "Dashboard", icon: BarChart3 },
    { id: "hosts", label: "Computadores", icon: Monitor },
    { id: "discovery", label: "Descoberta de Rede", icon: Globe },
    { id: "tasks", label: "Tarefas & Deploy", icon: Terminal, hidden: !showTasks },
    { id: "agent", label: "Agente (MSI)", icon: Download },
    { id: "billing", label: "Assinatura", icon: CreditCard },
  ];

  return (
    <aside className="no-print flex flex-col border-b border-slate-800/90 bg-sg-surface/95 p-4 lg:sticky lg:top-0 lg:h-screen lg:w-64 lg:shrink-0 lg:border-b-0 lg:border-r">
      <div className="mb-6 flex items-center gap-3 px-1">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
          <Activity size={20} />
        </div>
        <div>
          <div className="text-base font-bold tracking-tight text-white">SonarGrid</div>
          <div className="text-[11px] text-slate-400">Inventário &amp; Ativos de TI</div>
        </div>
      </div>

      <nav className="flex flex-1 flex-row flex-wrap gap-1 lg:flex-col">
        {items
          .filter((i) => !i.hidden)
          .map((item) => {
            const Icon = item.icon;
            const active =
              currentView === item.id || (currentView === "asset" && item.id === "hosts");
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelect(item.id)}
                className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  active
                    ? "border border-emerald-500/30 bg-emerald-500/15 text-emerald-400"
                    : "border border-transparent text-slate-400 hover:bg-slate-800/70 hover:text-slate-100"
                }`}
              >
                <Icon size={17} />
                <span>{item.label}</span>
              </button>
            );
          })}
      </nav>

      <div className="mt-4 hidden border-t border-slate-800/80 pt-3 text-xs text-slate-500 lg:block">
        <div className="mb-1 flex items-center gap-2 text-slate-300">
          <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#10b981]" />
          <span>Monitoramento Ativo</span>
        </div>
        <div>{lastRefresh}</div>
      </div>
    </aside>
  );
}
