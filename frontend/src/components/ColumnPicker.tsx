import { useEffect, useRef, useState } from "react";
import { Columns3, RotateCcw } from "lucide-react";

export interface ColumnOption {
  key: string;
  label: string;
  defaultVisible?: boolean;
}

export function useColumnVisibility(storageKey: string, options: ColumnOption[]) {
  const defaultKeys = options
    .filter((o) => o.defaultVisible !== false)
    .map((o) => o.key);

  const [visibleKeys, setVisibleKeys] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const valid = parsed.filter((k) => options.some((o) => o.key === k));
          if (valid.length > 0) return valid;
        }
      }
    } catch {}
    return defaultKeys;
  });

  const persist = (next: string[]) => {
    setVisibleKeys(next);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {}
  };

  const toggle = (key: string) => {
    if (visibleKeys.includes(key)) {
      if (visibleKeys.length <= 1) return;
      persist(visibleKeys.filter((k) => k !== key));
    } else {
      persist([...visibleKeys, key]);
    }
  };

  const showAll = () => persist(options.map((o) => o.key));
  const reset = () => persist(defaultKeys);
  const isVisible = (key: string) => visibleKeys.includes(key);

  return { visibleKeys, isVisible, toggle, showAll, reset };
}

interface ColumnPickerProps {
  options: ColumnOption[];
  visibleKeys: string[];
  onToggle: (key: string) => void;
  onShowAll: () => void;
  onReset: () => void;
}

export function ColumnPicker({
  options,
  visibleKeys,
  onToggle,
  onShowAll,
  onReset,
}: ColumnPickerProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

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

  return (
    <div ref={wrapRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="sg-btn sg-btn-sm"
        title="Incluir ou remover colunas da tabela"
      >
        <Columns3 size={14} /> Colunas ({visibleKeys.length}/{options.length})
      </button>
      {open && (
        <div className="no-print absolute right-0 z-40 mt-1.5 w-60 rounded-xl border border-slate-700/90 bg-sg-elevated p-2.5 shadow-2xl">
          <div className="mb-2 flex items-center justify-between border-b border-slate-800 pb-2">
            <span className="text-xs font-semibold text-white">Exibir colunas</span>
            <div className="flex items-center gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={onShowAll}
                className="text-emerald-400 hover:underline"
              >
                Todas
              </button>
              <span className="text-slate-600">·</span>
              <button
                type="button"
                onClick={onReset}
                className="inline-flex items-center gap-0.5 text-slate-400 hover:text-white"
              >
                <RotateCcw size={10} /> Padrão
              </button>
            </div>
          </div>
          <div className="max-h-64 space-y-1 overflow-y-auto pr-1">
            {options.map((opt) => {
              const checked = visibleKeys.includes(opt.key);
              const disabled = checked && visibleKeys.length <= 1;
              return (
                <label
                  key={opt.key}
                  className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs transition ${
                    checked
                      ? "bg-emerald-500/10 text-emerald-200"
                      : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-200"
                  } ${disabled ? "opacity-60 cursor-not-allowed" : ""}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => onToggle(opt.key)}
                    className="accent-emerald-500"
                  />
                  <span className="truncate">{opt.label}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
