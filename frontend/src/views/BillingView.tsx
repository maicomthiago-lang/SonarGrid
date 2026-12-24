import { useCallback, useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { api } from "../api";
import type { BillingEvent, BillingPlan, BillingStatus } from "../types";
import { colorForPct, formatBRL, formatTime } from "../utils";

function statusBadge(status?: string) {
  switch (status) {
    case "active":
      return <span className="sg-badge bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">Ativa</span>;
    case "trialing":
      return <span className="sg-badge bg-sky-500/15 text-sky-400 border border-sky-500/30">Trial Grátis</span>;
    case "past_due":
      return <span className="sg-badge bg-amber-500/15 text-amber-400 border border-amber-500/30">Pagamento Pendente (Carência)</span>;
    case "canceled":
      return <span className="sg-badge bg-rose-500/15 text-rose-400 border border-rose-500/30">Cancelada / Bloqueada</span>;
    default:
      return <span className="sg-badge bg-slate-800 text-slate-300">{status || "—"}</span>;
  }
}

function formatPriceCents(cents?: number): string {
  const val = (Number(cents) || 0) / 100;
  return val === 0 ? "Grátis" : formatBRL(val);
}

export function BillingView({
  status: initialStatus,
  onStatusChange,
  onToast,
}: {
  status: BillingStatus | null;
  onStatusChange: (s: BillingStatus) => void;
  onToast: (msg: string) => void;
}) {
  const [status, setStatus] = useState<BillingStatus | null>(initialStatus);
  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [events, setEvents] = useState<BillingEvent[]>([]);

  const loadAll = useCallback(async () => {
    try {
      const [st, pl, ev] = await Promise.all([
        api<BillingStatus>("/api/billing/status"),
        api<{ plans: BillingPlan[] }>("/api/billing/plans"),
        api<{ events: BillingEvent[] }>("/api/billing/events"),
      ]);
      setStatus(st);
      onStatusChange(st);
      setPlans(pl.plans || []);
      setEvents(ev.events || []);
    } catch (e) {
      onToast(`Erro ao carregar assinatura: ${(e as Error).message}`);
    }
  }, [onStatusChange, onToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const selectPlan = async (planId: string) => {
    try {
      await api("/api/billing/change-plan", {
        method: "POST",
        body: JSON.stringify({ plan_id: planId, gateway: "manual" }),
      });
      await loadAll();
      onToast("Plano atualizado com sucesso!");
    } catch (e) {
      onToast(`Erro: ${(e as Error).message}`);
    }
  };

  const simulate = async (nextStatus: "active" | "past_due" | "canceled", offsetDays: number) => {
    try {
      await api("/api/billing/simulate-status", {
        method: "POST",
        body: JSON.stringify({ status: nextStatus, period_offset_days: offsetDays }),
      });
      await loadAll();
      onToast(`Status simulado: ${nextStatus}`);
    } catch (e) {
      onToast(`Erro: ${(e as Error).message}`);
    }
  };

  const sub = status?.subscription || {};
  const usage = status?.usage || {};
  const limits = status?.limits || {};
  const maxAssets = Number(limits.max_assets ?? -1);
  const assetsUsed = Number(usage.assets_count ?? 0);
  const usagePct = maxAssets > 0 ? Math.min(100, (assetsUsed / maxAssets) * 100) : 0;
  const maxUsers = Number(limits.max_users ?? -1);
  const webhookUrl = `${window.location.origin}/api/webhooks/payments`;

  return (
    <div className="space-y-5">
      <div className="sg-panel">
        <div className="sg-panel-header">
          <h2 className="text-sm font-semibold text-white">Sua Assinatura Atual</h2>
          {statusBadge(status?.status)}
        </div>
        <div className="space-y-4 p-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            <div className="rounded-lg border border-slate-800 bg-sg-input px-3 py-2.5">
              <span className="block text-[11px] text-slate-400">Plano Atual</span>
              <strong className="text-sm text-white">{sub.plan_name || "Nenhum"}</strong>
            </div>
            <div className="rounded-lg border border-slate-800 bg-sg-input px-3 py-2.5">
              <span className="block text-[11px] text-slate-400">Valor</span>
              <strong className="text-sm text-white">
                {formatPriceCents(sub.price_cents)}{" "}
                {sub.billing_cycle === "yearly" ? "/ano" : sub.billing_cycle === "monthly" ? "/mês" : ""}
              </strong>
            </div>
            <div className="rounded-lg border border-slate-800 bg-sg-input px-3 py-2.5">
              <span className="block text-[11px] text-slate-400">Vencimento</span>
              <strong className="text-sm text-white">
                {sub.current_period_end ? formatTime(sub.current_period_end) : "—"}
              </strong>
            </div>
            <div className="rounded-lg border border-slate-800 bg-sg-input px-3 py-2.5">
              <span className="block text-[11px] text-slate-400">Carência</span>
              <strong className="text-sm text-white">{sub.grace_period_days ?? 5} dia(s) após vencimento</strong>
            </div>
            <div className="rounded-lg border border-slate-800 bg-sg-input px-3 py-2.5">
              <span className="block text-[11px] text-slate-400">Ativos em uso</span>
              <strong className="text-sm text-white">
                {assetsUsed} / {maxAssets < 0 ? "Ilimitado" : maxAssets}
              </strong>
            </div>
            <div className="rounded-lg border border-slate-800 bg-sg-input px-3 py-2.5">
              <span className="block text-[11px] text-slate-400">Usuários permitidos</span>
              <strong className="text-sm text-white">{maxUsers < 0 ? "Ilimitado" : maxUsers}</strong>
            </div>
          </div>

          {maxAssets > 0 && (
            <div>
              <div className="mb-1 flex justify-between text-xs text-slate-300">
                <span>Uso de ativos do plano</span>
                <span className="font-mono">{usagePct.toFixed(0)}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full transition-all"
                  style={{ width: `${usagePct}%`, backgroundColor: colorForPct(usagePct) }}
                />
              </div>
            </div>
          )}

          {status?.message && <p className="text-sm text-slate-400">{status.message}</p>}

          {status?.allow_simulation && (
            <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-3">
              <span className="text-xs text-slate-500">Testar trava comercial:</span>
              <button type="button" className="sg-btn sg-btn-sm" onClick={() => simulate("active", 30)}>
                Simular Ativa (+30d)
              </button>
              <button type="button" className="sg-btn sg-btn-sm" onClick={() => simulate("past_due", 2)}>
                Simular Carência (past_due)
              </button>
              <button
                type="button"
                className="sg-btn sg-btn-sm border-rose-500/40 bg-rose-500/15 text-rose-400 hover:bg-rose-500/25"
                onClick={() => simulate("canceled", -1)}
              >
                Simular Bloqueio (402)
              </button>
            </div>
          )}
        </div>
      </div>

      <div>
        <h3 className="mb-3 text-base font-semibold text-white">Planos Disponíveis</h3>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {plans.map((p) => {
            const isCurrent = sub.plan_id === p.id && status?.status !== "canceled";
            const lim = p.limits || { max_assets: -1, max_users: -1 };
            const cycleLabel =
              p.billing_cycle === "yearly" ? "/ano" : p.billing_cycle === "monthly" ? "/mês" : " (14 dias)";
            return (
              <div
                key={p.id}
                className={`sg-panel flex flex-col gap-3 p-5 ${
                  p.is_recommended
                    ? "border-emerald-500/50 bg-emerald-500/5"
                    : isCurrent
                    ? "border-sky-500/50"
                    : ""
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-base text-white">{p.name}</strong>
                  {p.is_recommended ? (
                    <span className="sg-badge bg-emerald-500/15 text-emerald-400">Recomendado</span>
                  ) : isCurrent ? (
                    <span className="sg-badge bg-sky-500/15 text-sky-400">Atual</span>
                  ) : null}
                </div>
                <div className="text-2xl font-bold text-white">
                  {formatPriceCents(p.price_cents)}
                  <span className="ml-1 text-xs font-normal text-slate-400">{cycleLabel}</span>
                </div>
                <p className="text-xs text-slate-400">{p.description}</p>
                <ul className="flex-1 space-y-1.5 text-xs text-slate-300">
                  <li className="flex items-center gap-2">
                    <Check size={13} className="text-emerald-400" />
                    {lim.max_assets < 0 ? "Ativos ilimitados" : `Até ${lim.max_assets} ativos monitorados`}
                  </li>
                  <li className="flex items-center gap-2">
                    <Check size={13} className="text-emerald-400" />
                    {lim.max_users < 0 ? "Usuários ilimitados" : `Até ${lim.max_users} usuários`}
                  </li>
                  <li className="flex items-center gap-2">
                    <Check size={13} className="text-emerald-400" />
                    Descoberta LAN &amp; Inventário completo
                  </li>
                  <li className="flex items-center gap-2">
                    <Check size={13} className="text-emerald-400" />
                    {lim.priority_support ? "Suporte prioritário" : "Suporte padrão"}
                  </li>
                </ul>
                <button
                  type="button"
                  disabled={isCurrent}
                  onClick={() => selectPlan(p.id)}
                  className={p.is_recommended ? "sg-btn-primary w-full" : "sg-btn w-full"}
                >
                  {isCurrent ? "Plano Atual" : p.price_cents === 0 ? "Ativar Trial" : "Selecionar Plano"}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="sg-panel p-4">
          <h3 className="mb-2 text-sm font-semibold text-white">Integração de Pagamentos (Asaas / Stripe)</h3>
          <p className="mb-2 text-xs text-slate-400">Configure seu gateway para enviar webhooks POST para:</p>
          <div className="flex gap-2">
            <code className="flex-1 overflow-x-auto rounded-lg border border-slate-800 bg-sg-input px-3 py-2 font-mono text-xs text-emerald-300">
              {webhookUrl}
            </code>
            <button
              type="button"
              className="sg-btn sg-btn-sm shrink-0"
              onClick={async () => {
                await navigator.clipboard.writeText(webhookUrl);
                onToast("URL de webhook copiada!");
              }}
            >
              <Copy size={13} />
            </button>
          </div>
          <p className="mt-3 text-[11.5px] text-slate-500">
            Eventos suportados: PAYMENT_CONFIRMED, PAYMENT_RECEIVED, PAYMENT_OVERDUE (Asaas) e invoice.paid,
            invoice.payment_failed, customer.subscription.deleted (Stripe). Proteja via env vars ASAAS_WEBHOOK_TOKEN /
            STRIPE_WEBHOOK_SECRET.
          </p>
        </div>

        <div className="sg-panel">
          <div className="sg-panel-header">
            <h3 className="text-sm font-semibold text-white">Eventos de Pagamento Recentes</h3>
          </div>
          <div className="sg-table-wrap overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-900/70 uppercase text-slate-400">
                <tr>
                  <th className="px-4 py-2">Data</th>
                  <th className="px-4 py-2">Gateway</th>
                  <th className="px-4 py-2">Evento</th>
                  <th className="px-4 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {!events.length ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                      Nenhum evento de pagamento registrado.
                    </td>
                  </tr>
                ) : (
                  events.map((ev, i) => (
                    <tr key={ev.id ?? i}>
                      <td className="px-4 py-2 whitespace-nowrap text-slate-400">{formatTime(ev.created_at)}</td>
                      <td className="px-4 py-2 font-mono text-slate-200">{ev.gateway}</td>
                      <td className="px-4 py-2 font-mono text-slate-300">{ev.event_type}</td>
                      <td className="px-4 py-2">
                        <span className="sg-badge bg-slate-800 text-slate-300">{ev.status}</span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
