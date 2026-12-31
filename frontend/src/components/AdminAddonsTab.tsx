import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  BellRing,
  CheckCircle2,
  ExternalLink,
  FileSignature,
  KeyRound,
  LifeBuoy,
  Monitor,
  Pencil,
  Power,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "../api";
import type { AddonCatalogItem, TenantAddonItem, TenantAddonsState, TenantItem } from "../types";
import { formatBRL } from "../utils";

function fmtCents(cents?: number | null): string {
  const v = (Number(cents) || 0) / 100;
  return formatBRL(v);
}

function addonIcon(id: string) {
  switch (id) {
    case "security_compliance":
      return ShieldCheck;
    case "license_management":
      return KeyRound;
    case "helpdesk_tickets":
      return LifeBuoy;
    case "proactive_alerts":
      return BellRing;
    case "asset_custody":
      return FileSignature;
    case "endpoint_control":
      return SlidersHorizontal;
    case "productivity_usage":
      return Activity;
    case "remote_access":
      return Monitor;
    default:
      return Sparkles;
  }
}

export function AdminAddonsTab({
  tenants,
  initialTenantId,
  onTenantsReload,
  onOpenModule,
  onToast,
}: {
  tenants: TenantItem[];
  initialTenantId?: string;
  onTenantsReload: () => Promise<void> | void;
  onOpenModule: (addonId: string, tenantId: string) => void;
  onToast: (msg: string) => void;
}) {
  const [selectedTenantId, setSelectedTenantId] = useState<string>(
    initialTenantId || tenants[0]?.id || "default",
  );
  const [tenantSearch, setTenantSearch] = useState("");
  const [state, setState] = useState<TenantAddonsState | null>(null);
  const [catalog, setCatalog] = useState<AddonCatalogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Edição de preço global no catálogo
  const [editingCatalogId, setEditingCatalogId] = useState<string | null>(null);
  const [catalogPriceInput, setCatalogPriceInput] = useState("");

  // Edição de preço customizado por tenant
  const [editingCustomId, setEditingCustomId] = useState<string | null>(null);
  const [customPriceInput, setCustomPriceInput] = useState("");

  useEffect(() => {
    if (initialTenantId && initialTenantId !== selectedTenantId) {
      setSelectedTenantId(initialTenantId);
    }
  }, [initialTenantId]);

  useEffect(() => {
    if (tenants.length > 0 && !tenants.some((t) => t.id === selectedTenantId)) {
      setSelectedTenantId(tenants[0].id);
    }
  }, [tenants, selectedTenantId]);

  const loadData = useCallback(async (tid: string) => {
    if (!tid) return;
    setLoading(true);
    try {
      const [catRes, stRes] = await Promise.all([
        api<{ catalog: AddonCatalogItem[] }>("/api/admin/addons"),
        api<TenantAddonsState>(`/api/admin/tenants/${encodeURIComponent(tid)}/addons`),
      ]);
      setCatalog(catRes.catalog || []);
      setState(stRes);
    } catch (err) {
      onToast(`Erro ao carregar add-ons: ${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    loadData(selectedTenantId);
  }, [selectedTenantId, loadData]);

  const selectedTenant = tenants.find((t) => t.id === selectedTenantId) || null;
  const baseMonthlyCents = selectedTenant
    ? selectedTenant.billing_cycle === "yearly"
      ? Math.round((selectedTenant.price_cents || 0) / 12)
      : Number(selectedTenant.price_cents || 0)
    : 0;
  const addonsMonthlyCents = state?.addons_monthly_cents || 0;
  const totalMonthlyCents = baseMonthlyCents + addonsMonthlyCents;

  const filteredTenants = tenants.filter((t) => {
    const q = tenantSearch.trim().toLowerCase();
    if (!q) return true;
    return t.name.toLowerCase().includes(q) || t.slug.toLowerCase().includes(q);
  });

  const handleToggle = async (item: TenantAddonItem) => {
    setBusyId(item.id);
    try {
      const next = !item.enabled;
      const res = await api<TenantAddonsState & { ok: boolean }>(
        `/api/admin/tenants/${encodeURIComponent(selectedTenantId)}/addons/${encodeURIComponent(item.id)}`,
        {
          method: "POST",
          body: JSON.stringify({ enabled: next }),
        },
      );
      setState(res);
      await onTenantsReload();
      onToast(
        next
          ? `Add-on "${item.name}" ativado para ${selectedTenant?.name || selectedTenantId}!`
          : `Add-on "${item.name}" desativado para ${selectedTenant?.name || selectedTenantId}.`,
      );
    } catch (err) {
      onToast(`Erro ao alternar add-on: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleBulk = async (enabled: boolean) => {
    setBulkBusy(true);
    try {
      const res = await api<TenantAddonsState & { ok: boolean }>(
        `/api/admin/tenants/${encodeURIComponent(selectedTenantId)}/addons-bulk`,
        {
          method: "POST",
          body: JSON.stringify({ enabled }),
        },
      );
      setState(res);
      await onTenantsReload();
      onToast(
        enabled
          ? `Todos os ${res.items.length} add-ons ativados em 1 clique!`
          : "Todos os add-ons desativados para este tenant.",
      );
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    } finally {
      setBulkBusy(false);
    }
  };

  const saveCatalogPrice = async (addonId: string) => {
    const parsed = Number(catalogPriceInput.replace(",", "."));
    if (Number.isNaN(parsed) || parsed < 0) {
      onToast("Informe um valor válido em reais.");
      return;
    }
    const cents = Math.round(parsed * 100);
    setBusyId(addonId);
    try {
      await api(`/api/admin/addons/catalog/${encodeURIComponent(addonId)}`, {
        method: "PATCH",
        body: JSON.stringify({ price_cents: cents }),
      });
      setEditingCatalogId(null);
      await loadData(selectedTenantId);
      await onTenantsReload();
      onToast("Preço padrão do catálogo atualizado!");
    } catch (err) {
      onToast(`Erro ao salvar preço padrão: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const saveCustomPrice = async (item: TenantAddonItem, clear = false) => {
    setBusyId(item.id);
    try {
      const payload: Record<string, unknown> = { enabled: item.enabled };
      if (clear) {
        payload.clear_custom_price = true;
      } else {
        const parsed = Number(customPriceInput.replace(",", "."));
        if (Number.isNaN(parsed) || parsed < 0) {
          onToast("Informe um valor válido em reais.");
          setBusyId(null);
          return;
        }
        payload.custom_price_cents = Math.round(parsed * 100);
      }
      const res = await api<TenantAddonsState & { ok: boolean }>(
        `/api/admin/tenants/${encodeURIComponent(selectedTenantId)}/addons/${encodeURIComponent(item.id)}`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      setState(res);
      setEditingCustomId(null);
      await onTenantsReload();
      onToast(clear ? "Preço customizado removido (voltou ao padrão)." : "Preço customizado aplicado ao tenant!");
    } catch (err) {
      onToast(`Erro ao atualizar preço: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Barra superior: Seletor de Tenant + Resumo Financeiro */}
      <div className="sg-panel p-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-3">
            <div className="relative min-w-[200px] flex-1 max-w-xs">
              <Search
                size={14}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500"
              />
              <input
                className="sg-input pl-8 text-xs"
                placeholder="Filtrar cliente..."
                value={tenantSearch}
                onChange={(e) => setTenantSearch(e.target.value)}
              />
            </div>
            <select
              className="sg-input min-w-[230px] text-xs font-medium"
              value={selectedTenantId}
              onChange={(e) => setSelectedTenantId(e.target.value)}
            >
              {filteredTenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.addons_count || 0} add-ons)
                </option>
              ))}
            </select>
            <button
              type="button"
              className="sg-btn sg-btn-sm"
              onClick={() => loadData(selectedTenantId)}
              disabled={loading}
            >
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Atualizar
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="sg-btn-primary sg-btn-sm"
              disabled={bulkBusy || loading}
              onClick={() => handleBulk(true)}
            >
              <Power size={13} /> Ativar todos (1 clique)
            </button>
            <button
              type="button"
              className="sg-btn sg-btn-sm border-rose-500/30 text-rose-300 hover:bg-rose-500/15"
              disabled={bulkBusy || loading}
              onClick={() => handleBulk(false)}
            >
              Desativar todos
            </button>
          </div>
        </div>

        {/* Barra de composição de receita do tenant selecionado */}
        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-800/80 pt-3.5 sm:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-sg-input/50 px-3 py-2">
            <span className="text-[11px] text-slate-400">Plano Base</span>
            <strong className="mt-0.5 block text-base font-bold text-slate-200">
              {fmtCents(baseMonthlyCents)}
              <span className="text-[11px] font-normal text-slate-500">/mês</span>
            </strong>
          </div>
          <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2">
            <span className="text-[11px] text-emerald-300">
              Add-ons Ativos ({state?.enabled_ids.length || 0}/{state?.items.length || 8})
            </span>
            <strong className="mt-0.5 block text-base font-bold text-emerald-400">
              + {fmtCents(addonsMonthlyCents)}
              <span className="text-[11px] font-normal text-emerald-300/70">/mês</span>
            </strong>
          </div>
          <div className="rounded-lg border border-sky-500/25 bg-sky-500/10 px-3 py-2">
            <span className="text-[11px] text-sky-300">Total Mensal do Tenant</span>
            <strong className="mt-0.5 block text-base font-bold text-white">
              {fmtCents(totalMonthlyCents)}
              <span className="text-[11px] font-normal text-slate-400">/mês</span>
            </strong>
          </div>
          <div className="rounded-lg border border-slate-800 bg-sg-input/50 px-3 py-2">
            <span className="text-[11px] text-slate-400">Ativos no Tenant</span>
            <strong className="mt-0.5 block text-base font-bold text-white">
              {state?.assets_count ?? selectedTenant?.hosts_count ?? 0}{" "}
              <span className="text-[11px] font-normal text-slate-400">equipamento(s)</span>
            </strong>
          </div>
        </div>
      </div>

      {/* Grade de Cards dos 7 Add-ons */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {(state?.items || []).map((item) => {
          const Icon = addonIcon(item.id);
          const isBusy = busyId === item.id;
          const catEntry = catalog.find((c) => c.id === item.id);
          return (
            <div
              key={item.id}
              className={`sg-panel flex flex-col justify-between p-4 transition ${
                item.enabled
                  ? "border-emerald-500/40 bg-emerald-500/[0.04]"
                  : "border-slate-800/90"
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div
                      className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
                        item.enabled
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                          : "border-slate-700 bg-slate-800/80 text-slate-400"
                      }`}
                    >
                      <Icon size={19} />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-white">{item.name}</h3>
                        {item.enabled ? (
                          <span className="sg-badge border border-emerald-500/35 bg-emerald-500/15 text-emerald-300">
                            <CheckCircle2 size={11} className="mr-1 inline" /> Ativo
                          </span>
                        ) : (
                          <span className="sg-badge border border-slate-700 bg-slate-800 text-slate-400">
                            Desativado
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                        {item.category}
                      </span>
                    </div>
                  </div>

                  {/* Toggle 1-Clique */}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleToggle(item)}
                    className={`relative inline-flex h-7 w-[52px] shrink-0 cursor-pointer items-center rounded-full border transition ${
                      item.enabled
                        ? "border-emerald-400/60 bg-emerald-500"
                        : "border-slate-600 bg-slate-700/80"
                    } ${isBusy ? "opacity-60" : ""}`}
                    title={item.enabled ? "Clique para desativar" : "Clique para ativar em 1 clique"}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                        item.enabled ? "translate-x-[26px]" : "translate-x-1"
                      }`}
                    />
                  </button>
                </div>

                <p className="mt-2.5 text-xs leading-relaxed text-slate-300">{item.description}</p>
              </div>

              {/* Rodapé: Preço padrão, preço customizado e atalho Abrir Módulo */}
              <div className="mt-4 space-y-2.5 border-t border-slate-800/80 pt-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-slate-400">Valor efetivo: </span>
                    <strong className={item.enabled ? "text-emerald-300" : "text-slate-200"}>
                      {fmtCents(item.effective_price_cents)}/mês
                    </strong>
                    {item.custom_price_cents !== null && (
                      <span className="ml-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                        Customizado
                      </span>
                    )}
                    {item.enabled && (
                      <span className="ml-2 text-[11px] text-slate-500">
                        (Cobrado: {fmtCents(item.monthly_cost_cents)}/mês)
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {item.enabled && (
                      <button
                        type="button"
                        className="sg-btn sg-btn-sm border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/15"
                        onClick={() => onOpenModule(item.id, selectedTenantId)}
                      >
                        <ExternalLink size={12} /> Abrir Módulo
                      </button>
                    )}
                  </div>
                </div>

                {/* Edição inline de preço customizado ou catálogo */}
                <div className="flex flex-wrap items-center gap-3 text-[11px]">
                  {editingCustomId === item.id ? (
                    <div className="flex items-center gap-1.5">
                      <span className="text-slate-400">R$</span>
                      <input
                        className="sg-input w-24 py-1 text-xs"
                        value={customPriceInput}
                        onChange={(e) => setCustomPriceInput(e.target.value)}
                        placeholder="0,00"
                      />
                      <button
                        type="button"
                        className="sg-btn-primary sg-btn-sm py-1 text-[11px]"
                        onClick={() => saveCustomPrice(item, false)}
                        disabled={isBusy}
                      >
                        Salvar
                      </button>
                      {item.custom_price_cents !== null && (
                        <button
                          type="button"
                          className="sg-btn sg-btn-sm py-1 text-[11px] text-amber-300"
                          onClick={() => saveCustomPrice(item, true)}
                          disabled={isBusy}
                        >
                          Resetar
                        </button>
                      )}
                      <button
                        type="button"
                        className="rounded p-1 text-slate-400 hover:text-white"
                        onClick={() => setEditingCustomId(null)}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300"
                      onClick={() => {
                        setEditingCustomId(item.id);
                        setCustomPriceInput(
                          ((item.custom_price_cents ?? item.price_cents) / 100).toFixed(2).replace(".", ","),
                        );
                      }}
                    >
                      <Pencil size={11} /> Preço p/ este tenant
                    </button>
                  )}

                  {editingCatalogId === item.id ? (
                    <div className="flex items-center gap-1.5">
                      <span className="text-slate-400">Padrão R$</span>
                      <input
                        className="sg-input w-24 py-1 text-xs"
                        value={catalogPriceInput}
                        onChange={(e) => setCatalogPriceInput(e.target.value)}
                        placeholder="0,00"
                      />
                      <button
                        type="button"
                        className="sg-btn-primary sg-btn-sm py-1 text-[11px]"
                        onClick={() => saveCatalogPrice(item.id)}
                        disabled={isBusy}
                      >
                        Aplicar
                      </button>
                      <button
                        type="button"
                        className="rounded p-1 text-slate-400 hover:text-white"
                        onClick={() => setEditingCatalogId(null)}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-200"
                      onClick={() => {
                        setEditingCatalogId(item.id);
                        setCatalogPriceInput(
                          (((catEntry?.price_cents ?? item.price_cents) || 0) / 100)
                            .toFixed(2)
                            .replace(".", ","),
                        );
                      }}
                    >
                      <Pencil size={11} /> Padrão ({fmtCents(catEntry?.price_cents ?? item.price_cents)})
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Nota informativa */}
      <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-sg-surface/60 px-4 py-2.5 text-[11.5px] text-slate-400">
        <ShieldAlert size={14} className="shrink-0 text-emerald-400" />
        <span>
          Cada ativação atualiza imediatamente as permissões da API, o cálculo de MRR, o token de licença{" "}
          <code className="font-mono text-emerald-300">SG-LIC</code> e os recursos do agente no próximo heartbeat.
        </span>
      </div>
    </div>
  );
}
