import { useEffect, useState } from "react";
import { Plus, Save, Settings2, Trash2 } from "lucide-react";
import { api } from "../api";
import type { DashboardCustomConfig, DashboardCustomField } from "../types";

export const DEFAULT_DASHBOARD_CONFIG: DashboardCustomConfig = {
  title: "Dashboard Executivo",
  subtitle: "Indicadores, gráficos de saúde e conformidade em tempo real.",
  showKpis: true,
  showCharts: true,
  showAlerts: true,
  showNotes: true,
  notesTitle: "Notas & Metas Operacionais",
  notesBody: "Acompanhar disponibilidade acima de 95% e revisar ativos com disco acima de 85%.",
  availabilityGoalPct: 95,
  cpuAlertPct: 85,
  ramAlertPct: 85,
  diskAlertPct: 85,
  kpiLabels: {
    online: "Total de Ativos",
    availability: "Disponibilidade",
    cpu: "CPU Média",
    ram: "RAM Média",
    disk: "Disco Médio",
  },
  customFields: [],
};

interface DashboardCustomPanelProps {
  config: DashboardCustomConfig;
  onConfigChange: (next: DashboardCustomConfig) => void;
  onToast: (msg: string) => void;
  isEditing: boolean;
  onToggleEdit: () => void;
}

const COLOR_STYLES: Record<string, string> = {
  emerald: "border-emerald-500/35 bg-emerald-500/10 text-emerald-300",
  sky: "border-sky-500/35 bg-sky-500/10 text-sky-300",
  amber: "border-amber-500/35 bg-amber-500/10 text-amber-300",
  rose: "border-rose-500/35 bg-rose-500/10 text-rose-300",
  slate: "border-slate-700/80 bg-slate-800/50 text-slate-200",
};

export function DashboardCustomPanel({
  config,
  onConfigChange,
  onToast,
  isEditing,
  onToggleEdit,
}: DashboardCustomPanelProps) {
  const [draft, setDraft] = useState<DashboardCustomConfig>(config);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(config);
  }, [config]);

  const addCustomField = () => {
    const nf: DashboardCustomField = {
      id: `cf_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      label: "Novo Campo",
      value: "0",
      hint: "Descrição opcional",
      color: "emerald",
    };
    setDraft((d) => ({ ...d, customFields: [...(d.customFields || []), nf] }));
  };

  const updateField = (id: string, patch: Partial<DashboardCustomField>) => {
    setDraft((d) => ({
      ...d,
      customFields: (d.customFields || []).map((f) => (f.id === id ? { ...f, ...patch } : f)),
    }));
  };

  const removeField = (id: string) => {
    setDraft((d) => ({
      ...d,
      customFields: (d.customFields || []).filter((f) => f.id !== id),
    }));
  };

  const saveConfig = async (nextCfg: DashboardCustomConfig) => {
    setSaving(true);
    try {
      await api("/api/dashboard/config", {
        method: "POST",
        body: JSON.stringify({ config: nextCfg }),
      });
      onConfigChange(nextCfg);
      onToast("Configuração do Dashboard salva com sucesso.");
    } catch (e) {
      onToast(`Erro ao salvar configuração: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const deleteSavedFieldNow = async (id: string) => {
    const nextCfg = {
      ...config,
      customFields: (config.customFields || []).filter((f) => f.id !== id),
    };
    setDraft(nextCfg);
    await saveConfig(nextCfg);
  };

  return (
    <div className="space-y-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-slate-400">
          Modo <strong className="text-emerald-400">Nova Interface</strong> · Campos personalizados e editáveis
        </div>
        <button type="button" className="sg-btn sg-btn-sm" onClick={onToggleEdit}>
          <Settings2 size={14} /> {isEditing ? "Fechar Configuração" : "Configurar / Personalizar Campos"}
        </button>
      </div>

      {/* Render Custom Editable Fields */}
      {(config.customFields?.length || 0) > 0 && !isEditing && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {config.customFields.map((f) => (
            <div
              key={f.id}
              className={`group relative rounded-xl border p-4 ${COLOR_STYLES[f.color || "slate"] || COLOR_STYLES.slate}`}
            >
              <button
                type="button"
                onClick={() => deleteSavedFieldNow(f.id)}
                title="Excluir campo"
                className="no-print absolute right-2 top-2 rounded p-1 text-slate-400 opacity-70 transition hover:bg-rose-500/20 hover:text-rose-300 hover:opacity-100"
              >
                <Trash2 size={13} />
              </button>
              <div className="pr-6 text-[11px] font-semibold uppercase tracking-wide opacity-80">{f.label}</div>
              <div className="mt-1 text-2xl font-bold text-white">{f.value}</div>
              {f.hint && <div className="mt-1 text-xs opacity-75">{f.hint}</div>}
            </div>
          ))}
        </div>
      )}

      {/* Render Editable Notes Card */}
      {config.showNotes && !isEditing && (
        <div className="sg-panel p-4">
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-emerald-400">
            {config.notesTitle || "Notas & Metas Operacionais"}
          </div>
          <div className="whitespace-pre-line text-sm text-slate-200">{config.notesBody}</div>
        </div>
      )}

      {/* Inline Editor */}
      {isEditing && (
        <div className="sg-card space-y-4 border-emerald-500/35">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="text-xs">
              <span className="mb-1 block text-slate-400">Título do Dashboard</span>
              <input
                type="text"
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                className="sg-input w-full"
              />
            </label>
            <label className="text-xs">
              <span className="mb-1 block text-slate-400">Subtítulo</span>
              <input
                type="text"
                value={draft.subtitle}
                onChange={(e) => setDraft({ ...draft, subtitle: e.target.value })}
                className="sg-input w-full"
              />
            </label>
          </div>

          <div>
            <div className="mb-1.5 text-xs font-semibold text-slate-300">Rótulos dos Indicadores Principais</div>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
              {(["online", "availability", "cpu", "ram", "disk"] as const).map((k) => (
                <input
                  key={k}
                  type="text"
                  value={draft.kpiLabels[k]}
                  onChange={(e) =>
                    setDraft({ ...draft, kpiLabels: { ...draft.kpiLabels, [k]: e.target.value } })
                  }
                  className="sg-input text-xs"
                />
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 text-xs font-semibold text-slate-300">Metas & Limites de Alerta (%)</div>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <label className="text-[11px] text-slate-400">
                Meta Disponibilidade (%)
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={draft.availabilityGoalPct}
                  onChange={(e) => setDraft({ ...draft, availabilityGoalPct: Number(e.target.value) })}
                  className="sg-input mt-1 w-full text-xs"
                />
              </label>
              <label className="text-[11px] text-slate-400">
                Alerta CPU (%)
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={draft.cpuAlertPct}
                  onChange={(e) => setDraft({ ...draft, cpuAlertPct: Number(e.target.value) })}
                  className="sg-input mt-1 w-full text-xs"
                />
              </label>
              <label className="text-[11px] text-slate-400">
                Alerta RAM (%)
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={draft.ramAlertPct}
                  onChange={(e) => setDraft({ ...draft, ramAlertPct: Number(e.target.value) })}
                  className="sg-input mt-1 w-full text-xs"
                />
              </label>
              <label className="text-[11px] text-slate-400">
                Alerta Disco (%)
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={draft.diskAlertPct}
                  onChange={(e) => setDraft({ ...draft, diskAlertPct: Number(e.target.value) })}
                  className="sg-input mt-1 w-full text-xs"
                />
              </label>
            </div>
          </div>

          {/* Notes */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="text-xs">
              <span className="mb-1 block text-slate-400">Título do Bloco de Notas</span>
              <input
                type="text"
                value={draft.notesTitle}
                onChange={(e) => setDraft({ ...draft, notesTitle: e.target.value })}
                className="sg-input w-full"
              />
            </label>
            <label className="text-xs md:col-span-2">
              <span className="mb-1 block text-slate-400">Conteúdo das Notas / Metas</span>
              <input
                type="text"
                value={draft.notesBody}
                onChange={(e) => setDraft({ ...draft, notesBody: e.target.value })}
                className="sg-input w-full"
              />
            </label>
          </div>

          {/* Editable Custom Fields + Delete Button */}
          <div className="space-y-2 border-t border-slate-800/80 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                Campos Editáveis Personalizados ({draft.customFields?.length || 0})
              </span>
              <button type="button" className="sg-btn sg-btn-sm" onClick={addCustomField}>
                <Plus size={13} /> Adicionar Campo Editável
              </button>
            </div>

            {(draft.customFields || []).length === 0 ? (
              <div className="text-xs text-slate-500">
                Clique em <strong>Adicionar Campo Editável</strong> para criar cards personalizados no Dashboard.
              </div>
            ) : (
              <div className="space-y-2">
                {draft.customFields.map((f) => (
                  <div
                    key={f.id}
                    className="grid grid-cols-1 items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/50 p-2 md:grid-cols-12"
                  >
                    <input
                      type="text"
                      value={f.label}
                      onChange={(e) => updateField(f.id, { label: e.target.value })}
                      placeholder="Rótulo"
                      className="sg-input text-xs md:col-span-3"
                    />
                    <input
                      type="text"
                      value={f.value}
                      onChange={(e) => updateField(f.id, { value: e.target.value })}
                      placeholder="Valor"
                      className="sg-input text-xs md:col-span-2"
                    />
                    <input
                      type="text"
                      value={f.hint || ""}
                      onChange={(e) => updateField(f.id, { hint: e.target.value })}
                      placeholder="Descrição / observação"
                      className="sg-input text-xs md:col-span-3"
                    />
                    <select
                      value={f.color || "emerald"}
                      onChange={(e) =>
                        updateField(f.id, { color: e.target.value as DashboardCustomField["color"] })
                      }
                      className="sg-input text-xs md:col-span-2"
                    >
                      <option value="emerald">Verde</option>
                      <option value="sky">Azul</option>
                      <option value="amber">Amarelo</option>
                      <option value="rose">Vermelho</option>
                      <option value="slate">Neutro</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => removeField(f.id)}
                      className="sg-btn sg-btn-sm border-rose-500/40 text-rose-300 hover:bg-rose-500/15 md:col-span-2 justify-center"
                      title="Excluir este campo"
                    >
                      <Trash2 size={13} /> Excluir
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-800/80 pt-3">
            <button type="button" className="sg-btn sg-btn-sm" onClick={onToggleEdit}>
              Cancelar
            </button>
            <button
              type="button"
              className="sg-btn-primary sg-btn-sm"
              disabled={saving}
              onClick={async () => {
                await saveConfig(draft);
                onToggleEdit();
              }}
            >
              <Save size={13} /> {saving ? "Salvando..." : "Salvar Personalização"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
