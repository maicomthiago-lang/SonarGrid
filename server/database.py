"""
Camada de persistência do SonarGrid com suporte a PostgreSQL (produção/Vercel)
e fallback automático para SQLite (desenvolvimento local).
Armazena hosts monitorados, histórico de métricas, tarefas remotas,
resultados de descoberta de rede, assinaturas SaaS e configurações.
"""

import hashlib
import json
import os
import random
import re
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse


def _default_db_path() -> Path:
    env_path = os.environ.get("SONARGRID_DB_PATH")
    if env_path:
        return Path(env_path)
    if os.environ.get("VERCEL"):
        return Path("/tmp/sonargrid.db")
    return Path(__file__).parent / "sonargrid.db"


def _get_database_url() -> str:
    for key in (
        "SONARGRID_DATABASE_URL",
        "DATABASE_URL",
        "POSTGRES_URL",
        "POSTGRES_URL_NON_POOLING",
        "POSTGRES_PRISMA_URL",
    ):
        val = (os.environ.get(key) or "").strip()
        if val.startswith(("postgres://", "postgresql://")):
            return val
    return ""


def _normalize_pg_url(url: str) -> str:
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    parsed = urlparse(url)
    # Remove query params de ORM (ex.: Prisma) que o psycopg2 rejeita
    ignored_params = {"pgbouncer", "connection_limit", "schema", "pool_timeout"}
    params = [(k, v) for k, v in parse_qsl(parsed.query) if k.lower() not in ignored_params]
    has_ssl = any(k.lower() == "sslmode" for k, _ in params)
    host = (parsed.hostname or "").lower()
    if not has_ssl and host not in ("localhost", "127.0.0.1", ""):
        params.append(("sslmode", "require"))
    return urlunparse(parsed._replace(query=urlencode(params)))


def _translate_sql_to_pg(sql: str, escape_percent: bool = True) -> str:
    """Converte placeholders '?' para '%s' fora de strings e 'INSERT OR IGNORE' para ON CONFLICT DO NOTHING."""
    s = sql.strip()
    append_do_nothing = False
    if re.match(r"^INSERT\s+OR\s+IGNORE\s+INTO\b", s, flags=re.IGNORECASE):
        s = re.sub(r"^INSERT\s+OR\s+IGNORE\s+INTO\b", "INSERT INTO", s, count=1, flags=re.IGNORECASE)
        if "ON CONFLICT" not in s.upper():
            append_do_nothing = True

    out: List[str] = []
    in_single = False
    i = 0
    n = len(s)
    while i < n:
        ch = s[i]
        if ch == "'":
            out.append(ch)
            if in_single and i + 1 < n and s[i + 1] == "'":
                out.append("'")
                i += 2
                continue
            in_single = not in_single
        elif ch == "?" and not in_single:
            out.append("%s")
        elif ch == "%" and escape_percent:
            out.append("%%")
        else:
            out.append(ch)
        i += 1
    result = "".join(out)
    if append_do_nothing:
        if result.endswith(";"):
            result = result[:-1] + " ON CONFLICT DO NOTHING;"
        else:
            result += " ON CONFLICT DO NOTHING"
    return result


class _PGCursor:
    def __init__(self, cur: Any):
        self._cur = cur

    def fetchone(self) -> Any:
        return self._cur.fetchone()

    def fetchall(self) -> List[Any]:
        return self._cur.fetchall()

    @property
    def rowcount(self) -> int:
        return self._cur.rowcount

    @property
    def lastrowid(self) -> Any:
        return getattr(self._cur, "lastrowid", None)


class _PGConn:
    def __init__(self, raw_conn: Any, dict_cursor_cls: Any):
        self._conn = raw_conn
        self._dict_cursor_cls = dict_cursor_cls

    def execute(self, sql: str, params: Any = None) -> _PGCursor:
        cur = self._conn.cursor(cursor_factory=self._dict_cursor_cls)
        if params is not None:
            translated = _translate_sql_to_pg(sql, escape_percent=True)
            cur.execute(translated, tuple(params))
        else:
            translated = _translate_sql_to_pg(sql, escape_percent=False)
            cur.execute(translated)
        return _PGCursor(cur)

    def executemany(self, sql: str, seq_of_params: Any) -> _PGCursor:
        cur = self._conn.cursor(cursor_factory=self._dict_cursor_cls)
        translated = _translate_sql_to_pg(sql, escape_percent=True)
        cur.executemany(translated, seq_of_params)
        return _PGCursor(cur)

    def executescript(self, script: str) -> None:
        cur = self._conn.cursor()
        for raw_stmt in script.split(";"):
            stmt = raw_stmt.strip()
            # Ignora comentários puros e linhas vazias
            non_comment = "\n".join(
                line for line in stmt.splitlines() if not line.strip().startswith("--")
            ).strip()
            if not non_comment:
                continue
            cur.execute(non_comment)
        cur.close()

    def commit(self) -> None:
        self._conn.commit()

    def rollback(self) -> None:
        self._conn.rollback()

    def close(self) -> None:
        self._conn.close()


DATABASE_URL = _get_database_url()
USE_POSTGRES = bool(DATABASE_URL)
DB_BACKEND = "postgres" if USE_POSTGRES else "sqlite"

DB_PATH = _default_db_path()
HOST_OFFLINE_THRESHOLD_SECONDS = int(os.environ.get("SONARGRID_OFFLINE_SECONDS", "90"))


def _adapt_ddl(ddl: str) -> str:
    if not USE_POSTGRES:
        return ddl
    lines = [
        line for line in ddl.splitlines()
        if not line.strip().upper().startswith("PRAGMA ")
    ]
    pg_ddl = "\n".join(lines)
    pg_ddl = pg_ddl.replace("INTEGER PRIMARY KEY AUTOINCREMENT", "SERIAL PRIMARY KEY")
    pg_ddl = re.sub(r"\bREAL\b", "DOUBLE PRECISION", pg_ddl)
    return pg_ddl


def _get_table_columns(conn: Any, table_name: str) -> set:
    if USE_POSTGRES:
        rows = conn.execute(
            "SELECT column_name FROM information_schema.columns WHERE table_name = ? AND table_schema = 'public'",
            (table_name,),
        ).fetchall()
        return {r["column_name"] for r in rows}
    rows = conn.execute(f"PRAGMA table_info({table_name})").fetchall()
    return {r["name"] for r in rows}


def init_db() -> None:
    """Cria as tabelas necessárias caso ainda não existam."""
    if not USE_POSTGRES:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with get_conn() as conn:
        conn.executescript(
            _adapt_ddl(
                """
                PRAGMA journal_mode=WAL;
                PRAGMA foreign_keys=ON;

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at REAL NOT NULL
                );

            CREATE TABLE IF NOT EXISTS hosts (
                id TEXT PRIMARY KEY,
                hostname TEXT NOT NULL,
                alias TEXT,
                ip_address TEXT,
                mac_address TEXT,
                os_name TEXT,
                os_version TEXT,
                arch TEXT,
                cpu_model TEXT,
                cpu_cores INTEGER DEFAULT 0,
                ram_total_mb REAL DEFAULT 0,
                disk_total_gb REAL DEFAULT 0,
                uptime_seconds REAL DEFAULT 0,
                agent_version TEXT,
                group_name TEXT DEFAULT 'Laboratório',
                tags_json TEXT DEFAULT '[]',
                last_cpu_pct REAL DEFAULT 0,
                last_ram_pct REAL DEFAULT 0,
                last_disk_pct REAL DEFAULT 0,
                last_net_sent_kb REAL DEFAULT 0,
                last_net_recv_kb REAL DEFAULT 0,
                manufacturer TEXT DEFAULT '',
                model TEXT DEFAULT '',
                serial_number TEXT DEFAULT '',
                domain TEXT DEFAULT '',
                logged_user TEXT DEFAULT '',
                software_count INTEGER DEFAULT 0,
                inventory_json TEXT DEFAULT '{}',
                extra_json TEXT DEFAULT '{}',
                first_seen REAL NOT NULL,
                last_seen REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS metrics_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                host_id TEXT NOT NULL,
                timestamp REAL NOT NULL,
                cpu_pct REAL DEFAULT 0,
                ram_pct REAL DEFAULT 0,
                ram_used_mb REAL DEFAULT 0,
                disk_pct REAL DEFAULT 0,
                disk_used_gb REAL DEFAULT 0,
                net_sent_kb REAL DEFAULT 0,
                net_recv_kb REAL DEFAULT 0,
                FOREIGN KEY (host_id) REFERENCES hosts(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_metrics_host_ts
                ON metrics_history(host_id, timestamp DESC);

            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY,
                host_id TEXT NOT NULL,
                title TEXT NOT NULL,
                shell TEXT NOT NULL DEFAULT 'auto',
                command TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                exit_code INTEGER,
                stdout TEXT DEFAULT '',
                stderr TEXT DEFAULT '',
                timeout_seconds INTEGER DEFAULT 120,
                created_by TEXT DEFAULT 'dashboard',
                created_at REAL NOT NULL,
                started_at REAL,
                finished_at REAL,
                FOREIGN KEY (host_id) REFERENCES hosts(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_tasks_host_status
                ON tasks(host_id, status);

            CREATE TABLE IF NOT EXISTS discovery_results (
                ip_address TEXT PRIMARY KEY,
                hostname TEXT,
                mac_address TEXT,
                is_alive INTEGER NOT NULL DEFAULT 1,
                open_ports_json TEXT DEFAULT '[]',
                latency_ms REAL,
                subnet TEXT,
                reported_by_host_id TEXT DEFAULT '',
                discovered_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS discovery_scans (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subnet TEXT NOT NULL,
                total_ips INTEGER DEFAULT 0,
                alive_count INTEGER DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'running',
                started_at REAL NOT NULL,
                finished_at REAL
            );

            CREATE TABLE IF NOT EXISTS occurrences (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                host_id TEXT NOT NULL,
                tipo TEXT NOT NULL DEFAULT 'Informação',
                titulo TEXT NOT NULL,
                descricao TEXT DEFAULT '',
                autor TEXT DEFAULT 'Administrador',
                created_at REAL NOT NULL,
                FOREIGN KEY (host_id) REFERENCES hosts(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_occurrences_host
                ON occurrences(host_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS host_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                host_id TEXT NOT NULL,
                campo TEXT NOT NULL,
                valor_anterior TEXT DEFAULT '',
                valor_novo TEXT DEFAULT '',
                autor TEXT DEFAULT 'Administrador',
                created_at REAL NOT NULL,
                FOREIGN KEY (host_id) REFERENCES hosts(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_history_host
                ON host_history(host_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS host_software_meta (
                host_id TEXT NOT NULL,
                software_name TEXT NOT NULL,
                version TEXT DEFAULT '',
                publisher TEXT DEFAULT '',
                classe TEXT DEFAULT '',
                classificacao TEXT DEFAULT 'Não gerenciado',
                data_instalacao TEXT DEFAULT '',
                primeiro_inventario TEXT DEFAULT '',
                data_utilizacao TEXT DEFAULT '',
                nivel_uso TEXT DEFAULT '0-Não detectado',
                ultimo_processo TEXT DEFAULT '',
                licenciado INTEGER DEFAULT 0,
                pkey TEXT DEFAULT '',
                pid TEXT DEFAULT '',
                PRIMARY KEY (host_id, software_name),
                FOREIGN KEY (host_id) REFERENCES hosts(id) ON DELETE CASCADE
            );

            -- Controle de Assinatura / Billing SaaS
            CREATE TABLE IF NOT EXISTS tenants (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                slug TEXT UNIQUE NOT NULL,
                document TEXT DEFAULT '',
                email TEXT DEFAULT '',
                agent_token TEXT DEFAULT '',
                created_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS plans (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                price_cents INTEGER NOT NULL DEFAULT 0,
                billing_cycle TEXT NOT NULL DEFAULT 'monthly',
                limits_json TEXT NOT NULL DEFAULT '{}',
                is_recommended INTEGER NOT NULL DEFAULT 0,
                is_active INTEGER NOT NULL DEFAULT 1,
                sort_order INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS subscriptions (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                plan_id TEXT NOT NULL,
                gateway TEXT NOT NULL DEFAULT 'manual',
                gateway_subscription_id TEXT DEFAULT '',
                status TEXT NOT NULL DEFAULT 'trialing',
                current_period_start REAL NOT NULL,
                current_period_end REAL NOT NULL,
                grace_period_days INTEGER NOT NULL DEFAULT 5,
                canceled_at REAL,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL,
                FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
                FOREIGN KEY (plan_id) REFERENCES plans(id)
            );

            CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant
                ON subscriptions(tenant_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS payment_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                gateway TEXT NOT NULL,
                event_id TEXT UNIQUE NOT NULL,
                event_type TEXT NOT NULL,
                tenant_id TEXT DEFAULT 'default',
                subscription_id TEXT DEFAULT '',
                payload_json TEXT DEFAULT '{}',
                status TEXT NOT NULL DEFAULT 'processed',
                created_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tenant_users (
                id TEXT PRIMARY KEY,
                username TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                tenant_id TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'tenant_admin',
                email TEXT DEFAULT '',
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at REAL NOT NULL,
                last_login_at REAL,
                FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_tenant_users_tenant
                ON tenant_users(tenant_id);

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
                target_tenant_id TEXT DEFAULT '',
                created_at REAL NOT NULL,
                started_at REAL,
                finished_at REAL
            );

            CREATE INDEX IF NOT EXISTS idx_scan_requests_host_status
                ON scan_requests(host_id, status, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_hosts_last_seen
                ON hosts(last_seen DESC);
            """
            )
        )

        # Migrações leves para bancos existentes
        existing_host_cols = _get_table_columns(conn, "hosts")
        host_migrations = [
            ("manufacturer", "TEXT DEFAULT ''"),
            ("model", "TEXT DEFAULT ''"),
            ("serial_number", "TEXT DEFAULT ''"),
            ("domain", "TEXT DEFAULT ''"),
            ("logged_user", "TEXT DEFAULT ''"),
            ("software_count", "INTEGER DEFAULT 0"),
            ("inventory_json", "TEXT DEFAULT '{}'"),
            ("tenant_id", "TEXT DEFAULT 'default'"),
            # Gestão de Ativos (conforme prints)
            ("situacao", "TEXT DEFAULT 'Novo'"),
            ("classe", "TEXT DEFAULT 'DESKTOP'"),
            ("patrimonio", "TEXT DEFAULT ''"),
            ("codigo_qr", "TEXT DEFAULT ''"),
            ("codigo_barras", "TEXT DEFAULT ''"),
            ("codigo_rfid", "TEXT DEFAULT ''"),
            ("local_nome", "TEXT DEFAULT ''"),
            ("departamento", "TEXT DEFAULT ''"),
            ("subdepartamento", "TEXT DEFAULT ''"),
            ("pessoa", "TEXT DEFAULT ''"),
            ("vinculo", "TEXT DEFAULT 'Automático'"),
            ("responsavel", "TEXT DEFAULT ''"),
            ("local_fisico", "TEXT DEFAULT ''"),
            ("asset_status", "TEXT DEFAULT ''"),
            ("observacoes", "TEXT DEFAULT ''"),
            ("data_compra", "TEXT DEFAULT ''"),
            ("nota_fiscal", "TEXT DEFAULT ''"),
            ("valor_compra", "TEXT DEFAULT ''"),
            ("custo_anual", "TEXT DEFAULT ''"),
            ("meses_depreciacao", "INTEGER DEFAULT 36"),
            ("residuo", "TEXT DEFAULT ''"),
            ("data_garantia", "TEXT DEFAULT ''"),
            ("garantia_estendida", "TEXT DEFAULT ''"),
            ("external_ip", "TEXT DEFAULT ''"),
            ("disk_health_pct", "REAL DEFAULT 100"),
            ("performance_label", "TEXT DEFAULT '1-Adequado'"),
        ]
        for col_name, col_def in host_migrations:
            if col_name not in existing_host_cols:
                pg_def = re.sub(r"\bREAL\b", "DOUBLE PRECISION", col_def) if USE_POSTGRES else col_def
                add_clause = "ADD COLUMN IF NOT EXISTS" if USE_POSTGRES else "ADD COLUMN"
                conn.execute(f"ALTER TABLE hosts {add_clause} {col_name} {pg_def}")

        existing_tenant_cols = _get_table_columns(conn, "tenants")
        tenant_migrations = [
            ("is_active", "INTEGER NOT NULL DEFAULT 1"),
            ("notes", "TEXT DEFAULT ''"),
            ("db_mode", "TEXT DEFAULT 'shared'"),
            ("db_url", "TEXT DEFAULT ''"),
            ("db_schema", "TEXT DEFAULT ''"),
            ("db_status", "TEXT DEFAULT 'ready'"),
            ("db_error", "TEXT DEFAULT ''"),
            ("db_provisioned_at", "REAL"),
            ("license_token", "TEXT DEFAULT ''"),
            ("license_expires_at", "REAL"),
            ("license_issued_at", "REAL"),
        ]
        for col_name, col_def in tenant_migrations:
            if col_name not in existing_tenant_cols:
                pg_def = re.sub(r"\bREAL\b", "DOUBLE PRECISION", col_def) if USE_POSTGRES else col_def
                add_clause = "ADD COLUMN IF NOT EXISTS" if USE_POSTGRES else "ADD COLUMN"
                conn.execute(f"ALTER TABLE tenants {add_clause} {col_name} {pg_def}")

        existing_disc_cols = _get_table_columns(conn, "discovery_results")
        disc_migrations = [
            ("reported_by_host_id", "TEXT DEFAULT ''"),
            ("vendor", "TEXT DEFAULT ''"),
            ("model", "TEXT DEFAULT ''"),
            ("serial_number", "TEXT DEFAULT ''"),
            ("device_type", "TEXT DEFAULT ''"),
            ("http_title", "TEXT DEFAULT ''"),
            ("tenant_id", "TEXT DEFAULT 'default'"),
            ("first_discovered_at", "REAL"),
        ]
        for col_name, col_def in disc_migrations:
            if col_name not in existing_disc_cols:
                pg_def = re.sub(r"\bREAL\b", "DOUBLE PRECISION", col_def) if USE_POSTGRES else col_def
                add_clause = "ADD COLUMN IF NOT EXISTS" if USE_POSTGRES else "ADD COLUMN"
                conn.execute(f"ALTER TABLE discovery_results {add_clause} {col_name} {pg_def}")
        conn.execute("UPDATE discovery_results SET first_discovered_at = discovered_at WHERE first_discovered_at IS NULL")

        existing_sr_cols = _get_table_columns(conn, "scan_requests")
        if "target_tenant_id" not in existing_sr_cols:
            add_clause = "ADD COLUMN IF NOT EXISTS" if USE_POSTGRES else "ADD COLUMN"
            conn.execute(f"ALTER TABLE scan_requests {add_clause} target_tenant_id TEXT DEFAULT ''")

        # Garante existência de um token de agente padrão
        now = time.time()
        row = conn.execute("SELECT value FROM settings WHERE key = 'agent_token'").fetchone()
        if not row:
            env_token = os.environ.get("SONARGRID_AGENT_TOKEN", "").strip()
            token = env_token if env_token else f"lw_{secrets.token_hex(16)}"
            conn.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)",
                ("agent_token", token, now),
            )
        else:
            token = row["value"]

        # Seed de Planos B2B padrão
        default_plans = [
            (
                "trial",
                "Trial Grátis (14 dias)",
                "Teste completo sem cartão de crédito para validar o inventário da sua rede.",
                0,
                "trial",
                json.dumps({"max_users": 3, "max_assets": 25, "lan_discovery": True, "reports_export": True, "priority_support": False}),
                0,
                1,
                1,
            ),
            (
                "starter_monthly",
                "Básico",
                "Ideal para pequenas operações, escolas ou escritórios.",
                9900,
                "monthly",
                json.dumps({"max_users": 5, "max_assets": 100, "lan_discovery": True, "reports_export": True, "priority_support": False}),
                0,
                1,
                2,
            ),
            (
                "pro_monthly",
                "Pro",
                "Nosso plano carro-chefe: mais ativos, relatórios completos e suporte prioritário.",
                24900,
                "monthly",
                json.dumps({"max_users": 20, "max_assets": 500, "lan_discovery": True, "reports_export": True, "priority_support": True}),
                1,
                1,
                3,
            ),
            (
                "enterprise_yearly",
                "Enterprise",
                "Ativos ilimitados, contrato anual e onboarding assistido.",
                199000,
                "yearly",
                json.dumps({"max_users": -1, "max_assets": -1, "lan_discovery": True, "reports_export": True, "priority_support": True}),
                0,
                1,
                4,
            ),
        ]
        for plan in default_plans:
            conn.execute(
                """
                INSERT OR IGNORE INTO plans (
                    id, name, description, price_cents, billing_cycle,
                    limits_json, is_recommended, is_active, sort_order
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                plan,
            )

        # Seed do tenant default e assinatura trial de 14 dias
        conn.execute(
            """
            INSERT OR IGNORE INTO tenants (id, name, slug, agent_token, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            ("default", "Organização Principal", "default", token, now),
        )
        sub_row = conn.execute("SELECT id FROM subscriptions WHERE tenant_id = 'default' LIMIT 1").fetchone()
        if not sub_row:
            grace_days = int(os.environ.get("SONARGRID_GRACE_PERIOD_DAYS", "5"))
            conn.execute(
                """
                INSERT INTO subscriptions (
                    id, tenant_id, plan_id, gateway, gateway_subscription_id,
                    status, current_period_start, current_period_end,
                    grace_period_days, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    f"sub_{secrets.token_hex(8)}",
                    "default",
                    "trial",
                    "manual",
                    "",
                    "trialing",
                    now,
                    now + 14 * 86400,
                    grace_days,
                    now,
                    now,
                ),
            )
        import addons
        addons.init_addons_tables(conn)


_pg_local = threading.local()
_PG_MAX_IDLE_SECONDS = float(os.environ.get("SONARGRID_PG_MAX_IDLE", "240"))
_PG_PING_AFTER_SECONDS = 20.0


def _acquire_pg_raw() -> Any:
    """Reaproveita a conexão da thread atual se ainda estiver saudável."""
    import psycopg2

    raw = getattr(_pg_local, "conn", None)
    last = getattr(_pg_local, "last_used", 0.0)
    if raw is not None:
        idle = time.time() - last
        healthy = getattr(raw, "closed", 1) == 0 and idle < _PG_MAX_IDLE_SECONDS
        if healthy and idle > _PG_PING_AFTER_SECONDS:
            try:
                cur = raw.cursor()
                cur.execute("SELECT 1")
                cur.fetchone()
                cur.close()
                raw.rollback()
            except Exception:
                healthy = False
        if healthy:
            return raw
        try:
            raw.close()
        except Exception:
            pass
        _pg_local.conn = None
    raw = psycopg2.connect(_normalize_pg_url(DATABASE_URL), connect_timeout=15)
    _pg_local.conn = raw
    return raw


def _discard_pg_raw() -> None:
    raw = getattr(_pg_local, "conn", None)
    _pg_local.conn = None
    if raw is not None:
        try:
            raw.close()
        except Exception:
            pass


@contextmanager
def get_conn():
    if USE_POSTGRES:
        import psycopg2
        import psycopg2.extras

        depth = getattr(_pg_local, "depth", 0)
        if depth > 0:
            # Chamada aninhada: usa conexão dedicada para não misturar transações
            nested_raw = psycopg2.connect(_normalize_pg_url(DATABASE_URL), connect_timeout=15)
            nested: Any = _PGConn(nested_raw, psycopg2.extras.DictCursor)
            try:
                yield nested
                nested_raw.commit()
            except Exception:
                nested_raw.rollback()
                raise
            finally:
                nested_raw.close()
            return

        raw_conn = _acquire_pg_raw()
        conn: Any = _PGConn(raw_conn, psycopg2.extras.DictCursor)
        _pg_local.depth = 1
        try:
            yield conn
            raw_conn.commit()
        except Exception:
            try:
                raw_conn.rollback()
            except Exception:
                _discard_pg_raw()
            raise
        finally:
            _pg_local.depth = 0
            _pg_local.last_used = time.time()
        return

    conn = sqlite3.connect(str(DB_PATH), timeout=15.0)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def get_setting(key: str, default: Optional[str] = None) -> Optional[str]:
    with get_conn() as conn:
        row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else default


def set_setting(key: str, value: str) -> None:
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO settings (key, value, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            """,
            (key, value, time.time()),
        )


def _token_hash(token: str) -> str:
    return hashlib.sha256((token or "").strip().encode("utf-8")).hexdigest()


def _ensure_retired_tokens(conn) -> None:
    conn.execute(
        "CREATE TABLE IF NOT EXISTS retired_agent_tokens "
        "(token_hash TEXT, tenant_id TEXT, host_id TEXT, expires_at DOUBLE PRECISION)"
    )


def retire_agent_token(token: str, tenant_id: str, host_id: str = "") -> None:
    """Guarda o hash do token para o agente poder buscar o novo dentro do prazo.

    host_id vazio: token substituído (rotação). host_id preenchido: host movido de organização.
    """
    days = float(os.environ.get("SONARGRID_TOKEN_GRACE_DAYS", "30"))
    if not (token or "").strip() or days <= 0:
        return
    with get_conn() as conn:
        _ensure_retired_tokens(conn)
        conn.execute(
            "INSERT INTO retired_agent_tokens (token_hash, tenant_id, host_id, expires_at) VALUES (?, ?, ?, ?)",
            (_token_hash(token), tenant_id, host_id, time.time() + days * 86400),
        )


def find_retired_token(token: str, host_id: str = "") -> str:
    """Tenant do token substituído (host_id vazio) ou da liberação específica para um host."""
    with get_conn() as conn:
        _ensure_retired_tokens(conn)
        row = conn.execute(
            "SELECT tenant_id FROM retired_agent_tokens WHERE token_hash = ? AND host_id = ? AND expires_at > ? LIMIT 1",
            (_token_hash(token), host_id, time.time()),
        ).fetchone()
    return str(row["tenant_id"]) if row else ""


def current_agent_token(tenant_id: str) -> str:
    if (tenant_id or "default") == "default":
        return get_agent_token()
    return str((get_tenant(tenant_id) or {}).get("agent_token") or "")


def get_agent_token() -> str:
    return get_setting("agent_token", "") or ""


def rotate_agent_token() -> str:
    new_token = f"lw_{secrets.token_hex(16)}"
    retire_agent_token(get_agent_token(), "default")
    set_setting("agent_token", new_token)
    with get_conn() as conn:
        conn.execute(
            "UPDATE tenants SET agent_token = ? WHERE id = 'default'",
            (new_token,),
        )
    return new_token


def _is_real_agent_host(host_dict: Dict[str, Any]) -> bool:
    return bool(host_dict.get("agent_version")) and not str(host_dict.get("id") or "").startswith("disc-")


def _map_device_type_to_class(device_type: str) -> str:
    dt = (device_type or "").lower()
    if "impressora" in dt:
        return "IMPRESSORA"
    if "câmera" in dt or "camera" in dt or "dvr" in dt:
        return "CAMERA"
    if "roteador" in dt or "rede" in dt:
        return "ROTEADOR"
    if "nas" in dt or "storage" in dt:
        return "NAS"
    if "servidor" in dt or "ssh" in dt:
        return "SERVIDOR"
    if "virtual" in dt:
        return "VM"
    if "móvel" in dt or "movel" in dt:
        return "MOBILE"
    if "tv" in dt or "mídia" in dt:
        return "SMART_TV"
    if "iot" in dt or "automação" in dt:
        return "IOT"
    if "notebook" in dt:
        return "NOTEBOOK"
    return "DESKTOP"


def _normalize_hostname(value: Optional[str]) -> str:
    """Normaliza hostname para correlação (lowercase, sem domínio .lan/.local e ignora IPs/genéricos)."""
    s = (value or "").strip().lower()
    if not s:
        return ""
    if re.match(r"^\d{1,3}(\.\d{1,3}){3}$", s):
        return ""
    short = s.split(".", 1)[0].strip()
    if not short or short in ("localhost", "unknown", "desconhecido", "sem-agente", "router", "gateway"):
        return ""
    return short


def _merge_disc_row_into_agent(conn: Any, host_id: str, disc_row: Any, now: float) -> str:
    """Mescla campos patrimoniais de um host disc-* no host real e remove a duplicata."""
    old = dict(disc_row)
    disc_id = old["id"]
    real_row = conn.execute("SELECT * FROM hosts WHERE id = ?", (host_id,)).fetchone()
    if not real_row:
        return disc_id
    real = dict(real_row)
    preserve_fields = [
        "alias", "patrimonio", "codigo_qr", "codigo_barras", "codigo_rfid",
        "local_nome", "departamento", "subdepartamento", "pessoa", "vinculo",
        "responsavel", "local_fisico", "observacoes", "data_compra", "nota_fiscal",
        "valor_compra", "custo_anual", "meses_depreciacao", "residuo",
        "data_garantia", "garantia_estendida",
    ]
    set_clauses: List[str] = []
    set_vals: List[Any] = []
    for pf in preserve_fields:
        old_val = old.get(pf)
        cur_val = real.get(pf)
        if old_val not in (None, "") and cur_val in (None, ""):
            set_clauses.append(f"{pf} = ?")
            set_vals.append(old_val)
    if (
        old.get("situacao") not in (None, "", "Descoberto", "Novo")
        and real.get("situacao") in (None, "", "Descoberto", "Novo")
    ):
        set_clauses.append("situacao = ?")
        set_vals.append(old["situacao"])
    if (
        old.get("group_name") not in (None, "", "Descobertos")
        and real.get("group_name") in (None, "", "Geral", "Laboratório")
    ):
        set_clauses.append("group_name = ?")
        set_vals.append(old["group_name"])
    if old.get("first_seen") and real.get("first_seen") and float(old["first_seen"]) < float(real["first_seen"]):
        set_clauses.append("first_seen = ?")
        set_vals.append(old["first_seen"])
    if not real.get("asset_status"):
        set_clauses.append("asset_status = ?")
        set_vals.append("Monitorado (agente instalado)")
    if set_clauses:
        set_vals.append(host_id)
        conn.execute(f"UPDATE hosts SET {', '.join(set_clauses)} WHERE id = ?", set_vals)
    conn.execute("UPDATE occurrences SET host_id = ? WHERE host_id = ?", (host_id, disc_id))
    conn.execute("UPDATE host_history SET host_id = ? WHERE host_id = ?", (host_id, disc_id))
    conn.execute(
        "INSERT INTO host_history (host_id, campo, valor_anterior, valor_novo, autor, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (host_id, "Correlação automática", disc_id, "Duplicata mesclada (MAC/IP/Hostname)", "Sistema", now),
    )
    conn.execute("DELETE FROM hosts WHERE id = ?", (disc_id,))
    return disc_id


def _deduplicate_disc_for_agent(
    conn: Any,
    host_id: str,
    mac_in: str,
    ip_in: str,
    hostname_in: str,
    now: float,
) -> List[str]:
    """Encontra e mescla todos os registros disc-* que correspondam ao host real por MAC, IP ou hostname."""
    mac_l = (mac_in or "").strip().lower()
    ip_s = (ip_in or "").strip()
    hn_norm = _normalize_hostname(hostname_in)
    disc_rows = conn.execute("SELECT * FROM hosts WHERE id LIKE 'disc-%'").fetchall()
    merged: List[str] = []
    for dr in disc_rows:
        d = dict(dr)
        if d.get("id") == host_id:
            continue
        d_mac = (d.get("mac_address") or "").strip().lower()
        d_ip = (d.get("ip_address") or "").strip()
        d_hn = _normalize_hostname(d.get("hostname"))
        if (
            (mac_l and d_mac and mac_l == d_mac)
            or (ip_s and d_ip and ip_s == d_ip)
            or (hn_norm and d_hn and hn_norm == d_hn)
        ):
            merged.append(_merge_disc_row_into_agent(conn, host_id, dr, now))
    return merged


def _is_transient_or_invalid_ip(ip_str: str) -> bool:
    s = (ip_str or "").strip()
    if not s:
        return True
    parts = s.split(".")
    if len(parts) != 4:
        return False
    try:
        a, b = int(parts[0]), int(parts[1])
    except ValueError:
        return False
    # APIPA (169.254.x.x), loopback (127.x.x.x), 0.x.x.x, multicast/broadcast (224+)
    return (a == 169 and b == 254) or a in (0, 127) or a >= 224


def deduplicate_hosts() -> Dict[str, Any]:
    """
    Correlaciona e remove duplicatas:
    1. Agentes duplicados com mesmo (hostname normalizado + SO) -> mantém o mais recente (last_seen).
    2. Registros disc-* que correspondam a qualquer host com agente por MAC, IP ou hostname.
    3. Registros disc-* com IP inválido/APIPA (169.254.x.x, 127.x.x.x).
    4. Registros disc-ip-* sem MAC, sem hostname real, sem portas abertas e sem patrimônio/alias.
    """
    now = time.time()
    merged_map: Dict[str, List[str]] = {}
    removed_invalid: List[str] = []
    removed_unidentified: List[str] = []
    with get_conn() as conn:
        # 1) Deduplica agentes reais com mesmo (hostname normalizado, os_name)
        real_rows = [
            dict(r) for r in conn.execute("SELECT * FROM hosts WHERE id NOT LIKE 'disc-%'").fetchall()
        ]
        real_rows = [d for d in real_rows if _is_real_agent_host(d)]
        groups: Dict[tuple, List[Dict[str, Any]]] = {}
        for d in real_rows:
            hn = _normalize_hostname(d.get("hostname"))
            os_l = (d.get("os_name") or "").strip().lower()
            if hn and os_l:
                groups.setdefault((hn, os_l), []).append(d)
        for _key, items in groups.items():
            if len(items) < 2:
                continue
            items.sort(key=lambda x: float(x.get("last_seen") or 0), reverse=True)
            winner = items[0]
            for stale in items[1:]:
                merged_id = _merge_disc_row_into_agent(conn, winner["id"], stale, now)
                merged_map.setdefault(winner["id"], []).append(merged_id)

        # 2) Deduplica disc-* contra agentes reais sobreviventes
        survivors = [
            dict(r) for r in conn.execute("SELECT * FROM hosts WHERE id NOT LIKE 'disc-%'").fetchall()
        ]
        for d in survivors:
            if not _is_real_agent_host(d):
                continue
            merged = _deduplicate_disc_for_agent(
                conn,
                d["id"],
                d.get("mac_address") or "",
                d.get("ip_address") or "",
                d.get("hostname") or "",
                now,
            )
            if merged:
                merged_map.setdefault(d["id"], []).extend(merged)

        # 3) Remove IPs inválidos/APIPA de discovery_results também
        all_disc_res = conn.execute("SELECT ip_address FROM discovery_results").fetchall()
        for dr in all_disc_res:
            rip = (dr["ip_address"] or "").strip()
            if _is_transient_or_invalid_ip(rip):
                conn.execute("DELETE FROM discovery_results WHERE ip_address = ?", (rip,))

        # 4) Remove disc-* com IP APIPA/inválido e disc-ip-* sem MAC e sem hostname real (sem edição manual)
        disc_rows = [dict(r) for r in conn.execute("SELECT * FROM hosts WHERE id LIKE 'disc-%'").fetchall()]
        for d in disc_rows:
            did = d["id"]
            dip = (d.get("ip_address") or "").strip()
            has_manual = any(
                (d.get(f) or "").strip()
                for f in ("alias", "patrimonio", "observacoes", "responsavel", "nota_fiscal")
            )
            if _is_transient_or_invalid_ip(dip) and not has_manual:
                conn.execute("DELETE FROM hosts WHERE id = ?", (did,))
                removed_invalid.append(did)
                continue
            if did.startswith("disc-ip-") and not has_manual:
                d_mac = (d.get("mac_address") or "").strip()
                d_hn = _normalize_hostname(d.get("hostname"))
                if not d_mac and not d_hn:
                    conn.execute("DELETE FROM hosts WHERE id = ?", (did,))
                    removed_unidentified.append(did)

    total_removed = (
        sum(len(v) for v in merged_map.values())
        + len(removed_invalid)
        + len(removed_unidentified)
    )
    return {
        "ok": True,
        "removed": total_removed,
        "merged": merged_map,
        "removed_invalid": removed_invalid,
        "removed_unidentified": len(removed_unidentified),
    }


def upsert_host_heartbeat(payload: Dict[str, Any], tenant_id: str = "default") -> Dict[str, Any]:
    now = time.time()
    host_id = payload["host_id"]
    mac_in = (payload.get("mac_address") or "").strip().lower()
    ip_in = (payload.get("ip_address") or "").strip()
    hostname_in = (payload.get("hostname") or host_id).strip()
    tags_json = json.dumps(payload.get("tags") or [], ensure_ascii=False)
    extra_json = json.dumps(payload.get("extra") or {}, ensure_ascii=False)
    inv_incoming = payload.get("inventory")
    has_inventory = isinstance(inv_incoming, dict) and len(inv_incoming) > 0
    inv_json = json.dumps(inv_incoming or {}, ensure_ascii=False).replace("\\u0000", "")
    extra_json = extra_json.replace("\\u0000", "")
    software_list = (inv_incoming or {}).get("installed_software") if has_inventory else None
    sw_count = len(software_list) if isinstance(software_list, list) else int(payload.get("software_count") or 0)
    correlated_from: Optional[str] = None

    with get_conn() as conn:
        existing = conn.execute(
            """
            SELECT id, alias, group_name, tags_json, inventory_json, software_count,
                   manufacturer, model, serial_number, domain, logged_user,
                   external_ip, local_nome, classe
            FROM hosts WHERE id = ?
            """,
            (host_id,),
        ).fetchone()
        tenant_id = (tenant_id or "default").strip() or "default"
        same_tenant = "COALESCE(NULLIF(tenant_id, ''), 'default') = ?"
        if existing and tenant_id != "default":
            owner = conn.execute("SELECT tenant_id FROM hosts WHERE id = ?", (host_id,)).fetchone()
            if (owner["tenant_id"] or "default") != tenant_id:
                raise PermissionError("Host pertence a outra organização.")
        disc_match = None
        if not existing:
            os_in = (payload.get("os_name") or "").strip().lower()
            hn_norm = _normalize_hostname(hostname_in)
            real_mac = mac_in if mac_in and mac_in not in ("00:00:00:00:00:00", "02:00:00:00:00:00") else ""
            prev_agent = None
            if real_mac:
                prev_agent = conn.execute(
                    """
                    SELECT id, alias, group_name, tags_json, inventory_json, software_count,
                           manufacturer, model, serial_number, domain, logged_user,
                           external_ip, local_nome, classe, hostname, os_name
                    FROM hosts
                    WHERE id NOT LIKE 'disc-%' AND LOWER(mac_address) = ? AND """ + same_tenant + """
                    ORDER BY last_seen DESC LIMIT 1
                    """,
                    (real_mac, tenant_id),
                ).fetchone()
            if not prev_agent and hn_norm:
                cand_rows = conn.execute(
                    """
                    SELECT id, alias, group_name, tags_json, inventory_json, software_count,
                           manufacturer, model, serial_number, domain, logged_user,
                           external_ip, local_nome, classe, hostname, os_name
                    FROM hosts
                    WHERE id NOT LIKE 'disc-%' AND """ + same_tenant + """
                    ORDER BY last_seen DESC
                    """,
                    (tenant_id,),
                ).fetchall()
                for cr in cand_rows:
                    if _normalize_hostname(cr["hostname"] or "") == hn_norm and (cr["os_name"] or "").strip().lower() == os_in:
                        prev_agent = cr
                        break
            if prev_agent:
                correlated_from = prev_agent["id"]
                host_id = prev_agent["id"]
                existing = prev_agent

        if not existing:
            # Correlação automática com dispositivo já descoberto (prioridade: MAC, depois IP)
            if mac_in and mac_in not in ("00:00:00:00:00:00", "02:00:00:00:00:00"):
                disc_match = conn.execute(
                    "SELECT * FROM hosts WHERE id LIKE 'disc-%' AND LOWER(mac_address) = ? AND " + same_tenant + " LIMIT 1",
                    (mac_in, tenant_id),
                ).fetchone()
            if not disc_match and ip_in:
                disc_match = conn.execute(
                    "SELECT * FROM hosts WHERE id LIKE 'disc-%' AND ip_address = ? AND " + same_tenant + " LIMIT 1",
                    (ip_in, tenant_id),
                ).fetchone()
        if existing:
            final_inv_json = inv_json if has_inventory else (existing["inventory_json"] or "{}")
            final_sw_count = sw_count if has_inventory else int(existing["software_count"] or 0)
            final_manufacturer = (payload.get("manufacturer") or "").strip() or (existing["manufacturer"] or "")
            final_model = (payload.get("model") or "").strip() or (existing["model"] or "")
            final_serial = (payload.get("serial_number") or "").strip() or (existing["serial_number"] or "")
            final_domain = (payload.get("domain") or "").strip() or (existing["domain"] or "")
            final_user = (payload.get("logged_user") or "").strip() or (existing["logged_user"] or "")
            conn.execute(
                """
                UPDATE hosts SET
                    hostname = ?,
                    ip_address = ?,
                    mac_address = ?,
                    os_name = ?,
                    os_version = ?,
                    arch = ?,
                    cpu_model = ?,
                    cpu_cores = ?,
                    ram_total_mb = ?,
                    disk_total_gb = ?,
                    uptime_seconds = ?,
                    agent_version = ?,
                    last_cpu_pct = ?,
                    last_ram_pct = ?,
                    last_disk_pct = ?,
                    last_net_sent_kb = ?,
                    last_net_recv_kb = ?,
                    manufacturer = ?,
                    model = ?,
                    serial_number = ?,
                    domain = ?,
                    logged_user = ?,
                    software_count = ?,
                    inventory_json = ?,
                    extra_json = ?,
                    last_seen = ?
                WHERE id = ?
                """,
                (
                    payload.get("hostname") or host_id,
                    payload.get("ip_address") or "",
                    payload.get("mac_address") or "",
                    payload.get("os_name") or "Desconhecido",
                    payload.get("os_version") or "",
                    payload.get("arch") or "",
                    payload.get("cpu_model") or "",
                    int(payload.get("cpu_cores") or 0),
                    float(payload.get("ram_total_mb") or 0),
                    float(payload.get("disk_total_gb") or 0),
                    float(payload.get("uptime_seconds") or 0),
                    payload.get("agent_version") or "2.0.0",
                    float(payload.get("cpu_pct") or 0),
                    float(payload.get("ram_pct") or 0),
                    float(payload.get("disk_pct") or 0),
                    float(payload.get("net_sent_kb") or 0),
                    float(payload.get("net_recv_kb") or 0),
                    final_manufacturer,
                    final_model,
                    final_serial,
                    final_domain,
                    final_user,
                    final_sw_count,
                    final_inv_json,
                    extra_json,
                    now,
                    host_id,
                ),
            )
        else:
            conn.execute(
                """
                INSERT INTO hosts (
                    id, hostname, alias, ip_address, mac_address,
                    os_name, os_version, arch, cpu_model, cpu_cores,
                    ram_total_mb, disk_total_gb, uptime_seconds, agent_version,
                    group_name, tags_json,
                    last_cpu_pct, last_ram_pct, last_disk_pct,
                    last_net_sent_kb, last_net_recv_kb,
                    manufacturer, model, serial_number, domain, logged_user,
                    software_count, inventory_json,
                    extra_json, first_seen, last_seen
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    host_id,
                    payload.get("hostname") or host_id,
                    payload.get("alias"),
                    payload.get("ip_address") or "",
                    payload.get("mac_address") or "",
                    payload.get("os_name") or "Desconhecido",
                    payload.get("os_version") or "",
                    payload.get("arch") or "",
                    payload.get("cpu_model") or "",
                    int(payload.get("cpu_cores") or 0),
                    float(payload.get("ram_total_mb") or 0),
                    float(payload.get("disk_total_gb") or 0),
                    float(payload.get("uptime_seconds") or 0),
                    payload.get("agent_version") or "2.0.0",
                    payload.get("group_name") or "Laboratório",
                    tags_json,
                    float(payload.get("cpu_pct") or 0),
                    float(payload.get("ram_pct") or 0),
                    float(payload.get("disk_pct") or 0),
                    float(payload.get("net_sent_kb") or 0),
                    float(payload.get("net_recv_kb") or 0),
                    payload.get("manufacturer") or "",
                    payload.get("model") or "",
                    payload.get("serial_number") or "",
                    payload.get("domain") or "",
                    payload.get("logged_user") or "",
                    sw_count,
                    inv_json,
                    extra_json,
                    now,
                    now,
                ),
            )
            if disc_match:
                disc_id = disc_match["id"]
                correlated_from = disc_id
                old = dict(disc_match)
                preserve_fields = [
                    "alias", "situacao", "patrimonio", "codigo_qr", "codigo_barras", "codigo_rfid",
                    "local_nome", "departamento", "subdepartamento", "pessoa", "vinculo",
                    "responsavel", "local_fisico", "observacoes", "data_compra", "nota_fiscal",
                    "valor_compra", "custo_anual", "meses_depreciacao", "residuo",
                    "data_garantia", "garantia_estendida",
                ]
                set_clauses = []
                set_vals: List[Any] = []
                for pf in preserve_fields:
                    val = old.get(pf)
                    if val not in (None, ""):
                        set_clauses.append(f"{pf} = ?")
                        set_vals.append(val)
                if old.get("group_name") and old.get("group_name") != "Descobertos":
                    set_clauses.append("group_name = ?")
                    set_vals.append(old["group_name"])
                if old.get("first_seen"):
                    set_clauses.append("first_seen = ?")
                    set_vals.append(old["first_seen"])
                set_clauses.append("asset_status = ?")
                set_vals.append("Monitorado (agente instalado)")
                if set_clauses:
                    set_vals.append(host_id)
                    conn.execute(f"UPDATE hosts SET {', '.join(set_clauses)} WHERE id = ?", set_vals)
                conn.execute("UPDATE occurrences SET host_id = ? WHERE host_id = ?", (host_id, disc_id))
                conn.execute("UPDATE host_history SET host_id = ? WHERE host_id = ?", (host_id, disc_id))
                conn.execute(
                    "INSERT INTO host_history (host_id, campo, valor_anterior, valor_novo, autor, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (host_id, "Correlação automática", disc_id, "Agente instalado e dados mesclados", "Sistema", now),
                )
                conn.execute("DELETE FROM hosts WHERE id = ?", (disc_id,))

        conn.execute(
            """
            INSERT INTO metrics_history (
                host_id, timestamp, cpu_pct, ram_pct, ram_used_mb,
                disk_pct, disk_used_gb, net_sent_kb, net_recv_kb
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                host_id,
                now,
                float(payload.get("cpu_pct") or 0),
                float(payload.get("ram_pct") or 0),
                float(payload.get("ram_used_mb") or 0),
                float(payload.get("disk_pct") or 0),
                float(payload.get("disk_used_gb") or 0),
                float(payload.get("net_sent_kb") or 0),
                float(payload.get("net_recv_kb") or 0),
            ),
        )

        # Limpeza leve: mantém até 1000 pontos por host (executada por amostragem
        # para não pesar em todo heartbeat; o resultado é o mesmo ao longo do tempo)
        if random.random() < 0.05:
            conn.execute(
                """
                DELETE FROM metrics_history
                WHERE host_id = ? AND id NOT IN (
                    SELECT id FROM metrics_history WHERE host_id = ? ORDER BY timestamp DESC LIMIT 1000
                )
                """,
                (host_id, host_id),
            )

        # Atualiza campos derivados de inventário/performance
        perf_lbl = compute_performance_label(
            float(payload.get("cpu_pct") or 0),
            float(payload.get("ram_pct") or 0),
            float(payload.get("disk_pct") or 0),
        )
        ext_ip = str(payload.get("external_ip") or "").strip()
        grp_val = str(payload.get("group_name") or "").strip()
        detected_class = str((inv_incoming or {}).get("device_class") or "").strip().upper()
        cur_ext = (existing["external_ip"] or "") if existing else ""
        cur_local = (existing["local_nome"] or "") if existing else ""
        cur_classe = (existing["classe"] or "DESKTOP") if existing else "DESKTOP"
        final_ext_ip = ext_ip or cur_ext
        final_local_nome = cur_local if cur_local else grp_val
        final_classe = detected_class or cur_classe
        conn.execute(
            """
            UPDATE hosts SET
                performance_label = ?,
                external_ip = ?,
                local_nome = ?,
                classe = ?
            WHERE id = ?
            """,
            (perf_lbl, final_ext_ip, final_local_nome, final_classe, host_id),
        )

        # Remove quaisquer duplicatas disc-* que batam por MAC, IP ou hostname normalizado
        merged_dups = _deduplicate_disc_for_agent(conn, host_id, mac_in, ip_in, hostname_in, now)
        if merged_dups and not correlated_from:
            correlated_from = merged_dups[0]

    if isinstance(software_list, list) and software_list:
        sync_host_software_meta(host_id, software_list)

    return {"host_id": host_id, "server_time": now, "correlated_from": correlated_from}


def _format_host(row: sqlite3.Row, now: Optional[float] = None, include_inventory: bool = False) -> Dict[str, Any]:
    now = now or time.time()
    d = dict(row)
    d["tags"] = json.loads(d.pop("tags_json", "[]") or "[]")
    d["extra"] = json.loads(d.pop("extra_json", "{}") or "{}")
    inv_raw = d.pop("inventory_json", "{}") or "{}"
    if include_inventory:
        try:
            d["inventory"] = json.loads(inv_raw)
        except Exception:
            d["inventory"] = {}
    age = max(0.0, now - (d.get("last_seen") or 0))
    d["seconds_since_seen"] = round(age, 1)
    d["has_agent"] = _is_real_agent_host(d)
    is_mobile = (
        "android" in str(d.get("os_name") or "").lower()
        or "android" in str(d.get("agent_version") or "").lower()
        or str(d.get("classe") or "").upper() == "MOBILE"
    )
    threshold = max(HOST_OFFLINE_THRESHOLD_SECONDS, 1500) if (d["has_agent"] and is_mobile) else HOST_OFFLINE_THRESHOLD_SECONDS
    d["status"] = "online" if age <= threshold else "offline"
    return d


_HOST_LIST_COLS_CACHE: Dict[str, str] = {}


def _get_host_list_columns(conn: Any) -> str:
    cache_key = "pg" if USE_POSTGRES else f"sqlite:{DB_PATH}"
    cached = _HOST_LIST_COLS_CACHE.get(cache_key)
    if cached:
        return cached
    cols = sorted(_get_table_columns(conn, "hosts") - {"inventory_json"})
    if not cols:
        return "*"
    col_sql = ", ".join(cols)
    _HOST_LIST_COLS_CACHE[cache_key] = col_sql
    return col_sql


def list_hosts(tenant_id: Optional[str] = None) -> List[Dict[str, Any]]:
    now = time.time()
    with get_conn() as conn:
        col_sql = _get_host_list_columns(conn)
        if tenant_id:
            rows = conn.execute(
                f"SELECT {col_sql} FROM hosts WHERE COALESCE(tenant_id, 'default') = ? ORDER BY hostname ASC",
                (tenant_id,),
            ).fetchall()
        else:
            rows = conn.execute(f"SELECT {col_sql} FROM hosts ORDER BY hostname ASC").fetchall()
        return [_format_host(r, now, include_inventory=False) for r in rows]


def get_host(host_id: str) -> Optional[Dict[str, Any]]:
    now = time.time()
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM hosts WHERE id = ?", (host_id,)).fetchone()
        return _format_host(row, now, include_inventory=True) if row else None


def update_host_meta(host_id: str, alias: Optional[str], group_name: Optional[str], tags: Optional[List[str]]) -> bool:
    with get_conn() as conn:
        row = conn.execute("SELECT id FROM hosts WHERE id = ?", (host_id,)).fetchone()
        if not row:
            return False
        updates = []
        params: List[Any] = []
        if alias is not None:
            updates.append("alias = ?")
            params.append(alias.strip() or None)
        if group_name is not None:
            updates.append("group_name = ?")
            params.append(group_name.strip() or "Laboratório")
        if tags is not None:
            updates.append("tags_json = ?")
            params.append(json.dumps(tags, ensure_ascii=False))
        if updates:
            params.append(host_id)
            conn.execute(f"UPDATE hosts SET {', '.join(updates)} WHERE id = ?", params)
        return True


def delete_host(host_id: str) -> bool:
    with get_conn() as conn:
        if host_id.startswith("disc-"):
            row = conn.execute(
                "SELECT ip_address, mac_address FROM hosts WHERE id = ?",
                (host_id,),
            ).fetchone()
            if row:
                dip = (row["ip_address"] or "").strip()
                dmac = (row["mac_address"] or "").strip().lower()
                if dip:
                    conn.execute("DELETE FROM discovery_results WHERE ip_address = ?", (dip,))
                if dmac:
                    conn.execute("DELETE FROM discovery_results WHERE LOWER(mac_address) = ?", (dmac,))
        cur = conn.execute("DELETE FROM hosts WHERE id = ?", (host_id,))
        return cur.rowcount > 0


def get_host_metrics(host_id: str, limit: int = 60) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT timestamp, cpu_pct, ram_pct, ram_used_mb, disk_pct, disk_used_gb, net_sent_kb, net_recv_kb
            FROM metrics_history
            WHERE host_id = ?
            ORDER BY timestamp DESC
            LIMIT ?
            """,
            (host_id, limit),
        ).fetchall()
        return [dict(r) for r in reversed(rows)]


def create_task(
    task_id: str,
    host_id: str,
    title: str,
    shell: str,
    command: str,
    timeout_seconds: int = 120,
    created_by: str = "dashboard",
) -> Dict[str, Any]:
    now = time.time()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO tasks (
                id, host_id, title, shell, command, status,
                timeout_seconds, created_by, created_at
            ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)
            """,
            (task_id, host_id, title, shell, command, timeout_seconds, created_by, now),
        )
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        return dict(row)


def fetch_pending_tasks_for_host(host_id: str, only_update_tasks: bool = False) -> List[Dict[str, Any]]:
    now = time.time()
    with get_conn() as conn:
        if only_update_tasks:
            rows = conn.execute(
                """
                SELECT * FROM tasks
                WHERE host_id = ? AND status = 'pending'
                  AND (id LIKE 'upd_%' OR id LIKE 'updchk_%')
                ORDER BY created_at ASC
                LIMIT 10
                """,
                (host_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM tasks
                WHERE host_id = ? AND status = 'pending'
                ORDER BY created_at ASC
                LIMIT 10
                """,
                (host_id,),
            ).fetchall()
        result = []
        for r in rows:
            conn.execute(
                "UPDATE tasks SET status = 'running', started_at = ? WHERE id = ?",
                (now, r["id"]),
            )
            d = dict(r)
            d["status"] = "running"
            d["started_at"] = now
            result.append(d)
        return result


def get_task_host(task_id: str) -> str:
    with get_conn() as conn:
        row = conn.execute("SELECT host_id FROM tasks WHERE id = ?", (task_id,)).fetchone()
    return str(row["host_id"] or "") if row else ""


def complete_task(
    task_id: str,
    status: str,
    exit_code: Optional[int],
    stdout: str,
    stderr: str,
) -> bool:
    now = time.time()
    final_status = status if status in ("success", "failed", "timeout") else ("success" if exit_code == 0 else "failed")
    with get_conn() as conn:
        cur = conn.execute(
            """
            UPDATE tasks
            SET status = ?, exit_code = ?, stdout = ?, stderr = ?, finished_at = ?
            WHERE id = ?
            """,
            (final_status, exit_code, stdout[:200000], stderr[:200000], now, task_id),
        )
        return cur.rowcount > 0


def list_tasks(host_id: Optional[str] = None, limit: int = 100) -> List[Dict[str, Any]]:
    now = time.time()
    with get_conn() as conn:
        try:
            conn.execute(
                """
                UPDATE tasks
                SET status = 'timeout',
                    finished_at = ?,
                    stderr = CASE
                        WHEN COALESCE(stderr, '') = '' THEN 'Tarefa expirou sem resposta do agente (tempo limite excedido).'
                        ELSE stderr
                    END
                WHERE status = 'running'
                  AND started_at IS NOT NULL
                  AND (? - started_at) > CASE
                        WHEN COALESCE(timeout_seconds, 300) + 180 > 900 THEN COALESCE(timeout_seconds, 300) + 180
                        ELSE 900
                      END
                """,
                (now, now),
            )
        except Exception:
            pass
        if host_id:
            rows = conn.execute(
                """
                SELECT t.*, COALESCE(h.alias, h.hostname, t.host_id) AS host_name, h.ip_address AS host_ip
                FROM tasks t
                LEFT JOIN hosts h ON h.id = t.host_id
                WHERE t.host_id = ?
                ORDER BY t.created_at DESC
                LIMIT ?
                """,
                (host_id, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT t.*, COALESCE(h.alias, h.hostname, t.host_id) AS host_name, h.ip_address AS host_ip
                FROM tasks t
                LEFT JOIN hosts h ON h.id = t.host_id
                ORDER BY t.created_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]


def save_discovery_scan_start(subnet: str, total_ips: int) -> int:
    with get_conn() as conn:
        if USE_POSTGRES:
            row = conn.execute(
                "INSERT INTO discovery_scans (subnet, total_ips, status, started_at) VALUES (?, ?, 'running', ?) RETURNING id",
                (subnet, total_ips, time.time()),
            ).fetchone()
            return int(row[0])
        cur = conn.execute(
            "INSERT INTO discovery_scans (subnet, total_ips, status, started_at) VALUES (?, ?, 'running', ?)",
            (subnet, total_ips, time.time()),
        )
        return int(cur.lastrowid)


def save_discovery_scan_finish(scan_id: int, alive_count: int, status: str = "completed") -> None:
    with get_conn() as conn:
        conn.execute(
            "UPDATE discovery_scans SET alive_count = ?, status = ?, finished_at = ? WHERE id = ?",
            (alive_count, status, time.time(), scan_id),
        )


def upsert_discovery_results(
    results: List[Dict[str, Any]],
    subnet: str,
    reported_by_host_id: str = "",
    tenant_id: str = "default",
) -> None:
    now = time.time()
    clean_tid = (tenant_id or "default").strip() or "default"
    with get_conn() as conn:
        for item in results:
            conn.execute(
                """
                INSERT INTO discovery_results (
                    ip_address, hostname, mac_address, is_alive,
                    open_ports_json, latency_ms, subnet, reported_by_host_id,
                    vendor, model, serial_number, device_type, http_title, tenant_id, discovered_at, first_discovered_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(ip_address) DO UPDATE SET
                    hostname = COALESCE(NULLIF(excluded.hostname, ''), discovery_results.hostname),
                    mac_address = COALESCE(NULLIF(excluded.mac_address, ''), discovery_results.mac_address),
                    is_alive = excluded.is_alive,
                    open_ports_json = excluded.open_ports_json,
                    latency_ms = excluded.latency_ms,
                    subnet = excluded.subnet,
                    reported_by_host_id = COALESCE(NULLIF(excluded.reported_by_host_id, ''), discovery_results.reported_by_host_id),
                    vendor = COALESCE(NULLIF(excluded.vendor, ''), discovery_results.vendor),
                    model = COALESCE(NULLIF(excluded.model, ''), discovery_results.model),
                    serial_number = COALESCE(NULLIF(excluded.serial_number, ''), discovery_results.serial_number),
                    device_type = COALESCE(NULLIF(excluded.device_type, ''), discovery_results.device_type),
                    http_title = COALESCE(NULLIF(excluded.http_title, ''), discovery_results.http_title),
                    tenant_id = excluded.tenant_id,
                    discovered_at = excluded.discovered_at,
                    first_discovered_at = COALESCE(discovery_results.first_discovered_at, excluded.first_discovered_at)
                """,
                (
                    item["ip_address"],
                    item.get("hostname") or "",
                    item.get("mac_address") or "",
                    1 if item.get("is_alive", True) else 0,
                    json.dumps(item.get("open_ports") or []),
                    item.get("latency_ms"),
                    subnet,
                    reported_by_host_id or item.get("reported_by_host_id") or "",
                    item.get("vendor") or "",
                    item.get("model") or "",
                    item.get("serial_number") or "",
                    item.get("device_type") or "",
                    item.get("http_title") or "",
                    clean_tid,
                    now,
                    now,
                ),
            )


def sync_discovered_to_hosts(tenant_id: Optional[str] = None) -> int:
    """
    Garante que todos os dispositivos descobertos na rede existam na tabela `hosts`
    (permitindo editar patrimônio, local, responsável, observações, etc. antes mesmo do agente).
    Correlaciona automaticamente por MAC, IP ou hostname normalizado para evitar duplicidade.
    """
    now = time.time()
    all_hosts = list_hosts(tenant_id=tenant_id)
    real_hosts = [h for h in all_hosts if h.get("has_agent")]
    real_by_ip = {h["ip_address"]: h for h in real_hosts if h.get("ip_address")}
    real_by_mac = {h["mac_address"].lower(): h for h in real_hosts if h.get("mac_address")}
    real_by_hn = {}
    for h in real_hosts:
        hn = _normalize_hostname(h.get("hostname"))
        if hn:
            real_by_hn[hn] = h
    synced = 0

    with get_conn() as conn:
        for rh in real_hosts:
            _deduplicate_disc_for_agent(
                conn,
                rh["id"],
                rh.get("mac_address") or "",
                rh.get("ip_address") or "",
                rh.get("hostname") or "",
                now,
            )

        if tenant_id:
            disc_rows = conn.execute(
                "SELECT * FROM discovery_results WHERE COALESCE(tenant_id, 'default') = ?",
                (tenant_id,),
            ).fetchall()
        else:
            disc_rows = conn.execute("SELECT * FROM discovery_results").fetchall()
        for dr in disc_rows:
            r = dict(dr)
            ip = (r.get("ip_address") or "").strip()
            mac = (r.get("mac_address") or "").strip().lower()
            raw_hn = (r.get("hostname") or "").strip()
            hn_norm = _normalize_hostname(raw_hn)
            row_tid = (r.get("tenant_id") or tenant_id or "default").strip() or "default"
            if not ip or _is_transient_or_invalid_ip(ip):
                continue
            # Já possui agente real -> não cria duplicata nem sobrescreve dados ricos do agente
            if (mac and mac in real_by_mac) or (ip in real_by_ip) or (hn_norm and hn_norm in real_by_hn):
                continue

            ports = json.loads(r.get("open_ports_json") or "[]")
            disc_id = f"disc-{mac.replace(':', '')}" if mac else f"disc-ip-{ip.replace('.', '-')}"
            existing = conn.execute(
                "SELECT id, alias, manufacturer, classe FROM hosts WHERE id = ? OR (id LIKE 'disc-%' AND ((? != '' AND LOWER(mac_address) = ?) OR ip_address = ?)) LIMIT 1",
                (disc_id, mac, mac, ip),
            ).fetchone()
            # Não polui a aba Computadores com IPs sem MAC e sem hostname real (ficam apenas em Descoberta de Rede)
            if not existing and not mac and not hn_norm:
                continue

            dtype = (r.get("device_type") or "").strip()
            vendor = (r.get("vendor") or "").strip()
            model = (r.get("model") or "").strip()
            serial_num = (r.get("serial_number") or "").strip()
            http_title = (r.get("http_title") or "").strip()
            hostname = (r.get("hostname") or "").strip() or http_title or model or ip
            classe = _map_device_type_to_class(dtype)
            os_guess = "Windows" if any(p in ports for p in (135, 445, 3389)) else ("Linux / Unix" if 22 in ports else "Sem agente")
            extra_json = json.dumps(
                {
                    "source": "discovery",
                    "open_ports": ports,
                    "http_title": http_title,
                    "vendor": vendor,
                    "model": model,
                    "serial_number": serial_num,
                    "device_type": dtype,
                    "latency_ms": r.get("latency_ms"),
                    "subnet": r.get("subnet") or "",
                },
                ensure_ascii=False,
            )

            if existing:
                conn.execute(
                    """
                    UPDATE hosts SET
                        ip_address = ?,
                        mac_address = COALESCE(NULLIF(?, ''), mac_address),
                        manufacturer = COALESCE(NULLIF(?, ''), manufacturer),
                        model = COALESCE(NULLIF(?, ''), model),
                        serial_number = COALESCE(NULLIF(?, ''), serial_number),
                        classe = CASE WHEN classe IN ('', 'DESKTOP') AND ? != '' THEN ? ELSE classe END,
                        extra_json = ?,
                        tenant_id = COALESCE(NULLIF(?, ''), tenant_id),
                        last_seen = ?
                    WHERE id = ?
                    """,
                    (ip, mac, vendor, model, serial_num, classe, classe, extra_json, row_tid, r.get("discovered_at") or now, existing["id"]),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO hosts (
                        id, hostname, ip_address, mac_address, os_name,
                        agent_version, group_name, situacao, classe,
                        manufacturer, model, serial_number, asset_status, extra_json, tenant_id, first_seen, last_seen
                    ) VALUES (?, ?, ?, ?, ?, '', 'Descobertos', 'Descoberto', ?, ?, ?, ?, 'Descoberto (sem agente)', ?, ?, ?, ?)
                    """,
                    (
                        disc_id,
                        hostname,
                        ip,
                        mac,
                        os_guess,
                        classe,
                        vendor,
                        model,
                        serial_num,
                        extra_json,
                        row_tid,
                        r.get("discovered_at") or now,
                        r.get("discovered_at") or now,
                    ),
                )
            synced += 1
    return synced


def list_discovery_results(tenant_id: Optional[str] = None) -> List[Dict[str, Any]]:
    hosts = list_hosts(tenant_id=tenant_id)
    real_by_ip = {h["ip_address"]: h for h in hosts if h.get("has_agent") and h.get("ip_address")}
    real_by_mac = {h["mac_address"].lower(): h for h in hosts if h.get("has_agent") and h.get("mac_address")}
    real_by_hn = {}
    for h in hosts:
        if h.get("has_agent"):
            hn = _normalize_hostname(h.get("hostname"))
            if hn:
                real_by_hn[hn] = h
    disc_by_ip = {h["ip_address"]: h for h in hosts if not h.get("has_agent") and h.get("ip_address")}
    disc_by_mac = {h["mac_address"].lower(): h for h in hosts if not h.get("has_agent") and h.get("mac_address")}

    with get_conn() as conn:
        if tenant_id:
            rows = conn.execute(
                "SELECT * FROM discovery_results WHERE COALESCE(tenant_id, 'default') = ? ORDER BY discovered_at DESC, ip_address ASC",
                (tenant_id,),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM discovery_results ORDER BY discovered_at DESC, ip_address ASC").fetchall()
        results = []
        for r in rows:
            d = dict(r)
            d["open_ports"] = json.loads(d.pop("open_ports_json", "[]") or "[]")
            d["is_alive"] = bool(d["is_alive"])
            mac_l = d["mac_address"].lower() if d.get("mac_address") else ""
            hn_norm = _normalize_hostname(d.get("hostname"))
            matched_agent = (
                real_by_ip.get(d["ip_address"])
                or (real_by_mac.get(mac_l) if mac_l else None)
                or (real_by_hn.get(hn_norm) if hn_norm else None)
            )
            matched_disc = disc_by_ip.get(d["ip_address"]) or (disc_by_mac.get(mac_l) if mac_l else None)
            if matched_agent:
                d["has_agent"] = True
                d["agent_host_id"] = matched_agent["id"]
                d["agent_status"] = matched_agent["status"]
                d["agent_hostname"] = matched_agent.get("alias") or matched_agent.get("hostname")
                d["asset_host_id"] = matched_agent["id"]
                d["domain"] = matched_agent.get("domain") or ""
                d["group_location"] = matched_agent.get("local_nome") or matched_agent.get("group_name") or ""
                d["last_direct_scan"] = matched_agent.get("last_seen")
                os_hint = matched_agent.get("os_name") or ""
            elif matched_disc:
                d["has_agent"] = False
                d["agent_host_id"] = None
                d["agent_status"] = None
                d["agent_hostname"] = None
                d["asset_host_id"] = matched_disc["id"]
                d["domain"] = matched_disc.get("domain") or ""
                d["group_location"] = matched_disc.get("local_nome") or matched_disc.get("group_name") or ""
                d["last_direct_scan"] = None
                os_hint = matched_disc.get("os_name") or ""
            else:
                d["has_agent"] = False
                d["agent_host_id"] = None
                d["agent_status"] = None
                d["agent_hostname"] = None
                d["asset_host_id"] = None
                d["domain"] = ""
                d["group_location"] = ""
                d["last_direct_scan"] = None
                os_hint = ""

            d["first_discovered_at"] = d.get("first_discovered_at") or d.get("discovered_at")
            d["last_indirect_scan"] = d.get("discovered_at")

            hn_clean = (d.get("hostname") or "").strip()
            ports = set(int(p) for p in (d.get("open_ports") or []) if str(p).isdigit())
            if not d["is_alive"]:
                d["scan_issue"] = "offline_firewall"
            elif not d["has_agent"] and not os_hint:
                d["scan_issue"] = "never_scanned_os"
            elif not hn_clean or hn_clean == d["ip_address"]:
                d["scan_issue"] = "dns_error"
            elif not d["has_agent"] and bool(ports.intersection({161, 445, 5985, 5986})):
                d["scan_issue"] = "access_denied"
            elif d["has_agent"] and d.get("agent_status") != "online":
                d["scan_issue"] = "other_issue"
            else:
                d["scan_issue"] = ""

            results.append(d)
        return results


def _classify_software_platform(os_name: str, source: str = "") -> str:
    low_os = (os_name or "").lower()
    low_src = (source or "").lower()
    if "android" in low_os or "android" in low_src:
        return "android"
    if "mac" in low_os or "darwin" in low_os or "osx" in low_os:
        return "mac"
    if any(k in low_os for k in ("linux", "ubuntu", "debian", "centos", "fedora", "rhel", "arch", "kali")):
        return "linux"
    if "win" in low_os:
        return "windows"
    return "windows"


def list_software_catalog(tenant_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """Agrega todo o catálogo de softwares, SOs, antivírus e servidores SQL por tenant."""
    catalog: Dict[tuple, Dict[str, Any]] = {}

    def _add_entry(
        name: str,
        version: str,
        publisher: str,
        sw_type: str,
        category: str,
        platform: str,
        host_id: str,
        host_label: str,
    ) -> None:
        clean_name = (name or "").strip()
        if not clean_name:
            return
        clean_ver = (version or "").strip()
        clean_pub = (publisher or "").strip()
        key = (clean_name.lower(), clean_ver.lower(), clean_pub.lower(), sw_type)
        entry = catalog.get(key)
        if not entry:
            entry = {
                "key": f"{sw_type}|{clean_name}|{clean_ver}|{clean_pub}",
                "name": clean_name,
                "version": clean_ver,
                "publisher": clean_pub,
                "type": sw_type,
                "category": category,
                "platform": platform,
                "host_ids": [],
                "host_names": [],
            }
            catalog[key] = entry
        if host_id not in entry["host_ids"]:
            entry["host_ids"].append(host_id)
            entry["host_names"].append(host_label)

    sql_keywords = ("sql server", "postgresql", "mysql", "mariadb", "oracle database", "mongodb")
    av_keywords = ("kaspersky", "defender", "bitdefender", "avast", "avg ", "eset", "symantec", "mcafee", "crowdstrike", "sentinelone", "malwarebytes", "norton", "sophos", "trend micro")

    with get_conn() as conn:
        if tenant_id:
            host_rows = conn.execute(
                """
                SELECT id, hostname, alias, os_name, os_version, software_count
                FROM hosts
                WHERE COALESCE(tenant_id, 'default') = ?
                ORDER BY hostname ASC
                """,
                (tenant_id,),
            ).fetchall()
        else:
            host_rows = conn.execute(
                """
                SELECT id, hostname, alias, os_name, os_version, software_count
                FROM hosts
                ORDER BY hostname ASC
                """
            ).fetchall()

        host_info: Dict[str, Dict[str, Any]] = {}
        for r in host_rows:
            rd = dict(r)
            host_info[rd["id"]] = rd

        host_ids = list(host_info.keys())
        meta_by_host: Dict[str, List[Dict[str, Any]]] = {}
        if host_ids:
            placeholders = ",".join("?" for _ in host_ids)
            sw_rows = conn.execute(
                f"""
                SELECT host_id, software_name, version, publisher, classe
                FROM host_software_meta
                WHERE host_id IN ({placeholders})
                """,
                tuple(host_ids),
            ).fetchall()
            for sr in sw_rows:
                srd = dict(sr)
                meta_by_host.setdefault(srd["host_id"], []).append(srd)

        # Fallback: carrega inventory_json para hosts sem registros em host_software_meta
        # (ou para capturar antivírus/softwares ainda não sincronizados).
        inv_by_host: Dict[str, Dict[str, Any]] = {}
        missing_meta_ids = [hid for hid in host_ids if not meta_by_host.get(hid)]
        if missing_meta_ids:
            placeholders = ",".join("?" for _ in missing_meta_ids)
            inv_rows = conn.execute(
                f"SELECT id, inventory_json FROM hosts WHERE id IN ({placeholders})",
                tuple(missing_meta_ids),
            ).fetchall()
            for ir in inv_rows:
                raw_inv = ir["inventory_json"] or "{}"
                try:
                    parsed = json.loads(raw_inv)
                    inv_by_host[ir["id"]] = parsed if isinstance(parsed, dict) else {}
                except Exception:
                    inv_by_host[ir["id"]] = {}

    for hid, h in host_info.items():
        hlabel = h.get("alias") or h.get("hostname") or hid
        os_name = (h.get("os_name") or "").strip()
        os_ver = (h.get("os_version") or "").strip()
        platform = _classify_software_platform(os_name)
        inv = inv_by_host.get(hid) or {}

        # Sistema Operacional
        if os_name:
            _add_entry(
                name=os_name,
                version=os_ver,
                publisher="Microsoft" if platform == "windows" else ("Apple" if platform == "mac" else ("Google" if platform == "android" else "Linux")),
                sw_type="SO",
                category="os",
                platform=platform,
                host_id=hid,
                host_label=hlabel,
            )

        # Antivírus reportado no inventário de segurança
        av_name = (inv.get("antivirus") or "").strip()
        if av_name and av_name.lower() not in ("nenhum", "n/a", "desconhecido", "none"):
            _add_entry(
                name=av_name,
                version=inv.get("antivirus_status") or "",
                publisher="Segurança / Endpoint",
                sw_type="Antivírus",
                category="antivirus",
                platform=platform,
                host_id=hid,
                host_label=hlabel,
            )

        # Softwares instalados (preferência: host_software_meta; fallback: inventory_json)
        host_meta_sw = meta_by_host.get(hid) or []
        if host_meta_sw:
            for sw in host_meta_sw:
                sw_name = str(sw.get("software_name") or "").strip()
                if not sw_name:
                    continue
                sw_ver = str(sw.get("version") or "").strip()
                sw_pub = str(sw.get("publisher") or "").strip()
                low_name = sw_name.lower()
                if any(k in low_name for k in sql_keywords):
                    sw_type, cat = "SQL Server", "sql"
                elif any(k in low_name for k in av_keywords):
                    sw_type, cat = "Antivírus", "antivirus"
                else:
                    sw_type, cat = "Aplicação", platform
                _add_entry(
                    name=sw_name,
                    version=sw_ver,
                    publisher=sw_pub,
                    sw_type=sw_type,
                    category=cat,
                    platform=platform,
                    host_id=hid,
                    host_label=hlabel,
                )
        else:
            for sw in (inv.get("installed_software") or []):
                if not isinstance(sw, dict):
                    continue
                sw_name = (sw.get("name") or "").strip()
                if not sw_name:
                    continue
                sw_ver = str(sw.get("version") or "").strip()
                sw_pub = str(sw.get("publisher") or "").strip()
                sw_src = str(sw.get("source") or "").strip()
                sw_plat = _classify_software_platform(os_name, sw_src)
                low_name = sw_name.lower()
                if any(k in low_name for k in sql_keywords):
                    sw_type, cat = "SQL Server", "sql"
                elif any(k in low_name for k in av_keywords):
                    sw_type, cat = "Antivírus", "antivirus"
                else:
                    sw_type, cat = "Aplicação", sw_plat
                _add_entry(
                    name=sw_name,
                    version=sw_ver,
                    publisher=sw_pub,
                    sw_type=sw_type,
                    category=cat,
                    platform=sw_plat,
                    host_id=hid,
                    host_label=hlabel,
                )

    items = []
    for entry in catalog.values():
        entry["total"] = len(entry["host_ids"])
        items.append(entry)
    items.sort(key=lambda x: (-x["total"], x["name"].lower()))
    return items


def get_latest_discovery_scan() -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM discovery_scans ORDER BY id DESC LIMIT 1").fetchone()
        return dict(row) if row else None


def create_scan_request(
    host_id: str,
    subnet: str,
    scan_ports: bool = True,
    snmp_enabled: bool = True,
    snmp_community: str = "public",
    requested_by: str = "dashboard",
    target_tenant_id: str = "",
) -> Dict[str, Any]:
    now = time.time()
    req_id = f"scan_{secrets.token_hex(6)}"
    clean_comm = (snmp_community or "public").strip()[:64]
    clean_target_tid = (target_tenant_id or "").strip()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO scan_requests (
                id, host_id, subnet, scan_ports, snmp_enabled, snmp_community,
                status, requested_by, target_tenant_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
            """,
            (
                req_id,
                host_id,
                subnet,
                1 if scan_ports else 0,
                1 if snmp_enabled else 0,
                clean_comm,
                requested_by,
                clean_target_tid,
                now,
            ),
        )
    return {
        "id": req_id,
        "host_id": host_id,
        "subnet": subnet,
        "scan_ports": bool(scan_ports),
        "snmp_enabled": bool(snmp_enabled),
        "status": "pending",
        "target_tenant_id": clean_target_tid,
        "created_at": now,
    }


def get_scan_request_host(req_id: str) -> str:
    with get_conn() as conn:
        row = conn.execute("SELECT host_id FROM scan_requests WHERE id = ? LIMIT 1", (req_id,)).fetchone()
    return str(row["host_id"] or "") if row else ""


def get_scan_request_target_tenant(req_id: str) -> str:
    if not req_id:
        return ""
    with get_conn() as conn:
        row = conn.execute(
            "SELECT target_tenant_id FROM scan_requests WHERE id = ? LIMIT 1",
            (req_id,),
        ).fetchone()
    return str(row["target_tenant_id"] or "").strip() if row else ""


def claim_pending_scan_request(host_id: str) -> Optional[Dict[str, Any]]:
    """Retorna e marca como 'running' a requisição de Net Scan pendente mais antiga para este agente."""
    now = time.time()
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT id, host_id, subnet, scan_ports, snmp_enabled, snmp_community, created_at
            FROM scan_requests
            WHERE host_id = ? AND status = 'pending'
            ORDER BY created_at ASC
            LIMIT 1
            """,
            (host_id,),
        ).fetchone()
        if not row:
            return None
        d = dict(row)
        conn.execute(
            "UPDATE scan_requests SET status = 'running', started_at = ? WHERE id = ?",
            (now, d["id"]),
        )
        return {
            "id": d["id"],
            "subnet": d["subnet"],
            "scan_ports": bool(d["scan_ports"]),
            "snmp_enabled": bool(d["snmp_enabled"]),
            "snmp_community": d.get("snmp_community") or "public",
        }


def complete_scan_request(req_id: str, alive_count: int = 0, error_msg: str = "") -> bool:
    if not req_id:
        return False
    now = time.time()
    status = "failed" if error_msg else "completed"
    with get_conn() as conn:
        cur = conn.execute(
            """
            UPDATE scan_requests
            SET status = ?, alive_count = ?, error_msg = ?, finished_at = ?
            WHERE id = ?
            """,
            (status, int(alive_count), (error_msg or "")[:300], now, req_id),
        )
        return cur.rowcount > 0


def list_scan_requests(limit: int = 20, tenant_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """Lista histórico recente de Net Scans sem expor a string de comunidade SNMP."""
    with get_conn() as conn:
        if tenant_id:
            rows = conn.execute(
                """
                SELECT r.id, r.host_id, COALESCE(h.alias, h.hostname, r.host_id) AS host_name,
                       r.subnet, r.scan_ports, r.snmp_enabled, r.status,
                       r.alive_count, r.error_msg, r.requested_by,
                       r.created_at, r.started_at, r.finished_at
                FROM scan_requests r
                LEFT JOIN hosts h ON h.id = r.host_id
                WHERE COALESCE(NULLIF(r.target_tenant_id, ''), COALESCE(h.tenant_id, 'default')) = ?
                ORDER BY r.created_at DESC
                LIMIT ?
                """,
                (tenant_id, int(limit)),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT r.id, r.host_id, COALESCE(h.alias, h.hostname, r.host_id) AS host_name,
                       r.subnet, r.scan_ports, r.snmp_enabled, r.status,
                       r.alive_count, r.error_msg, r.requested_by,
                       r.created_at, r.started_at, r.finished_at
                FROM scan_requests r
                LEFT JOIN hosts h ON h.id = r.host_id
                ORDER BY r.created_at DESC
                LIMIT ?
                """,
                (int(limit),),
            ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["scan_ports"] = bool(d["scan_ports"])
            d["snmp_enabled"] = bool(d["snmp_enabled"])
            out.append(d)
        return out


def clear_discovery_results(also_remove_disc_hosts: bool = True, tenant_id: Optional[str] = None) -> Dict[str, Any]:
    """Limpa todos os registros de discovery_results (ou apenas do tenant) e remove hosts disc-* sem edição manual."""
    removed_disc_hosts = 0
    with get_conn() as conn:
        if tenant_id:
            cur = conn.execute("DELETE FROM discovery_results WHERE COALESCE(tenant_id, 'default') = ?", (tenant_id,))
        else:
            cur = conn.execute("DELETE FROM discovery_results")
        removed_discovery = int(cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0)
        if also_remove_disc_hosts:
            if tenant_id:
                disc_rows = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT * FROM hosts WHERE id LIKE 'disc-%' AND COALESCE(tenant_id, 'default') = ?",
                        (tenant_id,),
                    ).fetchall()
                ]
            else:
                disc_rows = [dict(r) for r in conn.execute("SELECT * FROM hosts WHERE id LIKE 'disc-%'").fetchall()]
            for d in disc_rows:
                has_manual = any(
                    (d.get(f) or "").strip()
                    for f in ("alias", "patrimonio", "observacoes", "responsavel", "nota_fiscal")
                )
                if not has_manual:
                    conn.execute("DELETE FROM hosts WHERE id = ?", (d["id"],))
                    removed_disc_hosts += 1
    return {
        "ok": True,
        "removed_discovery": removed_discovery,
        "removed_disc_hosts": removed_disc_hosts,
    }


def get_overview_stats(tenant_id: Optional[str] = None) -> Dict[str, Any]:
    hosts = list_hosts(tenant_id=tenant_id)
    total = len(hosts)
    online = sum(1 for h in hosts if h["status"] == "online")
    offline = total - online
    avg_cpu = round(sum(h["last_cpu_pct"] for h in hosts if h["status"] == "online") / online, 1) if online else 0.0
    avg_ram = round(sum(h["last_ram_pct"] for h in hosts if h["status"] == "online") / online, 1) if online else 0.0
    avg_disk = round(sum(h["last_disk_pct"] for h in hosts if h["status"] == "online") / online, 1) if online else 0.0

    os_breakdown: Dict[str, int] = {}
    for h in hosts:
        key = h.get("os_name") or "Outro"
        os_breakdown[key] = os_breakdown.get(key, 0) + 1

    with get_conn() as conn:
        if tenant_id:
            pending_tasks = 0
            failed_tasks = 0
            total_tasks = 0
            discovered_count = 0
        else:
            pending_tasks = conn.execute("SELECT COUNT(*) FROM tasks WHERE status IN ('pending','running')").fetchone()[0]
            failed_tasks = conn.execute("SELECT COUNT(*) FROM tasks WHERE status IN ('failed','timeout')").fetchone()[0]
            total_tasks = conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0]
            discovered_count = conn.execute("SELECT COUNT(*) FROM discovery_results").fetchone()[0]

    alerts = []
    for h in hosts:
        name = h.get("alias") or h["hostname"]
        if h["status"] == "offline":
            alerts.append({"severity": "critical", "host_id": h["id"], "host_name": name, "message": "Host offline (sem heartbeat)"})
        else:
            if h["last_cpu_pct"] >= 90:
                alerts.append({"severity": "warning", "host_id": h["id"], "host_name": name, "message": f"CPU alta ({h['last_cpu_pct']:.1f}%)"})
            if h["last_ram_pct"] >= 90:
                alerts.append({"severity": "warning", "host_id": h["id"], "host_name": name, "message": f"Memória RAM crítica ({h['last_ram_pct']:.1f}%)"})
            if h["last_disk_pct"] >= 90:
                alerts.append({"severity": "warning", "host_id": h["id"], "host_name": name, "message": f"Disco quase cheio ({h['last_disk_pct']:.1f}%)"})

    return {
        "hosts_total": total,
        "hosts_online": online,
        "hosts_offline": offline,
        "avg_cpu_pct": avg_cpu,
        "avg_ram_pct": avg_ram,
        "avg_disk_pct": avg_disk,
        "pending_tasks": pending_tasks,
        "failed_tasks": failed_tasks,
        "total_tasks": total_tasks,
        "discovered_count": discovered_count,
        "os_breakdown": os_breakdown,
        "alerts": alerts[:20],
        "offline_threshold_seconds": HOST_OFFLINE_THRESHOLD_SECONDS,
    }


# -----------------------------
# Gestão de Ativos (ITAM) — conforme prints
# -----------------------------

EDITABLE_ASSET_FIELDS = [
    "alias", "situacao", "classe", "patrimonio", "codigo_qr", "codigo_barras", "codigo_rfid",
    "local_nome", "group_name", "departamento", "subdepartamento", "pessoa", "vinculo",
    "responsavel", "local_fisico", "asset_status", "observacoes",
    "data_compra", "nota_fiscal", "valor_compra", "custo_anual", "meses_depreciacao",
    "residuo", "data_garantia", "garantia_estendida",
]

FIELD_LABELS_PT = {
    "alias": "Nome/Apelido",
    "situacao": "Situação",
    "classe": "Classe",
    "patrimonio": "Patrimônio",
    "codigo_qr": "Código QR",
    "codigo_barras": "Código de barras",
    "codigo_rfid": "Código RFID",
    "local_nome": "Local",
    "group_name": "Grupo",
    "departamento": "Departamento",
    "subdepartamento": "Subdepartamento",
    "pessoa": "Pessoa",
    "vinculo": "Vínculo",
    "responsavel": "Responsável",
    "local_fisico": "Local Físico (Cidade)",
    "asset_status": "Status",
    "observacoes": "Observações",
    "data_compra": "Data de compra",
    "nota_fiscal": "Nota fiscal",
    "valor_compra": "Valor de compra",
    "custo_anual": "Custo anual",
    "meses_depreciacao": "Meses depreciação",
    "residuo": "Resíduo",
    "data_garantia": "Data de garantia",
    "garantia_estendida": "Garantia estendida",
}


def compute_performance_label(cpu_pct: float, ram_pct: float, disk_pct: float) -> str:
    if cpu_pct >= 85 or ram_pct >= 90 or disk_pct >= 95:
        return "3-Crítico"
    if cpu_pct >= 65 or ram_pct >= 75 or disk_pct >= 85:
        return "2-Sobrecarregado"
    return "1-Adequado"


def update_host_asset(host_id: str, changes: Dict[str, Any], autor: str = "Administrador") -> Optional[Dict[str, Any]]:
    now = time.time()
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM hosts WHERE id = ?", (host_id,)).fetchone()
        if not row:
            return None
        current = dict(row)
        updates: List[str] = []
        params: List[Any] = []
        history_entries: List[tuple] = []

        for field in EDITABLE_ASSET_FIELDS:
            if field not in changes:
                continue
            new_val = changes[field]
            if new_val is None:
                continue
            if field == "meses_depreciacao":
                try:
                    new_val = int(new_val)
                except Exception:
                    continue
            else:
                new_val = str(new_val).strip()

            old_val = current.get(field)
            old_cmp = "" if old_val is None else str(old_val).strip()
            new_cmp = str(new_val).strip()
            if old_cmp != new_cmp:
                updates.append(f"{field} = ?")
                params.append(new_val)
                history_entries.append((host_id, FIELD_LABELS_PT.get(field, field), old_cmp, new_cmp, autor, now))

        # Mantém group_name e local_nome alinhados se apenas um foi alterado
        if "local_nome" in changes and changes.get("local_nome") and "group_name" not in changes:
            updates.append("group_name = ?")
            params.append(str(changes["local_nome"]).strip())

        if updates:
            params.append(host_id)
            conn.execute(f"UPDATE hosts SET {', '.join(updates)} WHERE id = ?", params)
            conn.executemany(
                "INSERT INTO host_history (host_id, campo, valor_anterior, valor_novo, autor, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                history_entries,
            )

        updated_row = conn.execute("SELECT * FROM hosts WHERE id = ?", (host_id,)).fetchone()
        return _format_host(updated_row, now, include_inventory=True)


def list_occurrences(host_id: Optional[str] = None, limit: int = 200) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        if host_id:
            rows = conn.execute(
                """
                SELECT o.*, COALESCE(h.alias, h.hostname, o.host_id) AS host_name
                FROM occurrences o
                LEFT JOIN hosts h ON h.id = o.host_id
                WHERE o.host_id = ?
                ORDER BY o.created_at DESC
                LIMIT ?
                """,
                (host_id, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT o.*, COALESCE(h.alias, h.hostname, o.host_id) AS host_name
                FROM occurrences o
                LEFT JOIN hosts h ON h.id = o.host_id
                ORDER BY o.created_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]


def create_occurrences(host_ids: List[str], tipo: str, titulo: str, descricao: str = "", autor: str = "Administrador") -> int:
    now = time.time()
    count = 0
    with get_conn() as conn:
        for hid in host_ids:
            exists = conn.execute("SELECT 1 FROM hosts WHERE id = ?", (hid,)).fetchone()
            if not exists:
                continue
            conn.execute(
                "INSERT INTO occurrences (host_id, tipo, titulo, descricao, autor, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (hid, tipo.strip() or "Informação", titulo.strip(), descricao.strip(), autor.strip() or "Administrador", now),
            )
            count += 1
    return count


def get_host_history(host_id: str, limit: int = 100) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM host_history WHERE host_id = ? ORDER BY created_at DESC LIMIT ?",
            (host_id, limit),
        ).fetchall()
        return [dict(r) for r in rows]


FREE_OR_SYSTEM_SOFTWARE_PATTERNS = (
    "7-zip", "python", "git ", "vlc", "google chrome", "mozilla firefox", "microsoft edge",
    "node.js", "visual studio code", "notepad++", "putty", "winscp", "filezilla",
    "adobe acrobat reader", "visual c++", ".net ", "java ", "driver", "intel(", "realtek",
    "nvidia", "amd ", "microsoft update", "windows sdk", "libreoffice", "gimp", "inkscape",
    "postman", "wireshark", "openvpn", "tailscale", "anydesk", "teamviewer", "zoom",
    "spotify", "discord", "whatsapp", "telegram", "slack", "obs studio", "audacity",
    "winrar", "curl", "ffmpeg", "defender", "webview2", "onenote", "teams", "msteams",
    "powershell", "windows terminal", "wsl", "docker", "xampp", "mysql", "postgresql",
    "sqlite", "dbeaver", "keepass", "bitwarden", "ublock", "ccleaner", "hwmonitor",
    "cpu-z", "gpu-z", "directx", "vulkan", "openal", "bonsoir", "bonjour",
)


def _auto_classify_software_license(name: str, publisher: str, source: str = "") -> tuple:
    """
    Infere automaticamente se um software é gratuito/open-source/sistema (licenciado=1)
    ou comercial/não verificado (licenciado=0, classificacao='Não gerenciado').
    """
    blob = f"{name} {publisher}".lower()
    if source in ("apt", "rpm", "snap", "flatpak"):
        return ("Grátis / Open Source", 1)
    if any(k in blob for k in FREE_OR_SYSTEM_SOFTWARE_PATTERNS):
        return ("Grátis / Sistema", 1)
    if "microsoft" in blob and any(k in blob for k in ("redistributable", "runtime", "framework", "windows", "edge", "teams", "store", "photos", "calc", "terminal", "paint", "notepad")):
        return ("Sistema / Gratuito", 1)
    if source == "appx" and any(k in blob for k in ("microsoft.", "windows.", "realtek", "intel", "nvidia", "dell", "acer", "hp", "lenovo")):
        return ("Sistema / Gratuito", 1)
    return ("Não gerenciado", 0)


def sync_host_software_meta(host_id: str, software_list: List[Dict[str, Any]]) -> None:
    if not software_list:
        return
    today = time.strftime("%d/%m/%Y")
    dedup: Dict[str, tuple] = {}
    for sw in software_list:
        if not isinstance(sw, dict):
            continue
        name = str(sw.get("name") or "").replace("\x00", "").strip()
        if not name:
            continue
        version = str(sw.get("version") or "").replace("\x00", "").strip()
        publisher = str(sw.get("publisher") or "").replace("\x00", "").strip()
        install_date = str(sw.get("install_date") or "").replace("\x00", "").strip()
        source = str(sw.get("source") or "").replace("\x00", "").strip().lower()
        auto_class, auto_lic = _auto_classify_software_license(name, publisher, source)
        dedup[name] = (host_id, name, version, publisher, auto_class, auto_lic, install_date, today)

    rows = list(dedup.values())
    if not rows:
        return

    chunk_size = 100
    with get_conn() as conn:
        for i in range(0, len(rows), chunk_size):
            chunk = rows[i : i + chunk_size]
            placeholders = ", ".join(["(?, ?, ?, ?, ?, ?, ?, ?)"] * len(chunk))
            flat_params: List[Any] = []
            for r in chunk:
                flat_params.extend(r)
            conn.execute(
                f"""
                INSERT INTO host_software_meta (
                    host_id, software_name, version, publisher, classificacao,
                    licenciado, data_instalacao, primeiro_inventario
                ) VALUES {placeholders}
                ON CONFLICT(host_id, software_name) DO UPDATE SET
                    version = COALESCE(NULLIF(excluded.version, ''), host_software_meta.version),
                    publisher = COALESCE(NULLIF(excluded.publisher, ''), host_software_meta.publisher),
                    data_instalacao = COALESCE(NULLIF(excluded.data_instalacao, ''), host_software_meta.data_instalacao),
                    classificacao = CASE
                        WHEN host_software_meta.classificacao IN ('', 'Não gerenciado') AND excluded.classificacao != 'Não gerenciado'
                        THEN excluded.classificacao ELSE host_software_meta.classificacao END,
                    licenciado = CASE
                        WHEN host_software_meta.licenciado = 0 AND host_software_meta.classificacao IN ('', 'Não gerenciado') AND excluded.licenciado = 1
                        THEN 1 ELSE host_software_meta.licenciado END
                """,
                flat_params,
            )


def get_host_software_enriched(host_id: str) -> List[Dict[str, Any]]:
    host = get_host(host_id)
    if not host:
        return []
    inv_sw = (host.get("inventory") or {}).get("installed_software") or []
    if inv_sw:
        sync_host_software_meta(host_id, inv_sw)
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM host_software_meta WHERE host_id = ? ORDER BY LOWER(software_name) ASC",
            (host_id,),
        ).fetchall()
        return [
            {
                **dict(r),
                "licenciado": bool(r["licenciado"]),
            }
            for r in rows
        ]


def update_software_meta(host_id: str, software_name: str, data: Dict[str, Any]) -> bool:
    allowed = ["classe", "classificacao", "nivel_uso", "pkey", "pid", "data_utilizacao", "licenciado"]
    updates = []
    params: List[Any] = []
    for k in allowed:
        if k in data and data[k] is not None:
            updates.append(f"{k} = ?")
            if k == "licenciado":
                params.append(1 if data[k] else 0)
            else:
                params.append(str(data[k]).strip())
    if not updates:
        return False
    params.extend([host_id, software_name])
    with get_conn() as conn:
        cur = conn.execute(
            f"UPDATE host_software_meta SET {', '.join(updates)} WHERE host_id = ? AND software_name = ?",
            params,
        )
        return cur.rowcount > 0


def get_host_performance(host_id: str, days: int = 90) -> Optional[Dict[str, Any]]:
    import datetime
    host = get_host(host_id)
    if not host:
        return None
    since = time.time() - (max(1, days) * 86400)
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT timestamp, cpu_pct, ram_pct, disk_pct, disk_used_gb
            FROM metrics_history
            WHERE host_id = ? AND timestamp >= ?
            ORDER BY timestamp ASC
            """,
            (host_id, since),
        ).fetchall()

    if not rows:
        avg_cpu = float(host.get("last_cpu_pct") or 0)
        avg_ram = float(host.get("last_ram_pct") or 0)
        avg_disk = float(host.get("last_disk_pct") or 0)
    else:
        avg_cpu = round(sum(r["cpu_pct"] for r in rows) / len(rows), 1)
        avg_ram = round(sum(r["ram_pct"] for r in rows) / len(rows), 1)
        avg_disk = round(sum(r["disk_pct"] for r in rows) / len(rows), 1)

    # Agregação por hora do dia (00..23)
    hour_buckets = {h: {"cpu": [], "ram": []} for h in range(24)}
    # Agregação por dia da semana (0=Domingo .. 6=Sábado)
    dow_names = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"]
    dow_buckets = {d: {"cpu": [], "ram": []} for d in range(7)}

    for r in rows:
        dt = datetime.datetime.fromtimestamp(r["timestamp"])
        hour_buckets[dt.hour]["cpu"].append(r["cpu_pct"])
        hour_buckets[dt.hour]["ram"].append(r["ram_pct"])
        # Python weekday(): Segunda=0..Domingo=6 -> ajusta para Domingo=0..Sábado=6
        dow = (dt.weekday() + 1) % 7
        dow_buckets[dow]["cpu"].append(r["cpu_pct"])
        dow_buckets[dow]["ram"].append(r["ram_pct"])

    hourly = []
    for h in range(24):
        c_list = hour_buckets[h]["cpu"]
        r_list = hour_buckets[h]["ram"]
        hourly.append({
            "label": f"{h:02d}:00",
            "cpu": round(sum(c_list) / len(c_list), 1) if c_list else 0.0,
            "ram": round(sum(r_list) / len(r_list), 1) if r_list else 0.0,
        })

    weekday = []
    for d in range(7):
        c_list = dow_buckets[d]["cpu"]
        r_list = dow_buckets[d]["ram"]
        weekday.append({
            "label": dow_names[d],
            "cpu": round(sum(c_list) / len(c_list), 1) if c_list else 0.0,
            "ram": round(sum(r_list) / len(r_list), 1) if r_list else 0.0,
        })

    perf_label = compute_performance_label(avg_cpu, avg_ram, avg_disk)
    disk_total = float(host.get("disk_total_gb") or 0)
    disk_free_pct = round(max(0.0, 100.0 - float(host.get("last_disk_pct") or 0)), 1)
    disk_free_gb = round(disk_total * (disk_free_pct / 100.0), 2)
    disk_health = float(host.get("disk_health_pct") or 100.0)

    return {
        "host_id": host_id,
        "days": days,
        "samples": len(rows),
        "performance_label": perf_label,
        "performance_desc": {
            "1-Adequado": "O desempenho do equipamento é considerado adequado.",
            "2-Sobrecarregado": "Uso elevado detectado em CPU, RAM ou disco.",
            "3-Crítico": "Equipamento operando em nível crítico de recursos.",
        }.get(perf_label, ""),
        "avg_cpu_pct": avg_cpu,
        "avg_ram_pct": avg_ram,
        "disk_free_pct": disk_free_pct,
        "disk_free_gb": disk_free_gb,
        "disk_total_gb": disk_total,
        "disk_health_pct": disk_health,
        "hourly": hourly,
        "weekday": weekday,
        "history": [dict(r) for r in rows[-60:]],
    }


# -----------------------------
# Gestão Multi-Tenant (Painel do Dono / Superadmin)
# -----------------------------


def _slugify_tenant(raw: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (raw or "").strip().lower()).strip("-")
    return s[:48] or f"tenant-{secrets.token_hex(3)}"


def _mask_url_simple(url: str) -> str:
    u = (url or "").strip()
    if not u:
        return ""
    try:
        p = urlparse(u)
        if not p.hostname:
            return "***"
        port = f":{p.port}" if p.port else ""
        return f"{p.scheme}://***@{p.hostname}{port}{p.path or ''}"
    except Exception:
        return "***"


def _format_tenant_row(d: Dict[str, Any]) -> Dict[str, Any]:
    raw_url = str(d.pop("db_url", "") or "")
    d["db_url_masked"] = _mask_url_simple(raw_url)
    d["db_mode"] = str(d.get("db_mode") or "shared")
    d["db_schema"] = str(d.get("db_schema") or "")
    d["db_status"] = str(d.get("db_status") or "ready")
    d["db_error"] = str(d.get("db_error") or "")
    d["license_token"] = str(d.get("license_token") or "")
    d["is_active"] = bool(d.get("is_active", 1))
    return d


def get_tenant(tenant_id: str) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM tenants WHERE id = ?", (tenant_id,)).fetchone()
    if not row:
        return None
    return _format_tenant_row(dict(row))


def get_tenant_raw_db_url(tenant_id: str) -> str:
    with get_conn() as conn:
        row = conn.execute("SELECT db_url FROM tenants WHERE id = ?", (tenant_id,)).fetchone()
    return str(row["db_url"] or "") if row else ""


def get_tenant_by_agent_token(token: str) -> Optional[Dict[str, Any]]:
    tok = (token or "").strip()
    if not tok:
        return None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM tenants WHERE agent_token = ? AND COALESCE(is_active, 1) = 1 LIMIT 1",
            (tok,),
        ).fetchone()
    if not row:
        return None
    return _format_tenant_row(dict(row))


def update_tenant_db_and_license(
    tenant_id: str,
    *,
    db_mode: Optional[str] = None,
    db_url: Optional[str] = None,
    db_schema: Optional[str] = None,
    db_status: Optional[str] = None,
    db_error: Optional[str] = None,
    db_provisioned_at: Optional[float] = None,
    license_token: Optional[str] = None,
    license_expires_at: Optional[float] = None,
    license_issued_at: Optional[float] = None,
) -> Optional[Dict[str, Any]]:
    updates: List[str] = []
    params: List[Any] = []
    for col, val in (
        ("db_mode", db_mode),
        ("db_url", db_url),
        ("db_schema", db_schema),
        ("db_status", db_status),
        ("db_error", db_error),
        ("db_provisioned_at", db_provisioned_at),
        ("license_token", license_token),
        ("license_expires_at", license_expires_at),
        ("license_issued_at", license_issued_at),
    ):
        if val is not None:
            updates.append(f"{col} = ?")
            params.append(val)
    if updates:
        params.append(tenant_id)
        with get_conn() as conn:
            conn.execute(f"UPDATE tenants SET {', '.join(updates)} WHERE id = ?", tuple(params))
    return get_tenant(tenant_id)


def list_tenants() -> List[Dict[str, Any]]:
    now = time.time()
    with get_conn() as conn:
        t_rows = conn.execute("SELECT * FROM tenants ORDER BY created_at ASC").fetchall()
        sub_rows = conn.execute(
            """
            SELECT s.*, p.name AS plan_name, p.price_cents, p.billing_cycle, p.limits_json
            FROM subscriptions s
            JOIN plans p ON p.id = s.plan_id
            ORDER BY s.updated_at DESC
            """
        ).fetchall()
        host_counts_rows = conn.execute(
            "SELECT COALESCE(tenant_id, 'default') AS tid, COUNT(*) AS cnt FROM hosts GROUP BY COALESCE(tenant_id, 'default')"
        ).fetchall()
        user_counts_rows = conn.execute(
            "SELECT tenant_id AS tid, COUNT(*) AS cnt FROM tenant_users GROUP BY tenant_id"
        ).fetchall()

    latest_sub: Dict[str, Dict[str, Any]] = {}
    for sr in sub_rows:
        tid = sr["tenant_id"]
        if tid not in latest_sub:
            sd = dict(sr)
            try:
                sd["limits"] = json.loads(sd.pop("limits_json", "{}") or "{}")
            except Exception:
                sd["limits"] = {}
            latest_sub[tid] = sd

    host_counts = {r["tid"]: int(r["cnt"]) for r in host_counts_rows}
    user_counts = {r["tid"]: int(r["cnt"]) for r in user_counts_rows}

    import addons
    try:
        addons_summary = addons.get_all_tenants_addons_summary(host_counts)
    except Exception:
        addons_summary = {}

    out: List[Dict[str, Any]] = []
    for r in t_rows:
        d = _format_tenant_row(dict(r))
        tid = d["id"]
        sub = latest_sub.get(tid)
        d["hosts_count"] = host_counts.get(tid, 0)
        d["users_count"] = user_counts.get(tid, 0)
        add_info = addons_summary.get(tid) or {}
        d["enabled_addons"] = list(add_info.get("enabled_addons") or [])
        d["addons_count"] = int(add_info.get("addons_count") or 0)
        d["addons_monthly_cents"] = int(add_info.get("addons_monthly_cents") or 0)
        if sub:
            period_end = float(sub.get("current_period_end") or 0)
            grace_days = int(sub.get("grace_period_days") or 5)
            d["subscription"] = sub
            d["plan_id"] = sub.get("plan_id") or ""
            d["plan_name"] = sub.get("plan_name") or ""
            d["price_cents"] = int(sub.get("price_cents") or 0)
            d["billing_cycle"] = sub.get("billing_cycle") or "monthly"
            d["subscription_status"] = sub.get("status") or "canceled"
            d["current_period_end"] = period_end
            d["days_remaining"] = max(0, int((period_end - now + 86399) // 86400)) if period_end > now else 0
            d["max_assets"] = int((sub.get("limits") or {}).get("max_assets", -1))
            d["in_grace_period"] = bool(
                sub.get("status") == "past_due" and now <= period_end + grace_days * 86400
            )
        else:
            d["subscription"] = None
            d["plan_id"] = ""
            d["plan_name"] = "Sem plano"
            d["price_cents"] = 0
            d["billing_cycle"] = ""
            d["subscription_status"] = "none"
            d["current_period_end"] = 0
            d["days_remaining"] = 0
            d["max_assets"] = 0
            d["in_grace_period"] = False
        out.append(d)
    return out


def create_tenant(
    name: str,
    slug: str = "",
    document: str = "",
    email: str = "",
    agent_token: str = "",
    notes: str = "",
    is_active: bool = True,
) -> Dict[str, Any]:
    clean_name = (name or "").strip()
    if not clean_name:
        raise ValueError("Nome do tenant é obrigatório.")
    clean_slug = _slugify_tenant(slug or clean_name)
    tid = f"ten_{clean_slug}"
    tok = (agent_token or "").strip() or f"sg_{secrets.token_hex(12)}"
    now = time.time()

    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM tenants WHERE id = ? OR slug = ?", (tid, clean_slug)).fetchone():
            suffix = secrets.token_hex(2)
            clean_slug = f"{clean_slug[:42]}-{suffix}"
            tid = f"ten_{clean_slug}"
        if conn.execute("SELECT 1 FROM tenants WHERE agent_token = ?", (tok,)).fetchone():
            raise ValueError("Já existe outro tenant usando esse token de agente.")
        conn.execute(
            """
            INSERT INTO tenants (id, name, slug, document, email, agent_token, is_active, notes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                tid,
                clean_name,
                clean_slug,
                (document or "").strip(),
                (email or "").strip(),
                tok,
                1 if is_active else 0,
                (notes or "").strip(),
                now,
            ),
        )
    return get_tenant(tid) or {"id": tid, "name": clean_name, "slug": clean_slug, "agent_token": tok}


def update_tenant(
    tenant_id: str,
    name: Optional[str] = None,
    document: Optional[str] = None,
    email: Optional[str] = None,
    notes: Optional[str] = None,
    is_active: Optional[bool] = None,
    rotate_token: bool = False,
) -> Optional[Dict[str, Any]]:
    if rotate_token:
        retire_agent_token(current_agent_token(tenant_id), tenant_id)
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM tenants WHERE id = ?", (tenant_id,)).fetchone()
        if not row:
            return None
        updates: List[str] = []
        params: List[Any] = []
        if name is not None and name.strip():
            updates.append("name = ?")
            params.append(name.strip())
        if document is not None:
            updates.append("document = ?")
            params.append(document.strip())
        if email is not None:
            updates.append("email = ?")
            params.append(email.strip())
        if notes is not None:
            updates.append("notes = ?")
            params.append(notes.strip())
        if is_active is not None:
            updates.append("is_active = ?")
            params.append(1 if is_active else 0)
        if rotate_token:
            new_tok = f"sg_{secrets.token_hex(12)}"
            updates.append("agent_token = ?")
            params.append(new_tok)
        if updates:
            params.append(tenant_id)
            conn.execute(f"UPDATE tenants SET {', '.join(updates)} WHERE id = ?", tuple(params))
    return get_tenant(tenant_id)


def delete_tenant(tenant_id: str) -> bool:
    if tenant_id == "default":
        raise ValueError("Não é possível excluir o tenant principal (default).")
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM tenants WHERE id = ?", (tenant_id,))
        conn.execute("UPDATE hosts SET tenant_id = 'default' WHERE tenant_id = ?", (tenant_id,))
    return bool(cur.rowcount)


def host_belongs_to_tenant(host_id: str, tenant_id: str) -> bool:
    with get_conn() as conn:
        row = conn.execute("SELECT tenant_id FROM hosts WHERE id = ?", (host_id,)).fetchone()
    return bool(row) and (row["tenant_id"] or "default") == tenant_id


def set_host_tenant(host_id: str, tenant_id: str) -> None:
    if not host_id or not tenant_id:
        return
    with get_conn() as conn:
        conn.execute(
            "UPDATE hosts SET tenant_id = ? WHERE id = ?",
            (tenant_id, host_id),
        )


def update_tenant_user_password(user_id: Any, password_hash: str) -> None:
    with get_conn() as conn:
        conn.execute("UPDATE tenant_users SET password_hash = ? WHERE id = ?", (password_hash, user_id))


def get_tenant_user_by_username(username: str) -> Optional[Dict[str, Any]]:
    uname = (username or "").strip().lower()
    if not uname:
        return None
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT u.*, t.name AS tenant_name, t.is_active AS tenant_active
            FROM tenant_users u
            JOIN tenants t ON t.id = u.tenant_id
            WHERE LOWER(u.username) = ?
            LIMIT 1
            """,
            (uname,),
        ).fetchone()
    if not row:
        return None
    d = dict(row)
    d["is_active"] = bool(d.get("is_active", 1))
    d["tenant_active"] = bool(d.get("tenant_active", 1))
    return d


def list_tenant_users(tenant_id: Optional[str] = None) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        if tenant_id:
            rows = conn.execute(
                "SELECT id, username, tenant_id, role, email, is_active, created_at, last_login_at FROM tenant_users WHERE tenant_id = ? ORDER BY created_at ASC",
                (tenant_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, username, tenant_id, role, email, is_active, created_at, last_login_at FROM tenant_users ORDER BY created_at ASC"
            ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["is_active"] = bool(d.get("is_active", 1))
        out.append(d)
    return out


def create_tenant_user(
    username: str,
    password_hash: str,
    tenant_id: str,
    role: str = "tenant_admin",
    email: str = "",
) -> Dict[str, Any]:
    clean_user = (username or "").strip()
    if len(clean_user) < 3:
        raise ValueError("Usuário deve ter pelo menos 3 caracteres.")
    if role not in ("tenant_admin", "superadmin"):
        role = "tenant_admin"
    uid = f"usr_{secrets.token_hex(6)}"
    now = time.time()
    with get_conn() as conn:
        if not conn.execute("SELECT 1 FROM tenants WHERE id = ?", (tenant_id,)).fetchone():
            raise ValueError("Tenant não encontrado.")
        if conn.execute("SELECT 1 FROM tenant_users WHERE LOWER(username) = ?", (clean_user.lower(),)).fetchone():
            raise ValueError(f"O usuário '{clean_user}' já existe.")
        conn.execute(
            """
            INSERT INTO tenant_users (id, username, password_hash, tenant_id, role, email, is_active, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 1, ?)
            """,
            (uid, clean_user, password_hash, tenant_id, role, (email or "").strip(), now),
        )
    return {
        "id": uid,
        "username": clean_user,
        "tenant_id": tenant_id,
        "role": role,
        "email": (email or "").strip(),
        "is_active": True,
        "created_at": now,
        "last_login_at": None,
    }


def delete_tenant_user(user_id: str) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM tenant_users WHERE id = ?", (user_id,))
    return bool(cur.rowcount)


def touch_tenant_user_login(user_id: str) -> None:
    with get_conn() as conn:
        conn.execute("UPDATE tenant_users SET last_login_at = ? WHERE id = ?", (time.time(), user_id))


