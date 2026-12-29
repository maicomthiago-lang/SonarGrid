import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Columns3, RotateCcw, Save } from "lucide-react";

export interface ColumnOption {
  key: string;
  label: string;
  defaultVisible?: boolean;
}

interface StoredColumnConfig {
  order: string[];
  visible: string[];
}

export function useColumnVisibility(storageKey: string, options: ColumnOption[]) {
  const defaultOrder = options.map((o) => o.key);
  const defaultVisible = options
    .filter((o) => o.defaultVisible !== false)
    .map((o) => o.key);

  const normalize = (raw: unknown): StoredColumnConfig => {
    const validKeys = new Set(options.map((o) => o.key));
    let order = [...defaultOrder];
    let visible = [...defaultVisible];

    if (Array.isArray(raw)) {
      // Legacy format: plain array of visible keys
      const v = raw.filter((k): k is string => typeof k === "string" && validKeys.has(k));
      if (v.length > 0) visible = v;
    } else if (raw && typeof raw === "object") {
      const obj = raw as Partial<StoredColumnConfig>;
      if (Array.isArray(obj.order)) {
        const seen = new Set<string>();
        const cleaned: string[] = [];
        for (const k of obj.order) {
          if (typeof k === "string" && validKeys.has(k) && !seen.has(k)) {
            cleaned.push(k);
            seen.add(k);
          }
        }
        for (const k of defaultOrder) {
          if (!seen.has(k)) cleaned.push(k);
        }
        order = cleaned;
      }
      if (Array.isArray(obj.visible)) {
        const v = obj.visible.filter((k): k is string => typeof k === "string" && validKeys.has(k));
        if (v.length > 0) visible = v;
      }
    }
    return { order, visible };
  };

  const [config, setConfig] = useState<StoredColumnConfig>(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) return normalize(JSON.parse(raw));
    } catch {}
    return { order: defaultOrder, visible: defaultVisible };
  });

  const saveConfig = (nextOrder: string[], nextVisible: string[]) => {
    const normalized = normalize({ order: nextOrder, visible: nextVisible });
    // Keep visibleKeys strictly following normalized.order
    const visSet = new Set(normalized.visible);
    const orderedVis = normalized.order.filter((k) => visSet.has(k));
    const finalVis = orderedVis.length > 0 ? orderedVis : [normalized.order[0]];
    const finalCfg: StoredColumnConfig = { order: normalized.order, visible: finalVis };
    setConfig(finalCfg);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(finalCfg));
    } catch {}
  };

  const orderedVisibleKeys = config.order.filter((k) => config.visible.includes(k));
  const isVisible = (key: string) => config.visible.includes(key);

  return {
    order: config.order,
    visibleKeys: orderedVisibleKeys,
    isVisible,
    saveConfig,
    defaultOrder,
    defaultVisible,
  };
}

interface ColumnPickerProps {
  options: ColumnOption[];
  order: string[];
  visibleKeys: string[];
  defaultOrder: string[];
  defaultVisible: string[];
  onSave: (nextOrder: string[], nextVisible: string[]) => void;
}

export function ColumnPicker({
  options,
  order,
  visibleKeys,
  defaultOrder,
  defaultVisible,
  onSave,
}: ColumnPickerProps) {
  const [open, setOpen] = useState(false);
  const [draftOrder, setDraftOrder] = useState<string[]>(order);
  const [draftVisible, setDraftVisible] = useState<string[]>(visibleKeys);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const labelByKey = new Map(options.map((o) => [o.key, o.label]));

  const openEditor = () => {
    setDraftOrder(order);
    setDraftVisible(visibleKeys);
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onClick);
    return () => window.removeEventListener("mousedown", onClick);
  }, [open]);

  const moveKey = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= draftOrder.length || fromIdx === toIdx) return;
    setDraftOrder((cur) => {
      const next = [...cur];
      const [item] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, item);
      return next;
    });
  };

  const toggleDraft = (key: string) => {
    setDraftVisible((cur) => {
      if (cur.includes(key)) {
        if (cur.length <= 1) return cur;
        return cur.filter((k) => k !== key);
      }
      return [...cur, key];
    });
  };

  const selectAll = () => setDraftVisible(draftOrder);
  const clearAll = () => setDraftVisible(draftOrder.length ? [draftOrder[0]] : []);
  const restoreDefault = () => {
    setDraftOrder(defaultOrder);
    setDraftVisible(defaultVisible);
  };

  const handleSave = () => {
    onSave(draftOrder, draftVisible.length ? draftVisible : [draftOrder[0]]);
    setOpen(false);
  };

  return (
    <div ref={wrapRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => (open ? setOpen(false) : openEditor())}
        className="sg-btn sg-btn-sm"
        title="Ajustar, reordenar, selecionar ou remover colunas"
      >
        <Columns3 size={14} /> Ajustar Colunas ({visibleKeys.length}/{options.length})
      </button>
      {open && (
        <div className="no-print absolute right-0 z-40 mt-1.5 w-80 rounded-xl border border-slate-700/90 bg-sg-elevated p-3 shadow-2xl">
          <div className="mb-2 flex items-center justify-between border-b border-slate-800 pb-2">
            <span className="text-xs font-semibold text-white">
              Ajustar &amp; Ordenar Colunas
            </span>
            <button
              type="button"
              onClick={restoreDefault}
              className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white"
              title="Restaurar ordem e colunas padrão"
            >
              <RotateCcw size={11} /> Padrão
            </button>
          </div>

          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={selectAll}
              className="sg-btn sg-btn-sm flex-1 justify-center text-[11px] text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/15"
            >
              Selecionar todas
            </button>
            <button
              type="button"
              onClick={clearAll}
              className="sg-btn sg-btn-sm flex-1 justify-center text-[11px] text-rose-300 border-rose-500/30 hover:bg-rose-500/15"
            >
              Excluir todas
            </button>
          </div>

          <div className="mb-1.5 text-[10px] text-slate-500">
            Arraste ou use ▲/▼ para ajustar a ordem. Mínimo de 1 coluna ativa.
          </div>

          <div className="max-h-64 space-y-1 overflow-y-auto pr-1">
            {draftOrder.map((key, idx) => {
              const label = labelByKey.get(key) || key;
              const checked = draftVisible.includes(key);
              const lockLast = checked && draftVisible.length <= 1;
              return (
                <div
                  key={key}
                  draggable
                  onDragStart={() => setDragKey(key)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (!dragKey || dragKey === key) return;
                    const fromIdx = draftOrder.indexOf(dragKey);
                    moveKey(fromIdx, idx);
                    setDragKey(null);
                  }}
                  onDragEnd={() => setDragKey(null)}
                  className={`flex items-center gap-2 rounded-md border px-2 py-1 text-xs transition ${
                    dragKey === key
                      ? "border-emerald-500 bg-emerald-500/20"
                      : checked
                        ? "border-slate-800/80 bg-emerald-500/10 text-emerald-200"
                        : "border-transparent text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={lockLast}
                    onChange={() => toggleDraft(key)}
                    className="accent-emerald-500 shrink-0"
                  />
                  <span className="flex-1 truncate cursor-grab select-none">{label}</span>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveKey(idx, idx - 1)}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-700 hover:text-white disabled:opacity-25"
                      title="Mover para cima"
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      type="button"
                      disabled={idx === draftOrder.length - 1}
                      onClick={() => moveKey(idx, idx + 1)}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-700 hover:text-white disabled:opacity-25"
                      title="Mover para baixo"
                    >
                      <ArrowDown size={12} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-2.5 flex items-center justify-end gap-2 border-t border-slate-800 pt-2.5">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="sg-btn sg-btn-sm text-[11px]"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="sg-btn-primary sg-btn-sm text-[11px]"
            >
              <Save size={12} /> Salvar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
