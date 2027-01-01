"""
Módulo de Assinatura, Trava Comercial, Limites de Plano e Webhooks (Asaas / Stripe)
para o SonarGrid SaaS.
"""

import hashlib
import hmac
import json
import os
import secrets
import time
from typing import Any, Dict, List, Optional, Tuple

import addons
import database as db

ENFORCE_BILLING = os.environ.get("SONARGRID_ENFORCE_BILLING", "true").strip().lower() in ("1", "true", "yes")
ALLOW_BILLING_SIMULATION = os.environ.get("SONARGRID_ALLOW_BILLING_SIMULATION", "false").strip().lower() in ("1", "true", "yes")
DEFAULT_GRACE_PERIOD_DAYS = int(os.environ.get("SONARGRID_GRACE_PERIOD_DAYS", "5"))

ASAAS_WEBHOOK_TOKEN = os.environ.get("ASAAS_WEBHOOK_TOKEN", "").strip()
STRIPE_WEBHOOK_SECRET = os.environ.get("STRIPE_WEBHOOK_SECRET", "").strip()


def list_plans() -> List[Dict[str, Any]]:
    with db.get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM plans WHERE is_active = 1 ORDER BY sort_order ASC, price_cents ASC"
        ).fetchall()
    result = []
    for r in rows:
        d = dict(r)
        d["limits"] = json.loads(d.pop("limits_json", "{}") or "{}")
        d["is_recommended"] = bool(d["is_recommended"])
        d["is_active"] = bool(d["is_active"])
        result.append(d)
    return result


def get_plan(plan_id: str) -> Optional[Dict[str, Any]]:
    with db.get_conn() as conn:
        row = conn.execute("SELECT * FROM plans WHERE id = ?", (plan_id,)).fetchone()
    if not row:
        return None
    d = dict(row)
    d["limits"] = json.loads(d.pop("limits_json", "{}") or "{}")
    d["is_recommended"] = bool(d["is_recommended"])
    d["is_active"] = bool(d["is_active"])
    return d


def get_tenant_subscription(tenant_id: str = "default") -> Optional[Dict[str, Any]]:
    with db.get_conn() as conn:
        row = conn.execute(
            """
            SELECT s.*, p.name AS plan_name, p.price_cents, p.billing_cycle,
                   p.limits_json, p.description AS plan_description
            FROM subscriptions s
            JOIN plans p ON p.id = s.plan_id
            WHERE s.tenant_id = ?
            ORDER BY s.updated_at DESC
            LIMIT 1
            """,
            (tenant_id,),
        ).fetchone()
    if not row:
        return None
    d = dict(row)
    d["limits"] = json.loads(d.pop("limits_json", "{}") or "{}")
    return d


def get_tenant_usage(tenant_id: str = "default") -> Dict[str, int]:
    with db.get_conn() as conn:
        assets_count = conn.execute(
            "SELECT COUNT(*) FROM hosts WHERE COALESCE(tenant_id, 'default') = ?",
            (tenant_id,),
        ).fetchone()[0]
    return {
        "assets_count": int(assets_count),
        "users_count": 1,
    }


_ACCESS_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_ACCESS_CACHE_TTL = 15.0


def invalidate_subscription_cache(tenant_id: Optional[str] = None) -> None:
    if tenant_id:
        _ACCESS_CACHE.pop(tenant_id, None)
    else:
        _ACCESS_CACHE.clear()


def evaluate_subscription_access(tenant_id: str = "default", use_cache: bool = False) -> Dict[str, Any]:
    """
    Avalia se o tenant pode acessar o sistema:
    - active / trialing dentro do prazo -> allowed=True
    - past_due ou vencido dentro do grace_period_days -> allowed=True, in_grace_period=True
    - canceled ou vencido além do grace period -> allowed=False (HTTP 402)
    """
    now = time.time()
    if use_cache:
        cached = _ACCESS_CACHE.get(tenant_id)
        if cached and (now - cached[0]) < _ACCESS_CACHE_TTL:
            return cached[1]

    sub = get_tenant_subscription(tenant_id)
    usage = get_tenant_usage(tenant_id)
    try:
        addon_state = addons.get_tenant_addons_state(tenant_id, assets_count=usage["assets_count"])
    except Exception:
        addon_state = {"enabled_ids": [], "addons_monthly_cents": 0}
    enabled_addons = list(addon_state.get("enabled_ids") or [])
    addons_monthly_cents = int(addon_state.get("addons_monthly_cents") or 0)
    base_monthly_cents = (
        (int(sub["price_cents"] / 12) if sub.get("billing_cycle") == "yearly" else int(sub.get("price_cents") or 0))
        if sub
        else 0
    )
    total_monthly_cents = base_monthly_cents + addons_monthly_cents

    if not sub:
        res = {
            "allowed": not ENFORCE_BILLING,
            "enforce_billing": ENFORCE_BILLING,
            "allow_simulation": ALLOW_BILLING_SIMULATION,
            "status": "canceled",
            "in_grace_period": False,
            "days_remaining": 0,
            "grace_days_remaining": 0,
            "message": "Nenhuma assinatura ativa encontrada. Escolha um plano para continuar.",
            "subscription": None,
            "limits": {"max_assets": 0, "max_users": 0},
            "usage": usage,
            "enabled_addons": enabled_addons,
            "addons_monthly_cents": addons_monthly_cents,
            "total_monthly_cents": total_monthly_cents,
        }
        _ACCESS_CACHE[tenant_id] = (now, res)
        return res

    status = sub["status"]
    period_end = float(sub["current_period_end"] or 0)
    grace_days = int(sub.get("grace_period_days") or DEFAULT_GRACE_PERIOD_DAYS)
    grace_end = period_end + (grace_days * 86400)
    limits = sub.get("limits") or {}

    days_remaining = max(0, int((period_end - now + 86399) // 86400)) if period_end > now else 0
    grace_days_remaining = max(0, int((grace_end - now + 86399) // 86400)) if grace_end > now else 0

    allowed = True
    in_grace = False
    message = "Assinatura ativa."

    if status == "canceled":
        allowed = False
        message = "Assinatura cancelada. Escolha um plano para reativar o acesso."
    elif status in ("active", "trialing"):
        if now <= period_end:
            allowed = True
            if status == "trialing":
                message = f"Período de teste grátis ativo ({days_remaining} dia(s) restante(s))."
            else:
                message = f"Assinatura ativa ({days_remaining} dia(s) restante(s))."
        elif now <= grace_end:
            allowed = True
            in_grace = True
            message = f"Assinatura vencida. Você está no período de carência ({grace_days_remaining} dia(s) restante(s)). Regularize o pagamento para evitar o bloqueio."
        else:
            allowed = False
            message = "Assinatura vencida além do período de carência. Renove seu plano para restaurar o acesso."
    elif status == "past_due":
        if now <= grace_end:
            allowed = True
            in_grace = True
            message = f"Pagamento pendente! Período de carência ativo ({grace_days_remaining} dia(s) restante(s))."
        else:
            allowed = False
            message = "Pagamento pendente após o fim do período de carência. Regularize para reativar."
    else:
        allowed = False
        message = f"Status de assinatura inválido ({status})."

    if not ENFORCE_BILLING:
        allowed = True

    res = {
        "allowed": allowed,
        "enforce_billing": ENFORCE_BILLING,
        "allow_simulation": ALLOW_BILLING_SIMULATION,
        "tenant_id": tenant_id,
        "status": status,
        "in_grace_period": in_grace,
        "days_remaining": days_remaining,
        "grace_days_remaining": grace_days_remaining,
        "current_period_end": period_end,
        "message": message,
        "subscription": sub,
        "limits": limits,
        "usage": usage,
        "enabled_addons": enabled_addons,
        "addons_monthly_cents": addons_monthly_cents,
        "total_monthly_cents": total_monthly_cents,
    }
    _ACCESS_CACHE[tenant_id] = (now, res)
    return res


def check_asset_limit(tenant_id: str, host_id: str) -> Tuple[bool, str]:
    """
    Valida se o cadastro de um NOVO host respeita limits.max_assets do plano atual.
    Hosts já cadastrados continuam enviando heartbeats normalmente.
    """
    with db.get_conn() as conn:
        exists = conn.execute("SELECT 1 FROM hosts WHERE id = ?", (host_id,)).fetchone()
        if exists:
            return True, ""

    access = evaluate_subscription_access(tenant_id)
    if ENFORCE_BILLING and not access["allowed"]:
        return False, access["message"]

    max_assets = int((access.get("limits") or {}).get("max_assets", -1))
    if max_assets >= 0:
        current = int((access.get("usage") or {}).get("assets_count", 0))
        if current >= max_assets:
            plan_name = (access.get("subscription") or {}).get("plan_name", "atual")
            return False, f"Limite de ativos do plano {plan_name} atingido ({current}/{max_assets}). Faça upgrade do plano."
    return True, ""


def change_plan(
    tenant_id: str,
    plan_id: str,
    gateway: str = "manual",
    gateway_subscription_id: str = "",
) -> Dict[str, Any]:
    plan = get_plan(plan_id)
    if not plan:
        raise ValueError("Plano não encontrado.")

    now = time.time()
    cycle = plan["billing_cycle"]
    duration_days = 14 if cycle == "trial" else (365 if cycle == "yearly" else 30)
    new_status = "trialing" if cycle == "trial" else "active"

    with db.get_conn() as conn:
        existing = conn.execute(
            "SELECT id FROM subscriptions WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT 1",
            (tenant_id,),
        ).fetchone()
        if existing:
            sub_id = existing["id"]
            conn.execute(
                """
                UPDATE subscriptions
                SET plan_id = ?, gateway = ?, gateway_subscription_id = COALESCE(NULLIF(?, ''), gateway_subscription_id),
                    status = ?, current_period_start = ?, current_period_end = ?,
                    canceled_at = NULL, updated_at = ?
                WHERE id = ?
                """,
                (plan_id, gateway, gateway_subscription_id, new_status, now, now + duration_days * 86400, now, sub_id),
            )
        else:
            sub_id = f"sub_{secrets.token_hex(8)}"
            conn.execute(
                """
                INSERT INTO subscriptions (
                    id, tenant_id, plan_id, gateway, gateway_subscription_id,
                    status, current_period_start, current_period_end,
                    grace_period_days, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    sub_id, tenant_id, plan_id, gateway, gateway_subscription_id,
                    new_status, now, now + duration_days * 86400,
                    DEFAULT_GRACE_PERIOD_DAYS, now, now,
                ),
            )

    return evaluate_subscription_access(tenant_id)


def set_subscription_status(tenant_id: str, status: str, period_offset_days: Optional[int] = None) -> Dict[str, Any]:
    if status not in ("trialing", "active", "past_due", "canceled"):
        raise ValueError("Status inválido.")
    now = time.time()
    with db.get_conn() as conn:
        row = conn.execute(
            "SELECT id, current_period_end FROM subscriptions WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT 1",
            (tenant_id,),
        ).fetchone()
        if not row:
            raise ValueError("Assinatura não encontrada.")
        new_end = row["current_period_end"]
        if period_offset_days is not None:
            new_end = now + (period_offset_days * 86400)
        canceled_at = now if status == "canceled" else None
        conn.execute(
            """
            UPDATE subscriptions
            SET status = ?, current_period_end = ?, canceled_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (status, new_end, canceled_at, now, row["id"]),
        )
    return evaluate_subscription_access(tenant_id)


def verify_stripe_signature(raw_body: bytes, sig_header: str, secret: str) -> bool:
    """Valida assinatura HMAC-SHA256 do header Stripe-Signature (formato t=...,v1=...)."""
    if not secret:
        return True
    if not sig_header:
        return False
    parts = {}
    for chunk in sig_header.split(","):
        if "=" in chunk:
            k, v = chunk.split("=", 1)
            parts[k.strip()] = v.strip()
    ts = parts.get("t")
    v1 = parts.get("v1")
    if not ts or not v1:
        return False
    try:
        if abs(time.time() - int(ts)) > 300:
            return False
    except ValueError:
        return False
    signed_payload = f"{ts}.{raw_body.decode('utf-8', errors='replace')}".encode("utf-8")
    expected = hmac.new(secret.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, v1)


def process_payment_webhook(
    gateway: str,
    payload: Dict[str, Any],
    raw_body: bytes,
    asaas_token_header: Optional[str] = None,
    stripe_sig_header: Optional[str] = None,
) -> Dict[str, Any]:
    gw = (gateway or "").lower().strip()
    if not gw:
        if asaas_token_header or "payment" in payload or str(payload.get("event", "")).startswith("PAYMENT_"):
            gw = "asaas"
        elif stripe_sig_header or str(payload.get("type", "")).startswith(("invoice.", "customer.", "checkout.")):
            gw = "stripe"
        else:
            gw = "generic"

    # Validação de assinatura de segurança (webhooks sem segredo configurado são rejeitados,
    # exceto se SONARGRID_ALLOW_UNSIGNED_WEBHOOKS=true para testes locais)
    allow_unsigned = os.environ.get("SONARGRID_ALLOW_UNSIGNED_WEBHOOKS", "").strip().lower() in ("1", "true", "yes")
    if gw == "asaas":
        if ASAAS_WEBHOOK_TOKEN:
            if not asaas_token_header or not hmac.compare_digest(asaas_token_header.strip(), ASAAS_WEBHOOK_TOKEN):
                raise PermissionError("Token do webhook Asaas inválido.")
        elif not allow_unsigned:
            raise PermissionError("Webhook Asaas não configurado (defina ASAAS_WEBHOOK_TOKEN).")
    elif gw == "stripe":
        if STRIPE_WEBHOOK_SECRET:
            if not verify_stripe_signature(raw_body, stripe_sig_header or "", STRIPE_WEBHOOK_SECRET):
                raise PermissionError("Assinatura do webhook Stripe inválida.")
        elif not allow_unsigned:
            raise PermissionError("Webhook Stripe não configurado (defina STRIPE_WEBHOOK_SECRET).")
    elif not allow_unsigned:
        raise PermissionError("Webhook genérico desabilitado em produção.")

    # Extração padronizada do evento
    if gw == "asaas":
        event_type = str(payload.get("event") or "").upper()
        payment = payload.get("payment") or {}
        event_id = str(payload.get("id") or f"asaas_{event_type}_{payment.get('id', secrets.token_hex(6))}")
        tenant_id = str(payment.get("externalReference") or payload.get("tenant_id") or "default")
        gw_sub_id = str(payment.get("subscription") or "")
        plan_id = str(payload.get("plan_id") or "")
    elif gw == "stripe":
        event_type = str(payload.get("type") or "").lower()
        data_obj = (payload.get("data") or {}).get("object") or {}
        metadata = data_obj.get("metadata") or {}
        event_id = str(payload.get("id") or f"stripe_{event_type}_{data_obj.get('id', secrets.token_hex(6))}")
        tenant_id = str(metadata.get("tenant_id") or payload.get("tenant_id") or "default")
        gw_sub_id = str(data_obj.get("subscription") or data_obj.get("id") or "")
        plan_id = str(metadata.get("plan_id") or "")
    else:
        event_type = str(payload.get("event") or payload.get("type") or "").upper()
        event_id = str(payload.get("id") or f"evt_{secrets.token_hex(8)}")
        tenant_id = str(payload.get("tenant_id") or "default")
        gw_sub_id = str(payload.get("gateway_subscription_id") or "")
        plan_id = str(payload.get("plan_id") or "")

    now = time.time()
    with db.get_conn() as conn:
        dup = conn.execute("SELECT 1 FROM payment_events WHERE event_id = ?", (event_id,)).fetchone()
        if dup:
            return {"ok": True, "duplicate": True, "event_id": event_id, "gateway": gw}

        sub = conn.execute(
            "SELECT * FROM subscriptions WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT 1",
            (tenant_id,),
        ).fetchone()
        if not sub:
            tenant_id = "default"
            sub = conn.execute(
                "SELECT * FROM subscriptions WHERE tenant_id = 'default' ORDER BY updated_at DESC LIMIT 1"
            ).fetchone()

        sub_id = sub["id"] if sub else ""
        target_plan_id = plan_id if (plan_id and get_plan(plan_id)) else (sub["plan_id"] if sub else "starter_monthly")
        target_plan = get_plan(target_plan_id) or {"billing_cycle": "monthly"}
        add_days = 365 if target_plan.get("billing_cycle") == "yearly" else 30

        action = "ignored"
        if event_type in ("PAYMENT_CONFIRMED", "PAYMENT_RECEIVED", "INVOICE.PAID", "CHECKOUT.SESSION.COMPLETED", "invoice.paid", "checkout.session.completed"):
            new_end = max(now, float(sub["current_period_end"] if sub else now)) + (add_days * 86400)
            if sub:
                conn.execute(
                    """
                    UPDATE subscriptions
                    SET plan_id = ?, gateway = ?, gateway_subscription_id = COALESCE(NULLIF(?, ''), gateway_subscription_id),
                        status = 'active', current_period_end = ?, canceled_at = NULL, updated_at = ?
                    WHERE id = ?
                    """,
                    (target_plan_id, gw, gw_sub_id, new_end, now, sub["id"]),
                )
            action = "renewed_active"
        elif event_type in ("PAYMENT_OVERDUE", "INVOICE.PAYMENT_FAILED", "invoice.payment_failed"):
            if sub:
                conn.execute(
                    "UPDATE subscriptions SET status = 'past_due', updated_at = ? WHERE id = ?",
                    (now, sub["id"]),
                )
            action = "marked_past_due"
        elif event_type in ("SUBSCRIPTION_DELETED", "PAYMENT_REFUNDED", "CUSTOMER.SUBSCRIPTION.DELETED", "customer.subscription.deleted"):
            if sub:
                conn.execute(
                    "UPDATE subscriptions SET status = 'canceled', canceled_at = ?, updated_at = ? WHERE id = ?",
                    (now, now, sub["id"]),
                )
            action = "marked_canceled"

        conn.execute(
            """
            INSERT INTO payment_events (
                gateway, event_id, event_type, tenant_id, subscription_id, payload_json, status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (gw, event_id, event_type, tenant_id, sub_id, json.dumps(payload, ensure_ascii=False)[:10000], action, now),
        )

    return {
        "ok": True,
        "duplicate": False,
        "gateway": gw,
        "event_id": event_id,
        "event_type": event_type,
        "action": action,
        "subscription": evaluate_subscription_access(tenant_id),
    }


def list_payment_events(tenant_id: Optional[str] = "default", limit: int = 50) -> List[Dict[str, Any]]:
    with db.get_conn() as conn:
        if tenant_id:
            rows = conn.execute(
                "SELECT id, gateway, event_id, event_type, tenant_id, subscription_id, status, created_at FROM payment_events WHERE tenant_id = ? ORDER BY id DESC LIMIT ?",
                (tenant_id, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, gateway, event_id, event_type, tenant_id, subscription_id, status, created_at FROM payment_events ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
    return [dict(r) for r in rows]
