"""
Motor modular de Add-ons SaaS (1-7) do SonarGrid:
1. security_compliance   - Seguranca, Compliance & Auditoria LGPD
2. license_management    - Gestao de Licencas & Contratos (SAM)
3. helpdesk_tickets      - Help Desk / Chamados Integrados ao Ativo
4. proactive_alerts      - Alertas Proativos (WhatsApp, Teams, Telegram, Webhook)
5. asset_custody         - Termo de Custodia Digital & Ciclo Patrimonial
6. endpoint_control      - Controle de Endpoints (Bloqueio USB, Energia & Pop-ups)
7. productivity_usage    - Produtividade & Uso Real de Softwares

Compativel com SQLite (dev/testes) e PostgreSQL (producao/Vercel) sem dependencias extras.
"""

from __future__ import annotations

import datetime
import hashlib
import html
import ipaddress
import json
import re
import secrets
import socket
import threading
import time
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

import database as db

DEFAULT_ADDONS_CATALOG: List[Dict[str, Any]] = [
    {
        "id": "security_compliance",
        "name": "Segurança, Compliance & Auditoria LGPD",
        "category": "Segurança",
        "description": "Audita BitLocker, Antivírus ativo, Secure Boot, administradores locais e softwares proibidos (Shadow IT) com score LGPD/ISO 27001.",
        "icon": "shield",
        "price_cents": 14900,
        "billing_type": "fixed_monthly",
        "sort_order": 1,
    },
    {
        "id": "license_management",
        "name": "Gestão de Licenças & Contratos (SAM)",
        "category": "Governança",
        "description": "Controla licenças compradas × instaladas, notas fiscais, vencimento de contratos, risco de multa e economia com licenças ociosas.",
        "icon": "key",
        "price_cents": 12900,
        "billing_type": "fixed_monthly",
        "sort_order": 2,
    },
    {
        "id": "helpdesk_tickets",
        "name": "Help Desk / Chamados Integrados ao Ativo",
        "category": "Suporte",
        "description": "Abre chamados direto da bandeja do Windows ou painel web anexando automaticamente diagnóstico, IP, usuário e saúde do equipamento.",
        "icon": "life-buoy",
        "price_cents": 15900,
        "billing_type": "fixed_monthly",
        "sort_order": 3,
    },
    {
        "id": "proactive_alerts",
        "name": "Alertas Proativos (WhatsApp, Teams, Telegram, Webhook)",
        "category": "Monitoramento",
        "description": "Dispara alertas automáticos com cooldown quando CPU/RAM/Disco, saúde SMART, garantia ou softwares proibidos atingem risco.",
        "icon": "bell",
        "price_cents": 8900,
        "billing_type": "fixed_monthly",
        "sort_order": 4,
    },
    {
        "id": "asset_custody",
        "name": "Termo de Custódia Digital & Ciclo Patrimonial",
        "category": "Patrimônio",
        "description": "Gera termos de entrega e devolução com link público de assinatura digital (hash SHA-256), impressão A4 e histórico no ativo.",
        "icon": "file-signature",
        "price_cents": 7900,
        "billing_type": "fixed_monthly",
        "sort_order": 5,
    },
    {
        "id": "endpoint_control",
        "name": "Controle de Endpoints (Bloqueio USB, Energia & Pop-ups)",
        "category": "Controle",
        "description": "Gerencia bloqueio de armazenamento USB, desligamento programado, Wake-on-LAN e envio de comunicados pop-up para as estações.",
        "icon": "sliders",
        "price_cents": 14900,
        "billing_type": "fixed_monthly",
        "sort_order": 6,
    },
    {
        "id": "productivity_usage",
        "name": "Produtividade & Uso Real de Softwares",
        "category": "Produtividade",
        "description": "Consolida tempo ativo vs. ocioso e uso real de aplicativos via bandeja do Windows (sem keylogger) para otimizar licenças.",
        "icon": "activity",
        "price_cents": 13900,
        "billing_type": "fixed_monthly",
        "sort_order": 7,
    },
    {
        "id": "remote_access",
        "name": "Acesso Remoto 1-Clique (RustDesk / AnyDesk)",
        "category": "Suporte",
        "description": "Detecta automaticamente IDs de RustDesk e AnyDesk instalados, permite conexão em 1 clique com auditoria de sessões e suporte a servidor RustDesk próprio.",
        "icon": "monitor",
        "price_cents": 16900,
        "billing_type": "fixed_monthly",
        "sort_order": 8,
    },
]

ADDON_IDS = {item["id"] for item in DEFAULT_ADDONS_CATALOG}

DEFAULT_COMPLIANCE_POLICY: Dict[str, Any] = {
    "require_bitlocker": True,
    "require_antivirus": True,
    "require_secure_boot": True,
    "max_local_admins": 2,
    "forbidden_software": ["utorrent", "bittorrent", "cheat engine", "kmsauto", "kmspico"],
    "allowed_admins": ["administrator", "administrador"],
}

DEFAULT_ALERTS_CONFIG: Dict[str, Any] = {
    "cpu_threshold_pct": 90,
    "ram_threshold_pct": 90,
    "disk_threshold_pct": 90,
    "disk_health_min_pct": 50,
    "alert_on_forbidden_software": True,
    "alert_on_warranty_days": 30,
    "cooldown_minutes": 60,
    "webhook_url": "",
    "telegram_bot_token": "",
    "telegram_chat_id": "",
    "whatsapp_webhook_url": "",
    "whatsapp_target": "",
}

DEFAULT_REMOTE_ACCESS_CONFIG: Dict[str, Any] = {
    "default_provider": "rustdesk",
    "rustdesk_server": "",
    "rustdesk_key": "",
    "auto_detect": True,
}

_SLA_HOURS_BY_PRIORITY = {
    "critical": 2,
    "high": 4,
    "normal": 24,
    "low": 48,
}


def init_addons_tables(conn: Any) -> None:
    """Cria as tabelas de add-ons e faz seed idempotente dos 7 modulos oficiais."""
    conn.executescript(
        db._adapt_ddl(
            """
            CREATE TABLE IF NOT EXISTS addons_catalog (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                category TEXT DEFAULT '',
                description TEXT DEFAULT '',
                icon TEXT DEFAULT 'sparkles',
                price_cents INTEGER NOT NULL DEFAULT 0,
                billing_type TEXT NOT NULL DEFAULT 'fixed_monthly',
                is_active INTEGER NOT NULL DEFAULT 1,
                sort_order INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS tenant_addons (
                tenant_id TEXT NOT NULL,
                addon_id TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 0,
                custom_price_cents INTEGER,
                config_json TEXT DEFAULT '{}',
                enabled_by TEXT DEFAULT '',
                enabled_at REAL,
                updated_at REAL NOT NULL,
                PRIMARY KEY (tenant_id, addon_id)
            );

            CREATE TABLE IF NOT EXISTS software_licenses (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                software_name TEXT NOT NULL,
                match_pattern TEXT NOT NULL,
                vendor TEXT DEFAULT '',
                license_type TEXT DEFAULT 'subscription',
                seats_purchased INTEGER NOT NULL DEFAULT 1,
                unit_cost_cents INTEGER DEFAULT 0,
                billing_cycle TEXT DEFAULT 'yearly',
                invoice_number TEXT DEFAULT '',
                contract_ref TEXT DEFAULT '',
                license_key_masked TEXT DEFAULT '',
                expires_at REAL,
                notes TEXT DEFAULT '',
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_sw_licenses_tenant
                ON software_licenses(tenant_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS support_tickets (
                id TEXT PRIMARY KEY,
                ticket_number INTEGER NOT NULL,
                tenant_id TEXT NOT NULL,
                host_id TEXT DEFAULT '',
                host_name TEXT DEFAULT '',
                requester_name TEXT DEFAULT '',
                requester_email TEXT DEFAULT '',
                category TEXT DEFAULT 'Suporte Técnico',
                priority TEXT DEFAULT 'normal',
                status TEXT DEFAULT 'open',
                title TEXT NOT NULL,
                description TEXT DEFAULT '',
                assigned_to TEXT DEFAULT '',
                source TEXT DEFAULT 'web',
                diagnostics_json TEXT DEFAULT '{}',
                sla_due_at REAL,
                resolved_at REAL,
                unread_for_admin INTEGER NOT NULL DEFAULT 0,
                unread_for_user INTEGER NOT NULL DEFAULT 0,
                last_comment_by TEXT DEFAULT '',
                last_comment_body TEXT DEFAULT '',
                last_comment_at REAL,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_tickets_tenant_status
                ON support_tickets(tenant_id, status, created_at DESC);

            CREATE TABLE IF NOT EXISTS support_ticket_comments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ticket_id TEXT NOT NULL,
                author TEXT NOT NULL,
                role TEXT DEFAULT 'tech',
                body TEXT NOT NULL,
                created_at REAL NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_ticket_comments_tid
                ON support_ticket_comments(ticket_id, created_at ASC);

            CREATE TABLE IF NOT EXISTS alert_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tenant_id TEXT NOT NULL,
                host_id TEXT DEFAULT '',
                host_name TEXT DEFAULT '',
                severity TEXT DEFAULT 'warning',
                rule_key TEXT NOT NULL,
                title TEXT NOT NULL,
                detail TEXT DEFAULT '',
                delivered_channels TEXT DEFAULT '',
                acknowledged INTEGER NOT NULL DEFAULT 0,
                created_at REAL NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_alert_events_tenant_ts
                ON alert_events(tenant_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS asset_custody_terms (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                host_id TEXT NOT NULL,
                term_type TEXT NOT NULL DEFAULT 'entrega',
                employee_name TEXT NOT NULL,
                employee_doc TEXT DEFAULT '',
                employee_email TEXT DEFAULT '',
                department TEXT DEFAULT '',
                asset_snapshot_json TEXT DEFAULT '{}',
                accessories TEXT DEFAULT '',
                condition_notes TEXT DEFAULT 'Perfeito estado',
                status TEXT NOT NULL DEFAULT 'pending',
                sign_token TEXT UNIQUE NOT NULL,
                signed_at REAL,
                signed_ip TEXT DEFAULT '',
                signed_by_name TEXT DEFAULT '',
                signature_hash TEXT DEFAULT '',
                created_by TEXT DEFAULT '',
                created_at REAL NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_custody_tenant_ts
                ON asset_custody_terms(tenant_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS endpoint_policies (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                scope_type TEXT NOT NULL DEFAULT 'tenant',
                scope_target TEXT DEFAULT '',
                usb_storage TEXT NOT NULL DEFAULT 'inherit',
                auto_shutdown_time TEXT DEFAULT '',
                updated_by TEXT DEFAULT '',
                updated_at REAL NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_endpoint_policies_tenant
                ON endpoint_policies(tenant_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS endpoint_messages (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                target_type TEXT NOT NULL DEFAULT 'all',
                target_value TEXT DEFAULT '',
                action_type TEXT NOT NULL DEFAULT 'popup',
                title TEXT DEFAULT '',
                body TEXT DEFAULT '',
                severity TEXT DEFAULT 'info',
                mac_address TEXT DEFAULT '',
                expires_at REAL NOT NULL,
                created_by TEXT DEFAULT '',
                created_at REAL NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_endpoint_msgs_tenant_exp
                ON endpoint_messages(tenant_id, expires_at DESC);

            CREATE TABLE IF NOT EXISTS host_productivity_daily (
                host_id TEXT NOT NULL,
                tenant_id TEXT NOT NULL,
                day_date TEXT NOT NULL,
                logged_user TEXT DEFAULT '',
                active_seconds INTEGER NOT NULL DEFAULT 0,
                idle_seconds INTEGER NOT NULL DEFAULT 0,
                top_apps_json TEXT DEFAULT '{}',
                updated_at REAL NOT NULL,
                PRIMARY KEY (host_id, day_date)
            );

            CREATE TABLE IF NOT EXISTS remote_access_endpoints (
                host_id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                rustdesk_id TEXT DEFAULT '',
                anydesk_id TEXT DEFAULT '',
                preferred_provider TEXT DEFAULT 'rustdesk',
                notes TEXT DEFAULT '',
                updated_at REAL NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_remote_ep_tenant
                ON remote_access_endpoints(tenant_id);

            CREATE TABLE IF NOT EXISTS remote_access_sessions (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                host_id TEXT NOT NULL,
                host_name TEXT DEFAULT '',
                provider TEXT NOT NULL,
                remote_id TEXT NOT NULL,
                initiated_by TEXT DEFAULT '',
                created_at REAL NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_remote_sess_tenant_ts
                ON remote_access_sessions(tenant_id, created_at DESC);
            """
        )
    )
    existing_ticket_cols = db._get_table_columns(conn, "support_tickets")
    ticket_migrations = [
        ("unread_for_admin", "INTEGER NOT NULL DEFAULT 0"),
        ("unread_for_user", "INTEGER NOT NULL DEFAULT 0"),
        ("last_comment_by", "TEXT DEFAULT ''"),
        ("last_comment_body", "TEXT DEFAULT ''"),
        ("last_comment_at", "DOUBLE PRECISION" if db.USE_POSTGRES else "REAL"),
    ]
    add_clause = "ADD COLUMN IF NOT EXISTS" if db.USE_POSTGRES else "ADD COLUMN"
    for col_name, col_def in ticket_migrations:
        if col_name not in existing_ticket_cols:
            conn.execute(f"ALTER TABLE support_tickets {add_clause} {col_name} {col_def}")
    for item in DEFAULT_ADDONS_CATALOG:
        conn.execute(
            """
            INSERT OR IGNORE INTO addons_catalog (
                id, name, category, description, icon, price_cents, billing_type, is_active, sort_order
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
            """,
            (
                item["id"],
                item["name"],
                item["category"],
                item["description"],
                item["icon"],
                item["price_cents"],
                item["billing_type"],
                item["sort_order"],
            ),
        )


def _calc_monthly_cost_cents(price_cents: int, billing_type: str, assets_count: int) -> int:
    price = max(0, int(price_cents or 0))
    if billing_type == "per_asset_monthly":
        return price * max(0, int(assets_count or 0))
    return price


def _clean_tenant_id(tenant_id: Optional[str]) -> str:
    return (tenant_id or "default").strip() or "default"


def _parse_json_dict(raw: Any) -> Dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if not raw:
        return {}
    try:
        val = json.loads(str(raw))
        return val if isinstance(val, dict) else {}
    except Exception:
        return {}


def _safe_host_rows(tenant_id: str, include_inventory: bool = True) -> List[Dict[str, Any]]:
    tid = _clean_tenant_id(tenant_id)
    cols = "*" if include_inventory else (
        "id, hostname, alias, ip_address, mac_address, os_name, os_version, agent_version, "
        "group_name, last_cpu_pct, last_ram_pct, last_disk_pct, disk_health_pct, manufacturer, "
        "model, serial_number, patrimonio, responsavel, pessoa, departamento, data_garantia, "
        "logged_user, tenant_id, last_seen"
    )
    with db.get_conn() as conn:
        rows = conn.execute(
            f"SELECT {cols} FROM hosts WHERE COALESCE(tenant_id, 'default') = ? ORDER BY last_seen DESC",
            (tid,),
        ).fetchall()
    out: List[Dict[str, Any]] = []
    for r in rows:
        d = dict(r)
        if include_inventory:
            d["inventory"] = _parse_json_dict(d.get("inventory_json"))
        d["has_agent"] = bool(d.get("agent_version")) and not str(d.get("id") or "").startswith("disc-")
        out.append(d)
    return out


# -----------------------------------------------------------------------------
# Catalogo & Ativacao 1-Clique por Tenant
# -----------------------------------------------------------------------------


def list_catalog() -> List[Dict[str, Any]]:
    with db.get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM addons_catalog WHERE is_active = 1 ORDER BY sort_order ASC, id ASC"
        ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["is_active"] = bool(d.get("is_active", 1))
        d["price_cents"] = int(d.get("price_cents") or 0)
        d["sort_order"] = int(d.get("sort_order") or 0)
        out.append(d)
    return out


def update_catalog_addon(
    addon_id: str,
    price_cents: Optional[int] = None,
    name: Optional[str] = None,
    description: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    with db.get_conn() as conn:
        row = conn.execute("SELECT * FROM addons_catalog WHERE id = ?", (addon_id,)).fetchone()
        if not row:
            return None
        updates: List[str] = []
        params: List[Any] = []
        if price_cents is not None:
            updates.append("price_cents = ?")
            params.append(max(0, int(price_cents)))
        if name is not None and name.strip():
            updates.append("name = ?")
            params.append(name.strip()[:140])
        if description is not None:
            updates.append("description = ?")
            params.append(description.strip()[:500])
        if updates:
            params.append(addon_id)
            conn.execute(f"UPDATE addons_catalog SET {', '.join(updates)} WHERE id = ?", tuple(params))
        updated = conn.execute("SELECT * FROM addons_catalog WHERE id = ?", (addon_id,)).fetchone()
    d = dict(updated)
    d["is_active"] = bool(d.get("is_active", 1))
    d["price_cents"] = int(d.get("price_cents") or 0)
    return d


def get_tenant_addons_state(tenant_id: str, assets_count: Optional[int] = None) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    with db.get_conn() as conn:
        cat_rows = conn.execute(
            "SELECT * FROM addons_catalog WHERE is_active = 1 ORDER BY sort_order ASC, id ASC"
        ).fetchall()
        ta_rows = conn.execute(
            "SELECT * FROM tenant_addons WHERE tenant_id = ?",
            (tid,),
        ).fetchall()
        if assets_count is None:
            cnt_row = conn.execute(
                "SELECT COUNT(*) FROM hosts WHERE COALESCE(tenant_id, 'default') = ?",
                (tid,),
            ).fetchone()
            assets_count = int(cnt_row[0]) if cnt_row else 0

    ta_map = {str(r["addon_id"]): dict(r) for r in ta_rows}
    items: List[Dict[str, Any]] = []
    enabled_ids: List[str] = []
    addons_monthly_cents = 0

    for c in cat_rows:
        cd = dict(c)
        aid = str(cd["id"])
        ta = ta_map.get(aid) or {}
        enabled = bool(ta.get("enabled", 0))
        base_price = int(cd.get("price_cents") or 0)
        custom_price = ta.get("custom_price_cents")
        custom_price_int = int(custom_price) if custom_price is not None else None
        effective_price = custom_price_int if custom_price_int is not None else base_price
        billing_type = str(cd.get("billing_type") or "fixed_monthly")
        monthly_cost = _calc_monthly_cost_cents(effective_price, billing_type, assets_count) if enabled else 0

        if enabled:
            enabled_ids.append(aid)
            addons_monthly_cents += monthly_cost

        items.append({
            "id": aid,
            "name": cd["name"],
            "category": cd.get("category") or "",
            "description": cd.get("description") or "",
            "icon": cd.get("icon") or "sparkles",
            "price_cents": base_price,
            "billing_type": billing_type,
            "sort_order": int(cd.get("sort_order") or 0),
            "enabled": enabled,
            "custom_price_cents": custom_price_int,
            "effective_price_cents": effective_price,
            "monthly_cost_cents": monthly_cost,
            "enabled_at": ta.get("enabled_at"),
            "enabled_by": ta.get("enabled_by") or "",
            "updated_at": ta.get("updated_at"),
        })

    return {
        "tenant_id": tid,
        "assets_count": int(assets_count),
        "items": items,
        "enabled_ids": enabled_ids,
        "addons_monthly_cents": addons_monthly_cents,
    }


def set_tenant_addon(
    tenant_id: str,
    addon_id: str,
    enabled: bool,
    custom_price_cents: Optional[int] = None,
    enabled_by: str = "superadmin",
    clear_custom_price: bool = False,
) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    now = time.time()
    with db.get_conn() as conn:
        cat = conn.execute("SELECT id FROM addons_catalog WHERE id = ?", (addon_id,)).fetchone()
        if not cat:
            raise ValueError(f"Add-on '{addon_id}' não encontrado no catálogo.")
        existing = conn.execute(
            "SELECT * FROM tenant_addons WHERE tenant_id = ? AND addon_id = ?",
            (tid, addon_id),
        ).fetchone()
        ex_dict = dict(existing) if existing else {}
        if clear_custom_price:
            final_custom = None
        elif custom_price_cents is not None:
            final_custom = max(0, int(custom_price_cents))
        else:
            final_custom = ex_dict.get("custom_price_cents")
        final_config = ex_dict.get("config_json") or "{}"
        enabled_at = (ex_dict.get("enabled_at") or now) if enabled else ex_dict.get("enabled_at")
        conn.execute(
            """
            INSERT INTO tenant_addons (
                tenant_id, addon_id, enabled, custom_price_cents, config_json, enabled_by, enabled_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(tenant_id, addon_id) DO UPDATE SET
                enabled = excluded.enabled,
                custom_price_cents = excluded.custom_price_cents,
                enabled_by = excluded.enabled_by,
                enabled_at = excluded.enabled_at,
                updated_at = excluded.updated_at
            """,
            (tid, addon_id, 1 if enabled else 0, final_custom, final_config, enabled_by, enabled_at, now),
        )
    return get_tenant_addons_state(tid)


def bulk_set_tenant_addons(tenant_id: str, enabled: bool, enabled_by: str = "superadmin") -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    now = time.time()
    with db.get_conn() as conn:
        cat_rows = conn.execute("SELECT id FROM addons_catalog WHERE is_active = 1").fetchall()
        for r in cat_rows:
            aid = str(r["id"])
            conn.execute(
                """
                INSERT INTO tenant_addons (
                    tenant_id, addon_id, enabled, custom_price_cents, config_json, enabled_by, enabled_at, updated_at
                ) VALUES (?, ?, ?, NULL, '{}', ?, ?, ?)
                ON CONFLICT(tenant_id, addon_id) DO UPDATE SET
                    enabled = excluded.enabled,
                    enabled_by = excluded.enabled_by,
                    enabled_at = CASE WHEN excluded.enabled = 1 THEN COALESCE(tenant_addons.enabled_at, excluded.enabled_at) ELSE tenant_addons.enabled_at END,
                    updated_at = excluded.updated_at
                """,
                (tid, aid, 1 if enabled else 0, enabled_by, now if enabled else None, now),
            )
    return get_tenant_addons_state(tid)


def is_addon_enabled(tenant_id: str, addon_id: str) -> bool:
    tid = _clean_tenant_id(tenant_id)
    with db.get_conn() as conn:
        row = conn.execute(
            "SELECT enabled FROM tenant_addons WHERE tenant_id = ? AND addon_id = ?",
            (tid, addon_id),
        ).fetchone()
    return bool(row and row["enabled"])


def get_all_tenants_addons_summary(host_counts: Dict[str, int]) -> Dict[str, Dict[str, Any]]:
    """Consulta unica para enriquecer list_tenants() sem N+1 queries."""
    with db.get_conn() as conn:
        rows = conn.execute(
            """
            SELECT ta.tenant_id, ta.addon_id, ta.custom_price_cents,
                   ac.price_cents AS base_price_cents, ac.billing_type
            FROM tenant_addons ta
            JOIN addons_catalog ac ON ac.id = ta.addon_id
            WHERE ta.enabled = 1 AND ac.is_active = 1
            """
        ).fetchall()
    summary: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        tid = str(r["tenant_id"])
        entry = summary.setdefault(tid, {"enabled_addons": [], "addons_count": 0, "addons_monthly_cents": 0})
        aid = str(r["addon_id"])
        cp = r["custom_price_cents"]
        eff_price = int(cp) if cp is not None else int(r["base_price_cents"] or 0)
        btype = str(r["billing_type"] or "fixed_monthly")
        entry["enabled_addons"].append(aid)
        entry["addons_count"] += 1
        entry["addons_monthly_cents"] += _calc_monthly_cost_cents(eff_price, btype, host_counts.get(tid, 0))
    return summary


def get_addon_config(tenant_id: str, addon_id: str, defaults: Dict[str, Any]) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    cfg = dict(defaults)
    with db.get_conn() as conn:
        row = conn.execute(
            "SELECT config_json FROM tenant_addons WHERE tenant_id = ? AND addon_id = ?",
            (tid, addon_id),
        ).fetchone()
    if row and row["config_json"]:
        saved = _parse_json_dict(row["config_json"])
        cfg.update(saved)
    return cfg


def save_addon_config(tenant_id: str, addon_id: str, cfg: Dict[str, Any]) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    now = time.time()
    cfg_json = json.dumps(cfg, ensure_ascii=False)
    with db.get_conn() as conn:
        conn.execute(
            """
            INSERT INTO tenant_addons (
                tenant_id, addon_id, enabled, custom_price_cents, config_json, enabled_by, enabled_at, updated_at
            ) VALUES (?, ?, 0, NULL, ?, '', NULL, ?)
            ON CONFLICT(tenant_id, addon_id) DO UPDATE SET
                config_json = excluded.config_json,
                updated_at = excluded.updated_at
            """,
            (tid, addon_id, cfg_json, now),
        )
    return cfg


# -----------------------------------------------------------------------------
# Add-on 1: Seguranca, Compliance & Auditoria LGPD
# -----------------------------------------------------------------------------


def _bitlocker_is_active(status: Any) -> bool:
    s = str(status or "").strip().lower()
    if not s:
        return False
    return any(tok in s for tok in ("on", "encrypted", "protegido", "criptografado", "ativo")) or s == "1"


def _antivirus_is_active(av_name: Any, av_status: Any) -> bool:
    name = str(av_name or "").strip().lower()
    st = str(av_status or "").strip().lower()
    if not name:
        return False
    if any(bad in st for bad in ("disabled", "off", "inactive", "desativado", "inativo", "expired", "expirado")):
        return False
    return True


def _secure_boot_disabled(mb: Dict[str, Any]) -> bool:
    sb = str(mb.get("secure_boot") or "").strip().lower()
    if not sb:
        return False
    return any(tok in sb for tok in ("disabled", "off", "false", "desativado", "desabilitado", "nao", "não", "0"))


def evaluate_compliance(tenant_id: str) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    policy = get_addon_config(tid, "security_compliance", DEFAULT_COMPLIANCE_POLICY)
    req_bl = bool(policy.get("require_bitlocker", True))
    req_av = bool(policy.get("require_antivirus", True))
    req_sb = bool(policy.get("require_secure_boot", True))
    max_admins = max(0, int(policy.get("max_local_admins", 2)))
    forbidden_list = [str(x).strip().lower() for x in (policy.get("forbidden_software") or []) if str(x).strip()]
    allowed_admins = {str(x).strip().lower() for x in (policy.get("allowed_admins") or []) if str(x).strip()}

    hosts = [h for h in _safe_host_rows(tid, include_inventory=True) if h.get("has_agent")]
    hosts_audit: List[Dict[str, Any]] = []
    violations: List[Dict[str, Any]] = []

    no_bitlocker = 0
    no_antivirus = 0
    sb_disabled = 0
    excess_admins = 0
    forbidden_hits = 0

    for h in hosts:
        hid = str(h["id"])
        hname = str(h.get("alias") or h.get("hostname") or hid)
        os_low = str(h.get("os_name") or "").lower()
        is_win = "win" in os_low
        inv = h.get("inventory") or {}

        host_issues: List[Dict[str, str]] = []

        # BitLocker em discos de sistema Windows
        bl_ok = True
        if is_win and req_bl:
            disks = inv.get("disks") or []
            sys_disks = [
                d for d in disks
                if isinstance(d, dict) and (str(d.get("mountpoint") or "").upper().startswith("C") or str(d.get("type") or "").upper() == "FIXED")
            ]
            if sys_disks:
                bl_ok = all(_bitlocker_is_active(d.get("bitlocker")) for d in sys_disks[:1])
            else:
                bl_ok = False
            if not bl_ok:
                no_bitlocker += 1
                issue = {"rule": "bitlocker_off", "severity": "high", "message": "Disco de sistema sem BitLocker ativo"}
                host_issues.append(issue)
                violations.append({"host_id": hid, "host_name": hname, **issue})

        # Antivirus
        av_name = inv.get("antivirus") or ""
        av_status = inv.get("antivirus_status") or ""
        av_ok = True
        if is_win and req_av:
            av_ok = _antivirus_is_active(av_name, av_status)
            if not av_ok:
                no_antivirus += 1
                issue = {"rule": "antivirus_inactive", "severity": "critical", "message": "Antivírus ausente ou inativo"}
                host_issues.append(issue)
                violations.append({"host_id": hid, "host_name": hname, **issue})

        # Secure Boot
        mb = inv.get("motherboard") if isinstance(inv.get("motherboard"), dict) else {}
        sb_ok = True
        if is_win and req_sb and _secure_boot_disabled(mb):
            sb_ok = False
            sb_disabled += 1
            issue = {"rule": "secure_boot_off", "severity": "medium", "message": "Secure Boot desativado na BIOS/UEFI"}
            host_issues.append(issue)
            violations.append({"host_id": hid, "host_name": hname, **issue})

        # Administradores locais excedentes
        profiles = inv.get("user_profiles") or []
        local_admins = []
        for p in profiles:
            if not isinstance(p, dict):
                continue
            pname = str(p.get("name") or "").strip()
            priv = str(p.get("privilege") or "").lower()
            if "admin" in priv and pname.lower() not in allowed_admins:
                local_admins.append(pname)
        admins_ok = len(local_admins) <= max_admins
        if not admins_ok:
            excess_admins += 1
            issue = {
                "rule": "excess_local_admins",
                "severity": "medium",
                "message": f"{len(local_admins)} admin(s) local(is) acima do limite ({max_admins}): {', '.join(local_admins[:5])}",
            }
            host_issues.append(issue)
            violations.append({"host_id": hid, "host_name": hname, **issue})

        # Softwares proibidos / Shadow IT
        sw_list = inv.get("installed_software") or []
        found_forbidden: List[str] = []
        if forbidden_list:
            for sw in sw_list:
                sw_name = str(sw.get("name") if isinstance(sw, dict) else sw or "").strip()
                sw_low = sw_name.lower()
                if any(tok in sw_low for tok in forbidden_list):
                    if sw_name not in found_forbidden:
                        found_forbidden.append(sw_name)
        if found_forbidden:
            forbidden_hits += len(found_forbidden)
            issue = {
                "rule": "forbidden_software",
                "severity": "high",
                "message": f"Software(s) proibido(s): {', '.join(found_forbidden[:5])}",
            }
            host_issues.append(issue)
            violations.append({"host_id": hid, "host_name": hname, **issue})

        penalties = sum(25 if i["severity"] == "critical" else 18 if i["severity"] == "high" else 10 for i in host_issues)
        host_score = max(0, 100 - penalties)

        hosts_audit.append({
            "host_id": hid,
            "host_name": hname,
            "os_name": h.get("os_name") or "",
            "ip_address": h.get("ip_address") or "",
            "bitlocker_ok": bl_ok,
            "antivirus_ok": av_ok,
            "antivirus_name": av_name or "Não detectado",
            "secure_boot_ok": sb_ok,
            "local_admins_count": len(local_admins),
            "forbidden_found": found_forbidden,
            "issues_count": len(host_issues),
            "issues": host_issues,
            "score_pct": host_score,
        })

    avg_score = round(sum(x["score_pct"] for x in hosts_audit) / len(hosts_audit), 1) if hosts_audit else 100.0
    compliant_hosts = sum(1 for x in hosts_audit if x["issues_count"] == 0)

    return {
        "score_pct": avg_score,
        "summary": {
            "total_hosts": len(hosts_audit),
            "compliant_hosts": compliant_hosts,
            "non_compliant_hosts": len(hosts_audit) - compliant_hosts,
            "no_bitlocker": no_bitlocker,
            "no_antivirus": no_antivirus,
            "secure_boot_disabled": sb_disabled,
            "excess_local_admins": excess_admins,
            "forbidden_software_hits": forbidden_hits,
            "total_violations": len(violations),
        },
        "policy": policy,
        "hosts_audit": hosts_audit,
        "violations": violations[:200],
    }


def save_compliance_policy(tenant_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    cur = get_addon_config(tid, "security_compliance", DEFAULT_COMPLIANCE_POLICY)
    cur["require_bitlocker"] = bool(data.get("require_bitlocker", cur["require_bitlocker"]))
    cur["require_antivirus"] = bool(data.get("require_antivirus", cur["require_antivirus"]))
    cur["require_secure_boot"] = bool(data.get("require_secure_boot", cur["require_secure_boot"]))
    try:
        cur["max_local_admins"] = max(0, min(50, int(data.get("max_local_admins", cur["max_local_admins"]))))
    except Exception:
        pass
    for key in ("forbidden_software", "allowed_admins"):
        if key in data:
            raw_val = data[key]
            if isinstance(raw_val, str):
                items = [x.strip().lower() for x in re.split(r"[,;\n]+", raw_val) if x.strip()]
            elif isinstance(raw_val, list):
                items = [str(x).strip().lower() for x in raw_val if str(x).strip()]
            else:
                items = cur[key]
            cur[key] = sorted(set(items))[:100]
    save_addon_config(tid, "security_compliance", cur)
    return evaluate_compliance(tid)


# -----------------------------------------------------------------------------
# Add-on 2: Gestao de Licencas & Contratos (SAM)
# -----------------------------------------------------------------------------


def list_licenses(tenant_id: str) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    now = time.time()
    with db.get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM software_licenses WHERE tenant_id = ? ORDER BY updated_at DESC",
            (tid,),
        ).fetchall()

    catalog = db.list_software_catalog(tenant_id=tid)
    items: List[Dict[str, Any]] = []
    overused_count = 0
    expiring_count = 0
    expired_count = 0
    total_annual_cost_cents = 0
    potential_savings_cents = 0

    for r in rows:
        d = dict(r)
        pat = str(d.get("match_pattern") or d.get("software_name") or "").strip().lower()
        matched_hosts: set = set()
        if pat:
            for sw in catalog:
                sw_name = str(sw.get("name") or "").lower()
                if pat in sw_name:
                    for hid in sw.get("host_ids") or []:
                        matched_hosts.add(str(hid))
        seats_purchased = max(0, int(d.get("seats_purchased") or 0))
        seats_installed = len(matched_hosts)
        seats_available = seats_purchased - seats_installed
        unit_cost = max(0, int(d.get("unit_cost_cents") or 0))
        cycle = str(d.get("billing_cycle") or "yearly")
        annual_cost = unit_cost * seats_purchased * (12 if cycle == "monthly" else 1) if cycle != "perpetual" else 0
        total_annual_cost_cents += annual_cost

        expires_at = d.get("expires_at")
        days_to_expire: Optional[int] = None
        if expires_at:
            days_to_expire = int((float(expires_at) - now) // 86400)

        if seats_installed > seats_purchased:
            status = "overused"
            overused_count += 1
        elif days_to_expire is not None and days_to_expire < 0:
            status = "expired"
            expired_count += 1
        elif days_to_expire is not None and days_to_expire <= 30:
            status = "expiring"
            expiring_count += 1
        elif seats_available > 0 and unit_cost > 0 and cycle != "perpetual":
            status = "underused"
            potential_savings_cents += seats_available * unit_cost * (12 if cycle == "monthly" else 1)
        else:
            status = "compliant"

        d["seats_purchased"] = seats_purchased
        d["seats_installed"] = seats_installed
        d["seats_available"] = seats_available
        d["matched_host_ids"] = sorted(matched_hosts)
        d["compliance_status"] = status
        d["days_to_expire"] = days_to_expire
        d["total_annual_cost_cents"] = annual_cost
        items.append(d)

    return {
        "items": items,
        "summary": {
            "total_contracts": len(items),
            "overused": overused_count,
            "expiring": expiring_count,
            "expired": expired_count,
            "total_annual_cost_cents": total_annual_cost_cents,
            "potential_savings_cents": potential_savings_cents,
        },
    }


def _parse_date_to_ts(raw: Any) -> Optional[float]:
    if raw is None or raw == "":
        return None
    if isinstance(raw, (int, float)):
        return float(raw) if raw > 0 else None
    s = str(raw).strip()
    if not s:
        return None
    for fmt in ("%Y-%m-%d", "%d/%m/%Y"):
        try:
            return datetime.datetime.strptime(s[:10], fmt).timestamp()
        except Exception:
            pass
    try:
        v = float(s)
        return v if v > 0 else None
    except Exception:
        return None


def create_license(tenant_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    sw_name = str(data.get("software_name") or "").strip()
    if not sw_name:
        raise ValueError("Informe o nome do software.")
    match_pattern = str(data.get("match_pattern") or sw_name).strip()
    lid = f"lic_{secrets.token_hex(6)}"
    now = time.time()
    seats = max(1, int(data.get("seats_purchased") or 1))
    unit_cost = max(0, int(data.get("unit_cost_cents") or 0))
    ltype = str(data.get("license_type") or "subscription").strip()
    cycle = str(data.get("billing_cycle") or "yearly").strip()
    exp_ts = _parse_date_to_ts(data.get("expires_at"))
    raw_key = str(data.get("license_key_masked") or data.get("license_key") or "").strip()
    if len(raw_key) > 8 and "*" not in raw_key:
        raw_key = f"****-****-{raw_key[-4:]}"
    with db.get_conn() as conn:
        conn.execute(
            """
            INSERT INTO software_licenses (
                id, tenant_id, software_name, match_pattern, vendor, license_type,
                seats_purchased, unit_cost_cents, billing_cycle, invoice_number,
                contract_ref, license_key_masked, expires_at, notes, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                lid,
                tid,
                sw_name[:120],
                match_pattern[:120],
                str(data.get("vendor") or "")[:120],
                ltype[:40],
                seats,
                unit_cost,
                cycle[:20],
                str(data.get("invoice_number") or "")[:60],
                str(data.get("contract_ref") or "")[:80],
                raw_key[:60],
                exp_ts,
                str(data.get("notes") or "")[:500],
                now,
                now,
            ),
        )
    return {"id": lid, **list_licenses(tid)}


def update_license(tenant_id: str, lic_id: str, data: Dict[str, Any]) -> bool:
    tid = _clean_tenant_id(tenant_id)
    now = time.time()
    fields: List[str] = []
    params: List[Any] = []
    for k in ("software_name", "match_pattern", "vendor", "license_type", "billing_cycle", "invoice_number", "contract_ref", "license_key_masked", "notes"):
        if k in data and data[k] is not None:
            fields.append(f"{k} = ?")
            params.append(str(data[k]).strip())
    if "seats_purchased" in data and data["seats_purchased"] is not None:
        fields.append("seats_purchased = ?")
        params.append(max(1, int(data["seats_purchased"])))
    if "unit_cost_cents" in data and data["unit_cost_cents"] is not None:
        fields.append("unit_cost_cents = ?")
        params.append(max(0, int(data["unit_cost_cents"])))
    if "expires_at" in data:
        fields.append("expires_at = ?")
        params.append(_parse_date_to_ts(data["expires_at"]))
    if not fields:
        return True
    fields.append("updated_at = ?")
    params.extend([now, lic_id, tid])
    with db.get_conn() as conn:
        cur = conn.execute(
            f"UPDATE software_licenses SET {', '.join(fields)} WHERE id = ? AND tenant_id = ?",
            tuple(params),
        )
        return cur.rowcount > 0


def delete_license(tenant_id: str, lic_id: str) -> bool:
    tid = _clean_tenant_id(tenant_id)
    with db.get_conn() as conn:
        cur = conn.execute("DELETE FROM software_licenses WHERE id = ? AND tenant_id = ?", (lic_id, tid))
        return cur.rowcount > 0


# -----------------------------------------------------------------------------
# Add-on 3: Help Desk / Chamados Integrados ao Ativo
# -----------------------------------------------------------------------------


def list_tickets(tenant_id: str, status_filter: str = "", host_id: str = "") -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    clauses = ["tenant_id = ?"]
    params: List[Any] = [tid]
    if status_filter and status_filter != "all":
        clauses.append("status = ?")
        params.append(status_filter)
    if host_id:
        clauses.append("host_id = ?")
        params.append(host_id)
    where_sql = " AND ".join(clauses)
    with db.get_conn() as conn:
        rows = conn.execute(
            f"SELECT * FROM support_tickets WHERE {where_sql} ORDER BY COALESCE(unread_for_admin, 0) DESC, updated_at DESC LIMIT 150",
            tuple(params),
        ).fetchall()
        all_rows = conn.execute(
            "SELECT status, sla_due_at, COALESCE(unread_for_admin, 0) AS unread_for_admin, COALESCE(unread_for_user, 0) AS unread_for_user FROM support_tickets WHERE tenant_id = ?",
            (tid,),
        ).fetchall()

    now = time.time()
    items = []
    for r in rows:
        d = dict(r)
        d["diagnostics"] = _parse_json_dict(d.pop("diagnostics_json", "{}"))
        d["unread_for_admin"] = bool(d.get("unread_for_admin", 0))
        d["unread_for_user"] = bool(d.get("unread_for_user", 0))
        d["sla_breached"] = bool(
            d.get("status") not in ("resolved", "closed")
            and d.get("sla_due_at")
            and now > float(d["sla_due_at"])
        )
        items.append(d)

    summary = {
        "total": len(all_rows),
        "open": sum(1 for r in all_rows if r["status"] == "open"),
        "in_progress": sum(1 for r in all_rows if r["status"] == "in_progress"),
        "resolved": sum(1 for r in all_rows if r["status"] in ("resolved", "closed")),
        "unread_admin_count": sum(1 for r in all_rows if int(r["unread_for_admin"] or 0) == 1),
        "unread_user_count": sum(1 for r in all_rows if int(r["unread_for_user"] or 0) == 1),
        "sla_breached": sum(
            1 for r in all_rows
            if r["status"] not in ("resolved", "closed") and r["sla_due_at"] and now > float(r["sla_due_at"])
        ),
    }
    return {"items": items, "summary": summary}


def mark_ticket_read(tenant_id: str, ticket_id: str, reader: str = "admin") -> bool:
    tid = _clean_tenant_id(tenant_id)
    col = "unread_for_user" if reader == "user" else "unread_for_admin"
    with db.get_conn() as conn:
        cur = conn.execute(
            f"UPDATE support_tickets SET {col} = 0 WHERE id = ? AND tenant_id = ?",
            (ticket_id, tid),
        )
        return cur.rowcount > 0


def get_ticket_detail(tenant_id: str, ticket_id: str, mark_read_for: str = "") -> Optional[Dict[str, Any]]:
    tid = _clean_tenant_id(tenant_id)
    with db.get_conn() as conn:
        if mark_read_for == "admin":
            conn.execute(
                "UPDATE support_tickets SET unread_for_admin = 0 WHERE id = ? AND tenant_id = ?",
                (ticket_id, tid),
            )
        elif mark_read_for == "user":
            conn.execute(
                "UPDATE support_tickets SET unread_for_user = 0 WHERE id = ? AND tenant_id = ?",
                (ticket_id, tid),
            )
        row = conn.execute(
            "SELECT * FROM support_tickets WHERE id = ? AND tenant_id = ?",
            (ticket_id, tid),
        ).fetchone()
        if not row:
            return None
        comments = conn.execute(
            "SELECT * FROM support_ticket_comments WHERE ticket_id = ? ORDER BY created_at ASC",
            (ticket_id,),
        ).fetchall()
    d = dict(row)
    d["diagnostics"] = _parse_json_dict(d.pop("diagnostics_json", "{}"))
    d["unread_for_admin"] = bool(d.get("unread_for_admin", 0))
    d["unread_for_user"] = bool(d.get("unread_for_user", 0))
    d["comments"] = [dict(c) for c in comments]
    return d


def list_host_tickets_with_comments(tenant_id: str, host_id: str, limit: int = 30) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    hid = str(host_id or "").strip()
    if not hid:
        return {"items": [], "unread_user_count": 0}
    with db.get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM support_tickets
            WHERE tenant_id = ? AND host_id = ?
            ORDER BY COALESCE(unread_for_user, 0) DESC, updated_at DESC
            LIMIT ?
            """,
            (tid, hid, max(1, min(60, int(limit)))),
        ).fetchall()
        items: List[Dict[str, Any]] = []
        for r in rows:
            d = dict(r)
            d["diagnostics"] = _parse_json_dict(d.pop("diagnostics_json", "{}"))
            d["unread_for_admin"] = bool(d.get("unread_for_admin", 0))
            d["unread_for_user"] = bool(d.get("unread_for_user", 0))
            comments = conn.execute(
                "SELECT * FROM support_ticket_comments WHERE ticket_id = ? ORDER BY created_at ASC LIMIT 60",
                (d["id"],),
            ).fetchall()
            d["comments"] = [dict(c) for c in comments]
            items.append(d)
    return {
        "items": items,
        "unread_user_count": sum(1 for x in items if x["unread_for_user"]),
    }


def get_host_ticket_alerts(tenant_id: str, host_id: str) -> List[Dict[str, Any]]:
    tid = _clean_tenant_id(tenant_id)
    hid = str(host_id or "").strip()
    if not hid:
        return []
    with db.get_conn() as conn:
        rows = conn.execute(
            """
            SELECT id, ticket_number, title, status, last_comment_by, last_comment_body, last_comment_at
            FROM support_tickets
            WHERE tenant_id = ? AND host_id = ? AND COALESCE(unread_for_user, 0) = 1
            ORDER BY COALESCE(last_comment_at, updated_at) DESC
            LIMIT 10
            """,
            (tid, hid),
        ).fetchall()
    return [dict(r) for r in rows]


def create_ticket(tenant_id: str, data: Dict[str, Any], source: str = "web") -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    title = str(data.get("title") or "").strip()
    if not title:
        raise ValueError("Informe o título do chamado.")
    priority = str(data.get("priority") or "normal").strip().lower()
    if priority not in _SLA_HOURS_BY_PRIORITY:
        priority = "normal"
    host_id = str(data.get("host_id") or "").strip()
    host_name = str(data.get("host_name") or "").strip()
    diagnostics: Dict[str, Any] = {}
    if host_id:
        h = db.get_host(host_id)
        if h and ((h.get("tenant_id") or "default").strip() or "default") == tid:
            host_name = str(h.get("alias") or h.get("hostname") or host_id)
            diagnostics = {
                "hostname": h.get("hostname") or "",
                "ip_address": h.get("ip_address") or "",
                "os_name": h.get("os_name") or "",
                "cpu_pct": h.get("last_cpu_pct"),
                "ram_pct": h.get("last_ram_pct"),
                "disk_pct": h.get("last_disk_pct"),
                "logged_user": h.get("logged_user") or "",
                "agent_version": h.get("agent_version") or "",
                "status": h.get("status") or "",
            }
            if not data.get("requester_name") and h.get("logged_user"):
                data = {**data, "requester_name": h.get("logged_user")}

    now = time.time()
    sla_due = now + (_SLA_HOURS_BY_PRIORITY[priority] * 3600)
    tk_id = f"tk_{secrets.token_hex(6)}"
    unread_admin = 1 if source == "agent_tray" else 0
    with db.get_conn() as conn:
        num_row = conn.execute(
            "SELECT COALESCE(MAX(ticket_number), 1000) + 1 FROM support_tickets WHERE tenant_id = ?",
            (tid,),
        ).fetchone()
        ticket_number = int(num_row[0]) if num_row else 1001
        conn.execute(
            """
            INSERT INTO support_tickets (
                id, ticket_number, tenant_id, host_id, host_name, requester_name,
                requester_email, category, priority, status, title, description,
                assigned_to, source, diagnostics_json, sla_due_at,
                unread_for_admin, unread_for_user, last_comment_by, last_comment_body, last_comment_at,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, 0, '', '', NULL, ?, ?)
            """,
            (
                tk_id,
                ticket_number,
                tid,
                host_id,
                host_name,
                str(data.get("requester_name") or "")[:120],
                str(data.get("requester_email") or "")[:160],
                str(data.get("category") or "Suporte Técnico")[:80],
                priority,
                title[:200],
                str(data.get("description") or "")[:4000],
                str(data.get("assigned_to") or "")[:120],
                source[:30],
                json.dumps(diagnostics, ensure_ascii=False),
                sla_due,
                unread_admin,
                now,
                now,
            ),
        )
    return get_ticket_detail(tid, tk_id) or {"id": tk_id, "ticket_number": ticket_number}


def update_ticket(tenant_id: str, ticket_id: str, data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    tid = _clean_tenant_id(tenant_id)
    now = time.time()
    fields: List[str] = []
    params: List[Any] = []
    if "status" in data and data["status"] in ("open", "in_progress", "waiting", "resolved", "closed"):
        fields.append("status = ?")
        params.append(data["status"])
        if data["status"] in ("resolved", "closed"):
            fields.append("resolved_at = ?")
            params.append(now)
    if "priority" in data and data["priority"] in _SLA_HOURS_BY_PRIORITY:
        fields.append("priority = ?")
        params.append(data["priority"])
    for k in ("assigned_to", "category"):
        if k in data and data[k] is not None:
            fields.append(f"{k} = ?")
            params.append(str(data[k]).strip()[:120])
    if not fields:
        return get_ticket_detail(tid, ticket_id)
    fields.append("updated_at = ?")
    params.extend([now, ticket_id, tid])
    with db.get_conn() as conn:
        cur = conn.execute(
            f"UPDATE support_tickets SET {', '.join(fields)} WHERE id = ? AND tenant_id = ?",
            tuple(params),
        )
        if cur.rowcount == 0:
            return None
    return get_ticket_detail(tid, ticket_id)


def add_ticket_comment(tenant_id: str, ticket_id: str, author: str, role: str, body: str) -> Optional[Dict[str, Any]]:
    tid = _clean_tenant_id(tenant_id)
    clean_body = (body or "").strip()
    if not clean_body:
        raise ValueError("Digite a mensagem do comentário.")
    now = time.time()
    is_user_reply = str(role or "").strip().lower() in ("user", "requester", "agent_tray")
    unread_admin = 1 if is_user_reply else 0
    unread_user = 0 if is_user_reply else 1
    clean_author = (author or ("Usuário" if is_user_reply else "Suporte"))[:120]
    with db.get_conn() as conn:
        exists = conn.execute(
            "SELECT 1 FROM support_tickets WHERE id = ? AND tenant_id = ?",
            (ticket_id, tid),
        ).fetchone()
        if not exists:
            return None
        conn.execute(
            "INSERT INTO support_ticket_comments (ticket_id, author, role, body, created_at) VALUES (?, ?, ?, ?, ?)",
            (ticket_id, clean_author, role[:30], clean_body[:4000], now),
        )
        conn.execute(
            """
            UPDATE support_tickets
            SET updated_at = ?,
                unread_for_admin = ?,
                unread_for_user = ?,
                last_comment_by = ?,
                last_comment_body = ?,
                last_comment_at = ?
            WHERE id = ?
            """,
            (now, unread_admin, unread_user, clean_author, clean_body[:240], now, ticket_id),
        )
    return get_ticket_detail(tid, ticket_id)


def delete_ticket(tenant_id: str, ticket_id: str) -> bool:
    tid = _clean_tenant_id(tenant_id)
    with db.get_conn() as conn:
        conn.execute("DELETE FROM support_ticket_comments WHERE ticket_id = ?", (ticket_id,))
        cur = conn.execute("DELETE FROM support_tickets WHERE id = ? AND tenant_id = ?", (ticket_id, tid))
        return cur.rowcount > 0


# -----------------------------------------------------------------------------
# Add-on 4: Alertas Proativos (WhatsApp, Teams, Telegram, Webhook)
# -----------------------------------------------------------------------------


def _is_safe_webhook_url(raw_url: str) -> bool:
    u = (raw_url or "").strip()
    if not u:
        return False
    try:
        parsed = urlparse(u)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            return False
        host = parsed.hostname.lower()
        if host in ("localhost", "localhost.localdomain", "metadata.google.internal"):
            return False
        try:
            ip = ipaddress.ip_address(host)
            if ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified:
                return False
        except ValueError:
            # Resolve DNS apenas se necessario para evitar SSRF em IPs internos/metadata
            try:
                infos = socket.getaddrinfo(host, None)
                for info in infos:
                    ip = ipaddress.ip_address(info[4][0])
                    if ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified:
                        return False
            except Exception:
                pass
        return True
    except Exception:
        return False


def _http_post_json(url: str, payload: Dict[str, Any], timeout: float = 4.0) -> bool:
    if not _is_safe_webhook_url(url):
        return False
    try:
        req = urllib.request.Request(
            url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": "SonarGrid-Alerts/1.0"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return 200 <= resp.status < 300
    except Exception:
        return False


def _dispatch_alert_channels(cfg: Dict[str, Any], title: str, detail: str, severity: str, host_name: str) -> List[str]:
    delivered: List[str] = []
    full_text = f"[SonarGrid • {severity.upper()}] {title}\nEquipamento: {host_name or 'Geral'}\n{detail}"

    wh = str(cfg.get("webhook_url") or "").strip()
    if wh:
        ok = _http_post_json(wh, {
            "text": full_text,
            "content": full_text,
            "title": title,
            "severity": severity,
            "host_name": host_name,
            "detail": detail,
        })
        if ok:
            delivered.append("webhook")

    tg_tok = str(cfg.get("telegram_bot_token") or "").strip()
    tg_chat = str(cfg.get("telegram_chat_id") or "").strip()
    if tg_tok and tg_chat:
        tg_url = f"https://api.telegram.org/bot{tg_tok}/sendMessage"
        ok = _http_post_json(tg_url, {"chat_id": tg_chat, "text": full_text})
        if ok:
            delivered.append("telegram")

    wa_url = str(cfg.get("whatsapp_webhook_url") or "").strip()
    wa_target = str(cfg.get("whatsapp_target") or "").strip()
    if wa_url:
        ok = _http_post_json(wa_url, {
            "number": wa_target,
            "phone": wa_target,
            "text": full_text,
            "message": full_text,
        })
        if ok:
            delivered.append("whatsapp")

    return delivered


def _record_alert_event(
    tenant_id: str,
    host_id: str,
    host_name: str,
    severity: str,
    rule_key: str,
    title: str,
    detail: str,
    cfg: Dict[str, Any],
    dispatch_async: bool = True,
) -> Optional[Dict[str, Any]]:
    tid = _clean_tenant_id(tenant_id)
    now = time.time()
    cooldown_sec = max(1, int(cfg.get("cooldown_minutes") or 60)) * 60
    with db.get_conn() as conn:
        dup = conn.execute(
            "SELECT 1 FROM alert_events WHERE tenant_id = ? AND host_id = ? AND rule_key = ? AND created_at > ?",
            (tid, host_id, rule_key, now - cooldown_sec),
        ).fetchone()
        if dup:
            return None
        cur = conn.execute(
            """
            INSERT INTO alert_events (
                tenant_id, host_id, host_name, severity, rule_key, title, detail, delivered_channels, acknowledged, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, '', 0, ?)
            """,
            (tid, host_id, host_name, severity, rule_key, title[:200], detail[:1000], now),
        )
        evt_id = getattr(cur, "lastrowid", None)

    def _send_and_update() -> None:
        channels = _dispatch_alert_channels(cfg, title, detail, severity, host_name)
        if channels and evt_id is not None:
            try:
                with db.get_conn() as conn:
                    conn.execute(
                        "UPDATE alert_events SET delivered_channels = ? WHERE id = ?",
                        (",".join(channels), evt_id),
                    )
            except Exception:
                pass

    if any((cfg.get("webhook_url"), cfg.get("telegram_bot_token"), cfg.get("whatsapp_webhook_url"))):
        if dispatch_async:
            threading.Thread(target=_send_and_update, daemon=True).start()
        else:
            _send_and_update()

    return {"id": evt_id, "rule_key": rule_key, "title": title, "severity": severity, "host_name": host_name}


def evaluate_host_alerts(tenant_id: str, host_data: Dict[str, Any], dispatch_async: bool = True) -> List[Dict[str, Any]]:
    tid = _clean_tenant_id(tenant_id)
    if not is_addon_enabled(tid, "proactive_alerts"):
        return []
    cfg = get_addon_config(tid, "proactive_alerts", DEFAULT_ALERTS_CONFIG)
    hid = str(host_data.get("host_id") or host_data.get("id") or "").strip()
    hname = str(host_data.get("alias") or host_data.get("hostname") or hid)
    created: List[Dict[str, Any]] = []

    cpu = float(host_data.get("cpu_pct") if host_data.get("cpu_pct") is not None else (host_data.get("last_cpu_pct") or 0))
    ram = float(host_data.get("ram_pct") if host_data.get("ram_pct") is not None else (host_data.get("last_ram_pct") or 0))
    disk = float(host_data.get("disk_pct") if host_data.get("disk_pct") is not None else (host_data.get("last_disk_pct") or 0))
    disk_health = float(host_data.get("disk_health_pct") if host_data.get("disk_health_pct") is not None else 100)

    cpu_thr = float(cfg.get("cpu_threshold_pct") or 90)
    ram_thr = float(cfg.get("ram_threshold_pct") or 90)
    disk_thr = float(cfg.get("disk_threshold_pct") or 90)
    health_min = float(cfg.get("disk_health_min_pct") or 50)

    checks = [
        (cpu >= cpu_thr, "cpu_high", "warning", f"CPU elevada ({cpu:.1f}%)", f"Uso de CPU atingiu {cpu:.1f}% (limite {cpu_thr:.0f}%)."),
        (ram >= ram_thr, "ram_high", "warning", f"RAM elevada ({ram:.1f}%)", f"Uso de memória atingiu {ram:.1f}% (limite {ram_thr:.0f}%)."),
        (disk >= disk_thr, "disk_high", "critical", f"Disco crítico ({disk:.1f}%)", f"Ocupação de disco atingiu {disk:.1f}% (limite {disk_thr:.0f}%)."),
        (0 < disk_health < health_min, "disk_health_low", "critical", f"Saúde SMART baixa ({disk_health:.0f}%)", f"Disco reportou saúde {disk_health:.0f}% (mínimo {health_min:.0f}%)."),
    ]
    for cond, rkey, sev, title, detail in checks:
        if cond:
            ev = _record_alert_event(tid, hid, hname, sev, rkey, title, detail, cfg, dispatch_async=dispatch_async)
            if ev:
                created.append(ev)

    if cfg.get("alert_on_forbidden_software", True):
        inv = host_data.get("inventory") if isinstance(host_data.get("inventory"), dict) else _parse_json_dict(host_data.get("inventory_json"))
        sws = inv.get("installed_software") or []
        if sws:
            comp_pol = get_addon_config(tid, "security_compliance", DEFAULT_COMPLIANCE_POLICY)
            forbidden = [str(x).strip().lower() for x in (comp_pol.get("forbidden_software") or []) if str(x).strip()]
            found = []
            for sw in sws:
                sn = str(sw.get("name") if isinstance(sw, dict) else sw or "").strip()
                if any(tok in sn.lower() for tok in forbidden):
                    found.append(sn)
            if found:
                ev = _record_alert_event(
                    tid, hid, hname, "high", "forbidden_sw",
                    f"Software proibido detectado ({len(found)})",
                    f"Encontrado(s): {', '.join(found[:5])}",
                    cfg, dispatch_async=dispatch_async,
                )
                if ev:
                    created.append(ev)

    w_days = int(cfg.get("alert_on_warranty_days") or 30)
    raw_gar = str(host_data.get("data_garantia") or "").strip()
    if w_days > 0 and raw_gar:
        ts_gar = _parse_date_to_ts(raw_gar)
        if ts_gar:
            diff_days = int((ts_gar - time.time()) // 86400)
            if 0 <= diff_days <= w_days:
                ev = _record_alert_event(
                    tid, hid, hname, "info", "warranty_expiring",
                    f"Garantia vence em {diff_days} dia(s)",
                    f"Data de término da garantia: {raw_gar}.",
                    cfg, dispatch_async=dispatch_async,
                )
                if ev:
                    created.append(ev)

    return created


def scan_all_tenant_alerts(tenant_id: str) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    hosts = [h for h in _safe_host_rows(tid, include_inventory=True) if h.get("has_agent")]
    new_events: List[Dict[str, Any]] = []
    for h in hosts:
        new_events.extend(evaluate_host_alerts(tid, h, dispatch_async=False))
    return {"scanned_hosts": len(hosts), "new_alerts": len(new_events), **list_alert_events(tid)}


def get_alerts_config(tenant_id: str) -> Dict[str, Any]:
    return get_addon_config(tenant_id, "proactive_alerts", DEFAULT_ALERTS_CONFIG)


def save_alerts_config(tenant_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    cur = get_addon_config(tid, "proactive_alerts", DEFAULT_ALERTS_CONFIG)
    for k in ("cpu_threshold_pct", "ram_threshold_pct", "disk_threshold_pct", "disk_health_min_pct", "alert_on_warranty_days", "cooldown_minutes"):
        if k in data and data[k] is not None:
            try:
                cur[k] = max(1, int(data[k]))
            except Exception:
                pass
    if "alert_on_forbidden_software" in data:
        cur["alert_on_forbidden_software"] = bool(data["alert_on_forbidden_software"])
    for k in ("webhook_url", "telegram_bot_token", "telegram_chat_id", "whatsapp_webhook_url", "whatsapp_target"):
        if k in data and data[k] is not None:
            cur[k] = str(data[k]).strip()[:400]
    save_addon_config(tid, "proactive_alerts", cur)
    return cur


def list_alert_events(tenant_id: str, limit: int = 80) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    with db.get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM alert_events WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?",
            (tid, max(1, min(200, int(limit)))),
        ).fetchall()
    events = []
    for r in rows:
        d = dict(r)
        d["acknowledged"] = bool(d.get("acknowledged", 0))
        events.append(d)
    return {
        "config": get_alerts_config(tid),
        "events": events,
        "unacked_count": sum(1 for e in events if not e["acknowledged"]),
    }


def ack_alert_event(tenant_id: str, event_id: int) -> bool:
    tid = _clean_tenant_id(tenant_id)
    with db.get_conn() as conn:
        cur = conn.execute(
            "UPDATE alert_events SET acknowledged = 1 WHERE id = ? AND tenant_id = ?",
            (int(event_id), tid),
        )
        return cur.rowcount > 0


def send_test_alert(tenant_id: str) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    cfg = get_alerts_config(tid)
    delivered = _dispatch_alert_channels(
        cfg,
        "Teste de Alerta Proativo",
        "Canal configurado com sucesso no SonarGrid!",
        "info",
        "Painel SonarGrid",
    )
    now = time.time()
    with db.get_conn() as conn:
        conn.execute(
            """
            INSERT INTO alert_events (
                tenant_id, host_id, host_name, severity, rule_key, title, detail, delivered_channels, acknowledged, created_at
            ) VALUES (?, '', 'Painel SonarGrid', 'info', 'test_alert', 'Teste de Alerta Proativo', ?, ?, 1, ?)
            """,
            (
                tid,
                f"Canais entregues: {', '.join(delivered) if delivered else 'nenhum webhook externo configurado (evento salvo localmente)'}",
                ",".join(delivered),
                now,
            ),
        )
    return {"ok": True, "delivered_channels": delivered}


# -----------------------------------------------------------------------------
# Add-on 5: Termo de Custodia Digital & Ciclo Patrimonial
# -----------------------------------------------------------------------------


def list_custody_terms(tenant_id: str) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    with db.get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM asset_custody_terms WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 150",
            (tid,),
        ).fetchall()
    items = []
    for r in rows:
        d = dict(r)
        d["asset_snapshot"] = _parse_json_dict(d.pop("asset_snapshot_json", "{}"))
        items.append(d)
    return {
        "items": items,
        "summary": {
            "total": len(items),
            "pending": sum(1 for i in items if i["status"] == "pending"),
            "signed": sum(1 for i in items if i["status"] == "signed"),
            "returned": sum(1 for i in items if i["status"] == "returned"),
        },
    }


def create_custody_term(tenant_id: str, data: Dict[str, Any], created_by: str = "dashboard") -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    host_id = str(data.get("host_id") or "").strip()
    emp_name = str(data.get("employee_name") or "").strip()
    if not host_id or not emp_name:
        raise ValueError("Selecione o equipamento e informe o nome do colaborador.")
    h = db.get_host(host_id)
    if not h or ((h.get("tenant_id") or "default").strip() or "default") != tid:
        raise ValueError("Equipamento não encontrado neste tenant.")

    term_type = str(data.get("term_type") or "entrega").strip().lower()
    if term_type not in ("entrega", "devolucao"):
        term_type = "entrega"

    snapshot = {
        "hostname": h.get("alias") or h.get("hostname") or host_id,
        "manufacturer": h.get("manufacturer") or "",
        "model": h.get("model") or "",
        "serial_number": h.get("serial_number") or "",
        "patrimonio": h.get("patrimonio") or "",
        "os_name": h.get("os_name") or "",
        "valor_compra": h.get("valor_compra") or "",
    }
    term_id = f"cst_{secrets.token_hex(6)}"
    sign_token = secrets.token_urlsafe(18)
    now = time.time()
    dept = str(data.get("department") or h.get("departamento") or "")[:120]

    with db.get_conn() as conn:
        conn.execute(
            """
            INSERT INTO asset_custody_terms (
                id, tenant_id, host_id, term_type, employee_name, employee_doc,
                employee_email, department, asset_snapshot_json, accessories,
                condition_notes, status, sign_token, created_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
            """,
            (
                term_id,
                tid,
                host_id,
                term_type,
                emp_name[:120],
                str(data.get("employee_doc") or "")[:40],
                str(data.get("employee_email") or "")[:160],
                dept,
                json.dumps(snapshot, ensure_ascii=False),
                str(data.get("accessories") or "")[:400],
                str(data.get("condition_notes") or "Perfeito estado")[:400],
                sign_token,
                (created_by or "dashboard")[:120],
                now,
            ),
        )
        if term_type == "entrega":
            conn.execute(
                "UPDATE hosts SET responsavel = ?, pessoa = ?, departamento = COALESCE(NULLIF(?, ''), departamento) WHERE id = ?",
                (emp_name[:120], emp_name[:120], dept, host_id),
            )
            conn.execute(
                "INSERT INTO occurrences (host_id, tipo, titulo, descricao, autor, created_at) VALUES (?, 'Custódia', ?, ?, ?, ?)",
                (host_id, f"Termo de entrega emitido para {emp_name}", f"Aguardando assinatura digital (ID {term_id}).", created_by[:80], now),
            )
        else:
            conn.execute(
                "INSERT INTO occurrences (host_id, tipo, titulo, descricao, autor, created_at) VALUES (?, 'Custódia', ?, ?, ?, ?)",
                (host_id, f"Termo de devolução emitido por {emp_name}", f"Aguardando assinatura digital (ID {term_id}).", created_by[:80], now),
            )

    return {"id": term_id, "sign_token": sign_token, "sign_path": f"/custody/{sign_token}", **list_custody_terms(tid)}


def update_custody_status(tenant_id: str, term_id: str, status: str) -> bool:
    tid = _clean_tenant_id(tenant_id)
    if status not in ("pending", "signed", "returned", "canceled"):
        raise ValueError("Status inválido.")
    with db.get_conn() as conn:
        cur = conn.execute(
            "UPDATE asset_custody_terms SET status = ? WHERE id = ? AND tenant_id = ?",
            (status, term_id, tid),
        )
        return cur.rowcount > 0


def delete_custody_term(tenant_id: str, term_id: str) -> bool:
    tid = _clean_tenant_id(tenant_id)
    with db.get_conn() as conn:
        cur = conn.execute("DELETE FROM asset_custody_terms WHERE id = ? AND tenant_id = ?", (term_id, tid))
        return cur.rowcount > 0


def get_custody_by_token(sign_token: str) -> Optional[Dict[str, Any]]:
    tok = (sign_token or "").strip()
    if not tok:
        return None
    with db.get_conn() as conn:
        row = conn.execute("SELECT * FROM asset_custody_terms WHERE sign_token = ?", (tok,)).fetchone()
    if not row:
        return None
    d = dict(row)
    d["asset_snapshot"] = _parse_json_dict(d.pop("asset_snapshot_json", "{}"))
    return d


def sign_custody_by_token(sign_token: str, signer_name: str, signer_doc: str, client_ip: str = "") -> Dict[str, Any]:
    term = get_custody_by_token(sign_token)
    if not term:
        raise ValueError("Termo não encontrado.")
    if term["status"] == "signed":
        return term
    clean_name = (signer_name or "").strip()
    if len(clean_name) < 3:
        raise ValueError("Informe o nome completo para assinar o termo.")
    clean_doc = (signer_doc or term.get("employee_doc") or "").strip()
    now = time.time()
    payload_str = f"{term['id']}|{term['host_id']}|{term['term_type']}|{clean_name}|{clean_doc}|{int(now)}|{client_ip}"
    sig_hash = hashlib.sha256(payload_str.encode("utf-8")).hexdigest()
    new_status = "returned" if term["term_type"] == "devolucao" else "signed"
    with db.get_conn() as conn:
        conn.execute(
            """
            UPDATE asset_custody_terms
            SET status = ?, signed_at = ?, signed_ip = ?, signed_by_name = ?,
                employee_doc = COALESCE(NULLIF(?, ''), employee_doc), signature_hash = ?
            WHERE id = ?
            """,
            (new_status, now, client_ip[:64], clean_name[:120], clean_doc[:40], sig_hash, term["id"]),
        )
        if term["term_type"] == "entrega":
            conn.execute(
                "UPDATE hosts SET responsavel = ?, pessoa = ? WHERE id = ?",
                (clean_name[:120], clean_name[:120], term["host_id"]),
            )
        else:
            conn.execute(
                "UPDATE hosts SET pessoa = '' WHERE id = ?",
                (term["host_id"],),
            )
        conn.execute(
            "INSERT INTO occurrences (host_id, tipo, titulo, descricao, autor, created_at) VALUES (?, 'Custódia', ?, ?, ?, ?)",
            (
                term["host_id"],
                f"Termo de {term['term_type']} assinado digitalmente",
                f"Assinado por {clean_name} | Hash SHA-256: {sig_hash[:16]}... | IP: {client_ip}",
                clean_name[:80],
                now,
            ),
        )
    return get_custody_by_token(sign_token) or term


def render_custody_html(term: Dict[str, Any], error_msg: str = "", just_signed: bool = False) -> str:
    """Renderiza pagina publica pura HTML+CSS (zero inline script para respeitar CSP restrita)."""
    esc = html.escape
    snap = term.get("asset_snapshot") or {}
    is_signed = term.get("status") in ("signed", "returned")
    tipo_label = "DEVOLUÇÃO" if term.get("term_type") == "devolucao" else "ENTREGA / RESPONSABILIDADE"
    dt_created = datetime.datetime.fromtimestamp(float(term.get("created_at") or time.time())).strftime("%d/%m/%Y %H:%M")
    dt_signed = (
        datetime.datetime.fromtimestamp(float(term["signed_at"])).strftime("%d/%m/%Y %H:%M:%S")
        if term.get("signed_at")
        else ""
    )
    err_html = f'<div class="alert error">{esc(error_msg)}</div>' if error_msg else ""
    ok_html = '<div class="alert ok">Termo assinado digitalmente com sucesso!</div>' if just_signed else ""

    if is_signed:
        action_html = f"""
        <div class="signed-box">
          <h3>Assinatura Digital Registrada</h3>
          <p><strong>Assinado por:</strong> {esc(str(term.get("signed_by_name") or term.get("employee_name") or ""))}</p>
          <p><strong>Documento:</strong> {esc(str(term.get("employee_doc") or "—"))}</p>
          <p><strong>Data/Hora:</strong> {esc(dt_signed)} · <strong>IP:</strong> {esc(str(term.get("signed_ip") or "—"))}</p>
          <p class="hash"><strong>SHA-256:</strong> {esc(str(term.get("signature_hash") or ""))}</p>
        </div>
        """
    else:
        action_html = f"""
        <form method="POST" action="/custody/{esc(str(term.get("sign_token") or ""))}/sign" class="sign-form">
          <h3>Aceite e Assinatura Digital</h3>
          <label>Nome Completo
            <input type="text" name="signer_name" value="{esc(str(term.get("employee_name") or ""))}" required />
          </label>
          <label>CPF / Matrícula
            <input type="text" name="signer_doc" value="{esc(str(term.get("employee_doc") or ""))}" placeholder="000.000.000-00" />
          </label>
          <label class="chk">
            <input type="checkbox" name="accept_terms" value="yes" required />
            Declaro que conferi o equipamento e aceito os termos de custódia descritos acima.
          </label>
          <button type="submit">Assinar Termo Digitalmente</button>
        </form>
        """

    return f"""<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Termo de Custódia — {esc(str(snap.get("hostname") or "Ativo"))}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background:#0b1120; color:#e2e8f0; margin:0; padding:24px; }}
  .card {{ max-width:760px; margin:0 auto; background:#111827; border:1px solid #1e293b; border-radius:14px; padding:28px; box-shadow:0 12px 32px rgba(0,0,0,.45); }}
  h1 {{ margin:0 0 6px; font-size:20px; color:#fff; }}
  .sub {{ color:#94a3b8; font-size:13px; margin-bottom:20px; }}
  .grid {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:12px; margin:18px 0; }}
  .item {{ background:#0f172a; border:1px solid #1e293b; border-radius:8px; padding:10px 12px; font-size:13px; }}
  .item span {{ display:block; color:#64748b; font-size:11px; text-transform:uppercase; margin-bottom:3px; }}
  .clause {{ background:#0f172a; border-left:3px solid #10b981; padding:12px 14px; font-size:13px; line-height:1.5; border-radius:6px; margin:18px 0; color:#cbd5e1; }}
  .alert {{ padding:10px 14px; border-radius:8px; font-size:13px; margin-bottom:14px; }}
  .alert.error {{ background:rgba(244,63,94,.15); border:1px solid rgba(244,63,94,.4); color:#fda4af; }}
  .alert.ok {{ background:rgba(16,185,129,.15); border:1px solid rgba(16,185,129,.4); color:#6ee7b7; }}
  .sign-form {{ margin-top:20px; display:flex; flex-direction:column; gap:12px; }}
  .sign-form label {{ display:flex; flex-direction:column; gap:5px; font-size:13px; color:#cbd5e1; }}
  .sign-form input[type=text] {{ background:#0f172a; border:1px solid #334155; border-radius:8px; color:#fff; padding:10px 12px; font-size:14px; }}
  .sign-form .chk {{ flex-direction:row; align-items:center; gap:8px; font-size:12.5px; }}
  .sign-form button {{ background:#10b981; color:#052e16; font-weight:700; border:none; border-radius:8px; padding:12px; font-size:14px; cursor:pointer; }}
  .signed-box {{ background:rgba(16,185,129,.1); border:1px solid rgba(16,185,129,.35); border-radius:10px; padding:16px; margin-top:20px; font-size:13px; }}
  .signed-box h3 {{ margin:0 0 8px; color:#34d399; font-size:15px; }}
  .hash {{ word-break:break-all; font-family:monospace; font-size:11.5px; color:#a7f3d0; }}
  @media print {{ body {{ background:#fff; color:#000; padding:0; }} .card {{ background:#fff; border:1px solid #ccc; box-shadow:none; color:#000; }} .item, .clause, .signed-box {{ background:#f8fafc; color:#000; border-color:#cbd5e1; }} .sign-form button {{ display:none; }} }}
</style>
</head>
<body>
<div class="card">
  <h1>TERMO DE {esc(tipo_label)} DE ATIVO DE TI</h1>
  <div class="sub">SonarGrid ITAM · Emitido em {esc(dt_created)} · ID {esc(str(term.get("id") or ""))}</div>
  {err_html}{ok_html}
  <div class="grid">
    <div class="item"><span>Colaborador</span><strong>{esc(str(term.get("employee_name") or ""))}</strong></div>
    <div class="item"><span>Documento</span><strong>{esc(str(term.get("employee_doc") or "—"))}</strong></div>
    <div class="item"><span>Departamento</span><strong>{esc(str(term.get("department") or "—"))}</strong></div>
    <div class="item"><span>Equipamento</span><strong>{esc(str(snap.get("hostname") or term.get("host_id") or ""))}</strong></div>
    <div class="item"><span>Fabricante / Modelo</span><strong>{esc(f"{snap.get('manufacturer','')} {snap.get('model','')}".strip() or "—")}</strong></div>
    <div class="item"><span>Serial / Patrimônio</span><strong>{esc(f"{snap.get('serial_number','—')} / {snap.get('patrimonio','—')}")}</strong></div>
    <div class="item"><span>Acessórios</span><strong>{esc(str(term.get("accessories") or "Nenhum informado"))}</strong></div>
    <div class="item"><span>Condição</span><strong>{esc(str(term.get("condition_notes") or "Perfeito estado"))}</strong></div>
  </div>
  <div class="clause">
    O colaborador acima identificado declara estar ciente de sua responsabilidade pela guarda, conservação e uso profissional
    do ativo de TI listado neste documento, comprometendo-se a comunicar imediatamente qualquer avaria, perda ou roubo e a
    devolvê-lo quando solicitado ou no desligamento da organização.
  </div>
  {action_html}
</div>
</body>
</html>"""


# -----------------------------------------------------------------------------
# Add-on 6: Controle de Endpoints (Bloqueio USB, Energia & Pop-ups)
# -----------------------------------------------------------------------------


def list_endpoint_control(tenant_id: str) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    now = time.time()
    with db.get_conn() as conn:
        policies = conn.execute(
            "SELECT * FROM endpoint_policies WHERE tenant_id = ? ORDER BY updated_at DESC",
            (tid,),
        ).fetchall()
        msgs = conn.execute(
            "SELECT * FROM endpoint_messages WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 40",
            (tid,),
        ).fetchall()
    return {
        "policies": [dict(r) for r in policies],
        "messages": [dict(r) for r in msgs],
        "active_messages_count": sum(1 for r in msgs if float(r["expires_at"] or 0) > now),
    }


def upsert_endpoint_policy(tenant_id: str, data: Dict[str, Any], updated_by: str = "dashboard") -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    scope_type = str(data.get("scope_type") or "tenant").strip().lower()
    if scope_type not in ("tenant", "group", "host"):
        scope_type = "tenant"
    scope_target = "" if scope_type == "tenant" else str(data.get("scope_target") or "").strip()[:120]
    usb = str(data.get("usb_storage") or "inherit").strip().lower()
    if usb not in ("inherit", "allow", "block"):
        usb = "inherit"
    shut = str(data.get("auto_shutdown_time") or "").strip()
    if shut and not re.match(r"^(?:[01]\d|2[0-3]):[0-5]\d$", shut):
        raise ValueError("Horário de desligamento inválido (use HH:MM, ex.: 22:00).")
    pol_id = str(data.get("id") or f"pol_{hashlib.sha1(f'{tid}:{scope_type}:{scope_target}'.encode()).hexdigest()[:10]}")
    now = time.time()
    with db.get_conn() as conn:
        conn.execute(
            """
            INSERT INTO endpoint_policies (
                id, tenant_id, scope_type, scope_target, usb_storage, auto_shutdown_time, updated_by, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                scope_type = excluded.scope_type,
                scope_target = excluded.scope_target,
                usb_storage = excluded.usb_storage,
                auto_shutdown_time = excluded.auto_shutdown_time,
                updated_by = excluded.updated_by,
                updated_at = excluded.updated_at
            """,
            (pol_id, tid, scope_type, scope_target, usb, shut, (updated_by or "dashboard")[:120], now),
        )
    return list_endpoint_control(tid)


def delete_endpoint_policy(tenant_id: str, policy_id: str) -> bool:
    tid = _clean_tenant_id(tenant_id)
    with db.get_conn() as conn:
        cur = conn.execute("DELETE FROM endpoint_policies WHERE id = ? AND tenant_id = ?", (policy_id, tid))
        return cur.rowcount > 0


def queue_endpoint_popup(tenant_id: str, data: Dict[str, Any], created_by: str = "dashboard") -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    title = str(data.get("title") or "Aviso da TI").strip()
    body = str(data.get("body") or "").strip()
    if not body:
        raise ValueError("Informe a mensagem do comunicado.")
    target_type = str(data.get("target_type") or "all").strip().lower()
    if target_type not in ("all", "group", "host"):
        target_type = "all"
    target_value = "" if target_type == "all" else str(data.get("target_value") or "").strip()[:120]
    severity = str(data.get("severity") or "info").strip().lower()
    if severity not in ("info", "warning", "critical"):
        severity = "info"
    ttl_min = max(5, min(1440, int(data.get("ttl_minutes") or 60)))
    now = time.time()
    mid = f"msg_{secrets.token_hex(6)}"
    with db.get_conn() as conn:
        conn.execute(
            """
            INSERT INTO endpoint_messages (
                id, tenant_id, target_type, target_value, action_type, title, body,
                severity, mac_address, expires_at, created_by, created_at
            ) VALUES (?, ?, ?, ?, 'popup', ?, ?, ?, '', ?, ?, ?)
            """,
            (mid, tid, target_type, target_value, title[:120], body[:1000], severity, now + ttl_min * 60, created_by[:120], now),
        )
    return {"id": mid, **list_endpoint_control(tid)}


def queue_endpoint_wol(tenant_id: str, data: Dict[str, Any], created_by: str = "dashboard") -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    mac = str(data.get("mac_address") or "").strip()
    host_id = str(data.get("host_id") or "").strip()
    if not mac and host_id:
        h = db.get_host(host_id)
        if h:
            mac = str(h.get("mac_address") or "").strip()
    clean_hex = re.sub(r"[^0-9a-fA-F]", "", mac)
    if len(clean_hex) != 12:
        raise ValueError("MAC address inválido para Wake-on-LAN.")
    norm_mac = ":".join(clean_hex[i:i + 2].upper() for i in range(0, 12, 2))
    now = time.time()
    mid = f"wol_{secrets.token_hex(6)}"
    with db.get_conn() as conn:
        conn.execute(
            """
            INSERT INTO endpoint_messages (
                id, tenant_id, target_type, target_value, action_type, title, body,
                severity, mac_address, expires_at, created_by, created_at
            ) VALUES (?, ?, 'all', '', 'wol', 'Wake-on-LAN', ?, 'info', ?, ?, ?, ?)
            """,
            (mid, tid, f"Pacote mágico WoL para {norm_mac}", norm_mac, now + 600, created_by[:120], now),
        )
    return {"id": mid, "mac_address": norm_mac, **list_endpoint_control(tid)}


def build_host_endpoint_directives(tenant_id: str, host_id: str, group_name: str = "") -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    now = time.time()
    with db.get_conn() as conn:
        pols = conn.execute(
            "SELECT * FROM endpoint_policies WHERE tenant_id = ?",
            (tid,),
        ).fetchall()
        msgs = conn.execute(
            "SELECT * FROM endpoint_messages WHERE tenant_id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 20",
            (tid, now),
        ).fetchall()

    # Precedencia: host > group > tenant
    usb_storage = "inherit"
    auto_shutdown_time = ""
    grp_low = (group_name or "").strip().lower()
    ordered = sorted(
        [dict(p) for p in pols],
        key=lambda p: 0 if p["scope_type"] == "tenant" else 1 if p["scope_type"] == "group" else 2,
    )
    for p in ordered:
        st = p["scope_type"]
        tgt = str(p.get("scope_target") or "").strip()
        applies = (
            st == "tenant"
            or (st == "group" and grp_low and tgt.lower() == grp_low)
            or (st == "host" and tgt == host_id)
        )
        if not applies:
            continue
        if p.get("usb_storage") in ("allow", "block"):
            usb_storage = p["usb_storage"]
        if p.get("auto_shutdown_time"):
            auto_shutdown_time = p["auto_shutdown_time"]

    popup_messages: List[Dict[str, Any]] = []
    wol_targets: List[Dict[str, Any]] = []
    for r in msgs:
        m = dict(r)
        if m["action_type"] == "wol":
            if m.get("mac_address"):
                wol_targets.append({"id": m["id"], "mac": m["mac_address"]})
        elif m["action_type"] == "popup":
            tt = m.get("target_type") or "all"
            tv = str(m.get("target_value") or "").strip()
            match = (
                tt == "all"
                or (tt == "group" and grp_low and tv.lower() == grp_low)
                or (tt == "host" and tv == host_id)
            )
            if match:
                popup_messages.append({
                    "id": m["id"],
                    "title": m.get("title") or "Aviso da TI",
                    "body": m.get("body") or "",
                    "severity": m.get("severity") or "info",
                    "ts": m.get("created_at") or now,
                })

    return {
        "usb_storage": usb_storage,
        "auto_shutdown_time": auto_shutdown_time,
        "popup_messages": popup_messages,
        "wol_targets": wol_targets,
    }


# -----------------------------------------------------------------------------
# Add-on 7: Produtividade & Uso Real de Softwares
# -----------------------------------------------------------------------------


def ingest_host_usage(
    tenant_id: str,
    host_id: str,
    logged_user: str,
    usage_metrics: Optional[Dict[str, Any]],
    inventory_processes: Optional[List[Dict[str, Any]]] = None,
) -> None:
    tid = _clean_tenant_id(tenant_id)
    now = time.time()
    today = datetime.datetime.now().strftime("%Y-%m-%d")

    if isinstance(usage_metrics, dict) and (usage_metrics.get("active_seconds") or usage_metrics.get("idle_seconds") or usage_metrics.get("top_apps")):
        day_str = str(usage_metrics.get("date") or today)[:10]
        active_sec = max(0, int(usage_metrics.get("active_seconds") or 0))
        idle_sec = max(0, int(usage_metrics.get("idle_seconds") or 0))
        raw_apps = usage_metrics.get("top_apps") if isinstance(usage_metrics.get("top_apps"), dict) else {}
        clean_apps: Dict[str, int] = {}
        for k, v in raw_apps.items():
            try:
                clean_apps[str(k).strip().lower()[:60]] = max(0, int(v))
            except Exception:
                pass
        with db.get_conn() as conn:
            conn.execute(
                """
                INSERT INTO host_productivity_daily (
                    host_id, tenant_id, day_date, logged_user, active_seconds, idle_seconds, top_apps_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(host_id, day_date) DO UPDATE SET
                    logged_user = excluded.logged_user,
                    active_seconds = CASE WHEN excluded.active_seconds > host_productivity_daily.active_seconds THEN excluded.active_seconds ELSE host_productivity_daily.active_seconds END,
                    idle_seconds = CASE WHEN excluded.idle_seconds > host_productivity_daily.idle_seconds THEN excluded.idle_seconds ELSE host_productivity_daily.idle_seconds END,
                    top_apps_json = excluded.top_apps_json,
                    updated_at = excluded.updated_at
                """,
                (host_id, tid, day_str, (logged_user or "")[:120], active_sec, idle_sec, json.dumps(clean_apps, ensure_ascii=False), now),
            )
        active_proc_names = set(clean_apps.keys())
    else:
        active_proc_names = set()

    if inventory_processes:
        for proc in inventory_processes[:40]:
            if isinstance(proc, dict) and proc.get("name"):
                active_proc_names.add(str(proc["name"]).lower().replace(".exe", "").strip())

    # Atualiza metadados de utilizacao em host_software_meta para softwares com processo ativo
    if active_proc_names:
        date_br = datetime.datetime.now().strftime("%d/%m/%Y")
        try:
            with db.get_conn() as conn:
                sw_rows = conn.execute(
                    "SELECT software_name FROM host_software_meta WHERE host_id = ?",
                    (host_id,),
                ).fetchall()
                for sr in sw_rows:
                    sw_name = str(sr["software_name"] or "")
                    sw_low = sw_name.lower()
                    matched_proc = next(
                        (pn for pn in active_proc_names if len(pn) >= 4 and (pn in sw_low or (sw_low.split()[0] in pn if len(sw_low.split()[0]) >= 4 else False))),
                        "",
                    )
                    if matched_proc:
                        conn.execute(
                            "UPDATE host_software_meta SET data_utilizacao = ?, nivel_uso = '3-Em uso ativo', ultimo_processo = ? WHERE host_id = ? AND software_name = ?",
                            (date_br, matched_proc, host_id, sw_name),
                        )
        except Exception:
            pass


def get_productivity_overview(tenant_id: str) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    with db.get_conn() as conn:
        rows = conn.execute(
            """
            SELECT p.*, COALESCE(h.alias, h.hostname, p.host_id) AS host_name
            FROM host_productivity_daily p
            LEFT JOIN hosts h ON h.id = p.host_id
            WHERE p.tenant_id = ?
            ORDER BY p.day_date DESC, p.active_seconds DESC
            LIMIT 100
            """,
            (tid,),
        ).fetchall()
        unused_rows = conn.execute(
            """
            SELECT m.host_id, COALESCE(h.alias, h.hostname, m.host_id) AS host_name,
                   m.software_name, m.nivel_uso, m.data_utilizacao
            FROM host_software_meta m
            JOIN hosts h ON h.id = m.host_id
            WHERE COALESCE(h.tenant_id, 'default') = ?
              AND m.licenciado = 1
              AND COALESCE(m.nivel_uso, '0-Não detectado') LIKE '0-%'
            LIMIT 50
            """,
            (tid,),
        ).fetchall()

    hosts_daily: List[Dict[str, Any]] = []
    app_totals: Dict[str, int] = {}
    total_active = 0
    total_idle = 0

    for r in rows:
        d = dict(r)
        apps = _parse_json_dict(d.pop("top_apps_json", "{}"))
        act = int(d.get("active_seconds") or 0)
        idl = int(d.get("idle_seconds") or 0)
        total_active += act
        total_idle += idl
        denom = act + idl
        d["focus_pct"] = round((act / denom) * 100.0, 1) if denom > 0 else 0.0
        d["top_apps"] = sorted(
            [{"name": k, "seconds": int(v)} for k, v in apps.items()],
            key=lambda x: x["seconds"],
            reverse=True,
        )[:5]
        for k, v in apps.items():
            app_totals[k] = app_totals.get(k, 0) + int(v)
        hosts_daily.append(d)

    # Fallback: se ainda nao ha metricas da bandeja, mostra snapshot leve dos processos em execucao
    if not hosts_daily:
        for h in _safe_host_rows(tid, include_inventory=True):
            if not h.get("has_agent"):
                continue
            procs = (h.get("inventory") or {}).get("processes") or []
            if not procs:
                continue
            snap_apps: List[Dict[str, Any]] = []
            for p in procs[:8]:
                if isinstance(p, dict) and p.get("name"):
                    pname = str(p["name"]).lower().replace(".exe", "")
                    snap_apps.append({"name": pname, "seconds": int((p.get("ram_mb") or 0))})
                    app_totals[pname] = app_totals.get(pname, 0) + 60
            hosts_daily.append({
                "host_id": h["id"],
                "host_name": h.get("alias") or h.get("hostname") or h["id"],
                "day_date": datetime.datetime.now().strftime("%Y-%m-%d"),
                "logged_user": h.get("logged_user") or "—",
                "active_seconds": 0,
                "idle_seconds": 0,
                "focus_pct": 0.0,
                "top_apps": snap_apps[:5],
                "source": "process_snapshot",
            })

    total_denom = total_active + total_idle
    top_apps = sorted(
        [{"name": k, "seconds": v} for k, v in app_totals.items()],
        key=lambda x: x["seconds"],
        reverse=True,
    )[:15]

    return {
        "summary": {
            "total_active_seconds": total_active,
            "total_idle_seconds": total_idle,
            "avg_focus_pct": round((total_active / total_denom) * 100.0, 1) if total_denom > 0 else 0.0,
            "tracked_hosts": len({x["host_id"] for x in hosts_daily}),
            "unused_licensed_count": len(unused_rows),
        },
        "hosts_daily": hosts_daily,
        "top_apps": top_apps,
        "unused_licensed": [dict(r) for r in unused_rows],
    }


# -----------------------------------------------------------------------------
# Add-on 8: Acesso Remoto 1-Clique (RustDesk / AnyDesk)
# -----------------------------------------------------------------------------


def _clean_remote_id(raw: Any) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]", "", str(raw or "").strip())[:64]


def get_remote_access_config(tenant_id: str) -> Dict[str, Any]:
    return get_addon_config(tenant_id, "remote_access", DEFAULT_REMOTE_ACCESS_CONFIG)


def save_remote_access_config(tenant_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    cur = get_addon_config(tid, "remote_access", DEFAULT_REMOTE_ACCESS_CONFIG)
    prov = str(data.get("default_provider") or cur.get("default_provider") or "rustdesk").strip().lower()
    if prov not in ("rustdesk", "anydesk"):
        prov = "rustdesk"
    cur["default_provider"] = prov
    if "rustdesk_server" in data and data["rustdesk_server"] is not None:
        cur["rustdesk_server"] = str(data["rustdesk_server"]).strip()[:200]
    if "rustdesk_key" in data and data["rustdesk_key"] is not None:
        cur["rustdesk_key"] = str(data["rustdesk_key"]).strip()[:200]
    if "auto_detect" in data:
        cur["auto_detect"] = bool(data["auto_detect"])
    save_addon_config(tid, "remote_access", cur)
    return cur


def ingest_host_remote_ids(tenant_id: str, host_id: str, remote_data: Optional[Dict[str, Any]]) -> None:
    if not isinstance(remote_data, dict):
        return
    rd_id = _clean_remote_id(remote_data.get("rustdesk_id"))
    ad_id = _clean_remote_id(remote_data.get("anydesk_id"))
    if not rd_id and not ad_id:
        return
    tid = _clean_tenant_id(tenant_id)
    now = time.time()
    with db.get_conn() as conn:
        existing = conn.execute(
            "SELECT rustdesk_id, anydesk_id, preferred_provider, notes FROM remote_access_endpoints WHERE host_id = ?",
            (host_id,),
        ).fetchone()
        ex = dict(existing) if existing else {}
        final_rd = rd_id or str(ex.get("rustdesk_id") or "")
        final_ad = ad_id or str(ex.get("anydesk_id") or "")
        pref = str(ex.get("preferred_provider") or ("rustdesk" if final_rd else "anydesk"))
        notes = str(ex.get("notes") or "")
        conn.execute(
            """
            INSERT INTO remote_access_endpoints (
                host_id, tenant_id, rustdesk_id, anydesk_id, preferred_provider, notes, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(host_id) DO UPDATE SET
                tenant_id = excluded.tenant_id,
                rustdesk_id = excluded.rustdesk_id,
                anydesk_id = excluded.anydesk_id,
                preferred_provider = excluded.preferred_provider,
                updated_at = excluded.updated_at
            """,
            (host_id, tid, final_rd, final_ad, pref, notes, now),
        )


def upsert_host_remote_access(tenant_id: str, host_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    h = db.get_host(host_id)
    if not h or ((h.get("tenant_id") or "default").strip() or "default") != tid:
        raise ValueError("Equipamento não encontrado neste tenant.")
    rd_id = _clean_remote_id(data.get("rustdesk_id"))
    ad_id = _clean_remote_id(data.get("anydesk_id"))
    pref = str(data.get("preferred_provider") or ("rustdesk" if rd_id else "anydesk")).strip().lower()
    if pref not in ("rustdesk", "anydesk"):
        pref = "rustdesk"
    notes = str(data.get("notes") or "").strip()[:300]
    now = time.time()
    with db.get_conn() as conn:
        conn.execute(
            """
            INSERT INTO remote_access_endpoints (
                host_id, tenant_id, rustdesk_id, anydesk_id, preferred_provider, notes, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(host_id) DO UPDATE SET
                tenant_id = excluded.tenant_id,
                rustdesk_id = excluded.rustdesk_id,
                anydesk_id = excluded.anydesk_id,
                preferred_provider = excluded.preferred_provider,
                notes = excluded.notes,
                updated_at = excluded.updated_at
            """,
            (host_id, tid, rd_id, ad_id, pref, notes, now),
        )
    return {
        "host_id": host_id,
        "rustdesk_id": rd_id,
        "anydesk_id": ad_id,
        "preferred_provider": pref,
        "notes": notes,
        "updated_at": now,
    }


def _build_remote_uri(provider: str, remote_id: str) -> str:
    clean_id = _clean_remote_id(remote_id)
    if not clean_id:
        return ""
    if provider == "anydesk":
        return f"anydesk:{clean_id}"
    return f"rustdesk://{clean_id}"


def record_remote_session(
    tenant_id: str,
    host_id: str,
    provider: str = "",
    initiated_by: str = "admin",
) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    h = db.get_host(host_id)
    if not h or ((h.get("tenant_id") or "default").strip() or "default") != tid:
        raise ValueError("Equipamento não encontrado neste tenant.")
    with db.get_conn() as conn:
        ep = conn.execute(
            "SELECT * FROM remote_access_endpoints WHERE host_id = ? AND tenant_id = ?",
            (host_id, tid),
        ).fetchone()
    ep_d = dict(ep) if ep else {}
    rd_id = _clean_remote_id(ep_d.get("rustdesk_id"))
    ad_id = _clean_remote_id(ep_d.get("anydesk_id"))

    cfg = get_remote_access_config(tid)
    chosen = (provider or ep_d.get("preferred_provider") or cfg.get("default_provider") or "rustdesk").strip().lower()
    if chosen not in ("rustdesk", "anydesk"):
        chosen = "rustdesk"
    if chosen == "rustdesk" and not rd_id and ad_id:
        chosen = "anydesk"
    elif chosen == "anydesk" and not ad_id and rd_id:
        chosen = "rustdesk"

    remote_id = rd_id if chosen == "rustdesk" else ad_id
    if not remote_id:
        raise ValueError("Nenhum ID RustDesk ou AnyDesk configurado/detectado para este equipamento.")

    connect_uri = _build_remote_uri(chosen, remote_id)
    host_name = str(h.get("alias") or h.get("hostname") or host_id)
    now = time.time()
    sid = f"rms_{secrets.token_hex(6)}"
    with db.get_conn() as conn:
        conn.execute(
            """
            INSERT INTO remote_access_sessions (
                id, tenant_id, host_id, host_name, provider, remote_id, initiated_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (sid, tid, host_id, host_name[:120], chosen, remote_id, (initiated_by or "admin")[:120], now),
        )
    return {
        "session_id": sid,
        "host_id": host_id,
        "host_name": host_name,
        "provider": chosen,
        "remote_id": remote_id,
        "connect_uri": connect_uri,
        "created_at": now,
    }


def get_remote_access_overview(tenant_id: str) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    cfg = get_remote_access_config(tid)
    hosts = _safe_host_rows(tid, include_inventory=False)
    with db.get_conn() as conn:
        ep_rows = conn.execute(
            "SELECT * FROM remote_access_endpoints WHERE tenant_id = ?",
            (tid,),
        ).fetchall()
        sess_rows = conn.execute(
            "SELECT * FROM remote_access_sessions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 60",
            (tid,),
        ).fetchall()

    ep_map = {str(r["host_id"]): dict(r) for r in ep_rows}
    items: List[Dict[str, Any]] = []
    with_rd = 0
    with_ad = 0
    for h in hosts:
        hid = str(h["id"])
        ep = ep_map.get(hid) or {}
        rd_id = _clean_remote_id(ep.get("rustdesk_id"))
        ad_id = _clean_remote_id(ep.get("anydesk_id"))
        if rd_id:
            with_rd += 1
        if ad_id:
            with_ad += 1
        pref = str(ep.get("preferred_provider") or cfg.get("default_provider") or "rustdesk")
        items.append({
            "host_id": hid,
            "host_name": str(h.get("alias") or h.get("hostname") or hid),
            "os_name": str(h.get("os_name") or ""),
            "ip_address": str(h.get("ip_address") or ""),
            "status": str(h.get("status") or "offline"),
            "has_agent": bool(h.get("has_agent")),
            "rustdesk_id": rd_id,
            "anydesk_id": ad_id,
            "preferred_provider": pref,
            "rustdesk_uri": _build_remote_uri("rustdesk", rd_id),
            "anydesk_uri": _build_remote_uri("anydesk", ad_id),
            "notes": str(ep.get("notes") or ""),
            "updated_at": ep.get("updated_at"),
        })

    return {
        "config": cfg,
        "summary": {
            "total_hosts": len(items),
            "with_rustdesk": with_rd,
            "with_anydesk": with_ad,
            "total_sessions": len(sess_rows),
        },
        "hosts": items,
        "sessions": [dict(r) for r in sess_rows],
    }


# -----------------------------------------------------------------------------
# Hook unificado executado no POST /api/agent/heartbeat
# -----------------------------------------------------------------------------


def process_heartbeat_addons(tenant_id: str, host_id: str, heartbeat_data: Dict[str, Any]) -> Dict[str, Any]:
    tid = _clean_tenant_id(tenant_id)
    state = get_tenant_addons_state(tid)
    enabled_ids = state["enabled_ids"]
    out: Dict[str, Any] = {"addons": enabled_ids}

    if "proactive_alerts" in enabled_ids:
        try:
            evaluate_host_alerts(tid, heartbeat_data, dispatch_async=True)
        except Exception:
            pass

    if "productivity_usage" in enabled_ids:
        try:
            extra = heartbeat_data.get("extra") if isinstance(heartbeat_data.get("extra"), dict) else {}
            inv = heartbeat_data.get("inventory") if isinstance(heartbeat_data.get("inventory"), dict) else {}
            ingest_host_usage(
                tid,
                host_id,
                str(heartbeat_data.get("logged_user") or ""),
                extra.get("usage_metrics") if isinstance(extra.get("usage_metrics"), dict) else None,
                inv.get("processes") if isinstance(inv.get("processes"), list) else None,
            )
        except Exception:
            pass

    if "endpoint_control" in enabled_ids:
        try:
            out["endpoint_control"] = build_host_endpoint_directives(
                tid,
                host_id,
                str(heartbeat_data.get("group_name") or ""),
            )
        except Exception:
            pass

    if "remote_access" in enabled_ids:
        try:
            extra = heartbeat_data.get("extra") if isinstance(heartbeat_data.get("extra"), dict) else {}
            ingest_host_remote_ids(
                tid,
                host_id,
                extra.get("remote_access") if isinstance(extra.get("remote_access"), dict) else None,
            )
        except Exception:
            pass

    if "helpdesk_tickets" in enabled_ids:
        try:
            out["ticket_alerts"] = get_host_ticket_alerts(tid, host_id)
        except Exception:
            out["ticket_alerts"] = []

    return out
