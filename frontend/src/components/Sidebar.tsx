import {
  BarChart3,
  CreditCard,
  Download,
  Globe,
  LayoutGrid,
  Monitor,
  Terminal,
} from "lucide-react";
import sonargridIcon from "../assets/sonargrid-icon.svg";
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
    { id: "agent", label: "Agente (MSI / APK)", icon: Download },
    { id: "billing", label: "Assinatura", icon: CreditCard },
  ];

  return (
    <aside className="no-print flex flex-col border-b border-slate-800/80 bg-sg-sidebar p-4 lg:sticky lg:top-0 lg:h-screen lg:w-64 lg:shrink-0 lg:border-b-0 lg:border-r">
      <div className="mb-6 flex items-center gap-3 px-1">
        <div className="h-10 w-10 shrink-0 overflow-hidden rounded-xl shadow-[0_4px_14px_rgba(2,8,20,0.5)]">
          <img src={sonargridIcon} alt="SonarGrid" width={40} height={40} className="block h-10 w-10" />
        </div>
        <div className="min-w-0">
          <div className="text-[17px] font-bold leading-tight tracking-tight text-[#edf4fc]">
            Sonar<span className="text-emerald-500">Grid</span>
          </div>
          <div className="text-[11px] text-slate-400">Varredura &amp; Inventário</div>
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
                className={`relative flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  active
                    ? "border border-emerald-500/25 bg-emerald-500/12 font-semibold text-emerald-400 before:absolute before:bottom-1.5 before:left-0 before:top-1.5 before:w-[3px] before:rounded-r before:bg-emerald-500"
                    : "border border-transparent text-slate-400 hover:bg-sg-surface hover:text-slate-100"
                }`}
              >
                <Icon size={17} />
                <span>{item.label}</span>
              </button>
            );
          })}
      </nav>

      <div className="mt-4 hidden rounded-xl border border-slate-800/80 bg-sg-surface/90 p-3 text-xs text-slate-400 lg:block">
        <div className="mb-1 flex items-center gap-2 font-semibold text-slate-200">
          <span className="sg-sonar-dot h-2 w-2 rounded-full bg-emerald-500" />
          <span>Monitoramento Ativo</span>
        </div>
        <div className="text-[11.5px] text-slate-500">{lastRefresh}</div>
      </div>
    </aside>
  );
}
