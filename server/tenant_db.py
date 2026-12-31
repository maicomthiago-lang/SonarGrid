"""
Provisionamento de banco separado por tenant (dedicated_db / dedicated_schema)
e emissão/validação de tokens de licença assinados (HMAC-SHA256) vinculados ao banco do cliente.
"""

import base64
import hashlib
import hmac
import json
import re
import time
from typing import Any, Dict, Optional
from urllib.parse import urlparse

import auth
import database as db


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64d(txt: str) -> bytes:
    pad = "=" * (-len(txt) % 4)
    return base64.urlsafe_b64decode(txt + pad)


def mask_db_url(url: str) -> str:
    u = (url or "").strip()
    if not u:
        return ""
    try:
        p = urlparse(u)
        if not p.hostname:
            return "***"
        port = f":{p.port}" if p.port else ""
        dbname = p.path or ""
        return f"{p.scheme}://***@{p.hostname}{port}{dbname}"
    except Exception:
        return "***"


def normalize_schema_name(slug: str) -> str:
    clean = re.sub(r"[^a-z0-9]+", "_", (slug or "").strip().lower()).strip("_")
    clean = clean[:40] or "client"
    return f"tenant_{clean}"


def generate_license_token(
    *,
    tenant_id: str,
    slug: str,
    plan_id: str,
    status: str,
    max_assets: int,
    expires_at: float,
    db_mode: str = "dedicated_schema",
    db_ref: str = "",
    addons: Optional[list] = None,
) -> str:
    now = int(time.time())
    payload = {
        "tid": tenant_id,
        "slug": slug,
        "plan": plan_id or "trial",
        "st": status or "trialing",
        "max": int(max_assets),
        "exp": int(expires_at or (now + 30 * 86400)),
        "iat": now,
        "dbm": db_mode or "dedicated_schema",
        "dbr": db_ref or "",
        "addons": list(addons or []),
    }
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    sig = hmac.new(auth._session_secret(), raw, hashlib.sha256).digest()
    return f"SG-LIC-{_b64e(raw)}.{_b64e(sig)}"


def verify_license_token(token: str) -> Dict[str, Any]:
    tok = (token or "").strip()
    if not tok.startswith("SG-LIC-") or "." not in tok:
        return {"valid": False, "error": "Formato de licença inválido."}
    body = tok[len("SG-LIC-") :]
    try:
        raw_b64, sig_b64 = body.split(".", 1)
        raw = _b64d(raw_b64)
        expected = hmac.new(auth._session_secret(), raw, hashlib.sha256).digest()
        if not hmac.compare_digest(expected, _b64d(sig_b64)):
            return {"valid": False, "error": "Assinatura de licença inválida."}
        data = json.loads(raw.decode("utf-8"))
        exp = int(data.get("exp") or 0)
        now = int(time.time())
        status = str(data.get("st") or "")
        expired = exp > 0 and now > exp
        valid = (not expired) and status in ("active", "trialing", "past_due")
        return {
            "valid": valid,
            "expired": expired,
            "tenant_id": data.get("tid"),
            "slug": data.get("slug"),
            "plan_id": data.get("plan"),
            "status": status,
            "max_assets": data.get("max"),
            "issued_at": data.get("iat"),
            "expires_at": exp,
            "db_mode": data.get("dbm"),
            "db_ref": data.get("dbr"),
            "addons": data.get("addons") or [],
        }
    except Exception:
        return {"valid": False, "error": "Licença corrompida ou inválida."}


_TENANT_PG_SCHEMA_SQL = [
    """
    CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS hosts (
        id TEXT PRIMARY KEY,
        hostname TEXT NOT NULL,
        alias TEXT DEFAULT '',
        ip_address TEXT DEFAULT '',
        mac_address TEXT DEFAULT '',
        os_name TEXT DEFAULT 'Desconhecido',
        os_version TEXT DEFAULT '',
        arch TEXT DEFAULT '',
        cpu_model TEXT DEFAULT '',
        cpu_cores INTEGER DEFAULT 0,
        ram_total_mb DOUBLE PRECISION DEFAULT 0,
        disk_total_gb DOUBLE PRECISION DEFAULT 0,
        group_name TEXT DEFAULT 'Geral',
        tags TEXT DEFAULT '[]',
        agent_version TEXT DEFAULT '',
        has_agent INTEGER DEFAULT 1,
        last_cpu_pct DOUBLE PRECISION DEFAULT 0,
        last_ram_pct DOUBLE PRECISION DEFAULT 0,
        last_disk_pct DOUBLE PRECISION DEFAULT 0,
        uptime_seconds DOUBLE PRECISION DEFAULT 0,
        last_seen DOUBLE PRECISION NOT NULL,
        first_seen DOUBLE PRECISION NOT NULL,
        manufacturer TEXT DEFAULT '',
        model TEXT DEFAULT '',
        serial_number TEXT DEFAULT '',
        domain TEXT DEFAULT '',
        logged_user TEXT DEFAULT '',
        software_count INTEGER DEFAULT 0,
        inventory_json TEXT DEFAULT '{}',
        tenant_id TEXT DEFAULT 'default',
        situacao TEXT DEFAULT 'Novo',
        classe TEXT DEFAULT 'DESKTOP',
        patrimonio TEXT DEFAULT '',
        codigo_qr TEXT DEFAULT '',
        codigo_barras TEXT DEFAULT '',
        codigo_rfid TEXT DEFAULT '',
        local_nome TEXT DEFAULT '',
        departamento TEXT DEFAULT '',
        subdepartamento TEXT DEFAULT '',
        pessoa TEXT DEFAULT '',
        vinculo TEXT DEFAULT 'Automático',
        responsavel TEXT DEFAULT '',
        local_fisico TEXT DEFAULT '',
        asset_status TEXT DEFAULT '',
        observacoes TEXT DEFAULT '',
        data_compra TEXT DEFAULT '',
        nota_fiscal TEXT DEFAULT '',
        valor_compra TEXT DEFAULT '',
        custo_anual TEXT DEFAULT '',
        meses_depreciacao INTEGER DEFAULT 36,
        residuo TEXT DEFAULT '',
        data_garantia TEXT DEFAULT '',
        garantia_estendida TEXT DEFAULT '',
        external_ip TEXT DEFAULT '',
        disk_health_pct DOUBLE PRECISION DEFAULT 100,
        performance_label TEXT DEFAULT '1-Adequado'
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS metrics_history (
        id BIGSERIAL PRIMARY KEY,
        host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
        ts DOUBLE PRECISION NOT NULL,
        cpu_pct DOUBLE PRECISION DEFAULT 0,
        ram_pct DOUBLE PRECISION DEFAULT 0,
        disk_pct DOUBLE PRECISION DEFAULT 0
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        host_id TEXT NOT NULL,
        name TEXT NOT NULL,
        command TEXT NOT NULL,
        shell TEXT DEFAULT 'auto',
        status TEXT DEFAULT 'pending',
        output TEXT DEFAULT '',
        exit_code INTEGER,
        created_at DOUBLE PRECISION NOT NULL,
        started_at DOUBLE PRECISION,
        finished_at DOUBLE PRECISION
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS discovery_scans (
        id TEXT PRIMARY KEY,
        subnet TEXT NOT NULL,
        started_at DOUBLE PRECISION NOT NULL,
        finished_at DOUBLE PRECISION,
        alive_count INTEGER DEFAULT 0,
        status TEXT DEFAULT 'running'
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS discovery_results (
        ip TEXT PRIMARY KEY,
        hostname TEXT DEFAULT '',
        mac TEXT DEFAULT '',
        os_guess TEXT DEFAULT '',
        open_ports TEXT DEFAULT '[]',
        subnet TEXT DEFAULT '',
        last_seen DOUBLE PRECISION NOT NULL,
        reported_by_host_id TEXT DEFAULT '',
        vendor TEXT DEFAULT '',
        model TEXT DEFAULT '',
        serial_number TEXT DEFAULT '',
        device_type TEXT DEFAULT '',
        http_title TEXT DEFAULT ''
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS occurrences (
        id BIGSERIAL PRIMARY KEY,
        host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
        date_str TEXT NOT NULL,
        category TEXT NOT NULL,
        subcategory TEXT DEFAULT '',
        description TEXT NOT NULL,
        severity TEXT DEFAULT 'info',
        created_at DOUBLE PRECISION NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS host_history (
        id BIGSERIAL PRIMARY KEY,
        host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
        ts DOUBLE PRECISION NOT NULL,
        author TEXT DEFAULT 'Sistema',
        event_type TEXT DEFAULT 'Edição',
        description TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS host_software_meta (
        host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
        software_name TEXT NOT NULL,
        category TEXT DEFAULT 'Normal',
        publisher TEXT DEFAULT '',
        license_key TEXT DEFAULT '',
        version_latest TEXT DEFAULT '',
        status_vuln TEXT DEFAULT '',
        pid TEXT DEFAULT '',
        PRIMARY KEY (host_id, software_name)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS scan_requests (
        id TEXT PRIMARY KEY,
        host_id TEXT NOT NULL,
        subnet TEXT NOT NULL,
        scan_ports INTEGER NOT NULL DEFAULT 1,
        snmp_enabled INTEGER NOT NULL DEFAULT 1,
        snmp_community TEXT DEFAULT 'public',
        status TEXT NOT NULL DEFAULT 'pending',
        alive_count INTEGER NOT NULL DEFAULT 0,
        error_msg TEXT DEFAULT '',
        requested_by TEXT DEFAULT 'dashboard',
        created_at DOUBLE PRECISION NOT NULL,
        started_at DOUBLE PRECISION,
        finished_at DOUBLE PRECISION
    )
    """,
]


def provision_tenant_database(
    *,
    tenant_id: str,
    slug: str,
    db_mode: str = "dedicated_schema",
    db_url: str = "",
    db_schema: str = "",
) -> Dict[str, Any]:
    mode = (db_mode or "dedicated_schema").strip().lower()
    now = time.time()

    if mode == "shared":
        return {
            "ok": True,
            "db_mode": "shared",
            "db_schema": "public",
            "db_status": "ready",
            "db_error": "",
            "db_ref": "shared:public",
            "db_provisioned_at": now,
        }

    if mode == "dedicated_db":
        clean_url = (db_url or "").strip()
        if not clean_url.startswith(("postgres://", "postgresql://")):
            return {
                "ok": False,
                "db_mode": "dedicated_db",
                "db_schema": "",
                "db_status": "error",
                "db_error": "Informe uma URL PostgreSQL válida (postgresql://...).",
                "db_ref": "",
                "db_provisioned_at": None,
            }
        try:
            import psycopg2  # type: ignore

            conn = psycopg2.connect(db._normalize_pg_url(clean_url), connect_timeout=15)
            conn.autocommit = True
            with conn.cursor() as cur:
                for stmt in _TENANT_PG_SCHEMA_SQL:
                    cur.execute(stmt)
                cur.execute(
                    "INSERT INTO settings (key, value) VALUES ('tenant_id', %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                    (tenant_id,),
                )
            conn.close()
            masked = mask_db_url(clean_url)
            return {
                "ok": True,
                "db_mode": "dedicated_db",
                "db_schema": "public",
                "db_status": "ready",
                "db_error": "",
                "db_ref": masked,
                "db_provisioned_at": now,
            }
        except Exception as exc:
            return {
                "ok": False,
                "db_mode": "dedicated_db",
                "db_schema": "",
                "db_status": "error",
                "db_error": f"{type(exc).__name__}: {str(exc)[:220]}",
                "db_ref": mask_db_url(clean_url),
                "db_provisioned_at": None,
            }

    # Default: dedicated_schema (cria schema isolado tenant_<slug> no Postgres automaticamente!)
    schema = normalize_schema_name(db_schema or slug)
    if not re.fullmatch(r"tenant_[a-z0-9_]+", schema):
        schema = normalize_schema_name(slug)

    if not db.USE_POSTGRES:
        # SQLite (ambiente de testes local): registra schema lógico como pronto
        return {
            "ok": True,
            "db_mode": "dedicated_schema",
            "db_schema": schema,
            "db_status": "ready",
            "db_error": "",
            "db_ref": f"schema:{schema}",
            "db_provisioned_at": now,
        }

    try:
        import psycopg2  # type: ignore

        conn = psycopg2.connect(db._normalize_pg_url(db.DATABASE_URL), connect_timeout=15)
        conn.autocommit = True
        with conn.cursor() as cur:
            cur.execute(f'CREATE SCHEMA IF NOT EXISTS "{schema}"')
            cur.execute(f'SET search_path TO "{schema}"')
            for stmt in _TENANT_PG_SCHEMA_SQL:
                cur.execute(stmt)
            cur.execute(
                "INSERT INTO settings (key, value) VALUES ('tenant_id', %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                (tenant_id,),
            )
        conn.close()
        return {
            "ok": True,
            "db_mode": "dedicated_schema",
            "db_schema": schema,
            "db_status": "ready",
            "db_error": "",
            "db_ref": f"schema:{schema}",
            "db_provisioned_at": now,
        }
    except Exception as exc:
        return {
            "ok": False,
            "db_mode": "dedicated_schema",
            "db_schema": schema,
            "db_status": "error",
            "db_error": f"{type(exc).__name__}: {str(exc)[:220]}",
            "db_ref": f"schema:{schema}",
            "db_provisioned_at": None,
        }
