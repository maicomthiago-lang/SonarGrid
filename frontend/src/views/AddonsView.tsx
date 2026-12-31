import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  BellRing,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileSignature,
  KeyRound,
  LifeBuoy,
  Lock,
  Monitor,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Wifi,
} from "lucide-react";
import { api } from "../api";
import type { Host, TenantAddonItem, TenantAddonsState, TenantItem } from "../types";
import { formatBRL, formatTime } from "../utils";

function fmtCents(cents?: number | null): string {
  return formatBRL((Number(cents) || 0) / 100);
}

function fmtDuration(seconds?: number | null): string {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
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
      return ShieldCheck;
  }
}

interface AddonsViewProps {
  hosts: Host[];
  isSuperadmin: boolean;
  selectedAddonId: string;
  onSelectAddon: (id: string) => void;
  selectedTenantId: string;
  onSelectTenantId: (tid: string) => void;
  onOpenHost: (hostId: string) => void;
  onOpenAdminAddons: (tenantId: string) => void;
  onAddonsStateChange: (state: TenantAddonsState) => void;
  onToast: (msg: string) => void;
}

export function AddonsView({
  hosts,
  isSuperadmin,
  selectedAddonId,
  onSelectAddon,
  selectedTenantId,
  onSelectTenantId,
  onOpenHost,
  onOpenAdminAddons,
  onAddonsStateChange,
  onToast,
}: AddonsViewProps) {
  const [addonsState, setAddonsState] = useState<TenantAddonsState | null>(null);
  const [tenants, setTenants] = useState<TenantItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [enabling, setEnabling] = useState(false);

  const tQuery = isSuperadmin && selectedTenantId ? `?tenant_id=${encodeURIComponent(selectedTenantId)}` : "";

  const loadAddonsState = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<TenantAddonsState>(`/api/addons/my${tQuery}`);
      setAddonsState(res);
      onAddonsStateChange(res);
    } catch (err) {
      onToast(`Erro ao carregar add-ons: ${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [tQuery, onAddonsStateChange, onToast]);

  useEffect(() => {
    loadAddonsState();
  }, [loadAddonsState]);

  useEffect(() => {
    if (!isSuperadmin) return;
    api<{ tenants: TenantItem[] }>("/api/admin/tenants")
      .then((res) => setTenants(res.tenants || []))
      .catch(() => {});
  }, [isSuperadmin]);

  const items: TenantAddonItem[] = addonsState?.items || [];
  const activeItem = items.find((i) => i.id === selectedAddonId) || items[0] || null;
  const activeId = activeItem?.id || selectedAddonId || "security_compliance";

  const handleQuickEnable = async (item: TenantAddonItem) => {
    if (!isSuperadmin) return;
    setEnabling(true);
    try {
      const targetTid = selectedTenantId || addonsState?.tenant_id || "default";
      const res = await api<TenantAddonsState & { ok: boolean }>(
        `/api/admin/tenants/${encodeURIComponent(targetTid)}/addons/${encodeURIComponent(item.id)}`,
        {
          method: "POST",
          body: JSON.stringify({ enabled: true }),
        },
      );
      setAddonsState(res);
      onAddonsStateChange(res);
      onToast(`Add-on "${item.name}" ativado com sucesso!`);
    } catch (err) {
      onToast(`Erro ao ativar add-on: ${(err as Error).message}`);
    } finally {
      setEnabling(false);
    }
  };

  const tenantHosts = isSuperadmin && selectedTenantId
    ? hosts.filter((h) => (h.tenant_id || "default") === selectedTenantId)
    : hosts;

  return (
    <div className="space-y-4">
      {/* Barra superior com seletor de tenant (superadmin) + abas dos 8 add-ons */}
      <div className="sg-panel p-3.5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span className="font-semibold text-white">
              Módulos ativos: {addonsState?.enabled_ids.length ?? 0}/{items.length || 8}
            </span>
            {addonsState && addonsState.addons_monthly_cents > 0 && (
              <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                + {fmtCents(addonsState.addons_monthly_cents)}/mês
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isSuperadmin && tenants.length > 0 && (
              <select
                className="sg-input py-1.5 text-xs"
                value={selectedTenantId || addonsState?.tenant_id || "default"}
                onChange={(e) => onSelectTenantId(e.target.value)}
              >
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    Tenant: {t.name} ({t.addons_count || 0})
                  </option>
                ))}
              </select>
            )}
            {isSuperadmin && (
              <button
                type="button"
                className="sg-btn sg-btn-sm border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/15"
                onClick={() => onOpenAdminAddons(selectedTenantId || addonsState?.tenant_id || "default")}
              >
                Gerenciar Add-ons (Admin)
              </button>
            )}
            <button type="button" className="sg-btn sg-btn-sm" onClick={loadAddonsState} disabled={loading}>
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Atualizar
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {items.map((item) => {
            const Icon = addonIcon(item.id);
            const isSelected = activeId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectAddon(item.id)}
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition ${
                  isSelected
                    ? item.enabled
                      ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-300"
                      : "border-amber-500/45 bg-amber-500/15 text-amber-200"
                    : item.enabled
                      ? "border-slate-700/80 bg-sg-input/60 text-slate-200 hover:border-emerald-500/35"
                      : "border-slate-800 bg-sg-input/30 text-slate-400 hover:text-slate-200"
                }`}
              >
                <Icon size={14} />
                <span className="max-w-[190px] truncate">{item.name.split(" (")[0]}</span>
                {item.enabled ? (
                  <CheckCircle2 size={13} className="text-emerald-400" />
                ) : (
                  <Lock size={12} className="text-amber-400/80" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Estado bloqueado / Upsell */}
      {activeItem && !activeItem.enabled && (
        <div className="sg-panel flex flex-col items-center justify-center p-10 text-center">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-500/35 bg-amber-500/10 text-amber-300">
            <Lock size={26} />
          </div>
          <h2 className="text-lg font-bold text-white">{activeItem.name}</h2>
          <p className="mt-2 max-w-xl text-sm text-slate-400">{activeItem.description}</p>
          <div className="mt-4 rounded-xl border border-slate-800 bg-sg-input/60 px-5 py-3">
            <span className="block text-[11px] uppercase tracking-wider text-slate-500">Valor adicional</span>
            <strong className="text-xl font-bold text-emerald-400">
              {fmtCents(activeItem.effective_price_cents)}
              <span className="text-xs font-normal text-slate-400">/mês</span>
            </strong>
          </div>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            {isSuperadmin ? (
              <button
                type="button"
                className="sg-btn-primary"
                disabled={enabling}
                onClick={() => handleQuickEnable(activeItem)}
              >
                <CheckCircle2 size={16} /> {enabling ? "Ativando..." : "Ativar este módulo em 1 clique"}
              </button>
            ) : (
              <p className="text-xs text-slate-400">
                Solicite ao administrador do SonarGrid a ativação deste módulo para o seu tenant.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Módulos ativos */}
      {activeItem && activeItem.enabled && activeId === "security_compliance" && (
        <CompliancePanel tQuery={tQuery} onOpenHost={onOpenHost} onToast={onToast} />
      )}
      {activeItem && activeItem.enabled && activeId === "license_management" && (
        <LicensesPanel tQuery={tQuery} onToast={onToast} />
      )}
      {activeItem && activeItem.enabled && activeId === "helpdesk_tickets" && (
        <TicketsPanel tQuery={tQuery} hosts={tenantHosts} onOpenHost={onOpenHost} onToast={onToast} />
      )}
      {activeItem && activeItem.enabled && activeId === "proactive_alerts" && (
        <AlertsPanel tQuery={tQuery} onToast={onToast} />
      )}
      {activeItem && activeItem.enabled && activeId === "asset_custody" && (
        <CustodyPanel tQuery={tQuery} hosts={tenantHosts} onToast={onToast} />
      )}
      {activeItem && activeItem.enabled && activeId === "endpoint_control" && (
        <EndpointControlPanel tQuery={tQuery} hosts={tenantHosts} onToast={onToast} />
      )}
      {activeItem && activeItem.enabled && activeId === "productivity_usage" && (
        <ProductivityPanel tQuery={tQuery} onOpenHost={onOpenHost} onToast={onToast} />
      )}
      {activeItem && activeItem.enabled && activeId === "remote_access" && (
        <RemoteAccessPanel tQuery={tQuery} onOpenHost={onOpenHost} onToast={onToast} />
      )}
    </div>
  );
}

/* ============================================================================
 * 1. Segurança, Compliance & Auditoria LGPD
 * ============================================================================ */
function CompliancePanel({
  tQuery,
  onOpenHost,
  onToast,
}: {
  tQuery: string;
  onOpenHost: (id: string) => void;
  onToast: (msg: string) => void;
}) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [reqBl, setReqBl] = useState(true);
  const [reqAv, setReqAv] = useState(true);
  const [reqSb, setReqSb] = useState(true);
  const [maxAdmins, setMaxAdmins] = useState(2);
  const [forbidden, setForbidden] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<any>(`/api/addons/compliance${tQuery}`);
      setData(res);
      const p = res.policy || {};
      setReqBl(Boolean(p.require_bitlocker ?? true));
      setReqAv(Boolean(p.require_antivirus ?? true));
      setReqSb(Boolean(p.require_secure_boot ?? true));
      setMaxAdmins(Number(p.max_local_admins ?? 2));
      setForbidden((p.forbidden_software || []).join(", "));
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [tQuery, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSavePolicy = async () => {
    setSaving(true);
    try {
      const res = await api<any>(`/api/addons/compliance/policy${tQuery}`, {
        method: "POST",
        body: JSON.stringify({
          require_bitlocker: reqBl,
          require_antivirus: reqAv,
          require_secure_boot: reqSb,
          max_local_admins: Number(maxAdmins),
          forbidden_software: forbidden,
        }),
      });
      setData(res.policy || res);
      onToast("Política LGPD/ISO atualizada e frota reavaliada!");
    } catch (err) {
      onToast(`Erro ao salvar política: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const sum = data?.summary || {};
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <KpiCard label="Score Compliance" value={`${data?.score_pct ?? 100}%`} tone="emerald" />
        <KpiCard label="Conformes" value={sum.compliant_hosts ?? 0} />
        <KpiCard label="Sem BitLocker" value={sum.no_bitlocker ?? 0} tone={sum.no_bitlocker ? "amber" : undefined} />
        <KpiCard label="Sem Antivírus" value={sum.no_antivirus ?? 0} tone={sum.no_antivirus ? "rose" : undefined} />
        <KpiCard label="Secure Boot Off" value={sum.secure_boot_disabled ?? 0} tone={sum.secure_boot_disabled ? "amber" : undefined} />
        <KpiCard label="Shadow IT" value={sum.forbidden_software_hits ?? 0} tone={sum.forbidden_software_hits ? "rose" : undefined} />
      </div>

      <div className="sg-panel p-4">
        <h3 className="mb-3 text-sm font-semibold text-white">Política de Compliance LGPD / ISO 27001</h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <label className="flex items-center gap-2 text-xs text-slate-200">
            <input type="checkbox" checked={reqBl} onChange={(e) => setReqBl(e.target.checked)} /> Exigir BitLocker
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-200">
            <input type="checkbox" checked={reqAv} onChange={(e) => setReqAv(e.target.checked)} /> Exigir Antivírus Ativo
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-200">
            <input type="checkbox" checked={reqSb} onChange={(e) => setReqSb(e.target.checked)} /> Exigir Secure Boot
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-200">
            <span>Máx. admins locais:</span>
            <input
              type="number"
              min={0}
              max={50}
              className="sg-input w-20 py-1 text-xs"
              value={maxAdmins}
              onChange={(e) => setMaxAdmins(Number(e.target.value))}
            />
          </label>
        </div>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="flex-1 text-xs text-slate-400">
            Softwares proibidos (separados por vírgula)
            <input
              className="sg-input mt-1 text-xs"
              value={forbidden}
              onChange={(e) => setForbidden(e.target.value)}
              placeholder="utorrent, bittorrent, kmspico"
            />
          </label>
          <button type="button" className="sg-btn-primary sg-btn-sm" onClick={handleSavePolicy} disabled={saving || loading}>
            {saving ? "Reavaliando..." : "Salvar & Auditar"}
          </button>
        </div>
      </div>

      <div className="sg-panel overflow-x-auto">
        <div className="sg-panel-header">
          <h3 className="text-sm font-semibold text-white">Auditoria por Equipamento</h3>
        </div>
        <table className="w-full min-w-[700px] text-left text-xs">
          <thead className="border-b border-slate-800 bg-sg-input/60 text-[11px] uppercase text-slate-400">
            <tr>
              <th className="px-4 py-2">Host</th>
              <th className="px-4 py-2">Score</th>
              <th className="px-4 py-2">BitLocker</th>
              <th className="px-4 py-2">Antivírus</th>
              <th className="px-4 py-2">Secure Boot</th>
              <th className="px-4 py-2">Admins Locais</th>
              <th className="px-4 py-2">Violações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {(data?.hosts_audit || []).map((h: any) => (
              <tr key={h.host_id} className="hover:bg-slate-800/30">
                <td className="px-4 py-2.5">
                  <button
                    type="button"
                    className="font-semibold text-emerald-400 hover:underline"
                    onClick={() => onOpenHost(h.host_id)}
                  >
                    {h.host_name}
                  </button>
                  <div className="text-[11px] text-slate-500">{h.ip_address || h.os_name}</div>
                </td>
                <td className="px-4 py-2.5 font-bold text-white">{h.score_pct}%</td>
                <td className="px-4 py-2.5">{okBadge(h.bitlocker_ok)}</td>
                <td className="px-4 py-2.5">
                  {okBadge(h.antivirus_ok)} <span className="ml-1 text-[11px] text-slate-400">{h.antivirus_name}</span>
                </td>
                <td className="px-4 py-2.5">{okBadge(h.secure_boot_ok)}</td>
                <td className="px-4 py-2.5 text-slate-200">{h.local_admins_count}</td>
                <td className="px-4 py-2.5 text-slate-300">
                  {h.issues_count === 0 ? (
                    <span className="text-emerald-400">OK</span>
                  ) : (
                    (h.issues || []).map((i: any) => i.message).join(" · ")
                  )}
                </td>
              </tr>
            ))}
            {(!data?.hosts_audit || data.hosts_audit.length === 0) && (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-slate-500">
                  Nenhum equipamento com agente para auditar.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ============================================================================
 * 2. Gestão de Licenças & Contratos (SAM)
 * ============================================================================ */
function LicensesPanel({ tQuery, onToast }: { tQuery: string; onToast: (msg: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [softwareName, setSoftwareName] = useState("");
  const [vendor, setVendor] = useState("");
  const [seats, setSeats] = useState(10);
  const [unitCostReais, setUnitCostReais] = useState("0");
  const [cycle, setCycle] = useState("yearly");
  const [expiresAt, setExpiresAt] = useState("");
  const [invoice, setInvoice] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await api<any>(`/api/addons/licenses${tQuery}`);
      setData(res);
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  }, [tQuery, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const costCents = Math.round((Number(unitCostReais.replace(",", ".")) || 0) * 100);
      await api(`/api/addons/licenses${tQuery}`, {
        method: "POST",
        body: JSON.stringify({
          software_name: softwareName,
          match_pattern: softwareName,
          vendor,
          seats_purchased: Number(seats),
          unit_cost_cents: costCents,
          billing_cycle: cycle,
          expires_at: expiresAt,
          invoice_number: invoice,
        }),
      });
      setSoftwareName("");
      setVendor("");
      setInvoice("");
      setExpiresAt("");
      await load();
      onToast("Contrato de licença cadastrado!");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api(`/api/addons/licenses/${encodeURIComponent(id)}${tQuery}`, { method: "DELETE" });
      await load();
      onToast("Licença removida.");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const sum = data?.summary || {};
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <KpiCard label="Contratos" value={sum.total_contracts ?? 0} />
        <KpiCard label="Excedidos" value={sum.overused ?? 0} tone={sum.overused ? "rose" : undefined} />
        <KpiCard label="Vencendo (30d)" value={sum.expiring ?? 0} tone={sum.expiring ? "amber" : undefined} />
        <KpiCard label="Custo Anual" value={fmtCents(sum.total_annual_cost_cents)} />
        <KpiCard label="Economia Ociosa" value={fmtCents(sum.potential_savings_cents)} tone="emerald" />
      </div>

      <form onSubmit={handleCreate} className="sg-panel grid grid-cols-1 gap-3 p-4 md:grid-cols-6">
        <input className="sg-input text-xs md:col-span-2" placeholder="Software (ex.: Microsoft Office)" value={softwareName} onChange={(e) => setSoftwareName(e.target.value)} required />
        <input className="sg-input text-xs" placeholder="Fornecedor" value={vendor} onChange={(e) => setVendor(e.target.value)} />
        <input type="number" min={1} className="sg-input text-xs" placeholder="Qtd." value={seats} onChange={(e) => setSeats(Number(e.target.value))} />
        <input className="sg-input text-xs" placeholder="Custo/licença R$" value={unitCostReais} onChange={(e) => setUnitCostReais(e.target.value)} />
        <select className="sg-input text-xs" value={cycle} onChange={(e) => setCycle(e.target.value)}>
          <option value="yearly">Anual</option>
          <option value="monthly">Mensal</option>
          <option value="perpetual">Perpétua</option>
        </select>
        <input className="sg-input text-xs md:col-span-2" placeholder="Nº Nota Fiscal / Contrato" value={invoice} onChange={(e) => setInvoice(e.target.value)} />
        <input type="date" className="sg-input text-xs md:col-span-2" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
        <button type="submit" className="sg-btn-primary sg-btn-sm md:col-span-2">
          <Plus size={14} /> Adicionar Licença
        </button>
      </form>

      <div className="sg-panel overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-xs">
          <thead className="border-b border-slate-800 bg-sg-input/60 text-[11px] uppercase text-slate-400">
            <tr>
              <th className="px-4 py-2">Software</th>
              <th className="px-4 py-2">Compradas × Instaladas</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2">Custo Anual</th>
              <th className="px-4 py-2">Vencimento</th>
              <th className="px-4 py-2 text-right">Ação</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {(data?.items || []).map((l: any) => (
              <tr key={l.id} className="hover:bg-slate-800/30">
                <td className="px-4 py-2.5">
                  <div className="font-semibold text-white">{l.software_name}</div>
                  <div className="text-[11px] text-slate-500">{l.vendor || "—"} {l.invoice_number ? `· NF ${l.invoice_number}` : ""}</div>
                </td>
                <td className="px-4 py-2.5 text-slate-200">
                  {l.seats_purchased} × {l.seats_installed}
                </td>
                <td className="px-4 py-2.5">
                  <span className={`sg-badge border ${
                    l.compliance_status === "overused" || l.compliance_status === "expired"
                      ? "border-rose-500/35 bg-rose-500/15 text-rose-300"
                      : l.compliance_status === "expiring"
                        ? "border-amber-500/35 bg-amber-500/15 text-amber-300"
                        : "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                  }`}>
                    {l.compliance_status}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-slate-200">{fmtCents(l.total_annual_cost_cents)}</td>
                <td className="px-4 py-2.5 text-slate-300">{l.expires_at ? formatTime(l.expires_at) : "—"}</td>
                <td className="px-4 py-2.5 text-right">
                  <button type="button" className="rounded p-1 text-rose-400 hover:bg-rose-500/15" onClick={() => handleDelete(l.id)}>
                    <Trash2 size={13} />
                  </button>
                </td>
              </tr>
            ))}
            {(!data?.items || data.items.length === 0) && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                  Nenhum contrato de licença cadastrado ainda.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ============================================================================
 * 3. Help Desk / Chamados Integrados ao Ativo
 * ============================================================================ */
function TicketsPanel({
  tQuery,
  hosts,
  onOpenHost,
  onToast,
}: {
  tQuery: string;
  hosts: Host[];
  onOpenHost: (id: string) => void;
  onToast: (msg: string) => void;
}) {
  const [data, setData] = useState<any>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [hostId, setHostId] = useState("");
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState("normal");
  const [desc, setDesc] = useState("");
  const [comment, setComment] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await api<any>(`/api/addons/tickets${tQuery}`);
      setData(res);
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  }, [tQuery, onToast]);

  const loadDetail = useCallback(async (tid: string) => {
    try {
      const res = await api<any>(`/api/addons/tickets/${encodeURIComponent(tid)}${tQuery}`);
      setDetail(res);
      setData((prev: any) => {
        if (!prev?.items) return prev;
        let dec = 0;
        const nextItems = prev.items.map((it: any) => {
          if (it.id === tid && it.unread_for_admin) {
            dec = 1;
            return { ...it, unread_for_admin: false };
          }
          return it;
        });
        if (!dec) return prev;
        return {
          ...prev,
          items: nextItems,
          summary: {
            ...(prev.summary || {}),
            unread_admin_count: Math.max(0, Number(prev.summary?.unread_admin_count || 0) - 1),
          },
        };
      });
    } catch {}
  }, [tQuery]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
    else setDetail(null);
  }, [selectedId, loadDetail]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api<any>(`/api/addons/tickets${tQuery}`, {
        method: "POST",
        body: JSON.stringify({ host_id: hostId, title, priority, description: desc }),
      });
      setTitle("");
      setDesc("");
      await load();
      if (res.ticket?.id) setSelectedId(res.ticket.id);
      onToast("Chamado criado com diagnóstico anexado!");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const handleStatus = async (tid: string, status: string) => {
    try {
      await api(`/api/addons/tickets/${encodeURIComponent(tid)}${tQuery}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      await load();
      await loadDetail(tid);
      onToast("Status do chamado atualizado.");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const handleComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !comment.trim()) return;
    try {
      await api(`/api/addons/tickets/${encodeURIComponent(selectedId)}/comments${tQuery}`, {
        method: "POST",
        body: JSON.stringify({ body: comment }),
      });
      setComment("");
      await loadDetail(selectedId);
      onToast("Resposta enviada! O usuário será alertado na bandeja do Windows.");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const sum = data?.summary || {};
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <KpiCard label="Total" value={sum.total ?? 0} />
        <KpiCard label="Não lidos (TI)" value={sum.unread_admin_count ?? 0} tone={sum.unread_admin_count ? "amber" : undefined} />
        <KpiCard label="Abertos" value={sum.open ?? 0} tone="amber" />
        <KpiCard label="Em Atendimento" value={sum.in_progress ?? 0} />
        <KpiCard label="Resolvidos" value={sum.resolved ?? 0} tone="emerald" />
        <KpiCard label="SLA Vencido" value={sum.sla_breached ?? 0} tone={sum.sla_breached ? "rose" : undefined} />
      </div>

      <form onSubmit={handleCreate} className="sg-panel grid grid-cols-1 gap-3 p-4 md:grid-cols-4">
        <input className="sg-input text-xs md:col-span-2" placeholder="Título do chamado..." value={title} onChange={(e) => setTitle(e.target.value)} required />
        <select className="sg-input text-xs" value={hostId} onChange={(e) => setHostId(e.target.value)}>
          <option value="">Sem ativo vinculado</option>
          {hosts.map((h) => (
            <option key={h.id} value={h.id}>{h.alias || h.hostname}</option>
          ))}
        </select>
        <select className="sg-input text-xs" value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="low">Baixa (SLA 48h)</option>
          <option value="normal">Normal (SLA 24h)</option>
          <option value="high">Alta (SLA 4h)</option>
          <option value="critical">Crítica (SLA 2h)</option>
        </select>
        <input className="sg-input text-xs md:col-span-3" placeholder="Descrição do problema..." value={desc} onChange={(e) => setDesc(e.target.value)} />
        <button type="submit" className="sg-btn-primary sg-btn-sm">
          <Plus size={14} /> Abrir Chamado
        </button>
      </form>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="sg-panel lg:col-span-2 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-sg-input/60 text-[11px] uppercase text-slate-400">
              <tr>
                <th className="px-3 py-2">#</th>
                <th className="px-3 py-2">Título</th>
                <th className="px-3 py-2">Ativo</th>
                <th className="px-3 py-2">Origem</th>
                <th className="px-3 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {(data?.items || []).map((tk: any) => (
                <tr
                  key={tk.id}
                  onClick={() => setSelectedId(tk.id)}
                  className={`cursor-pointer hover:bg-slate-800/40 ${
                    selectedId === tk.id
                      ? "bg-emerald-500/10"
                      : tk.unread_for_admin
                        ? "bg-amber-500/5"
                        : ""
                  }`}
                >
                  <td className="px-3 py-2 font-mono text-slate-400">#{tk.ticket_number}</td>
                  <td className="px-3 py-2 font-medium text-white">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>{tk.title}</span>
                      {tk.unread_for_admin && (
                        <span className="rounded border border-amber-500/40 bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                          Nova resposta
                        </span>
                      )}
                      {!tk.unread_for_admin && tk.unread_for_user && (
                        <span className="rounded border border-sky-500/30 bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                          Aguard. leitura
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-slate-300">{tk.host_name || "—"}</td>
                  <td className="px-3 py-2 text-[11px] text-slate-400">{tk.source === "agent_tray" ? "Bandeja Win" : "Web"}</td>
                  <td className="px-3 py-2"><span className="sg-badge border border-slate-700 bg-slate-800 text-slate-200">{tk.status}</span></td>
                </tr>
              ))}
              {(!data?.items || data.items.length === 0) && (
                <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">Nenhum chamado aberto.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="sg-panel p-4 text-xs">
          {detail ? (
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="font-mono text-[11px] text-slate-400">#{detail.ticket_number}</span>
                  <h4 className="text-sm font-bold text-white">{detail.title}</h4>
                </div>
                <select
                  className="sg-input py-1 text-[11px]"
                  value={detail.status}
                  onChange={(e) => handleStatus(detail.id, e.target.value)}
                >
                  <option value="open">Aberto</option>
                  <option value="in_progress">Em andamento</option>
                  <option value="waiting">Aguardando</option>
                  <option value="resolved">Resolvido</option>
                  <option value="closed">Fechado</option>
                </select>
              </div>
              <p className="text-slate-300">{detail.description || "Sem descrição."}</p>
              {detail.host_id && (
                <div className="rounded-lg border border-slate-800 bg-sg-input/60 p-2.5 text-[11px]">
                  <button type="button" className="font-semibold text-emerald-400 hover:underline" onClick={() => onOpenHost(detail.host_id)}>
                    {detail.host_name || detail.host_id}
                  </button>
                  <div className="mt-1 text-slate-400">
                    IP: {detail.diagnostics?.ip_address || "—"} · CPU: {detail.diagnostics?.cpu_pct ?? "—"}% · RAM: {detail.diagnostics?.ram_pct ?? "—"}%
                  </div>
                </div>
              )}
              <div className="max-h-48 space-y-2 overflow-y-auto border-t border-slate-800 pt-2">
                {(detail.comments || []).map((c: any) => (
                  <div key={c.id} className="rounded bg-slate-800/60 p-2">
                    <div className="flex justify-between text-[10px] text-slate-400">
                      <span className="font-semibold text-emerald-300">{c.author}</span>
                      <span>{formatTime(c.created_at)}</span>
                    </div>
                    <p className="mt-1 text-slate-200">{c.body}</p>
                  </div>
                ))}
              </div>
              <form onSubmit={handleComment} className="flex gap-1.5">
                <input className="sg-input flex-1 py-1.5 text-xs" placeholder="Responder..." value={comment} onChange={(e) => setComment(e.target.value)} />
                <button type="submit" className="sg-btn-primary sg-btn-sm"><Send size={13} /></button>
              </form>
            </div>
          ) : (
            <p className="py-10 text-center text-slate-500">Selecione um chamado para ver diagnóstico e comentários.</p>
          )}
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 4. Alertas Proativos
 * ============================================================================ */
function AlertsPanel({ tQuery, onToast }: { tQuery: string; onToast: (msg: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [cfg, setCfg] = useState<any>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api<any>(`/api/addons/alerts${tQuery}`);
      setData(res);
      setCfg(res.config || {});
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  }, [tQuery, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSave = async () => {
    setBusy(true);
    try {
      await api(`/api/addons/alerts/config${tQuery}`, { method: "POST", body: JSON.stringify(cfg) });
      await load();
      onToast("Configuração de alertas salva!");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleScan = async () => {
    setBusy(true);
    try {
      const res = await api<any>(`/api/addons/alerts/scan${tQuery}`, { method: "POST" });
      await load();
      onToast(`Varredura concluída: ${res.new_alerts || 0} novo(s) alerta(s).`);
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setBusy(true);
    try {
      await api(`/api/addons/alerts/test${tQuery}`, { method: "POST" });
      await load();
      onToast("Evento de teste enviado!");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAck = async (id: number) => {
    try {
      await api(`/api/addons/alerts/${id}/ack${tQuery}`, { method: "POST" });
      await load();
    } catch {}
  };

  return (
    <div className="space-y-4">
      <div className="sg-panel space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">Regras & Canais (WhatsApp, Teams, Telegram, Webhook)</h3>
          <div className="flex gap-2">
            <button type="button" className="sg-btn sg-btn-sm" onClick={handleScan} disabled={busy}>Varrer Agora</button>
            <button type="button" className="sg-btn sg-btn-sm" onClick={handleTest} disabled={busy}>Testar Alerta</button>
            <button type="button" className="sg-btn-primary sg-btn-sm" onClick={handleSave} disabled={busy}>Salvar</button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 text-xs">
          <label className="text-slate-400">CPU %<input type="number" className="sg-input mt-1 text-xs" value={cfg.cpu_threshold_pct ?? 90} onChange={(e) => setCfg({ ...cfg, cpu_threshold_pct: Number(e.target.value) })} /></label>
          <label className="text-slate-400">RAM %<input type="number" className="sg-input mt-1 text-xs" value={cfg.ram_threshold_pct ?? 90} onChange={(e) => setCfg({ ...cfg, ram_threshold_pct: Number(e.target.value) })} /></label>
          <label className="text-slate-400">Disco %<input type="number" className="sg-input mt-1 text-xs" value={cfg.disk_threshold_pct ?? 90} onChange={(e) => setCfg({ ...cfg, disk_threshold_pct: Number(e.target.value) })} /></label>
          <label className="text-slate-400">Cooldown (min)<input type="number" className="sg-input mt-1 text-xs" value={cfg.cooldown_minutes ?? 60} onChange={(e) => setCfg({ ...cfg, cooldown_minutes: Number(e.target.value) })} /></label>
          <label className="text-slate-400 md:col-span-2">Webhook (Teams/Slack/Genérico)<input className="sg-input mt-1 text-xs" value={cfg.webhook_url || ""} onChange={(e) => setCfg({ ...cfg, webhook_url: e.target.value })} placeholder="https://..." /></label>
          <label className="text-slate-400">Telegram Bot Token<input className="sg-input mt-1 text-xs" value={cfg.telegram_bot_token || ""} onChange={(e) => setCfg({ ...cfg, telegram_bot_token: e.target.value })} /></label>
          <label className="text-slate-400">Telegram Chat ID<input className="sg-input mt-1 text-xs" value={cfg.telegram_chat_id || ""} onChange={(e) => setCfg({ ...cfg, telegram_chat_id: e.target.value })} /></label>
          <label className="text-slate-400 md:col-span-2">WhatsApp Webhook URL<input className="sg-input mt-1 text-xs" value={cfg.whatsapp_webhook_url || ""} onChange={(e) => setCfg({ ...cfg, whatsapp_webhook_url: e.target.value })} /></label>
          <label className="text-slate-400 md:col-span-2">WhatsApp Destino (nº/grupo)<input className="sg-input mt-1 text-xs" value={cfg.whatsapp_target || ""} onChange={(e) => setCfg({ ...cfg, whatsapp_target: e.target.value })} /></label>
        </div>
      </div>

      <div className="sg-panel overflow-x-auto">
        <div className="sg-panel-header">
          <h3 className="text-sm font-semibold text-white">Histórico de Alertas ({data?.unacked_count ?? 0} pendente(s))</h3>
        </div>
        <table className="w-full min-w-[680px] text-left text-xs">
          <thead className="border-b border-slate-800 bg-sg-input/60 text-[11px] uppercase text-slate-400">
            <tr>
              <th className="px-4 py-2">Data</th>
              <th className="px-4 py-2">Severidade</th>
              <th className="px-4 py-2">Ativo</th>
              <th className="px-4 py-2">Evento</th>
              <th className="px-4 py-2 text-right">Ação</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {(data?.events || []).map((ev: any) => (
              <tr key={ev.id} className="hover:bg-slate-800/30">
                <td className="px-4 py-2 text-slate-400">{formatTime(ev.created_at)}</td>
                <td className="px-4 py-2 uppercase text-[11px] font-semibold text-amber-300">{ev.severity}</td>
                <td className="px-4 py-2 text-white">{ev.host_name || "—"}</td>
                <td className="px-4 py-2">
                  <div className="font-medium text-white">{ev.title}</div>
                  <div className="text-[11px] text-slate-400">{ev.detail}</div>
                </td>
                <td className="px-4 py-2 text-right">
                  {ev.acknowledged ? (
                    <span className="text-emerald-400">Reconhecido</span>
                  ) : (
                    <button type="button" className="sg-btn sg-btn-sm py-1 text-[11px]" onClick={() => handleAck(ev.id)}>Ack</button>
                  )}
                </td>
              </tr>
            ))}
            {(!data?.events || data.events.length === 0) && (
              <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">Nenhum alerta registrado.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ============================================================================
 * 5. Termo de Custódia Digital & Ciclo Patrimonial
 * ============================================================================ */
function CustodyPanel({ tQuery, hosts, onToast }: { tQuery: string; hosts: Host[]; onToast: (msg: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [hostId, setHostId] = useState("");
  const [termType, setTermType] = useState("entrega");
  const [empName, setEmpName] = useState("");
  const [empDoc, setEmpDoc] = useState("");
  const [accessories, setAccessories] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await api<any>(`/api/addons/custody${tQuery}`);
      setData(res);
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  }, [tQuery, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api(`/api/addons/custody${tQuery}`, {
        method: "POST",
        body: JSON.stringify({ host_id: hostId, term_type: termType, employee_name: empName, employee_doc: empDoc, accessories }),
      });
      setEmpName("");
      setEmpDoc("");
      setAccessories("");
      await load();
      onToast("Termo de custódia criado! Copie o link para assinatura digital.");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const copyLink = (token: string) => {
    const url = `${window.location.origin}/custody/${token}`;
    navigator.clipboard?.writeText(url);
    onToast("Link de assinatura copiado!");
  };

  const sum = data?.summary || {};
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard label="Total Termos" value={sum.total ?? 0} />
        <KpiCard label="Pendentes" value={sum.pending ?? 0} tone="amber" />
        <KpiCard label="Assinados" value={sum.signed ?? 0} tone="emerald" />
        <KpiCard label="Devolvidos" value={sum.returned ?? 0} />
      </div>

      <form onSubmit={handleCreate} className="sg-panel grid grid-cols-1 gap-3 p-4 md:grid-cols-5">
        <select className="sg-input text-xs" value={hostId} onChange={(e) => setHostId(e.target.value)} required>
          <option value="">Selecione o ativo...</option>
          {hosts.map((h) => (
            <option key={h.id} value={h.id}>{h.alias || h.hostname}</option>
          ))}
        </select>
        <select className="sg-input text-xs" value={termType} onChange={(e) => setTermType(e.target.value)}>
          <option value="entrega">Entrega</option>
          <option value="devolucao">Devolução</option>
        </select>
        <input className="sg-input text-xs" placeholder="Nome do colaborador" value={empName} onChange={(e) => setEmpName(e.target.value)} required />
        <input className="sg-input text-xs" placeholder="CPF / Matrícula" value={empDoc} onChange={(e) => setEmpDoc(e.target.value)} />
        <button type="submit" className="sg-btn-primary sg-btn-sm"><Plus size={14} /> Emitir Termo</button>
        <input className="sg-input text-xs md:col-span-5" placeholder="Acessórios (carregador, mouse, mochila...)" value={accessories} onChange={(e) => setAccessories(e.target.value)} />
      </form>

      <div className="sg-panel overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-xs">
          <thead className="border-b border-slate-800 bg-sg-input/60 text-[11px] uppercase text-slate-400">
            <tr>
              <th className="px-4 py-2">Colaborador</th>
              <th className="px-4 py-2">Equipamento</th>
              <th className="px-4 py-2">Tipo</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2 text-right">Link / Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {(data?.items || []).map((tm: any) => (
              <tr key={tm.id} className="hover:bg-slate-800/30">
                <td className="px-4 py-2.5">
                  <div className="font-semibold text-white">{tm.employee_name}</div>
                  <div className="text-[11px] text-slate-500">{tm.employee_doc || "—"}</div>
                </td>
                <td className="px-4 py-2.5 text-slate-200">{tm.asset_snapshot?.hostname || tm.host_id}</td>
                <td className="px-4 py-2.5 uppercase text-[11px] text-slate-300">{tm.term_type}</td>
                <td className="px-4 py-2.5">
                  <span className={`sg-badge border ${
                    tm.status === "signed" || tm.status === "returned"
                      ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                      : "border-amber-500/35 bg-amber-500/15 text-amber-300"
                  }`}>
                    {tm.status}
                  </span>
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex justify-end gap-1.5">
                    <button type="button" className="sg-btn sg-btn-sm py-1 text-[11px]" onClick={() => copyLink(tm.sign_token)}>
                      <Copy size={12} /> Link
                    </button>
                    <a
                      href={`/custody/${tm.sign_token}`}
                      target="_blank"
                      rel="noreferrer"
                      className="sg-btn sg-btn-sm py-1 text-[11px]"
                    >
                      <ExternalLink size={12} /> Abrir
                    </a>
                  </div>
                </td>
              </tr>
            ))}
            {(!data?.items || data.items.length === 0) && (
              <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">Nenhum termo emitido ainda.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ============================================================================
 * 6. Controle de Endpoints (USB, Energia, Pop-ups & WoL)
 * ============================================================================ */
function EndpointControlPanel({ tQuery, hosts, onToast }: { tQuery: string; hosts: Host[]; onToast: (msg: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [scopeType, setScopeType] = useState("tenant");
  const [scopeTarget, setScopeTarget] = useState("");
  const [usb, setUsb] = useState("block");
  const [shutdownTime, setShutdownTime] = useState("");
  const [popTitle, setPopTitle] = useState("Aviso da TI");
  const [popBody, setPopBody] = useState("");
  const [popTarget, setPopTarget] = useState("all");
  const [wolMac, setWolMac] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await api<any>(`/api/addons/endpoint-control${tQuery}`);
      setData(res);
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  }, [tQuery, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api(`/api/addons/endpoint-control/policies${tQuery}`, {
        method: "POST",
        body: JSON.stringify({ scope_type: scopeType, scope_target: scopeTarget, usb_storage: usb, auto_shutdown_time: shutdownTime }),
      });
      await load();
      onToast("Política de endpoint aplicada!");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const handlePopup = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api(`/api/addons/endpoint-control/popup${tQuery}`, {
        method: "POST",
        body: JSON.stringify({ title: popTitle, body: popBody, target_type: popTarget === "all" ? "all" : "host", target_value: popTarget === "all" ? "" : popTarget }),
      });
      setPopBody("");
      await load();
      onToast("Pop-up enfileirado para exibição na bandeja do Windows!");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const handleWol = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api(`/api/addons/endpoint-control/wol${tQuery}`, {
        method: "POST",
        body: JSON.stringify({ mac_address: wolMac }),
      });
      setWolMac("");
      await load();
      onToast("Wake-on-LAN enfileirado!");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <form onSubmit={handleSavePolicy} className="sg-panel space-y-3 p-4">
          <h3 className="text-sm font-semibold text-white">Política USB Storage & Desligamento Programado</h3>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <select className="sg-input text-xs" value={scopeType} onChange={(e) => setScopeType(e.target.value)}>
              <option value="tenant">Todo o tenant</option>
              <option value="group">Grupo</option>
              <option value="host">Equipamento</option>
            </select>
            <input className="sg-input text-xs" placeholder={scopeType === "tenant" ? "Global" : "Nome do grupo ou host_id"} value={scopeTarget} onChange={(e) => setScopeTarget(e.target.value)} disabled={scopeType === "tenant"} />
            <select className="sg-input text-xs" value={usb} onChange={(e) => setUsb(e.target.value)}>
              <option value="block">Bloquear USB Storage</option>
              <option value="allow">Liberar USB Storage</option>
              <option value="inherit">Herdar padrão</option>
            </select>
            <input className="sg-input text-xs" placeholder="Desligar às (HH:MM)" value={shutdownTime} onChange={(e) => setShutdownTime(e.target.value)} />
          </div>
          <button type="submit" className="sg-btn-primary sg-btn-sm">Aplicar Política</button>
        </form>

        <div className="sg-panel space-y-3 p-4">
          <form onSubmit={handlePopup} className="space-y-2.5">
            <h3 className="text-sm font-semibold text-white">Enviar Comunicado Pop-up (Bandeja Windows)</h3>
            <div className="grid grid-cols-2 gap-2">
              <input className="sg-input text-xs" value={popTitle} onChange={(e) => setPopTitle(e.target.value)} placeholder="Título" />
              <select className="sg-input text-xs" value={popTarget} onChange={(e) => setPopTarget(e.target.value)}>
                <option value="all">Todas as estações</option>
                {hosts.map((h) => <option key={h.id} value={h.id}>{h.alias || h.hostname}</option>)}
              </select>
            </div>
            <div className="flex gap-2">
              <input className="sg-input flex-1 text-xs" value={popBody} onChange={(e) => setPopBody(e.target.value)} placeholder="Mensagem para os usuários..." required />
              <button type="submit" className="sg-btn-primary sg-btn-sm"><Send size={13} /> Enviar</button>
            </div>
          </form>

          <form onSubmit={handleWol} className="flex items-center gap-2 border-t border-slate-800 pt-3">
            <Wifi size={14} className="text-sky-400" />
            <input className="sg-input flex-1 text-xs" value={wolMac} onChange={(e) => setWolMac(e.target.value)} placeholder="Wake-on-LAN MAC (AA:BB:CC:DD:EE:FF)" required />
            <button type="submit" className="sg-btn sg-btn-sm">Ligar (WoL)</button>
          </form>
        </div>
      </div>

      <div className="sg-panel overflow-x-auto">
        <div className="sg-panel-header"><h3 className="text-sm font-semibold text-white">Políticas Ativas ({(data?.policies || []).length})</h3></div>
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800 bg-sg-input/60 text-[11px] uppercase text-slate-400">
            <tr>
              <th className="px-4 py-2">Escopo</th>
              <th className="px-4 py-2">USB Storage</th>
              <th className="px-4 py-2">Desligamento</th>
              <th className="px-4 py-2">Atualizado</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {(data?.policies || []).map((p: any) => (
              <tr key={p.id}>
                <td className="px-4 py-2 text-white">{p.scope_type}{p.scope_target ? `: ${p.scope_target}` : ""}</td>
                <td className="px-4 py-2 uppercase text-[11px] text-amber-300">{p.usb_storage}</td>
                <td className="px-4 py-2 text-slate-300">{p.auto_shutdown_time || "—"}</td>
                <td className="px-4 py-2 text-slate-400">{formatTime(p.updated_at)}</td>
              </tr>
            ))}
            {(!data?.policies || data.policies.length === 0) && (
              <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-500">Nenhuma política cadastrada.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ============================================================================
 * 7. Produtividade & Uso Real de Softwares
 * ============================================================================ */
function ProductivityPanel({
  tQuery,
  onOpenHost,
  onToast,
}: {
  tQuery: string;
  onOpenHost: (id: string) => void;
  onToast: (msg: string) => void;
}) {
  const [data, setData] = useState<any>(null);

  useEffect(() => {
    api<any>(`/api/addons/productivity${tQuery}`)
      .then((res) => setData(res))
      .catch((err) => onToast(`Erro: ${(err as Error).message}`));
  }, [tQuery, onToast]);

  const sum = data?.summary || {};
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <KpiCard label="Tempo Ativo" value={fmtDuration(sum.total_active_seconds)} tone="emerald" />
        <KpiCard label="Tempo Ocioso" value={fmtDuration(sum.total_idle_seconds)} />
        <KpiCard label="Foco Médio" value={`${sum.avg_focus_pct ?? 0}%`} tone="emerald" />
        <KpiCard label="Estações Rastreadas" value={sum.tracked_hosts ?? 0} />
        <KpiCard label="Licenças Ociosas" value={sum.unused_licensed_count ?? 0} tone={sum.unused_licensed_count ? "amber" : undefined} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="sg-panel overflow-x-auto">
          <div className="sg-panel-header"><h3 className="text-sm font-semibold text-white">Ranking de Aplicativos Utilizados</h3></div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-sg-input/60 text-[11px] uppercase text-slate-400">
              <tr><th className="px-4 py-2">Aplicativo</th><th className="px-4 py-2 text-right">Tempo / Amostra</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {(data?.top_apps || []).map((a: any) => (
                <tr key={a.name}>
                  <td className="px-4 py-2 font-medium text-white">{a.name}</td>
                  <td className="px-4 py-2 text-right text-emerald-300">{fmtDuration(a.seconds)}</td>
                </tr>
              ))}
              {(!data?.top_apps || data.top_apps.length === 0) && (
                <tr><td colSpan={2} className="px-4 py-6 text-center text-slate-500">Aguardando coleta da bandeja do Windows.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="sg-panel overflow-x-auto">
          <div className="sg-panel-header"><h3 className="text-sm font-semibold text-white">Atividade Diária por Estação</h3></div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-sg-input/60 text-[11px] uppercase text-slate-400">
              <tr>
                <th className="px-4 py-2">Host</th>
                <th className="px-4 py-2">Usuário</th>
                <th className="px-4 py-2">Ativo / Ocioso</th>
                <th className="px-4 py-2">Foco</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {(data?.hosts_daily || []).map((h: any) => (
                <tr key={`${h.host_id}_${h.day_date}`}>
                  <td className="px-4 py-2">
                    <button type="button" className="font-semibold text-emerald-400 hover:underline" onClick={() => onOpenHost(h.host_id)}>
                      {h.host_name}
                    </button>
                  </td>
                  <td className="px-4 py-2 text-slate-300">{h.logged_user || "—"}</td>
                  <td className="px-4 py-2 text-slate-200">{fmtDuration(h.active_seconds)} / {fmtDuration(h.idle_seconds)}</td>
                  <td className="px-4 py-2 font-semibold text-emerald-300">{h.focus_pct}%</td>
                </tr>
              ))}
              {(!data?.hosts_daily || data.hosts_daily.length === 0) && (
                <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-500">Nenhum dado diário registrado ainda.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 8. Acesso Remoto 1-Clique (RustDesk / AnyDesk)
 * ============================================================================ */
function RemoteAccessPanel({
  tQuery,
  onOpenHost,
  onToast,
}: {
  tQuery: string;
  onOpenHost: (id: string) => void;
  onToast: (msg: string) => void;
}) {
  const [data, setData] = useState<any>(null);
  const [cfg, setCfg] = useState<any>({ default_provider: "rustdesk", rustdesk_server: "", rustdesk_key: "", auto_detect: true });
  const [savingCfg, setSavingCfg] = useState(false);
  const [editingHostId, setEditingHostId] = useState<string | null>(null);
  const [rdInput, setRdInput] = useState("");
  const [adInput, setAdInput] = useState("");
  const [prefInput, setPrefInput] = useState("rustdesk");

  const load = useCallback(async () => {
    try {
      const res = await api<any>(`/api/addons/remote-access${tQuery}`);
      setData(res);
      setCfg(res.config || { default_provider: "rustdesk", rustdesk_server: "", rustdesk_key: "", auto_detect: true });
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  }, [tQuery, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCfg(true);
    try {
      await api(`/api/addons/remote-access/config${tQuery}`, {
        method: "POST",
        body: JSON.stringify(cfg),
      });
      await load();
      onToast("Configuração de acesso remoto salva!");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    } finally {
      setSavingCfg(false);
    }
  };

  const handleSaveHostIds = async (hostId: string) => {
    try {
      await api(`/api/addons/remote-access/hosts/${encodeURIComponent(hostId)}${tQuery}`, {
        method: "POST",
        body: JSON.stringify({
          rustdesk_id: rdInput.trim(),
          anydesk_id: adInput.trim(),
          preferred_provider: prefInput,
        }),
      });
      setEditingHostId(null);
      await load();
      onToast("IDs de acesso remoto atualizados!");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const handleConnect = async (hostId: string, provider: "rustdesk" | "anydesk") => {
    try {
      const res = await api<{ ok: boolean; session: { connect_uri: string; host_name: string; provider: string; remote_id: string } }>(
        `/api/addons/remote-access/hosts/${encodeURIComponent(hostId)}/connect${tQuery}`,
        {
          method: "POST",
          body: JSON.stringify({ provider }),
        },
      );
      const uri = res.session?.connect_uri;
      if (uri) {
        window.location.href = uri;
      }
      await load();
      onToast(`Iniciando sessão ${res.session?.provider.toUpperCase()} em ${res.session?.host_name} (${res.session?.remote_id})...`);
    } catch (err) {
      onToast(`Erro ao conectar: ${(err as Error).message}`);
    }
  };

  const sum = data?.summary || {};
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard label="Equipamentos" value={sum.total_hosts ?? 0} />
        <KpiCard label="Com RustDesk" value={sum.with_rustdesk ?? 0} tone="emerald" />
        <KpiCard label="Com AnyDesk" value={sum.with_anydesk ?? 0} tone="emerald" />
        <KpiCard label="Sessões Auditadas" value={sum.total_sessions ?? 0} />
      </div>

      <form onSubmit={handleSaveConfig} className="sg-panel space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">Configuração Global (RustDesk / AnyDesk)</h3>
          <button type="submit" className="sg-btn-primary sg-btn-sm" disabled={savingCfg}>
            {savingCfg ? "Salvando..." : "Salvar"}
          </button>
        </div>
        <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-3">
          <label className="text-slate-400">
            Provedor Padrão
            <select
              className="sg-input mt-1 text-xs"
              value={cfg.default_provider || "rustdesk"}
              onChange={(e) => setCfg({ ...cfg, default_provider: e.target.value })}
            >
              <option value="rustdesk">RustDesk (Open Source)</option>
              <option value="anydesk">AnyDesk</option>
            </select>
          </label>
          <label className="text-slate-400">
            Servidor RustDesk Próprio (opcional)
            <input
              className="sg-input mt-1 text-xs"
              value={cfg.rustdesk_server || ""}
              onChange={(e) => setCfg({ ...cfg, rustdesk_server: e.target.value })}
              placeholder="rs-ny.exemplo.com"
            />
          </label>
          <label className="text-slate-400">
            Chave Pública RustDesk (opcional)
            <input
              className="sg-input mt-1 text-xs"
              value={cfg.rustdesk_key || ""}
              onChange={(e) => setCfg({ ...cfg, rustdesk_key: e.target.value })}
              placeholder="Public Key"
            />
          </label>
        </div>
      </form>

      <div className="sg-panel overflow-x-auto">
        <div className="sg-panel-header">
          <h3 className="text-sm font-semibold text-white">Acesso Rápido por Equipamento</h3>
        </div>
        <table className="w-full min-w-[760px] text-left text-xs">
          <thead className="border-b border-slate-800 bg-sg-input/60 text-[11px] uppercase text-slate-400">
            <tr>
              <th className="px-4 py-2">Host</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2">ID RustDesk</th>
              <th className="px-4 py-2">ID AnyDesk</th>
              <th className="px-4 py-2 text-right">Conectar (1 Clique)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {(data?.hosts || []).map((h: any) => {
              const isEditing = editingHostId === h.host_id;
              return (
                <tr key={h.host_id} className="hover:bg-slate-800/30">
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      className="font-semibold text-emerald-400 hover:underline"
                      onClick={() => onOpenHost(h.host_id)}
                    >
                      {h.host_name}
                    </button>
                    <div className="text-[11px] text-slate-500">{h.ip_address || h.os_name}</div>
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`sg-badge border ${
                        h.status === "online"
                          ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                          : "border-slate-700 bg-slate-800 text-slate-400"
                      }`}
                    >
                      {h.status === "online" ? "Online" : "Offline"}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">
                    {isEditing ? (
                      <input
                        className="sg-input w-36 py-1 font-mono text-xs"
                        value={rdInput}
                        onChange={(e) => setRdInput(e.target.value)}
                        placeholder="Ex: 123456789"
                      />
                    ) : h.rustdesk_id ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 font-mono text-slate-200 hover:text-emerald-300"
                        onClick={() => {
                          navigator.clipboard?.writeText(h.rustdesk_id);
                          onToast("ID RustDesk copiado!");
                        }}
                      >
                        {h.rustdesk_id} <Copy size={11} />
                      </button>
                    ) : (
                      <span className="text-slate-500">—</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    {isEditing ? (
                      <input
                        className="sg-input w-36 py-1 font-mono text-xs"
                        value={adInput}
                        onChange={(e) => setAdInput(e.target.value)}
                        placeholder="Ex: 987654321"
                      />
                    ) : h.anydesk_id ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 font-mono text-slate-200 hover:text-emerald-300"
                        onClick={() => {
                          navigator.clipboard?.writeText(h.anydesk_id);
                          onToast("ID AnyDesk copiado!");
                        }}
                      >
                        {h.anydesk_id} <Copy size={11} />
                      </button>
                    ) : (
                      <span className="text-slate-500">—</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      {isEditing ? (
                        <>
                          <button
                            type="button"
                            className="sg-btn-primary sg-btn-sm py-1 text-[11px]"
                            onClick={() => handleSaveHostIds(h.host_id)}
                          >
                            Salvar
                          </button>
                          <button
                            type="button"
                            className="sg-btn sg-btn-sm py-1 text-[11px]"
                            onClick={() => setEditingHostId(null)}
                          >
                            Cancelar
                          </button>
                        </>
                      ) : (
                        <>
                          {h.rustdesk_id && (
                            <button
                              type="button"
                              className="sg-btn-primary sg-btn-sm py-1 text-[11px]"
                              onClick={() => handleConnect(h.host_id, "rustdesk")}
                            >
                              <ExternalLink size={12} /> RustDesk
                            </button>
                          )}
                          {h.anydesk_id && (
                            <button
                              type="button"
                              className="sg-btn sg-btn-sm border-rose-500/35 py-1 text-[11px] text-rose-300 hover:bg-rose-500/15"
                              onClick={() => handleConnect(h.host_id, "anydesk")}
                            >
                              <ExternalLink size={12} /> AnyDesk
                            </button>
                          )}
                          <button
                            type="button"
                            className="sg-btn sg-btn-sm py-1 text-[11px]"
                            onClick={() => {
                              setEditingHostId(h.host_id);
                              setRdInput(h.rustdesk_id || "");
                              setAdInput(h.anydesk_id || "");
                              setPrefInput(h.preferred_provider || "rustdesk");
                            }}
                          >
                            Editar IDs
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {(!data?.hosts || data.hosts.length === 0) && (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                  Nenhum equipamento encontrado neste tenant.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="sg-panel overflow-x-auto">
        <div className="sg-panel-header">
          <h3 className="text-sm font-semibold text-white">Auditoria de Sessões Remotas ({(data?.sessions || []).length})</h3>
        </div>
        <table className="w-full min-w-[600px] text-left text-xs">
          <thead className="border-b border-slate-800 bg-sg-input/60 text-[11px] uppercase text-slate-400">
            <tr>
              <th className="px-4 py-2">Data/Hora</th>
              <th className="px-4 py-2">Operador</th>
              <th className="px-4 py-2">Equipamento</th>
              <th className="px-4 py-2">Provedor / ID</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {(data?.sessions || []).map((s: any) => (
              <tr key={s.id}>
                <td className="px-4 py-2 text-slate-400">{formatTime(s.created_at)}</td>
                <td className="px-4 py-2 font-medium text-white">{s.initiated_by || "admin"}</td>
                <td className="px-4 py-2 text-slate-200">{s.host_name || s.host_id}</td>
                <td className="px-4 py-2 font-mono text-emerald-300">
                  {String(s.provider || "").toUpperCase()} · {s.remote_id}
                </td>
              </tr>
            ))}
            {(!data?.sessions || data.sessions.length === 0) && (
              <tr>
                <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                  Nenhuma sessão remota iniciada ainda.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* Helpers UI */
function KpiCard({ label, value, tone }: { label: string; value: string | number; tone?: "emerald" | "amber" | "rose" }) {
  const color =
    tone === "emerald"
      ? "text-emerald-400"
      : tone === "amber"
        ? "text-amber-300"
        : tone === "rose"
          ? "text-rose-400"
          : "text-white";
  return (
    <div className="sg-panel p-3">
      <span className="block text-[11px] text-slate-400">{label}</span>
      <strong className={`mt-1 block text-xl font-bold ${color}`}>{value}</strong>
    </div>
  );
}

function okBadge(ok: boolean) {
  return ok ? (
    <span className="sg-badge border border-emerald-500/30 bg-emerald-500/15 text-emerald-300">OK</span>
  ) : (
    <span className="sg-badge border border-rose-500/30 bg-rose-500/15 text-rose-300">Pendente</span>
  );
}
