import { StatusBadge } from "../components/Charts";
import type { TaskItem } from "../types";
import { formatTime } from "../utils";

export function TasksView({ tasks }: { tasks: TaskItem[] }) {
  return (
    <div className="sg-panel">
      <div className="sg-panel-header">
        <h2 className="text-sm font-semibold text-white">Histórico de Tarefas &amp; Deploy</h2>
        <span className="sg-badge bg-slate-800 text-slate-300">{tasks.length} tarefas</span>
      </div>
      <div className="sg-table-wrap overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800 bg-slate-900/70 uppercase text-slate-400">
            <tr>
              <th className="px-4 py-2.5">Título</th>
              <th className="px-4 py-2.5">Host</th>
              <th className="px-4 py-2.5">Shell</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5">Exit Code</th>
              <th className="px-4 py-2.5">Criada em</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {!tasks.length ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                  Nenhuma tarefa executada ainda.
                </td>
              </tr>
            ) : (
              tasks.map((t) => (
                <tr key={t.id} className="hover:bg-slate-800/40">
                  <td className="px-4 py-2.5 font-semibold text-white">{t.title}</td>
                  <td className="px-4 py-2.5 text-slate-300">{t.host_name || t.host_id}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-400">{t.shell}</td>
                  <td className="px-4 py-2.5">
                    <StatusBadge status={t.status} />
                  </td>
                  <td className="px-4 py-2.5 font-mono text-slate-300">{t.exit_code ?? "—"}</td>
                  <td className="px-4 py-2.5 text-slate-400">{formatTime(t.created_at)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
