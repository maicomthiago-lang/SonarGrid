import { useCallback, useEffect, useState } from "react";
import {
  Building2,
  Check,
  Copy,
  CreditCard,
  Database,
  KeyRound,
  Plus,
  Radar,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { api } from "../api";
import { AdminAddonsTab } from "../components/AdminAddonsTab";
import type { AdminOverview, BillingPlan, BillingStatus, TenantItem, TenantUser } from "../types";
import { formatBRL, formatTime } from "../utils";
import { BillingView } from "./BillingView";

function formatCents(cents?: number): string {
  const v = (Number(cents) || 0) / 100;
  return v === 0 ? "Grátis" : formatBRL(v);
}

function tenantStatusBadge(status?: string, isActive?: boolean) {
  if (isActive === false) {
    return (
      <span className="sg-badge border border-slate-600/50 bg-slate-700/30 text-slate-300">
        Pausado
      </span>
    );
  }
  switch (status) {
    case "active":
      return (
        <span className="sg-badge border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
          Ativa
        </span>
      );
    case "trialing":
      return (
        <span className="sg-badge border border-sky-500/30 bg-sky-500/15 text-sky-400">
          Trial
        </span>
      );
    case "past_due":
      return (
        <span className="sg-badge border border-amber-500/30 bg-amber-500/15 text-amber-400">
          Pendente
        </span>
      );
    case "canceled":
      return (
        <span className="sg-badge border border-rose-500/30 bg-rose-500/15 text-rose-400">
          Cancelada
        </span>
      );
    default:
      return (
        <span className="sg-badge border border-slate-700 bg-slate-800 text-slate-300">
          Sem plano
        </span>
      );
  }
}

function slugify(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function AdminView({
  billingStatus,
  onBillingStatusChange,
  onOpenAddonModule,
  initialTab,
  initialAddonTenantId,
  onToast,
}: {
  billingStatus: BillingStatus | null;
  onBillingStatusChange: (s: BillingStatus) => void;
  onOpenAddonModule?: (addonId: string, tenantId: string) => void;
  initialTab?: "tenants" | "addons" | "billing";
  initialAddonTenantId?: string;
  onToast: (msg: string) => void;
}) {
  const [tab, setTab] = useState<"tenants" | "addons" | "billing">(initialTab || "tenants");
  const [addonTenantId, setAddonTenantId] = useState<string>(initialAddonTenantId || "default");
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [tenants, setTenants] = useState<TenantItem[]>([]);
  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [adminAgents, setAdminAgents] = useState<
    {
      id: string;
      hostname: string;
      alias: string;
      ip_address: string;
      os_name: string;
      agent_version: string;
      status: string;
      tenant_id: string;
      tenant_name: string;
    }[]
  >([]);
  const [agentTargetTenant, setAgentTargetTenant] = useState<Record<string, string>>({});
  const [movingHostId, setMovingHostId] = useState<string | null>(null);
  const [delegatedAgentId, setDelegatedAgentId] = useState("");
  const [delegatedTenantId, setDelegatedTenantId] = useState("");
  const [delegatedSubnet, setDelegatedSubnet] = useState("192.168.1.0/24");
  const [delegatingScan, setDelegatingScan] = useState(false);

  // Modal: Novo Tenant
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [formName, setFormName] = useState("");
  const [formSlug, setFormSlug] = useState("");
  const [formDoc, setFormDoc] = useState("");
  const [formEmail, setFormEmail] = useState("");
  const [formNotes, setFormNotes] = useState("");
  const [formPlan, setFormPlan] = useState("trial");
  const [formStatus, setFormStatus] = useState<"trialing" | "active">("trialing");
  const [formDays, setFormDays] = useState(30);
  const [formDbMode, setFormDbMode] = useState<"dedicated_schema" | "dedicated_db">("dedicated_schema");
  const [formDbUrl, setFormDbUrl] = useState("");
  const [formAdminUser, setFormAdminUser] = useState("");
  const [formAdminPass, setFormAdminPass] = useState("");
  const [formAdminRole, setFormAdminRole] = useState<"tenant_admin" | "superadmin">("tenant_admin");

  // Modal: Integração / Comandos / Banco / Licença do Tenant
  const [integrationTenant, setIntegrationTenant] = useState<TenantItem | null>(null);
  const [dbEditMode, setDbEditMode] = useState<"dedicated_schema" | "dedicated_db" | "shared">("dedicated_schema");
  const [dbEditUrl, setDbEditUrl] = useState("");
  const [dbWorking, setDbWorking] = useState(false);
  const [licWorking, setLicWorking] = useState(false);

  // Modal: Assinatura do Tenant
  const [subTenant, setSubTenant] = useState<TenantItem | null>(null);
  const [subPlanId, setSubPlanId] = useState("");
  const [subStatus, setSubStatus] = useState<"trialing" | "active" | "past_due" | "canceled">("active");
  const [subDays, setSubDays] = useState(30);

  // Modal: Usuários do Tenant
  const [usersTenant, setUsersTenant] = useState<TenantItem | null>(null);
  const [tenantUsers, setTenantUsers] = useState<TenantUser[]>([]);
  const [newUser, setNewUser] = useState("");
  const [newPass, setNewPass] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newUserRole, setNewUserRole] = useState<"tenant_admin" | "superadmin">("tenant_admin");

  const copyText = (text: string, key: string) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      onToast("Copiado para a área de transferência!");
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    });
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, ts, pl, ag] = await Promise.all([
        api<AdminOverview>("/api/admin/overview"),
        api<{ tenants: TenantItem[] }>("/api/admin/tenants"),
        api<{ plans: BillingPlan[] }>("/api/billing/plans"),
        api<{
          agents: {
            id: string;
            hostname: string;
            alias: string;
            ip_address: string;
            os_name: string;
            agent_version: string;
            status: string;
            tenant_id: string;
            tenant_name: string;
          }[];
        }>("/api/admin/agents"),
      ]);
      setOverview(ov);
      setTenants(ts.tenants || []);
      setPlans(pl.plans || []);
      const agList = ag.agents || [];
      setAdminAgents(agList);
      setAgentTargetTenant((prev) => {
        const next = { ...prev };
        for (const a of agList) {
          if (!next[a.id]) next[a.id] = a.tenant_id;
        }
        return next;
      });
      if (!delegatedAgentId && agList.length > 0) {
        const firstOnline = agList.find((a) => a.status === "online") || agList[0];
        setDelegatedAgentId(firstOnline.id);
      }
      if (!delegatedTenantId && (ts.tenants || []).length > 0) {
        const nonDefault = (ts.tenants || []).find((t) => t.id !== "default") || ts.tenants[0];
        setDelegatedTenantId(nonDefault.id);
      }
      if ((pl.plans || []).length > 0 && !pl.plans.some((p) => p.id === formPlan)) {
        setFormPlan(pl.plans[0].id);
      }
    } catch (e) {
      onToast(`Erro ao carregar administração: ${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [onToast, formPlan, delegatedAgentId, delegatedTenantId]);

  const handleAssignHostTenant = async (hostId: string) => {
    const newTid = agentTargetTenant[hostId];
    if (!newTid) return;
    setMovingHostId(hostId);
    try {
      const res = await api<{ tenant_name: string }>(`/api/admin/hosts/${encodeURIComponent(hostId)}/assign-tenant`, {
        method: "POST",
        body: JSON.stringify({ tenant_id: newTid }),
      });
      onToast(`Agente movido para "${res.tenant_name}"!`);
      await loadAll();
    } catch (e) {
      onToast(`Erro ao mover agente: ${(e as Error).message}`);
    } finally {
      setMovingHostId(null);
    }
  };

  const handleDelegatedScan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!delegatedAgentId || !delegatedTenantId || !delegatedSubnet.trim()) {
      onToast("Selecione o agente executor, o tenant destino e a sub-rede.");
      return;
    }
    setDelegatingScan(true);
    try {
      const res = await api<{ target_tenant_name: string; agent_name: string }>(
        `/api/admin/tenants/${encodeURIComponent(delegatedTenantId)}/scan`,
        {
          method: "POST",
          body: JSON.stringify({
            host_id: delegatedAgentId,
            subnet: delegatedSubnet.trim(),
            scan_ports: true,
            snmp_enabled: true,
            snmp_community: "public",
          }),
        }
      );
      onToast(`Scan agendado via ${res.agent_name} → resultados serão enviados para "${res.target_tenant_name}"!`);
    } catch (e) {
      onToast(`Erro ao agendar scan: ${(e as Error).message}`);
    } finally {
      setDelegatingScan(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim()) return;
    if (formAdminUser.trim() && formAdminPass.length < 8) {
      onToast("A senha do usuário do cliente deve ter pelo menos 8 caracteres.");
      return;
    }
    setCreating(true);
    try {
      const res = await api<{ ok: boolean; tenant: TenantItem; provisioning?: { ok: boolean; db_error?: string } }>(
        "/api/admin/tenants",
        {
          method: "POST",
          body: JSON.stringify({
            name: formName.trim(),
            slug: formSlug.trim() || slugify(formName),
            document: formDoc.trim(),
            email: formEmail.trim(),
            notes: formNotes.trim(),
            plan_id: formPlan,
            status: formStatus,
            period_days: Number(formDays) || 30,
            db_mode: formDbMode,
            db_url: formDbMode === "dedicated_db" ? formDbUrl.trim() : "",
            admin_username: formAdminUser.trim(),
            admin_password: formAdminPass,
            admin_role: formAdminRole,
          }),
        },
      );
      setShowCreate(false);
      setFormName("");
      setFormSlug("");
      setFormDoc("");
      setFormEmail("");
      setFormNotes("");
      setFormDbUrl("");
      setFormAdminUser("");
      setFormAdminPass("");
      setFormAdminRole("tenant_admin");
      await loadAll();
      if (res.provisioning && !res.provisioning.ok) {
        onToast(`Tenant criado, mas falha ao provisionar banco: ${res.provisioning.db_error || "erro"}`);
      } else {
        onToast(`Tenant "${res.tenant?.name}" criado com banco e licença vinculados!`);
      }
      if (res.tenant) {
        const merged: TenantItem = {
          ...res.tenant,
          hosts_count: 0,
          users_count: formAdminUser.trim() ? 1 : 0,
          plan_id: formPlan,
          plan_name: plans.find((p) => p.id === formPlan)?.name || formPlan,
          price_cents: 0,
          billing_cycle: "monthly",
          subscription_status: formStatus,
          current_period_end: 0,
          days_remaining: formDays,
          max_assets: -1,
          in_grace_period: false,
        };
        openIntegrationModal(merged);
      }
    } catch (err) {
      onToast(`Erro ao criar tenant: ${(err as Error).message}`);
    } finally {
      setCreating(false);
    }
  };

  const openIntegrationModal = (t: TenantItem) => {
    setIntegrationTenant(t);
    const mode = t.db_mode === "dedicated_db" || t.db_mode === "shared" ? t.db_mode : "dedicated_schema";
    setDbEditMode(mode);
    setDbEditUrl("");
  };

  const handleProvisionDb = async () => {
    if (!integrationTenant) return;
    setDbWorking(true);
    try {
      const res = await api<{ ok: boolean; tenant: TenantItem; provisioning?: { db_error?: string } }>(
        `/api/admin/tenants/${integrationTenant.id}/database`,
        {
          method: "POST",
          body: JSON.stringify({
            db_mode: dbEditMode,
            db_url: dbEditMode === "dedicated_db" ? dbEditUrl.trim() : "",
          }),
        },
      );
      if (res.tenant) {
        setIntegrationTenant({ ...integrationTenant, ...res.tenant });
      }
      setDbEditUrl("");
      await loadAll();
      if (res.ok) {
        onToast("Banco provisionado e licença atualizada com sucesso!");
      } else {
        onToast(`Falha ao provisionar banco: ${res.provisioning?.db_error || "verifique a URL"}`);
      }
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    } finally {
      setDbWorking(false);
    }
  };

  const handleIssueLicense = async (status: "trialing" | "active", days: number) => {
    if (!integrationTenant) return;
    setLicWorking(true);
    try {
      const res = await api<{ ok: boolean; tenant: TenantItem }>(
        `/api/admin/tenants/${integrationTenant.id}/license`,
        {
          method: "POST",
          body: JSON.stringify({ status, period_days: days }),
        },
      );
      if (res.tenant) {
        setIntegrationTenant({ ...integrationTenant, ...res.tenant, subscription_status: status, days_remaining: days });
      }
      await loadAll();
      onToast(`Licença ${status === "trialing" ? "de teste" : "comercial"} (${days} dias) gerada!`);
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    } finally {
      setLicWorking(false);
    }
  };

  const handleToggleActive = async (t: TenantItem) => {
    try {
      await api(`/api/admin/tenants/${t.id}`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: !t.is_active }),
      });
      await loadAll();
      onToast(`Tenant ${t.is_active ? "pausado" : "reativado"}.`);
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const handleRotateToken = async (t: TenantItem) => {
    if (!window.confirm(`Gerar novo token de agente para "${t.name}"? Os agentes instalados com o token antigo precisarão ser atualizados.`)) return;
    try {
      const res = await api<{ tenant: TenantItem }>(`/api/admin/tenants/${t.id}`, {
        method: "PATCH",
        body: JSON.stringify({ rotate_token: true }),
      });
      await loadAll();
      if (integrationTenant?.id === t.id && res.tenant) {
        setIntegrationTenant({ ...integrationTenant, agent_token: res.tenant.agent_token });
      }
      onToast("Token do agente rotacionado!");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const handleDeleteTenant = async (t: TenantItem) => {
    if (t.id === "default") return;
    if (!window.confirm(`Excluir o tenant "${t.name}" e os logins dele? Esta ação não pode ser desfeita.`)) return;
    try {
      await api(`/api/admin/tenants/${t.id}`, { method: "DELETE" });
      await loadAll();
      onToast(`Tenant "${t.name}" excluído.`);
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const openSubModal = (t: TenantItem) => {
    setSubTenant(t);
    setSubPlanId(t.plan_id || plans[0]?.id || "trial");
    const st = t.subscription_status;
    setSubStatus(
      st === "active" || st === "trialing" || st === "past_due" || st === "canceled" ? st : "active",
    );
    setSubDays(t.days_remaining > 0 ? t.days_remaining : 30);
  };

  const handleSaveSub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subTenant) return;
    try {
      await api(`/api/admin/tenants/${subTenant.id}/subscription`, {
        method: "POST",
        body: JSON.stringify({
          plan_id: subPlanId,
          status: subStatus,
          period_offset_days: Number(subDays),
        }),
      });
      setSubTenant(null);
      await loadAll();
      onToast("Assinatura do tenant atualizada!");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const openUsersModal = async (t: TenantItem) => {
    setUsersTenant(t);
    setTenantUsers([]);
    try {
      const res = await api<{ users: TenantUser[] }>(`/api/admin/tenants/${t.id}/users`);
      setTenantUsers(res.users || []);
    } catch (err) {
      onToast(`Erro ao carregar usuários: ${(err as Error).message}`);
    }
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!usersTenant) return;
    try {
      await api(`/api/admin/tenants/${usersTenant.id}/users`, {
        method: "POST",
        body: JSON.stringify({
          username: newUser.trim(),
          password: newPass,
          email: newEmail.trim(),
          role: newUserRole,
        }),
      });
      setNewUser("");
      setNewPass("");
      setNewEmail("");
      setNewUserRole("tenant_admin");
      const res = await api<{ users: TenantUser[] }>(`/api/admin/tenants/${usersTenant.id}/users`);
      setTenantUsers(res.users || []);
      await loadAll();
      onToast("Login do cliente criado com sucesso!");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const handleDeleteUser = async (u: TenantUser) => {
    if (!usersTenant || !window.confirm(`Remover o acesso de "${u.username}"?`)) return;
    try {
      await api(`/api/admin/users/${u.id}`, { method: "DELETE" });
      const res = await api<{ users: TenantUser[] }>(`/api/admin/tenants/${usersTenant.id}/users`);
      setTenantUsers(res.users || []);
      await loadAll();
      onToast("Usuário removido.");
    } catch (err) {
      onToast(`Erro: ${(err as Error).message}`);
    }
  };

  const filtered = tenants.filter((t) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      t.name.toLowerCase().includes(q) ||
      t.slug.toLowerCase().includes(q) ||
      (t.email || "").toLowerCase().includes(q) ||
      (t.document || "").toLowerCase().includes(q)
    );
  });

  const origin = window.location.origin;

  return (
    <div className="space-y-5">
      {/* Navegação interna do Painel do Dono */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-slate-800 bg-sg-surface p-1">
          <button
            type="button"
            onClick={() => setTab("tenants")}
            className={`flex items-center gap-2 rounded-md px-3.5 py-1.5 text-sm font-medium transition ${
              tab === "tenants"
                ? "bg-emerald-500/15 text-emerald-400"
                : "text-slate-400 hover:text-white"
            }`}
          >
            <Building2 size={15} />
            Tenants &amp; Clientes
          </button>
          <button
            type="button"
            onClick={() => setTab("addons")}
            className={`flex items-center gap-2 rounded-md px-3.5 py-1.5 text-sm font-medium transition ${
              tab === "addons"
                ? "bg-emerald-500/15 text-emerald-400"
                : "text-slate-400 hover:text-white"
            }`}
          >
            <Sparkles size={15} />
            Add-ons (1 Clique)
          </button>
          <button
            type="button"
            onClick={() => setTab("billing")}
            className={`flex items-center gap-2 rounded-md px-3.5 py-1.5 text-sm font-medium transition ${
              tab === "billing"
                ? "bg-emerald-500/15 text-emerald-400"
                : "text-slate-400 hover:text-white"
            }`}
          >
            <CreditCard size={15} />
            Assinaturas &amp; Planos
          </button>
        </div>

        {tab === "tenants" && (
          <div className="flex items-center gap-2">
            <button type="button" className="sg-btn sg-btn-sm" onClick={loadAll}>
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Atualizar
            </button>
            <button
              type="button"
              className="sg-btn-primary sg-btn-sm"
              onClick={() => setShowCreate(true)}
            >
              <Plus size={14} /> Novo Tenant
            </button>
          </div>
        )}
      </div>

      {tab === "addons" ? (
        <AdminAddonsTab
          tenants={tenants}
          initialTenantId={addonTenantId}
          onTenantsReload={async () => {
            await loadAll();
            api<BillingStatus>("/api/billing/status")
              .then((bil) => onBillingStatusChange(bil))
              .catch(() => {});
          }}
          onOpenModule={(aid, tid) => onOpenAddonModule?.(aid, tid)}
          onToast={onToast}
        />
      ) : tab === "billing" ? (
        <BillingView
          status={billingStatus}
          onStatusChange={onBillingStatusChange}
          onToast={onToast}
        />
      ) : (
        <>
          {/* KPIs do SaaS */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            <div className="sg-panel p-3.5">
              <span className="block text-[11px] text-slate-400">Total Tenants</span>
              <strong className="mt-1 block text-2xl font-bold text-white">
                {overview?.total_tenants ?? "—"}
              </strong>
            </div>
            <div className="sg-panel p-3.5">
              <span className="block text-[11px] text-slate-400">Ativos</span>
              <strong className="mt-1 block text-2xl font-bold text-emerald-400">
                {overview?.active_tenants ?? "—"}
              </strong>
            </div>
            <div className="sg-panel p-3.5">
              <span className="block text-[11px] text-slate-400">Em Trial</span>
              <strong className="mt-1 block text-2xl font-bold text-sky-400">
                {overview?.trial_tenants ?? "—"}
              </strong>
            </div>
            <div className="sg-panel p-3.5">
              <span className="block text-[11px] text-slate-400">Pendentes / Cancel.</span>
              <strong className="mt-1 block text-2xl font-bold text-amber-400">
                {(overview?.past_due_tenants ?? 0) + (overview?.canceled_tenants ?? 0)}
              </strong>
            </div>
            <div className="sg-panel p-3.5">
              <span className="block text-[11px] text-slate-400">MRR Estimado</span>
              <strong className="mt-1 block text-xl font-bold text-emerald-300">
                {overview ? formatCents(overview.mrr_cents) : "—"}
              </strong>
            </div>
            <div className="sg-panel p-3.5">
              <span className="block text-[11px] text-slate-400">Ativos Monitorados</span>
              <strong className="mt-1 block text-2xl font-bold text-white">
                {overview?.total_hosts ?? "—"}
              </strong>
            </div>
          </div>

          {/* Lista de Tenants */}
          <div className="sg-panel">
            <div className="sg-panel-header flex-wrap gap-2">
              <h2 className="text-sm font-semibold text-white">
                Clientes / Tenants Cadastrados ({filtered.length})
              </h2>
              <div className="relative w-full max-w-xs">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500"
                />
                <input
                  className="sg-input pl-8 text-xs"
                  placeholder="Buscar por nome, slug, e-mail ou CNPJ..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-xs">
                <thead className="border-b border-slate-800/80 bg-sg-input/60 text-[11px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5">Tenant / Empresa</th>
                    <th className="px-4 py-2.5">Plano &amp; Status</th>
                    <th className="px-4 py-2.5">Ativos</th>
                    <th className="px-4 py-2.5">Vencimento</th>
                    <th className="px-4 py-2.5">Banco &amp; Licença</th>
                    <th className="px-4 py-2.5 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filtered.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-800/30">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">
                          {t.name}{" "}
                          {t.id === "default" && (
                            <span className="ml-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                              Principal
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          <span className="font-mono">{t.slug}</span>
                          {t.email ? ` · ${t.email}` : ""}
                          {t.document ? ` · ${t.document}` : ""}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="mb-1 flex items-center gap-2">
                          <span className="font-medium text-slate-200">{t.plan_name}</span>
                          {tenantStatusBadge(t.subscription_status, t.is_active)}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                          <span>
                            {formatCents(t.price_cents)}
                            {t.billing_cycle === "yearly" ? "/ano" : t.billing_cycle === "monthly" ? "/mês" : ""}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setAddonTenantId(t.id);
                              setTab("addons");
                            }}
                            className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition ${
                              (t.addons_count || 0) > 0
                                ? "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                                : "bg-slate-800 text-slate-400 hover:text-emerald-300"
                            }`}
                            title="Gerenciar add-ons em 1 clique"
                          >
                            +{t.addons_count || 0} add-ons
                          </button>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-semibold text-white">{t.hosts_count}</span>
                        <span className="text-slate-500">
                          {" "}
                          / {t.max_assets >= 0 ? t.max_assets : "∞"}
                        </span>
                        <div className="text-[11px] text-slate-500">{t.users_count} usuário(s)</div>
                      </td>
                      <td className="px-4 py-3 text-slate-300">
                        {t.current_period_end ? formatTime(t.current_period_end) : "—"}
                        {t.current_period_end > 0 && (
                          <div className="text-[11px] text-slate-500">
                            {t.days_remaining} dia(s) restante(s)
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="mb-1 flex items-center gap-1.5">
                          <Database size={12} className="text-sky-400" />
                          <span className="text-[11px] text-slate-200">
                            {t.db_mode === "dedicated_db"
                              ? "Banco dedicado"
                              : t.db_mode === "dedicated_schema"
                                ? `Schema: ${t.db_schema || "isolado"}`
                                : "Compartilhado"}
                          </span>
                          <span
                            className={`rounded px-1 py-0.5 text-[10px] ${
                              t.db_status === "error"
                                ? "bg-rose-500/20 text-rose-300"
                                : "bg-emerald-500/15 text-emerald-300"
                            }`}
                          >
                            {t.db_status === "error" ? "Erro" : "OK"}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <code className="max-w-[135px] truncate rounded bg-sg-input px-1.5 py-0.5 text-[10.5px] text-emerald-300">
                            {t.license_token ? t.license_token : t.agent_token || "(sem licença)"}
                          </code>
                          {(t.license_token || t.agent_token) && (
                            <button
                              type="button"
                              className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                              title="Copiar token de licença"
                              onClick={() => copyText(t.license_token || t.agent_token, `tok_${t.id}`)}
                            >
                              {copiedKey === `tok_${t.id}` ? <Check size={12} /> : <Copy size={12} />}
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            className="sg-btn sg-btn-sm px-2 py-1"
                            title="Licença, Banco & Comandos de Instalação"
                            onClick={() => openIntegrationModal(t)}
                          >
                            <Terminal size={13} />
                          </button>
                          <button
                            type="button"
                            className="sg-btn sg-btn-sm px-2 py-1"
                            title="Gerenciar Assinatura"
                            onClick={() => openSubModal(t)}
                          >
                            <CreditCard size={13} />
                          </button>
                          <button
                            type="button"
                            className="sg-btn sg-btn-sm px-2 py-1"
                            title="Gerenciar Logins do Cliente"
                            onClick={() => openUsersModal(t)}
                          >
                            <Users size={13} />
                          </button>
                          {t.id !== "default" && (
                            <>
                              <button
                                type="button"
                                className="sg-btn sg-btn-sm px-2 py-1"
                                title={t.is_active ? "Pausar tenant" : "Reativar tenant"}
                                onClick={() => handleToggleActive(t)}
                              >
                                <KeyRound size={13} className={t.is_active ? "text-emerald-400" : "text-slate-500"} />
                              </button>
                              <button
                                type="button"
                                className="sg-btn sg-btn-sm px-2 py-1 text-rose-400 hover:bg-rose-500/15"
                                title="Excluir tenant"
                                onClick={() => handleDeleteTenant(t)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filtered.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        Nenhum tenant encontrado.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="sg-panel">
            <div className="sg-panel-header flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <Radar size={16} className="text-emerald-400" />
                <h2 className="text-sm font-semibold text-white">Agentes &amp; Scan Avulso para Tenant</h2>
              </div>
              <span className="text-xs text-slate-400">
                Mova agentes entre organizações ou dispare um Net Scan enviando os dispositivos descobertos para um cliente.
              </span>
            </div>

            <form
              onSubmit={handleDelegatedScan}
              className="grid gap-3 border-b border-slate-800/80 p-4 md:grid-cols-[1fr_1fr_180px_auto] md:items-end"
            >
              <div>
                <label className="mb-1 block text-xs text-slate-400">Agente Executor (na LAN)</label>
                <select
                  className="sg-input text-xs"
                  value={delegatedAgentId}
                  onChange={(e) => setDelegatedAgentId(e.target.value)}
                >
                  <option value="">Selecione um agente...</option>
                  {adminAgents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.alias || a.hostname} ({a.ip_address || "sem IP"}) · {a.status} · [{a.tenant_name}]
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">Tenant Destino (recebe os hosts)</label>
                <select
                  className="sg-input text-xs"
                  value={delegatedTenantId}
                  onChange={(e) => setDelegatedTenantId(e.target.value)}
                >
                  <option value="">Selecione o tenant...</option>
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.id})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">Sub-rede (CIDR)</label>
                <input
                  className="sg-input font-mono text-xs"
                  value={delegatedSubnet}
                  onChange={(e) => setDelegatedSubnet(e.target.value)}
                  placeholder="192.168.1.0/24"
                />
              </div>
              <button
                type="submit"
                className="sg-btn-primary sg-btn-sm h-[38px]"
                disabled={delegatingScan || !delegatedAgentId || !delegatedTenantId}
              >
                <Radar size={14} /> {delegatingScan ? "Agendando..." : "Disparar Net Scan"}
              </button>
            </form>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5">Agente</th>
                    <th className="px-4 py-2.5">IP / Versão</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Tenant Atual</th>
                    <th className="px-4 py-2.5 text-right">Transferir Tenant</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {adminAgents.map((a) => {
                    const selectedTid = agentTargetTenant[a.id] ?? a.tenant_id;
                    const changed = selectedTid !== a.tenant_id;
                    return (
                      <tr key={a.id} className="hover:bg-slate-800/30">
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-white">{a.alias || a.hostname}</div>
                          <div className="font-mono text-[10px] text-slate-500">{a.id}</div>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-300">
                          <div>{a.ip_address || "-"}</div>
                          <div className="text-[10px] text-slate-500">{a.agent_version || "-"}</div>
                        </td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`sg-badge ${
                              a.status === "online"
                                ? "bg-emerald-500/15 text-emerald-400"
                                : "bg-slate-800 text-slate-400"
                            }`}
                          >
                            {a.status === "online" ? "Online" : "Offline"}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-slate-300">{a.tenant_name}</td>
                        <td className="px-4 py-2.5">
                          <div className="flex items-center justify-end gap-2">
                            <select
                              className="sg-input w-44 py-1 text-xs"
                              value={selectedTid}
                              onChange={(e) =>
                                setAgentTargetTenant((prev) => ({ ...prev, [a.id]: e.target.value }))
                              }
                            >
                              {tenants.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="sg-btn sg-btn-sm px-2.5 py-1"
                              disabled={!changed || movingHostId === a.id}
                              onClick={() => handleAssignHostTenant(a.id)}
                            >
                              {movingHostId === a.id ? "..." : "Mover"}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {adminAgents.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                        Nenhum agente instalado ainda.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Modal: Novo Tenant */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleCreateTenant}
            className="w-full max-w-lg rounded-xl border border-slate-700 bg-sg-surface shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-white">Adicionar Novo Tenant (Cliente)</h3>
              <button type="button" onClick={() => setShowCreate(false)} className="text-slate-400 hover:text-white">
                <X size={16} />
              </button>
            </div>
            <div className="max-h-[75vh] space-y-3 overflow-y-auto p-5 text-xs">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-slate-400">Nome da Empresa *</label>
                  <input
                    required
                    className="sg-input"
                    placeholder="Ex: Empresa Acme Ltda"
                    value={formName}
                    onChange={(e) => {
                      setFormName(e.target.value);
                      if (!formSlug) setFormSlug(slugify(e.target.value));
                    }}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-slate-400">Slug (identificador)</label>
                  <input
                    className="sg-input font-mono"
                    placeholder="empresa-acme"
                    value={formSlug}
                    onChange={(e) => setFormSlug(slugify(e.target.value))}
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-slate-400">CNPJ / Documento</label>
                  <input className="sg-input" value={formDoc} onChange={(e) => setFormDoc(e.target.value)} />
                </div>
                <div>
                  <label className="mb-1 block text-slate-400">E-mail de Contato</label>
                  <input
                    type="email"
                    className="sg-input"
                    value={formEmail}
                    onChange={(e) => setFormEmail(e.target.value)}
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-slate-400">Plano Inicial</label>
                  <select className="sg-input" value={formPlan} onChange={(e) => setFormPlan(e.target.value)}>
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({formatCents(p.price_cents)})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-slate-400">Status</label>
                  <select
                    className="sg-input"
                    value={formStatus}
                    onChange={(e) => setFormStatus(e.target.value as "trialing" | "active")}
                  >
                    <option value="trialing">Trial</option>
                    <option value="active">Ativa</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-slate-400">Dias de Validade</label>
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    className="sg-input"
                    value={formDays}
                    onChange={(e) => setFormDays(Number(e.target.value))}
                  />
                </div>
              </div>
              <div className="rounded-lg border border-sky-500/25 bg-sky-500/5 p-3">
                <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-sky-300">
                  <Database size={13} />
                  Banco de Dados Separado do Tenant (obrigatório)
                </div>
                <div className="space-y-2">
                  <select
                    className="sg-input"
                    value={formDbMode}
                    onChange={(e) => setFormDbMode(e.target.value as "dedicated_schema" | "dedicated_db")}
                  >
                    <option value="dedicated_schema">
                      Schema Isolado Automático (cria tenant_&lt;slug&gt; separado no Postgres na hora)
                    </option>
                    <option value="dedicated_db">
                      Banco PostgreSQL Dedicado (URL exclusiva Neon/Supabase deste cliente)
                    </option>
                  </select>
                  {formDbMode === "dedicated_db" && (
                    <input
                      required
                      className="sg-input font-mono text-[11px]"
                      placeholder="postgresql://usuario:senha@host.neon.tech/neondb?sslmode=require"
                      value={formDbUrl}
                      onChange={(e) => setFormDbUrl(e.target.value)}
                    />
                  )}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-sg-input/50 p-3">
                <div className="mb-2 text-[11px] font-semibold text-emerald-400">
                  Acesso Inicial do Tenant (opcional)
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-slate-400">Usuário</label>
                    <input
                      className="sg-input"
                      placeholder="cliente.acme"
                      value={formAdminUser}
                      onChange={(e) => setFormAdminUser(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-slate-400">Senha (mín. 8 chars)</label>
                    <input
                      type="password"
                      className="sg-input"
                      placeholder="••••••••"
                      value={formAdminPass}
                      onChange={(e) => setFormAdminPass(e.target.value)}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-slate-400">Perfil do Usuário</label>
                    <select
                      className="sg-input"
                      value={formAdminRole}
                      onChange={(e) => setFormAdminRole(e.target.value as "tenant_admin" | "superadmin")}
                    >
                      <option value="tenant_admin">
                        Administrador do Tenant (acessa apenas o próprio ambiente, sem Administração/Assinatura)
                      </option>
                      <option value="superadmin">Superadmin (acesso global de dono do software)</option>
                    </select>
                  </div>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-slate-400">Observações</label>
                <input
                  className="sg-input"
                  placeholder="Contato técnico, SLA, etc."
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-800 px-5 py-3">
              <button type="button" className="sg-btn" onClick={() => setShowCreate(false)}>
                Cancelar
              </button>
              <button type="submit" className="sg-btn-primary" disabled={creating}>
                {creating ? "Criando..." : "Criar Tenant"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Licença, Banco Separado & Integração do Tenant */}
      {integrationTenant && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-2xl rounded-xl border border-slate-700 bg-sg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-white">
                Licença, Banco &amp; Integração — {integrationTenant.name}
              </h3>
              <button
                type="button"
                onClick={() => setIntegrationTenant(null)}
                className="text-slate-400 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>
            <div className="max-h-[75vh] space-y-4 overflow-y-auto p-5 text-xs">
              {/* 1. Token de Licença Assinado */}
              <div className="space-y-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                    <ShieldCheck size={14} />
                    Token de Licença (vinculado ao tenant e ao banco)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={licWorking}
                      className="sg-btn sg-btn-sm"
                      onClick={() => handleIssueLicense("trialing", 14)}
                    >
                      Teste +14d
                    </button>
                    <button
                      type="button"
                      disabled={licWorking}
                      className="sg-btn sg-btn-sm"
                      onClick={() => handleIssueLicense("active", 30)}
                    >
                      Mensal +30d
                    </button>
                    <button
                      type="button"
                      disabled={licWorking}
                      className="sg-btn sg-btn-sm"
                      onClick={() => handleIssueLicense("active", 365)}
                    >
                      Anual +365d
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-sg-input px-3 py-2">
                  <code className="truncate font-mono text-[11px] text-emerald-300">
                    {integrationTenant.license_token || "Clique em Teste / Mensal / Anual para emitir a licença."}
                  </code>
                  {integrationTenant.license_token && (
                    <button
                      type="button"
                      className="sg-btn sg-btn-sm shrink-0"
                      onClick={() => copyText(integrationTenant.license_token || "", "int_lic")}
                    >
                      <Copy size={13} /> Copiar Licença
                    </button>
                  )}
                </div>
              </div>

              {/* 2. Banco Separado do Tenant */}
              <div className="space-y-2 rounded-lg border border-sky-500/25 bg-sky-500/5 p-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 font-semibold text-sky-300">
                    <Database size={14} />
                    Banco de Dados Vinculado
                  </div>
                  <span
                    className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                      integrationTenant.db_status === "error"
                        ? "bg-rose-500/20 text-rose-300"
                        : "bg-emerald-500/20 text-emerald-300"
                    }`}
                  >
                    {integrationTenant.db_status === "error" ? "Erro" : "Pronto"}
                  </span>
                </div>
                <div className="text-[11px] text-slate-300">
                  Atual:{" "}
                  <strong>
                    {integrationTenant.db_mode === "dedicated_db"
                      ? `Banco dedicado (${integrationTenant.db_url_masked || "configurado"})`
                      : integrationTenant.db_mode === "dedicated_schema"
                        ? `Schema isolado (${integrationTenant.db_schema || "tenant"})`
                        : "Compartilhado (principal)"}
                  </strong>
                </div>
                {integrationTenant.db_error && (
                  <div className="rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
                    {integrationTenant.db_error}
                  </div>
                )}
                <div className="grid gap-2 pt-1 sm:grid-cols-3">
                  <select
                    className="sg-input sm:col-span-2"
                    value={dbEditMode}
                    onChange={(e) =>
                      setDbEditMode(e.target.value as "dedicated_schema" | "dedicated_db" | "shared")
                    }
                  >
                    <option value="dedicated_schema">Schema Isolado Automático (tenant_&lt;slug&gt;)</option>
                    <option value="dedicated_db">Banco PostgreSQL Dedicado (URL exclusiva)</option>
                    {integrationTenant.id === "default" && <option value="shared">Compartilhado (Principal)</option>}
                  </select>
                  <button
                    type="button"
                    disabled={dbWorking}
                    className="sg-btn-primary justify-center"
                    onClick={handleProvisionDb}
                  >
                    {dbWorking ? "Provisionando..." : "Provisionar Banco"}
                  </button>
                </div>
                {dbEditMode === "dedicated_db" && (
                  <input
                    className="sg-input font-mono text-[11px]"
                    placeholder="Nova URL Postgres (deixe vazio para reutilizar a atual)"
                    value={dbEditUrl}
                    onChange={(e) => setDbEditUrl(e.target.value)}
                  />
                )}
              </div>

              {/* 3. Token do Agente e Comandos */}
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-slate-300">
                  Token do Agente (vincula os endpoints ao tenant{" "}
                  <code className="text-emerald-300">{integrationTenant.slug}</code>)
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-sg-input px-3 py-2">
                  <code className="truncate font-mono text-emerald-300">{integrationTenant.agent_token}</code>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      className="sg-btn sg-btn-sm"
                      onClick={() => copyText(integrationTenant.agent_token, "int_tok")}
                    >
                      <Copy size={13} /> Copiar Token
                    </button>
                    <button
                      type="button"
                      className="sg-btn sg-btn-sm"
                      onClick={() => handleRotateToken(integrationTenant)}
                    >
                      <RefreshCw size={13} /> Rotacionar
                    </button>
                  </div>
                </div>
              </div>
              {(() => {
                const msiCmd = `msiexec /i SonarGridAgent.msi /qn SERVER_URL="${origin}" AGENT_TOKEN="${integrationTenant.agent_token}" GROUP_NAME="${integrationTenant.name}" SCAN_LOCAL="true"`;
                const psCmd = `irm "${origin}/download/install_windows.ps1" -OutFile "$env:TEMP\\install_sg.ps1"; powershell -ExecutionPolicy Bypass -File "$env:TEMP\\install_sg.ps1" -ServerUrl "${origin}" -Token "${integrationTenant.agent_token}" -Group "${integrationTenant.name}" -ScanLocal`;
                return (
                  <>
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <span className="text-slate-400">Comando MSI silencioso (Windows)</span>
                        <button
                          type="button"
                          className="text-emerald-400 hover:underline"
                          onClick={() => copyText(msiCmd, "int_msi")}
                        >
                          Copiar
                        </button>
                      </div>
                      <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-sg-input p-3 font-mono text-[11px] text-slate-200">
                        {msiCmd}
                      </pre>
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <span className="text-slate-400">Instalação rápida via PowerShell</span>
                        <button
                          type="button"
                          className="text-emerald-400 hover:underline"
                          onClick={() => copyText(psCmd, "int_ps")}
                        >
                          Copiar
                        </button>
                      </div>
                      <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-sg-input p-3 font-mono text-[11px] text-slate-200">
                        {psCmd}
                      </pre>
                    </div>
                  </>
                );
              })()}
            </div>
            <div className="flex justify-end border-t border-slate-800 px-5 py-3">
              <button type="button" className="sg-btn-primary" onClick={() => setIntegrationTenant(null)}>
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Gerenciar Assinatura do Tenant */}
      {subTenant && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleSaveSub}
            className="w-full max-w-md rounded-xl border border-slate-700 bg-sg-surface shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-white">Assinatura — {subTenant.name}</h3>
              <button type="button" onClick={() => setSubTenant(null)} className="text-slate-400 hover:text-white">
                <X size={16} />
              </button>
            </div>
            <div className="space-y-3 p-5 text-xs">
              <div>
                <label className="mb-1 block text-slate-400">Plano</label>
                <select className="sg-input" value={subPlanId} onChange={(e) => setSubPlanId(e.target.value)}>
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — {formatCents(p.price_cents)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-slate-400">Status</label>
                <select
                  className="sg-input"
                  value={subStatus}
                  onChange={(e) =>
                    setSubStatus(e.target.value as "trialing" | "active" | "past_due" | "canceled")
                  }
                >
                  <option value="trialing">Trial Grátis</option>
                  <option value="active">Ativa</option>
                  <option value="past_due">Pendente (Carência)</option>
                  <option value="canceled">Cancelada / Bloqueada</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-slate-400">Dias a partir de hoje (use negativo para vencer)</label>
                <input
                  type="number"
                  className="sg-input"
                  value={subDays}
                  onChange={(e) => setSubDays(Number(e.target.value))}
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-800 px-5 py-3">
              <button type="button" className="sg-btn" onClick={() => setSubTenant(null)}>
                Cancelar
              </button>
              <button type="submit" className="sg-btn-primary">
                Salvar Assinatura
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Usuários do Tenant */}
      {usersTenant && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-700 bg-sg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-white">Logins do Cliente — {usersTenant.name}</h3>
              <button type="button" onClick={() => setUsersTenant(null)} className="text-slate-400 hover:text-white">
                <X size={16} />
              </button>
            </div>
            <div className="space-y-4 p-5 text-xs">
              <form onSubmit={handleAddUser} className="grid gap-2 rounded-lg border border-slate-800 bg-sg-input/50 p-3 sm:grid-cols-3">
                <input
                  required
                  className="sg-input"
                  placeholder="Usuário"
                  value={newUser}
                  onChange={(e) => setNewUser(e.target.value)}
                />
                <input
                  required
                  minLength={8}
                  type="password"
                  className="sg-input"
                  placeholder="Senha (mín. 8)"
                  value={newPass}
                  onChange={(e) => setNewPass(e.target.value)}
                />
                <button type="submit" className="sg-btn-primary justify-center">
                  <Plus size={13} /> Criar Login
                </button>
                <input
                  type="email"
                  className="sg-input sm:col-span-2"
                  placeholder="E-mail (opcional)"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                />
                <select
                  className="sg-input"
                  value={newUserRole}
                  onChange={(e) => setNewUserRole(e.target.value as "tenant_admin" | "superadmin")}
                >
                  <option value="tenant_admin">Admin do Tenant</option>
                  <option value="superadmin">Superadmin (Dono)</option>
                </select>
              </form>

              <div className="divide-y divide-slate-800/70 rounded-lg border border-slate-800">
                {tenantUsers.map((u) => (
                  <div key={u.id} className="flex items-center justify-between px-3 py-2.5">
                    <div>
                      <div className="font-semibold text-white">{u.username}</div>
                      <div className="text-[11px] text-slate-400">
                        {u.email || "Sem e-mail"} ·{" "}
                        {u.role === "superadmin" ? "Superadmin (Dono)" : "Administrador do Tenant"}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="rounded p-1.5 text-rose-400 hover:bg-rose-500/15"
                      onClick={() => handleDeleteUser(u)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
                {tenantUsers.length === 0 && (
                  <div className="px-3 py-5 text-center text-slate-500">
                    Nenhum usuário cadastrado para este tenant ainda.
                  </div>
                )}
              </div>
            </div>
            <div className="flex justify-end border-t border-slate-800 px-5 py-3">
              <button type="button" className="sg-btn" onClick={() => setUsersTenant(null)}>
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
