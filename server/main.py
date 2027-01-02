"""
SonarGrid - Servidor Central de Monitoramento e Automação de Rede Local.
Inspirado no Zabbix, com foco em laboratórios/redes locais de alunos.
"""

import hmac
import html as _html
import json
import os
import secrets
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs, quote

from fastapi import Body, Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import addons
import auth
import billing
import database as db
import discovery
import tenant_db
import vendor_versions

BASE_DIR = Path(__file__).parent
STATIC_DIR = BASE_DIR / "static"
AGENT_DIR = BASE_DIR.parent / "agent"
MSI_LOCAL_PATH = BASE_DIR.parent / "installer" / "windows" / "dist" / "SonarGridAgent.msi"
MSI_GITHUB_RELEASE_URL = os.environ.get(
    "SONARGRID_MSI_URL",
    "https://github.com/maicomthiago-lang/SonarGrid/releases/latest/download/SonarGridAgent.msi",
)
APK_LOCAL_PATH = BASE_DIR.parent / "agent-android" / "SonarGridAgent.apk"
APK_GITHUB_RELEASE_URL = os.environ.get(
    "SONARGRID_APK_URL",
    "https://github.com/maicomthiago-lang/SonarGrid/releases/latest/download/SonarGridAgent.apk",
)

# v1: Foco em inventário e descoberta de rede (execução remota desabilitada por padrão no SaaS)
ENABLE_REMOTE_TASKS = os.environ.get("SONARGRID_ENABLE_REMOTE_TASKS", "false").strip().lower() in ("1", "true", "yes")

APP_VERSION = "3.4.24"

# Documentação interativa expõe todo o mapa da API: só ligada sob pedido (SONARGRID_ENABLE_DOCS=1)
_DOCS_ON = (os.environ.get("SONARGRID_ENABLE_DOCS") or "").strip().lower() in ("1", "true", "yes")
app = FastAPI(
    title="SonarGrid API",
    version=APP_VERSION,
    docs_url="/docs" if _DOCS_ON else None,
    redoc_url="/redoc" if _DOCS_ON else None,
    openapi_url="/openapi.json" if _DOCS_ON else None,
)

# CORS: o console é servido na mesma origem e os agentes não usam navegador,
# então nenhuma origem externa é liberada por padrão (configurável via env).
_cors_origins = [o.strip() for o in (os.environ.get("SONARGRID_CORS_ORIGINS") or "").split(",") if o.strip()]
if _cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Content-Type", "X-Agent-Token", "X-Tenant-Id"],
    )

BILLING_EXEMPT_PREFIXES = (
    "/api/health",
    "/api/config",
    "/api/auth",
    "/api/billing",
    "/api/webhooks",
    "/api/agent",
    "/api/settings",
    "/api/license",
    "/api/public/",
)

# Rotas da API acessíveis sem sessão do console (agentes usam X-Agent-Token próprio)
AUTH_PUBLIC_PREFIXES = (
    "/api/health",
    "/api/auth/",
    "/api/webhooks/",
    "/api/license/",
    "/api/public/",
    "/api/agent/heartbeat",
    "/api/agent/discovery",
    "/api/agent/tickets",
    "/api/agent/tasks/",
    "/api/agent/latest",
)

MAX_BODY_BYTES = int(os.environ.get("SONARGRID_MAX_BODY_BYTES", str(8 * 1024 * 1024)))


@app.middleware("http")
async def subscription_gate_middleware(request: Request, call_next):
    path = request.url.path
    if (
        request.method != "OPTIONS"
        and path.startswith("/api/")
        and not path.startswith(BILLING_EXEMPT_PREFIXES)
        and not path.startswith("/api/admin/")
    ):
        if getattr(request.state, "user", None):
            if getattr(request.state, "role", None) == "superadmin":
                return await call_next(request)
            tenant_id = (
                getattr(request.state, "tenant_id", None)
                or request.headers.get("x-tenant-id", "default").strip()
                or "default"
            )
        else:
            sess = auth.validate_session_info(request.cookies.get(auth.SESSION_COOKIE))
            if sess and sess.get("role") == "superadmin":
                return await call_next(request)
            tenant_id = (
                (sess.get("tenant_id") if sess else None)
                or request.headers.get("x-tenant-id", "default").strip()
                or "default"
            )
        access = billing.evaluate_subscription_access(tenant_id, use_cache=True)
        if not access["allowed"]:
            return JSONResponse(
                status_code=402,
                content={
                    "detail": access["message"],
                    "code": "PAYMENT_REQUIRED",
                    "status": access["status"],
                    "in_grace_period": access["in_grace_period"],
                },
            )
    return await call_next(request)


@app.middleware("http")
async def console_auth_middleware(request: Request, call_next):
    path = request.url.path
    if (
        request.method != "OPTIONS"
        and path.startswith("/api/")
        and not path.startswith(AUTH_PUBLIC_PREFIXES)
        and auth.is_auth_enforced()
    ):
        sess = auth.validate_session_info(request.cookies.get(auth.SESSION_COOKIE))
        if not sess:
            return JSONResponse(
                status_code=401,
                content={
                    "detail": "Sessão expirada ou não autenticada. Faça login no console.",
                    "code": "AUTH_REQUIRED",
                    "setup_required": auth.setup_required(),
                },
            )
        request.state.user = sess["username"]
        request.state.role = sess["role"]
        request.state.tenant_id = sess["tenant_id"]
    else:
        request.state.role = "superadmin"
        request.state.tenant_id = request.headers.get("x-tenant-id", "default").strip() or "default"
    return await call_next(request)


@app.middleware("http")
async def security_middleware(request: Request, call_next):
    cl = request.headers.get("content-length")
    if cl and cl.isdigit() and int(cl) > MAX_BODY_BYTES:
        return JSONResponse(status_code=413, content={"detail": "Requisição muito grande."})
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    response.headers.setdefault(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; "
        "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; "
        "form-action 'self'; upgrade-insecure-requests",
    )
    if request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    if proto == "https":
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    return response


@app.middleware("http")
async def rate_limit_middleware(request: Request, call_next):
    path = request.url.path
    if request.method != "OPTIONS" and path.startswith("/api/"):
        import ratelimit as rl

        fallback_host = request.client.host if request.client else "unknown"
        client_ip = rl.extract_client_ip(request.headers, fallback_host=fallback_host)
        allowed, limit, remaining, retry_after, tier = rl.check_rate_limit(path, client_ip)
        if not allowed:
            return JSONResponse(
                status_code=429,
                content={
                    "detail": "Muitas requisições. Tente novamente em instantes.",
                    "code": "RATE_LIMITED",
                    "tier": tier,
                    "retry_after": retry_after,
                },
                headers={
                    "X-RateLimit-Limit": str(limit),
                    "X-RateLimit-Remaining": "0",
                    "Retry-After": str(retry_after),
                },
            )
        response = await call_next(request)
        if tier != "exempt":
            response.headers.setdefault("X-RateLimit-Limit", str(limit))
            response.headers.setdefault("X-RateLimit-Remaining", str(remaining))
        return response
    return await call_next(request)


# Estado em memória para acompanhar scan ativo
_scan_lock = threading.Lock()
_scan_running = False

TASK_TEMPLATES = [
    {
        "id": "sys_update_linux",
        "name": "Atualizar sistema (Linux / apt)",
        "os": "linux",
        "shell": "bash",
        "description": "Atualiza a lista de pacotes e aplica upgrades não interativos.",
        "command": "sudo DEBIAN_FRONTEND=noninteractive apt-get update && sudo DEBIAN_FRONTEND=noninteractive apt-get upgrade -y",
    },
    {
        "id": "install_pkg_linux",
        "name": "Instalar pacote / subsistema (Linux / apt)",
        "os": "linux",
        "shell": "bash",
        "description": "Substitua <pacote> pelo software desejado (ex: htop, git, python3-venv).",
        "command": "sudo DEBIAN_FRONTEND=noninteractive apt-get update && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y <pacote>",
    },
    {
        "id": "check_services_linux",
        "name": "Listar serviços ativos (Linux)",
        "os": "linux",
        "shell": "bash",
        "description": "Exibe os serviços systemd em execução.",
        "command": "systemctl list-units --type=service --state=running --no-pager | head -n 40",
    },
    {
        "id": "sys_update_win",
        "name": "Atualizar pacotes (Windows / winget)",
        "os": "windows",
        "shell": "powershell",
        "description": "Lista e atualiza pacotes instalados via winget.",
        "command": "winget upgrade --all --accept-source-agreements --accept-package-agreements",
    },
    {
        "id": "install_pkg_win",
        "name": "Instalar pacote / subsistema (Windows / winget)",
        "os": "windows",
        "shell": "powershell",
        "description": "Substitua <ID-DO-PACOTE> (ex: Git.Git, Python.Python.3.12, 7zip.7zip).",
        "command": "winget install --id <ID-DO-PACOTE> -e --accept-source-agreements --accept-package-agreements",
    },
    {
        "id": "check_services_win",
        "name": "Listar serviços em execução (Windows)",
        "os": "windows",
        "shell": "powershell",
        "description": "Exibe os 30 primeiros serviços ativos no host.",
        "command": "Get-Service | Where-Object {$_.Status -eq 'Running'} | Select-Object -First 30 Name, DisplayName | Format-Table -AutoSize",
    },
    {
        "id": "network_diag",
        "name": "Diagnóstico rápido de rede (Multi-SO)",
        "os": "all",
        "shell": "auto",
        "description": "Mostra informações básicas de rede e IP ativo.",
        "command": "python3 -c \"import socket, platform; print('Host:', socket.gethostname()); print('SO:', platform.platform())\" 2>/dev/null || hostname",
    },
]


def _setup_key() -> str:
    """Segredo exigido no primeiro acesso: SONARGRID_SETUP_KEY ou, na falta dela, o token do agente."""
    return (os.environ.get("SONARGRID_SETUP_KEY") or "").strip() or db.get_agent_token()


@app.on_event("startup")
def on_startup() -> None:
    db.init_db()
    if auth.setup_required() and not (
        os.environ.get("SONARGRID_SETUP_KEY") or os.environ.get("SONARGRID_AGENT_TOKEN")
    ):
        print(f"[SonarGrid] Primeiro acesso. Chave de instalação: {db.get_agent_token()}", flush=True)


_AGENT_TOKEN_CACHE: Dict[str, Any] = {"value": None, "ts": 0.0}
_AGENT_TOKEN_TTL = 30.0


def _cached_agent_token() -> str:
    now = time.time()
    if _AGENT_TOKEN_CACHE["value"] is None or now - _AGENT_TOKEN_CACHE["ts"] > _AGENT_TOKEN_TTL:
        _AGENT_TOKEN_CACHE["value"] = db.get_agent_token()
        _AGENT_TOKEN_CACHE["ts"] = now
    return _AGENT_TOKEN_CACHE["value"] or ""


def verify_agent_token(request: Request, x_agent_token: Optional[str] = Header(default=None)) -> None:
    expected = _cached_agent_token()
    provided = (x_agent_token or "").strip()
    request.state.agent_token = provided
    request.state.agent_token_retired = False
    # Token substituído só é aceito no heartbeat, para o agente receber o atual
    if provided and request.url.path == "/api/agent/heartbeat":
        old_tenant = db.find_retired_token(provided)
        if old_tenant and not db.get_tenant_by_agent_token(provided):
            request.state.agent_tenant_id = old_tenant
            request.state.agent_token_retired = True
            return
    if provided:
        t = db.get_tenant_by_agent_token(provided)
        if t:
            request.state.agent_tenant_id = t["id"]
            return
    if not expected:
        request.state.agent_tenant_id = request.headers.get("x-tenant-id", "default").strip() or "default"
        return
    if not provided or not hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8")):
        # Token pode ter sido rotacionado em outra instância: revalida sem cache uma vez
        _AGENT_TOKEN_CACHE["value"] = None
        fresh = _cached_agent_token()
        if not provided or not fresh or not hmac.compare_digest(provided.encode("utf-8"), fresh.encode("utf-8")):
            raise HTTPException(status_code=401, detail="Token do agente inválido ou ausente.")
    request.state.agent_tenant_id = request.headers.get("x-tenant-id", "default").strip() or "default"


def _require_superadmin(request: Request) -> None:
    if auth.is_auth_disabled() or not auth.is_auth_enforced():
        return
    role = getattr(request.state, "role", None)
    if role != "superadmin":
        raise HTTPException(status_code=403, detail="Acesso restrito ao administrador do software.")


TOKEN_SYNC_WINDOW_SECONDS = 7 * 86400


def _request_token_sync(hosts: List[Dict[str, Any]]) -> None:
    now = str(time.time())
    for h in hosts:
        db.set_setting(f"token_sync_{h['id']}", now)


def _token_sync_for(request: Request, host_id: str, agent_version: str, update_info: Dict[str, Any]) -> Dict[str, Any]:
    """Token atual da organização DO HOST (nunca a de quem clicou), se houver pedido e divergência."""
    requested = float(db.get_setting(f"token_sync_{host_id}", "0") or 0)
    if not requested or time.time() - requested > TOKEN_SYNC_WINDOW_SECONDS:
        return {}
    host = db.get_host(host_id)
    if not host:
        return {}
    expected = db.current_agent_token(host.get("tenant_id") or "default")
    presented = getattr(request.state, "agent_token", "")
    if not expected:
        return {}
    if hmac.compare_digest(presented.encode("utf-8"), expected.encode("utf-8")):
        db.set_setting(f"token_sync_{host_id}", "0")
        return {}
    after = update_info.get("latest_version") if update_info.get("available") else agent_version
    return {"token": expected, "apply_after_version": after or agent_version}


def _assert_agent_host(request: Request, host_id: str) -> None:
    """Token de um cliente só alcança hosts do próprio cliente (o token principal é do dono)."""
    tenant_id = getattr(request.state, "agent_tenant_id", None) or "default"
    if tenant_id != "default" and not db.host_belongs_to_tenant(host_id, tenant_id):
        raise HTTPException(status_code=403, detail="Host não pertence a esta organização.")


def _assert_host_access(request: Request, host_id: str) -> Dict[str, Any]:
    host = db.get_host(host_id)
    if not host:
        raise HTTPException(status_code=404, detail="Host não encontrado.")
    if auth.is_auth_disabled() or not auth.is_auth_enforced():
        return host
    role = getattr(request.state, "role", "superadmin")
    if role != "superadmin":
        user_tenant = getattr(request.state, "tenant_id", "default")
        host_tenant = (host.get("tenant_id") or "default").strip() or "default"
        if host_tenant != user_tenant:
            raise HTTPException(status_code=404, detail="Host não encontrado.")
    return host


# -----------------------------
# Autenticação do console
# -----------------------------


class LoginPayload(BaseModel):
    username: str = Field(default="admin", max_length=64)
    password: str = Field(..., min_length=1, max_length=256)


class SetupPayload(BaseModel):
    username: str = Field(default="admin", min_length=3, max_length=64)
    password: str = Field(..., min_length=auth.MIN_PASSWORD_LEN, max_length=256)
    agent_token: str = Field(..., min_length=1, max_length=256)


class ChangePasswordPayload(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=256)
    new_password: str = Field(..., min_length=auth.MIN_PASSWORD_LEN, max_length=256)


def _client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _set_session_cookie(
    request: Request,
    response: JSONResponse,
    username: str,
    role: str = "superadmin",
    tenant_id: str = "default",
) -> None:
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    response.set_cookie(
        auth.SESSION_COOKIE,
        auth.create_session_token(username, role=role, tenant_id=tenant_id),
        max_age=auth.SESSION_TTL_SECONDS,
        httponly=True,
        secure=(proto == "https"),
        samesite="strict",
        path="/",
    )


@app.get("/api/auth/status")
def api_auth_status(request: Request):
    if auth.is_auth_disabled():
        return {
            "authenticated": True,
            "enforced": False,
            "setup_required": False,
            "username": "admin",
            "role": "superadmin",
            "is_superadmin": True,
            "tenant_id": "default",
            "tenant_name": "SonarGrid (Principal)",
            "auth_disabled": True,
        }
    enforced = auth.is_auth_enforced()
    sess = auth.validate_session_info(request.cookies.get(auth.SESSION_COOKIE))
    role = sess["role"] if sess else ("superadmin" if not enforced else "")
    tenant_id = sess["tenant_id"] if sess else "default"
    t = db.get_tenant(tenant_id) if tenant_id else None
    tenant_name = t["name"] if t else tenant_id
    return {
        "authenticated": bool(sess) if enforced else True,
        "has_session": bool(sess),
        "enforced": enforced,
        "setup_required": auth.setup_required(),
        "username": sess["username"] if sess else auth.admin_username(),
        "role": role,
        "is_superadmin": (role == "superadmin") if enforced else True,
        "tenant_id": tenant_id,
        "tenant_name": tenant_name,
        "auth_disabled": False,
    }


@app.post("/api/auth/setup")
def api_auth_setup(payload: SetupPayload, request: Request):
    if not auth.setup_required():
        raise HTTPException(status_code=409, detail="O administrador já foi configurado. Use o login.")
    ip = _client_ip(request)
    limited, retry = auth.rate_limited(ip)
    if limited:
        raise HTTPException(status_code=429, detail=f"Muitas tentativas. Aguarde {retry}s.")
    expected = _setup_key()
    if not expected or not hmac.compare_digest(payload.agent_token.strip().encode("utf-8"), expected.encode("utf-8")):
        auth.register_failure(ip)
        raise HTTPException(status_code=403, detail="Token do agente incorreto. Use o token configurado nos instaladores.")
    auth.set_admin_password(payload.password, payload.username)
    auth.clear_failures(ip)
    resp = JSONResponse({"ok": True, "username": payload.username.strip(), "role": "superadmin", "is_superadmin": True})
    _set_session_cookie(request, resp, payload.username.strip(), role="superadmin", tenant_id="default")
    return resp


@app.post("/api/auth/login")
def api_auth_login(payload: LoginPayload, request: Request):
    if auth.setup_required():
        raise HTTPException(status_code=409, detail="Defina a senha do administrador primeiro.")
    ip = _client_ip(request)
    limited, retry = auth.rate_limited(ip)
    if limited:
        raise HTTPException(status_code=429, detail=f"Muitas tentativas de login. Aguarde {retry}s.")
    info = auth.check_credentials_info(payload.username, payload.password)
    if not info:
        auth.register_failure(ip)
        raise HTTPException(status_code=401, detail="Usuário ou senha inválidos.")
    auth.clear_failures(ip)
    resp = JSONResponse(
        {
            "ok": True,
            "username": info["username"],
            "role": info["role"],
            "tenant_id": info["tenant_id"],
            "is_superadmin": info["role"] == "superadmin",
        }
    )
    _set_session_cookie(request, resp, info["username"], role=info["role"], tenant_id=info["tenant_id"])
    return resp


@app.post("/api/auth/logout")
def api_auth_logout():
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(auth.SESSION_COOKIE, path="/")
    return resp


@app.post("/api/auth/change-password")
def api_auth_change_password(payload: ChangePasswordPayload, request: Request):
    sess = auth.validate_session_info(request.cookies.get(auth.SESSION_COOKIE))
    if not sess:
        raise HTTPException(status_code=401, detail="Faça login novamente.")
    user = sess["username"]
    is_owner = user.lower() == auth.admin_username().lower()
    if is_owner and os.environ.get("SONARGRID_ADMIN_PASSWORD"):
        raise HTTPException(status_code=400, detail="A senha é definida pela variável SONARGRID_ADMIN_PASSWORD no servidor.")
    if not auth.check_credentials(user, payload.current_password):
        raise HTTPException(status_code=401, detail="Senha atual incorreta.")
    if is_owner:
        auth.set_admin_password(payload.new_password, user)
    else:
        tu = db.get_tenant_user_by_username(user)
        if not tu:
            raise HTTPException(status_code=401, detail="Faça login novamente.")
        db.update_tenant_user_password(tu["id"], auth.hash_password(payload.new_password))
    resp = JSONResponse({"ok": True})
    _set_session_cookie(request, resp, user, role=sess["role"], tenant_id=sess["tenant_id"])
    return resp


# -----------------------------
# Modelos Pydantic
# -----------------------------


class HeartbeatPayload(BaseModel):
    host_id: str = Field(..., min_length=1, max_length=128)
    hostname: str = ""
    ip_address: str = ""
    mac_address: str = ""
    os_name: str = "Desconhecido"
    os_version: str = ""
    arch: str = ""
    cpu_model: str = ""
    cpu_cores: int = 0
    cpu_pct: float = 0.0
    ram_total_mb: float = 0.0
    ram_used_mb: float = 0.0
    ram_pct: float = 0.0
    disk_total_gb: float = 0.0
    disk_used_gb: float = 0.0
    disk_pct: float = 0.0
    net_sent_kb: float = 0.0
    net_recv_kb: float = 0.0
    uptime_seconds: float = 0.0
    agent_version: str = "2.0.0"
    group_name: Optional[str] = None
    manufacturer: str = ""
    model: str = ""
    serial_number: str = ""
    domain: str = ""
    logged_user: str = ""
    external_ip: str = ""
    software_count: int = 0
    inventory: Optional[Dict[str, Any]] = None
    tags: Optional[List[str]] = None
    extra: Optional[Dict[str, Any]] = None


class AgentDiscoveryItem(BaseModel):
    ip_address: str
    hostname: str = ""
    mac_address: str = ""
    vendor: str = ""
    model: str = ""
    serial_number: str = ""
    device_type: str = ""
    http_title: str = ""
    is_alive: bool = True
    open_ports: List[int] = Field(default_factory=list)
    latency_ms: Optional[float] = None


class AgentDiscoveryPayload(BaseModel):
    host_id: str = Field(..., min_length=1, max_length=128)
    subnet: str = ""
    devices: List[AgentDiscoveryItem] = Field(default_factory=list)
    scan_request_id: Optional[str] = None
    error_msg: Optional[str] = None


class TaskResultPayload(BaseModel):
    status: str = "success"
    exit_code: Optional[int] = 0
    stdout: str = ""
    stderr: str = ""


class HostUpdatePayload(BaseModel):
    alias: Optional[str] = None
    group_name: Optional[str] = None
    tags: Optional[List[str]] = None


class CreateTaskPayload(BaseModel):
    host_ids: List[str] = Field(..., min_length=1)
    title: str = Field(..., min_length=1, max_length=200)
    shell: str = Field(default="auto", pattern="^(auto|bash|sh|powershell|cmd)$")
    command: str = Field(..., min_length=1, max_length=20000)
    timeout_seconds: int = Field(default=120, ge=5, le=1800)


class ScanRequestPayload(BaseModel):
    subnet: Optional[str] = None
    scan_ports: bool = True


class RemoteInstallPayload(BaseModel):
    targets: List[str] = Field(..., min_length=1)
    method: str = Field(default="command", pattern="^(command|ssh|winrm|winrm_msi)$")
    username: str = ""
    password: str = ""
    server_url: str = ""
    group_name: str = "Geral"
    scan_local: bool = False


# -----------------------------
# Atualização automática de agentes (OTA via GitHub Releases)
# -----------------------------

_GITHUB_REPO = os.environ.get("SONARGRID_GITHUB_REPO", "maicomthiago-lang/SonarGrid").strip()
_RELEASE_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}
_RELEASE_CACHE_TTL = 300.0


def _parse_semver(ver: str) -> tuple:
    import re as _re
    cleaned = str(ver or "").strip().lstrip("vV").split("-", 1)[0]
    nums = [int(p) for p in _re.findall(r"\d+", cleaned)[:4]]
    while len(nums) < 3:
        nums.append(0)
    return tuple(nums[:3])


def _fetch_latest_release(force: bool = False) -> Dict[str, Any]:
    now = time.time()
    if not force and _RELEASE_CACHE["data"] and (now - _RELEASE_CACHE["ts"]) < _RELEASE_CACHE_TTL:
        return _RELEASE_CACHE["data"]

    fallback_tag = f"v{APP_VERSION}" if APP_VERSION else ""
    fallback: Dict[str, Any] = {
        "tag": fallback_tag,
        "version": APP_VERSION,
        "release_url": f"https://github.com/{_GITHUB_REPO}/releases/latest",
        "published_at": "",
        "msi_url": f"https://github.com/{_GITHUB_REPO}/releases/latest/download/SonarGridAgent.msi",
        "msi_versioned_url": (
            f"https://github.com/{_GITHUB_REPO}/releases/download/{fallback_tag}/SonarGridAgent-{fallback_tag}.msi"
            if fallback_tag
            else ""
        ),
        "msi_sha256": "",
        "apk_url": f"https://github.com/{_GITHUB_REPO}/releases/latest/download/SonarGridAgent.apk",
        "apk_versioned_url": (
            f"https://github.com/{_GITHUB_REPO}/releases/download/{fallback_tag}/SonarGridAgent-{fallback_tag}.apk"
            if fallback_tag
            else ""
        ),
        "apk_sha256": "",
    }
    try:
        import urllib.request as _urlreq
        req = _urlreq.Request(
            f"https://api.github.com/repos/{_GITHUB_REPO}/releases/latest",
            headers={"Accept": "application/vnd.github+json", "User-Agent": "SonarGrid-Server"},
        )
        with _urlreq.urlopen(req, timeout=6) as resp:
            rel = json.loads(resp.read().decode("utf-8"))
        tag = str(rel.get("tag_name") or "").strip()
        version = tag.lstrip("vV").strip()
        msi_url = fallback["msi_url"]
        apk_url = fallback["apk_url"]
        msi_versioned_url = ""
        apk_versioned_url = ""
        msi_sha = ""
        apk_sha = ""
        for asset in (rel.get("assets") or []):
            name = str(asset.get("name") or "").lower()
            dl = str(asset.get("browser_download_url") or "").strip()
            digest = str(asset.get("digest") or "").strip()
            sha = digest.split("sha256:", 1)[1].strip() if digest.startswith("sha256:") else ""
            if name == "sonargridagent.msi" and dl:
                msi_url = dl
                msi_sha = sha
            elif name.startswith("sonargridagent-") and name.endswith(".msi") and dl:
                msi_versioned_url = dl
                if not msi_sha:
                    msi_sha = sha
            elif name == "sonargridagent.apk" and dl:
                apk_url = dl
                apk_sha = sha
            elif name.startswith("sonargridagent-") and name.endswith(".apk") and dl:
                apk_versioned_url = dl
                if not apk_sha:
                    apk_sha = sha
        data = {
            "tag": tag,
            "version": version,
            "release_url": str(rel.get("html_url") or fallback["release_url"]),
            "published_at": str(rel.get("published_at") or ""),
            "msi_url": msi_url,
            "msi_versioned_url": msi_versioned_url,
            "msi_sha256": msi_sha,
            "apk_url": apk_url,
            "apk_versioned_url": apk_versioned_url,
            "apk_sha256": apk_sha,
        }
        _RELEASE_CACHE["ts"] = now
        _RELEASE_CACHE["data"] = data
        try:
            db.set_setting("latest_release_cache_v1", json.dumps(data, ensure_ascii=False))
        except Exception:
            pass
        return data
    except Exception:
        # Fallback 1: cache em memória ou salvo no banco (sobrevive a cold-starts no Vercel)
        if _RELEASE_CACHE["data"]:
            return _RELEASE_CACHE["data"]
        try:
            persisted = db.get_setting("latest_release_cache_v1", "")
            if persisted:
                pdata = json.loads(persisted)
                if isinstance(pdata, dict) and pdata.get("version"):
                    _RELEASE_CACHE["ts"] = now - (_RELEASE_CACHE_TTL / 2)
                    _RELEASE_CACHE["data"] = pdata
                    return pdata
        except Exception:
            pass
        # Fallback 2: HEAD redirect em /releases/latest (sem limite de taxa da API REST)
        try:
            tag = vendor_versions._gh_latest_tag(_GITHUB_REPO)
            if tag:
                ver = tag.lstrip("vV").strip()
                data = {
                    "tag": tag,
                    "version": ver,
                    "release_url": f"https://github.com/{_GITHUB_REPO}/releases/tag/{tag}",
                    "published_at": "",
                    "msi_url": f"https://github.com/{_GITHUB_REPO}/releases/download/{tag}/SonarGridAgent.msi",
                    "msi_versioned_url": f"https://github.com/{_GITHUB_REPO}/releases/download/{tag}/SonarGridAgent-{tag}.msi",
                    "msi_sha256": "",
                    "apk_url": f"https://github.com/{_GITHUB_REPO}/releases/download/{tag}/SonarGridAgent.apk",
                    "apk_versioned_url": f"https://github.com/{_GITHUB_REPO}/releases/download/{tag}/SonarGridAgent-{tag}.apk",
                    "apk_sha256": "",
                }
                _RELEASE_CACHE["ts"] = now
                _RELEASE_CACHE["data"] = data
                return data
        except Exception:
            pass
        return fallback


def _get_ota_settings() -> Dict[str, Any]:
    enabled_raw = db.get_setting("auto_update_enabled", "true") or "true"
    auto_enabled = enabled_raw.strip().lower() in ("1", "true", "yes", "sim")
    req_raw = db.get_setting("update_requested_at", "0") or "0"
    try:
        global_req_ts = float(req_raw)
    except Exception:
        global_req_ts = 0.0
    return {
        "auto_update_enabled": auto_enabled,
        "update_requested_at": global_req_ts,
    }


def _build_update_info(host_id: str, current_version: str) -> Dict[str, Any]:
    ota = _get_ota_settings()
    rel = _fetch_latest_release()
    latest_ver = rel.get("version") or ""
    available = bool(latest_ver) and (_parse_semver(latest_ver) > _parse_semver(current_version))
    host_req_raw = db.get_setting(f"update_target_{host_id}", "0") or "0"
    try:
        host_req_ts = float(host_req_raw)
    except Exception:
        host_req_ts = 0.0
    now = time.time()
    # Considera "forçado" se solicitado nos últimos 60 minutos (global ou por host)
    force = (
        (ota["update_requested_at"] > 0 and (now - ota["update_requested_at"]) < 3600)
        or (host_req_ts > 0 and (now - host_req_ts) < 3600)
    )
    return {
        "available": available,
        "auto_update": bool(ota["auto_update_enabled"]),
        "force": force,
        "current_version": current_version,
        "latest_version": latest_ver,
        "tag": rel.get("tag") or "",
        "msi_url": rel.get("msi_versioned_url") or rel.get("msi_url") or "",
        "msi_versioned_url": rel.get("msi_versioned_url") or "",
        "msi_sha256": rel.get("msi_sha256") or "",
        "apk_url": rel.get("apk_versioned_url") or rel.get("apk_url") or "",
        "apk_versioned_url": rel.get("apk_versioned_url") or "",
        "apk_sha256": rel.get("apk_sha256") or "",
        "release_url": rel.get("release_url") or "",
    }


class UpdateSettingsPayload(BaseModel):
    auto_update_enabled: bool


class TriggerUpdatePayload(BaseModel):
    host_id: Optional[str] = None


@app.get("/api/agent/latest")
def api_agent_latest(refresh: bool = False):
    rel = _fetch_latest_release(force=refresh)
    ota = _get_ota_settings()
    return {**rel, **ota}


@app.get("/api/agent/update-settings")
def api_get_update_settings():
    return {**_get_ota_settings(), "latest": _fetch_latest_release()}


@app.post("/api/agent/update-settings")
def api_set_update_settings(payload: UpdateSettingsPayload, request: Request):
    _require_superadmin(request)
    db.set_setting("auto_update_enabled", "true" if payload.auto_update_enabled else "false")
    return {**_get_ota_settings(), "latest": _fetch_latest_release()}


@app.post("/api/agent/trigger-update")
def api_trigger_agent_update(request: Request, payload: TriggerUpdatePayload = TriggerUpdatePayload()):
    _require_superadmin(request)
    now = time.time()
    rel = _fetch_latest_release(force=True)
    latest_ver = str(rel.get("version") or "").strip()
    if payload.host_id:
        hid = payload.host_id.strip()
        db.set_setting(f"update_target_{hid}", str(now))
        _request_token_sync([{"id": hid}])
        return {
            "ok": True,
            "scope": "host",
            "host_id": hid,
            "latest_version": latest_ver,
            "outdated_count": 1,
            "requested_at": now,
        }
    db.set_setting("update_requested_at", str(now))
    _request_token_sync([h for h in db.list_hosts() if h.get("has_agent")])
    outdated_hosts = []
    if latest_ver:
        latest_t = _parse_semver(latest_ver)
        for h in db.list_hosts():
            if not h.get("has_agent"):
                continue
            cur_ver = str(h.get("agent_version") or "").strip()
            if _parse_semver(cur_ver) < latest_t:
                db.set_setting(f"update_target_{h['id']}", str(now))
                outdated_hosts.append({
                    "id": h["id"],
                    "hostname": h.get("alias") or h.get("hostname") or h["id"],
                    "current_version": cur_ver,
                    "os_name": h.get("os_name") or "",
                })
    return {
        "ok": True,
        "scope": "all",
        "latest_version": latest_ver,
        "outdated_count": len(outdated_hosts),
        "outdated_hosts": outdated_hosts,
        "requested_at": now,
    }


# -----------------------------
# Rotas do Agente (máquinas dos clientes/alunos)
# -----------------------------


def _validate_private_subnet(subnet_str: str) -> str:
    """Aceita apenas sub-redes privadas RFC1918 (CIDR ou faixa A.B.C.X-Y) com no máximo 512 hosts."""
    import ipaddress as _ip
    s = (subnet_str or "").strip()
    if not s:
        raise ValueError("Informe uma sub-rede privada (ex.: 192.168.1.0/24).")
    if "-" in s and "/" not in s:
        base, end_str = s.rsplit("-", 1)
        try:
            start_ip = _ip.IPv4Address(base.strip())
            end_octet = int(end_str.strip())
        except Exception:
            raise ValueError("Formato de faixa inválido. Use ex.: 192.168.1.1-254 ou 192.168.1.0/24.")
        if not start_ip.is_private or start_ip.is_loopback or start_ip.is_multicast:
            raise ValueError("Por segurança, apenas redes privadas (RFC1918) são permitidas.")
        start_octets = str(start_ip).split(".")
        start_last = int(start_octets[3])
        if end_octet < start_last or end_octet > 254 or start_last < 1:
            raise ValueError("Faixa final inválida (permitido 1 a 254).")
        return f"{'.'.join(start_octets[:3])}.{start_last}-{end_octet}"
    try:
        net = _ip.IPv4Network(s, strict=False)
    except Exception:
        raise ValueError("Sub-rede CIDR inválida. Use ex.: 192.168.1.0/24.")
    if not net.is_private or net.is_loopback or net.is_multicast or net.is_link_local:
        raise ValueError("Por segurança, apenas redes privadas (RFC1918) são permitidas.")
    if net.num_addresses > 512:
        raise ValueError("Limite de segurança: máximo de 512 IPs por varredura (use /23 ou /24).")
    return str(net)


class AgentScanRequestPayload(BaseModel):
    host_id: Optional[str] = None
    subnet: str = Field(..., min_length=7, max_length=64)
    scan_ports: bool = True
    snmp_enabled: bool = True
    snmp_community: str = Field(default="public", max_length=64)


@app.post("/api/discovery/request-agent-scan")
def api_request_agent_scan(payload: AgentScanRequestPayload, request: Request):
    """Agenda um Net Scan seguro (sem shell remoto) para um agente online dentro da LAN do tenant."""
    try:
        clean_subnet = _validate_private_subnet(payload.subnet)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    role = getattr(request.state, "role", "superadmin")
    tenant_filter = None if role == "superadmin" else getattr(request.state, "tenant_id", "default")
    clean_comm = "".join(ch for ch in (payload.snmp_community or "public") if 32 <= ord(ch) <= 126).strip()[:64] or "public"
    target_id = (payload.host_id or "").strip()
    if not target_id:
        hosts = db.list_hosts(tenant_id=tenant_filter)
        desktop_candidates = [
            h for h in hosts
            if h.get("has_agent")
            and h.get("status") == "online"
            and "android" not in str(h.get("os_name") or "").lower()
        ]
        android_candidates = [
            h for h in hosts
            if h.get("has_agent")
            and h.get("status") == "online"
            and "android" in str(h.get("os_name") or "").lower()
        ]
        candidates = desktop_candidates or android_candidates
        if not candidates:
            raise HTTPException(
                status_code=404,
                detail="Nenhum agente online disponível neste ambiente para executar o Net Scan.",
            )
        target_id = candidates[0]["id"]
    else:
        host = _assert_host_access(request, target_id)
        if not host.get("has_agent"):
            raise HTTPException(status_code=404, detail="Agente selecionado não encontrado.")

    req = db.create_scan_request(
        host_id=target_id,
        subnet=clean_subnet,
        scan_ports=payload.scan_ports,
        snmp_enabled=payload.snmp_enabled,
        snmp_community=clean_comm,
    )
    return {"ok": True, "request": req}


@app.get("/api/discovery/scan-requests")
def api_list_scan_requests(request: Request, limit: int = Query(default=15, ge=1, le=50)):
    role = getattr(request.state, "role", "superadmin")
    tenant_filter = None if role == "superadmin" else getattr(request.state, "tenant_id", "default")
    return {"ok": True, "requests": db.list_scan_requests(limit=limit, tenant_id=tenant_filter)}


@app.post("/api/agent/heartbeat", dependencies=[Depends(verify_agent_token)])
def agent_heartbeat(payload: HeartbeatPayload, request: Request):
    data = payload.model_dump()
    tenant_id = getattr(request.state, "agent_tenant_id", None) or request.headers.get("x-tenant-id", "default").strip() or "default"
    # Agente com token que não é o da organização do host: só entrega atualização e token novo
    host = db.get_host(data["host_id"])
    retired = getattr(request.state, "agent_token_retired", False)
    host_tenant = (host or {}).get("tenant_id") or "default"
    if retired or (host and tenant_id != "default" and host_tenant != tenant_id):
        presented = getattr(request.state, "agent_token", "")
        allowed_sync = bool(host) and (
            tenant_id in ("default", host_tenant) or bool(db.find_retired_token(presented, data["host_id"]))
        )
        if allowed_sync:
            version = str(data.get("agent_version") or "")
            info = _build_update_info(data["host_id"], version)
            reply: Dict[str, Any] = {"ok": True, "host_id": data["host_id"], "update": info}
            sync = _token_sync_for(request, data["host_id"], version, info)
            if sync:
                reply["token_sync"] = sync
            return reply
        if retired:
            raise HTTPException(status_code=401, detail="Token do agente inválido ou ausente.")
    allowed, reason = billing.check_asset_limit(tenant_id, data["host_id"])
    if not allowed:
        raise HTTPException(status_code=402, detail=reason)
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    client_ip = forwarded or (request.client.host if request.client else "")
    if not data.get("ip_address") and client_ip:
        data["ip_address"] = client_ip
    if not data.get("external_ip") and client_ip:
        data["external_ip"] = client_ip
    try:
        res = db.upsert_host_heartbeat(data, tenant_id=tenant_id)
        if tenant_id and tenant_id != "default":
            db.set_host_tenant(res.get("host_id") or data["host_id"], tenant_id)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except Exception as exc:
        print(f"[heartbeat] {type(exc).__name__}: {exc}", flush=True)
        raise HTTPException(status_code=500, detail="Erro ao gravar heartbeat.")
    update_info = _build_update_info(data["host_id"], str(data.get("agent_version") or ""))
    out: Dict[str, Any] = {
        "ok": True,
        "mode": "full" if ENABLE_REMOTE_TASKS else "inventory",
        "update": update_info,
        **res,
    }
    sync = _token_sync_for(
        request, res.get("host_id") or data["host_id"], str(data.get("agent_version") or ""), update_info
    )
    if sync:
        out["token_sync"] = sync
    try:
        scan_req = db.claim_pending_scan_request(data["host_id"])
        if scan_req:
            out["scan_request"] = scan_req
    except Exception:
        pass
    try:
        addon_hb = addons.process_heartbeat_addons(
            tenant_id,
            res.get("host_id") or data["host_id"],
            data,
        )
        if addon_hb:
            out.update(addon_hb)
    except Exception:
        pass
    return out


@app.post("/api/agent/discovery", dependencies=[Depends(verify_agent_token)])
def agent_report_discovery(payload: AgentDiscoveryPayload, request: Request):
    """Permite que o agente na rede local (LAN) envie dispositivos vizinhos ao SaaS, isolados por tenant."""
    tenant_id = getattr(request.state, "agent_tenant_id", None) or request.headers.get("x-tenant-id", "default").strip() or "default"
    _assert_agent_host(request, payload.host_id)
    if payload.scan_request_id:
        if db.get_scan_request_host(payload.scan_request_id) != payload.host_id:
            raise HTTPException(status_code=403, detail="Solicitação de varredura não pertence a este host.")
        delegated_tid = db.get_scan_request_target_tenant(payload.scan_request_id)
        if delegated_tid:
            tenant_id = delegated_tid
    items = [d.model_dump() for d in payload.devices]
    if items:
        db.upsert_discovery_results(
            items,
            payload.subnet or "LAN",
            reported_by_host_id=payload.host_id,
            tenant_id=tenant_id,
        )
        db.sync_discovered_to_hosts(tenant_id=tenant_id)
    if payload.scan_request_id:
        db.complete_scan_request(
            payload.scan_request_id,
            alive_count=len(items),
            error_msg=payload.error_msg or "",
        )
    return {"ok": True, "received": len(items)}


@app.get("/api/agent/tasks/{host_id}", dependencies=[Depends(verify_agent_token)])
def agent_poll_tasks(host_id: str, request: Request):
    _assert_agent_host(request, host_id)
    tasks = db.fetch_pending_tasks_for_host(host_id, only_update_tasks=not ENABLE_REMOTE_TASKS)
    return {"ok": True, "tasks": tasks, "mode": "full" if ENABLE_REMOTE_TASKS else "inventory"}


@app.post("/api/agent/tasks/{task_id}/result", dependencies=[Depends(verify_agent_token)])
def agent_submit_task_result(task_id: str, payload: TaskResultPayload, request: Request):
    is_update_task = str(task_id or "").startswith(("upd_", "updchk_"))
    if not ENABLE_REMOTE_TASKS and not is_update_task:
        raise HTTPException(status_code=403, detail="Execução remota desabilitada no modo inventário (v1).")
    task_host = db.get_task_host(task_id)
    if not task_host:
        raise HTTPException(status_code=404, detail="Tarefa não encontrada.")
    _assert_agent_host(request, task_host)
    updated = db.complete_task(
        task_id=task_id,
        status=payload.status,
        exit_code=payload.exit_code,
        stdout=payload.stdout,
        stderr=payload.stderr,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Tarefa não encontrada.")
    return {"ok": True}


# -----------------------------
# Rotas de Download do Agente e Instaladores
# -----------------------------


@app.get("/download/SonarGridAgent.msi")
def download_agent_msi():
    if MSI_LOCAL_PATH.exists():
        return FileResponse(
            str(MSI_LOCAL_PATH),
            media_type="application/octet-stream",
            filename=f"SonarGridAgent-v{APP_VERSION}.msi",
        )
    try:
        rel = _fetch_latest_release()
        target = str(rel.get("msi_versioned_url") or rel.get("msi_url") or "").strip()
        if target:
            return RedirectResponse(url=target, status_code=302)
    except Exception:
        pass
    return RedirectResponse(url=MSI_GITHUB_RELEASE_URL, status_code=302)


@app.get("/download/SonarGridAgent.apk")
def download_agent_apk():
    if APK_LOCAL_PATH.exists():
        return FileResponse(
            str(APK_LOCAL_PATH),
            media_type="application/vnd.android.package-archive",
            filename=f"SonarGridAgent-v{APP_VERSION}.apk",
        )
    try:
        rel = _fetch_latest_release()
        target = str(rel.get("apk_versioned_url") or rel.get("apk_url") or "").strip()
        if target:
            return RedirectResponse(url=target, status_code=302)
    except Exception:
        pass
    return RedirectResponse(url=APK_GITHUB_RELEASE_URL, status_code=302)


@app.get("/android-enroll", response_class=HTMLResponse)
def page_android_enroll(
    request: Request,
    server: str = Query(default=""),
    token: str = Query(default=""),
    group: str = Query(default="Geral"),
):
    """Pagina publica aberta ao escanear o QR Code Android: inicia o download do APK e oferece configuracao em 1 clique."""
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    host = request.headers.get("x-forwarded-host", request.headers.get("host", "sonargrid-agent.vercel.app"))
    origin = f"{proto}://{host}".rstrip("/")
    clean_server = (server or origin).strip().rstrip("/")
    if not clean_server.startswith(("http://", "https://")):
        clean_server = origin
    clean_token = (token or "").strip()
    clean_group = (group or "Geral").strip()[:80] or "Geral"
    deep_link = (
        f"sonargrid://setup?server={quote(clean_server, safe='')}"
        f"&token={quote(clean_token, safe='')}"
        f"&group={quote(clean_group, safe='')}"
    )
    esc = _html.escape
    apk_href = "/download/SonarGridAgent.apk"
    ver_label = f"v{APP_VERSION}"
    meta_refresh = f'<meta http-equiv="refresh" content="1;url={apk_href}" />'
    token_block = (
        f'<div class="meta"><span>Token</span><code>{esc(clean_token)}</code></div>'
        if clean_token
        else ""
    )
    html_doc = f"""<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
{meta_refresh}
<title>Instalar SonarGrid Android {esc(ver_label)}</title>
<style>
  body {{ font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:#0b1120; color:#e2e8f0; margin:0; padding:24px 16px; }}
  .card {{ max-width:480px; margin:0 auto; background:#111827; border:1px solid #1e293b; border-radius:16px; padding:26px 22px; box-shadow:0 16px 40px rgba(0,0,0,.45); }}
  .badge {{ display:inline-block; font-size:11px; font-weight:700; color:#34d399; background:rgba(16,185,129,.12); border:1px solid rgba(16,185,129,.35); padding:4px 10px; border-radius:999px; margin-bottom:12px; }}
  h1 {{ margin:0 0 8px; font-size:20px; color:#fff; }}
  p {{ margin:0 0 18px; font-size:13.5px; line-height:1.5; color:#94a3b8; }}
  .btn {{ display:block; text-align:center; text-decoration:none; border-radius:10px; padding:13px 16px; font-size:14px; font-weight:700; margin-bottom:10px; }}
  .btn-primary {{ background:#10b981; color:#052e16; }}
  .btn-secondary {{ background:#1e293b; color:#e2e8f0; border:1px solid #334155; }}
  .steps {{ margin:18px 0; padding:14px; border-radius:10px; background:#0f172a; border:1px solid #1e293b; font-size:12.5px; color:#cbd5e1; }}
  .steps div {{ margin-bottom:8px; }}
  .steps div:last-child {{ margin-bottom:0; }}
  .meta {{ background:#0f172a; border:1px solid #1e293b; border-radius:8px; padding:10px 12px; margin-bottom:8px; font-size:12px; }}
  .meta span {{ display:block; color:#64748b; font-size:10.5px; text-transform:uppercase; margin-bottom:2px; }}
  code {{ color:#6ee7b7; word-break:break-all; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11.5px; }}
</style>
</head>
<body>
<div class="card">
  <span class="badge">SonarGrid Android {esc(ver_label)}</span>
  <h1>Download do APK iniciado!</h1>
  <p>Se o download do aplicativo não começar automaticamente em 1 segundo, toque no botão abaixo.</p>
  <a class="btn btn-primary" href="{apk_href}">1. Baixar SonarGridAgent.apk</a>
  <a class="btn btn-secondary" href="{esc(deep_link)}">2. Configurar App em 1 Clique</a>
  <div class="steps">
    <div><strong>Passo 1:</strong> Instale o arquivo <code>SonarGridAgent.apk</code> baixado.</div>
    <div><strong>Passo 2:</strong> Volte a esta tela e toque em <strong>Configurar App em 1 Clique</strong> para preencher automaticamente servidor, token e grupo.</div>
  </div>
  <div class="meta"><span>Servidor</span><code>{esc(clean_server)}</code></div>
  <div class="meta"><span>Grupo</span><code>{esc(clean_group)}</code></div>
  {token_block}
</div>
</body>
</html>"""
    return HTMLResponse(html_doc)


@app.get("/download/agent.py")
def download_agent_py():
    path = AGENT_DIR / "agent.py"
    if not path.exists():
        raise HTTPException(status_code=404, detail="agent.py não encontrado.")
    return FileResponse(str(path), media_type="text/x-python", filename="agent.py")


@app.get("/download/install_linux.sh")
def download_install_linux(request: Request):
    path = AGENT_DIR / "install_linux.sh"
    if not path.exists():
        raise HTTPException(status_code=404, detail="install_linux.sh não encontrado.")
    return FileResponse(str(path), media_type="text/x-shellscript", filename="install_linux.sh")


@app.get("/download/install_windows.ps1")
def download_install_windows():
    path = AGENT_DIR / "install_windows.ps1"
    if not path.exists():
        raise HTTPException(status_code=404, detail="install_windows.ps1 não encontrado.")
    return FileResponse(str(path), media_type="text/plain", filename="install_windows.ps1")


def _safe_bat_value(raw: str, max_len: int = 128) -> str:
    return "".join(ch for ch in (raw or "") if ch.isalnum() or ch in "-_.:/ ").strip()[:max_len]


@app.get("/api/agent/installer/windows.bat")
def api_download_preconfigured_windows_bat(
    request: Request,
    group: str = "Geral",
    scan_local: bool = False,
    server_url: str = "",
):
    role = getattr(request.state, "role", "superadmin")
    tenant_id = getattr(request.state, "tenant_id", "default") or "default"
    if role == "superadmin":
        agent_token = db.get_agent_token()
        t_obj = db.get_tenant("default")
    else:
        t_obj = db.get_tenant(tenant_id)
        agent_token = (t_obj or {}).get("agent_token", "")
    if not agent_token:
        raise HTTPException(status_code=400, detail="Token do agente não encontrado para esta organização.")

    raw_host = (request.url.hostname or "").lower()
    prod_host = (os.getenv("VERCEL_PROJECT_PRODUCTION_URL") or "").strip().lower()
    public_override = (os.getenv("SONARGRID_PUBLIC_URL") or "").strip().rstrip("/")
    default_url = (
        public_override
        or (f"https://{prod_host}" if raw_host.startswith("sonargrid-agent-") and raw_host.endswith(".vercel.app") and prod_host else "")
        or ("https://sonargrid-agent.vercel.app" if raw_host.startswith("sonargrid-agent-") and raw_host.endswith(".vercel.app") else str(request.base_url).rstrip("/"))
    )
    clean_url = _safe_bat_value((server_url or default_url).rstrip("/"), 200)
    if not clean_url.startswith(("http://", "https://")):
        clean_url = default_url
    clean_token = _safe_bat_value(agent_token, 128)
    clean_group = _safe_bat_value(group or "Geral", 64) or "Geral"
    scan_flag = " -ScanLocal" if scan_local else ""
    slug = _safe_bat_value((t_obj or {}).get("slug") or tenant_id, 32).replace(" ", "_") or "cliente"

    bat = (
        "@echo off\r\n"
        "setlocal\r\n"
        "title Instalador SonarGrid Agent\r\n"
        f"echo Instalando SonarGrid Agent para: {clean_group}\r\n"
        "net session >nul 2>&1\r\n"
        "if %errorLevel% neq 0 (\r\n"
        "  echo Solicitando permissao de Administrador...\r\n"
        "  powershell -NoProfile -Command \"Start-Process -FilePath '%~f0' -Verb RunAs\"\r\n"
        "  exit /b 0\r\n"
        ")\r\n"
        f"powershell -NoProfile -ExecutionPolicy Bypass -Command \""
        f"[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; "
        f"$p = Join-Path $env:TEMP 'install_sg.ps1'; "
        f"Invoke-WebRequest -Uri '{clean_url}/download/install_windows.ps1' -OutFile $p -UseBasicParsing; "
        f"& $p -ServerUrl '{clean_url}' -Token '{clean_token}' -Group '{clean_group}'{scan_flag}\"\r\n"
        "if %errorLevel% neq 0 (\r\n"
        "  echo.\r\n"
        "  echo Ocorreu um erro durante a instalacao. Verifique sua conexao e tente novamente.\r\n"
        "  pause\r\n"
        "  exit /b %errorLevel%\r\n"
        ")\r\n"
        "echo.\r\n"
        "echo SonarGrid Agent instalado e vinculado com sucesso!\r\n"
        "timeout /t 5 >nul\r\n"
    )
    return PlainTextResponse(
        content=bat,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f'attachment; filename="Instalar-SonarGrid-{slug}.bat"'},
    )


@app.get("/api/config")
def api_config():
    return {
        "name": "SonarGrid",
        "version": APP_VERSION,
        "mode": "full" if ENABLE_REMOTE_TASKS else "inventory",
        "enable_remote_tasks": ENABLE_REMOTE_TASKS,
        "msi_available_locally": MSI_LOCAL_PATH.exists(),
        "msi_download_url": "/download/SonarGridAgent.msi",
    }


# -----------------------------
# Rotas do Dashboard Central
# -----------------------------


@app.get("/api/overview")
def api_overview(request: Request):
    role = getattr(request.state, "role", "superadmin")
    tenant_filter = None if role == "superadmin" else getattr(request.state, "tenant_id", "default")
    return db.get_overview_stats(tenant_id=tenant_filter)


@app.get("/api/hosts")
def api_list_hosts(request: Request, refresh: bool = False):
    role = getattr(request.state, "role", "superadmin")
    tenant_filter = None if role == "superadmin" else getattr(request.state, "tenant_id", "default")
    hosts = db.list_hosts(tenant_id=tenant_filter)
    latest_ver = ""
    try:
        force_rel = bool(refresh and (time.time() - float(_RELEASE_CACHE.get("ts") or 0.0)) > 15.0)
        rel = _fetch_latest_release(force=force_rel)
        latest_ver = str(rel.get("version") or "").strip()
        latest_t = _parse_semver(latest_ver) if latest_ver else (0, 0, 0)
        now = time.time()
        global_req_ts = 0.0
        target_ts_map: Dict[str, float] = {}
        with db.get_conn() as conn:
            s_rows = conn.execute(
                "SELECT key, value FROM settings WHERE key = 'update_requested_at' OR key LIKE 'update_target_%'"
            ).fetchall()
        for r in s_rows:
            k = str(r["key"])
            try:
                v = float(r["value"])
            except Exception:
                v = 0.0
            if k == "update_requested_at":
                global_req_ts = v
            elif k.startswith("update_target_"):
                target_ts_map[k[len("update_target_"):]] = v
        for h in hosts:
            if not h.get("has_agent"):
                h["update_status"] = None
                h["update_sent_at"] = None
                continue
            cur_ver = str(h.get("agent_version") or "").strip()
            if not latest_ver:
                h["update_status"] = None
                h["update_sent_at"] = None
            elif _parse_semver(cur_ver) >= latest_t:
                h["update_status"] = "up_to_date"
                h["update_sent_at"] = None
            else:
                sent_ts = max(global_req_ts, target_ts_map.get(h["id"], 0.0))
                if sent_ts > 0 and (now - sent_ts) < 3600:
                    h["update_status"] = "pending"
                    h["update_sent_at"] = sent_ts
                else:
                    h["update_status"] = "outdated"
                    h["update_sent_at"] = None
    except Exception:
        pass
    return {"hosts": hosts, "latest_version": latest_ver}


@app.get("/api/hosts/{host_id}")
def api_get_host(host_id: str, request: Request):
    return _assert_host_access(request, host_id)


@app.post("/api/hosts/deduplicate")
def api_deduplicate_hosts(request: Request):
    _require_superadmin(request)
    return db.deduplicate_hosts()


@app.patch("/api/hosts/{host_id}")
def api_update_host(host_id: str, payload: HostUpdatePayload, request: Request):
    _assert_host_access(request, host_id)
    ok = db.update_host_meta(host_id, payload.alias, payload.group_name, payload.tags)
    if not ok:
        raise HTTPException(status_code=404, detail="Host não encontrado.")
    return {"ok": True, "host": db.get_host(host_id)}


@app.delete("/api/hosts/{host_id}")
def api_delete_host(host_id: str, request: Request):
    _assert_host_access(request, host_id)
    ok = db.delete_host(host_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Host não encontrado.")
    return {"ok": True}


@app.get("/api/hosts/{host_id}/metrics")
def api_host_metrics(host_id: str, request: Request, limit: int = Query(default=60, ge=5, le=500)):
    _assert_host_access(request, host_id)
    return {"host_id": host_id, "metrics": db.get_host_metrics(host_id, limit=limit)}


class AssetUpdatePayload(BaseModel):
    alias: Optional[str] = None
    situacao: Optional[str] = None
    classe: Optional[str] = None
    patrimonio: Optional[str] = None
    codigo_qr: Optional[str] = None
    codigo_barras: Optional[str] = None
    codigo_rfid: Optional[str] = None
    local_nome: Optional[str] = None
    group_name: Optional[str] = None
    departamento: Optional[str] = None
    subdepartamento: Optional[str] = None
    pessoa: Optional[str] = None
    vinculo: Optional[str] = None
    responsavel: Optional[str] = None
    local_fisico: Optional[str] = None
    asset_status: Optional[str] = None
    observacoes: Optional[str] = None
    data_compra: Optional[str] = None
    nota_fiscal: Optional[str] = None
    valor_compra: Optional[str] = None
    custo_anual: Optional[str] = None
    meses_depreciacao: Optional[int] = None
    residuo: Optional[str] = None
    data_garantia: Optional[str] = None
    garantia_estendida: Optional[str] = None


class OccurrencePayload(BaseModel):
    host_ids: List[str] = Field(..., min_length=1)
    tipo: str = "Informação"
    titulo: str = Field(..., min_length=1, max_length=200)
    descricao: str = ""
    autor: str = "Administrador"


class SoftwareMetaPayload(BaseModel):
    classe: Optional[str] = None
    classificacao: Optional[str] = None
    nivel_uso: Optional[str] = None
    pkey: Optional[str] = None
    pid: Optional[str] = None
    data_utilizacao: Optional[str] = None
    licenciado: Optional[bool] = None


@app.put("/api/hosts/{host_id}/asset")
def api_update_host_asset(host_id: str, payload: AssetUpdatePayload, request: Request):
    _assert_host_access(request, host_id)
    updated = db.update_host_asset(host_id, payload.model_dump(exclude_unset=True))
    if not updated:
        raise HTTPException(status_code=404, detail="Host não encontrado.")
    return {"ok": True, "host": updated}


@app.get("/api/hosts/{host_id}/history")
def api_host_history(host_id: str, request: Request, limit: int = Query(default=100, ge=1, le=500)):
    _assert_host_access(request, host_id)
    return {"history": db.get_host_history(host_id, limit=limit)}


@app.get("/api/hosts/{host_id}/occurrences")
def api_host_occurrences(host_id: str, request: Request, limit: int = Query(default=100, ge=1, le=500)):
    _assert_host_access(request, host_id)
    return {"occurrences": db.list_occurrences(host_id=host_id, limit=limit)}


@app.get("/api/occurrences")
def api_list_occurrences(request: Request, limit: int = Query(default=200, ge=1, le=500)):
    _require_superadmin(request)
    return {"occurrences": db.list_occurrences(limit=limit)}


@app.post("/api/occurrences")
def api_create_occurrences(payload: OccurrencePayload, request: Request):
    for hid in payload.host_ids:
        _assert_host_access(request, hid)
    count = db.create_occurrences(
        host_ids=payload.host_ids,
        tipo=payload.tipo,
        titulo=payload.titulo,
        descricao=payload.descricao,
        autor=payload.autor,
    )
    if count == 0:
        raise HTTPException(status_code=400, detail="Nenhum host válido selecionado.")
    return {"ok": True, "count": count}


@app.get("/api/hosts/{host_id}/softwares")
def api_host_softwares(host_id: str, request: Request):
    _assert_host_access(request, host_id)
    softwares = db.get_host_software_enriched(host_id)
    cfg = _load_updates_config(request)
    overrides = cfg.get("package_overrides") or {}
    host_tasks = db.list_tasks(host_id=host_id, limit=50)
    host_check_task = next(
        (
            t for t in host_tasks
            if str(t.get("title") or "").startswith("[Check Update]") and t.get("status") == "success"
        ),
        None,
    )
    detected: Dict[str, Dict[str, str]] = {}
    if host_check_task:
        detected = _parse_winget_upgrades(str(host_check_task.get("stdout") or ""))
    has_host_check = host_check_task is not None
    update_checked_at = host_check_task.get("finished_at") or host_check_task.get("created_at") if host_check_task else None

    sw_names = [str(s.get("software_name") or "") for s in softwares]
    android_pkgs = [
        str(s.get("publisher") or "").strip()
        for s in softwares
        if vendor_versions.is_android_package(str(s.get("publisher") or ""))
    ]
    vendor_cache = vendor_versions.fetch_latest_versions(sw_names, force=False, db_module=db)
    vendor_keys = list(vendor_cache.keys())
    play_cache = (
        vendor_versions.fetch_play_store_versions(
            android_pkgs, force=False, db_module=db, max_fetch=25, sonargrid_version=APP_VERSION
        )
        if android_pkgs
        else {}
    )

    for s in softwares:
        sw_name = str(s.get("software_name") or "")
        inst_ver = str(s.get("version") or "")
        pub_val = str(s.get("publisher") or "").strip()
        is_android_pkg = vendor_versions.is_android_package(pub_val)
        play_entry = play_cache.get(pub_val.lower()) if is_android_pkg else None
        meta = _lookup_vendor_meta(sw_name, overrides)
        up = detected.get(meta["winget_id"].lower()) or detected.get(sw_name.lower())
        vkey = vendor_versions.match_vendor_key(sw_name, vendor_keys)
        v_entry = vendor_cache.get(vkey) if vkey else None

        if up and up.get("available"):
            s["latest_version"] = up["available"]
            cmp_res = vendor_versions.compare_versions(inst_ver, up["available"])
            s["update_available"] = (cmp_res == -1) if cmp_res is not None else (up["available"] != inst_ver)
            s["version_source"] = "winget"
        elif play_entry and play_entry.get("version"):
            latest_v = str(play_entry["version"])
            s["latest_version"] = latest_v
            cmp_res = vendor_versions.compare_versions(inst_ver, latest_v)
            s["update_available"] = (cmp_res == -1) if cmp_res is not None else (latest_v != inst_ver)
            s["version_source"] = str(play_entry.get("source") or "Google Play Store")
        elif v_entry and v_entry.get("version"):
            latest_v = str(v_entry["version"])
            s["latest_version"] = latest_v
            cmp_res = vendor_versions.compare_versions(inst_ver, latest_v)
            s["update_available"] = (cmp_res == -1) if cmp_res is not None else (latest_v != inst_ver)
            s["version_source"] = str(v_entry.get("source") or "vendor")
        elif has_host_check and inst_ver:
            # Host already checked against vendor/winget and no upgrade was pending:
            # display BOTH Versão Instalada and Versão Atual with the current version.
            s["latest_version"] = inst_ver
            s["update_available"] = False
            s["version_source"] = "winget"
        else:
            s["latest_version"] = ""
            s["update_available"] = False
            s["version_source"] = ""
        s["vendor_url"] = (
            vendor_versions.play_store_url(pub_val)
            if (is_android_pkg and pub_val.lower() != "com.sonargrid.agent")
            else meta["vendor_url"]
        )
        s["winget_id"] = meta["winget_id"]

    return {"softwares": softwares, "update_checked_at": update_checked_at}


@app.patch("/api/hosts/{host_id}/softwares/{software_name:path}")
def api_update_software_meta(host_id: str, software_name: str, payload: SoftwareMetaPayload, request: Request):
    _assert_host_access(request, host_id)
    ok = db.update_software_meta(host_id, software_name, payload.model_dump(exclude_unset=True))
    if not ok:
        raise HTTPException(status_code=404, detail="Software não encontrado para este host.")
    return {"ok": True}


@app.get("/api/hosts/{host_id}/performance")
def api_host_performance(host_id: str, request: Request, days: int = Query(default=90, ge=1, le=365)):
    _assert_host_access(request, host_id)
    perf = db.get_host_performance(host_id, days=days)
    if not perf:
        raise HTTPException(status_code=404, detail="Host não encontrado.")
    return perf


def _warranty_portal_url(manufacturer: str, serial: str) -> str:
    import urllib.parse
    m = (manufacturer or "").lower()
    s = (serial or "").strip()
    enc = urllib.parse.quote(s)
    if "dell" in m:
        return f"https://www.dell.com/support/home/pt-br/product-support/servicetag/{enc}/overview" if s else "https://www.dell.com/support/home/pt-br"
    if "lenovo" in m:
        return "https://pcsupport.lenovo.com/br/pt/warranty-lookup"
    if "hp" in m or "hewlett" in m:
        return "https://support.hp.com/br-pt/check-warranty"
    if "acer" in m:
        return "https://www.acer.com/br-pt/support/warranty"
    if "asus" in m:
        return "https://www.asus.com/br/support/warranty-status-inquiry/"
    if "apple" in m:
        return "https://checkcoverage.apple.com/?locale=pt_BR"
    if "samsung" in m:
        return "https://www.samsung.com/br/support/warranty/"
    return f"https://www.google.com/search?q={urllib.parse.quote(f'{manufacturer} warranty check {s}'.strip())}"


def _try_dell_techdirect_api(serial: str) -> Optional[Dict[str, str]]:
    """Usa a API oficial Dell TechDirect se DELL_TECHDIRECT_CLIENT_ID e SECRET estiverem configurados."""
    import json
    import urllib.parse
    import urllib.request

    cid = os.environ.get("DELL_TECHDIRECT_CLIENT_ID", "").strip()
    csec = os.environ.get("DELL_TECHDIRECT_CLIENT_SECRET", "").strip()
    if not cid or not csec or not serial:
        return None
    try:
        token_data = urllib.parse.urlencode({
            "grant_type": "client_credentials",
            "client_id": cid,
            "client_secret": csec,
        }).encode("utf-8")
        t_req = urllib.request.Request(
            "https://apigtwb2c.us.dell.com/auth/oauth/v2/token",
            data=token_data,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            method="POST",
        )
        with urllib.request.urlopen(t_req, timeout=10) as resp:
            tok = json.loads(resp.read().decode("utf-8")).get("access_token")
        if not tok:
            return None
        w_req = urllib.request.Request(
            f"https://apigtwb2c.us.dell.com/PROD/sbil/eapi/v5/asset-entitlements?servicetags={urllib.parse.quote(serial)}",
            headers={"Authorization": f"Bearer {tok}", "Accept": "application/json"},
        )
        with urllib.request.urlopen(w_req, timeout=10) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        if isinstance(payload, list) and payload:
            asset = payload[0]
            ship = str(asset.get("shipDate") or "")[:10]
            ents = asset.get("entitlements") or []
            end_dates = [str(e.get("endDate") or "")[:10] for e in ents if e.get("endDate")]
            end_best = max(end_dates) if end_dates else ""
            plan = str(ents[0].get("serviceLevelDescription") or "") if ents else ""

            def _iso_to_br(d: str) -> str:
                parts = d.split("-")
                return f"{parts[2]}/{parts[1]}/{parts[0]}" if len(parts) == 3 else ""

            return {
                "data_compra": _iso_to_br(ship),
                "data_garantia": _iso_to_br(end_best),
                "plan": plan,
                "source": "Dell TechDirect API",
            }
    except Exception:
        return None
    return None


@app.post("/api/hosts/{host_id}/warranty-lookup")
def api_host_warranty_lookup(host_id: str, request: Request):
    """
    Tenta consultar automaticamente a garantia no fabricante usando manufacturer + serial_number.
    - Se encontrar (ex.: Dell TechDirect API configurada ou resposta pública), já salva no ativo e retorna found=True.
    - Se o portal bloquear (anti-bot/CAPTCHA ou sem API key), retorna found=False + URL oficial para fallback manual.
    """
    host = _assert_host_access(request, host_id)
    manufacturer = str(host.get("manufacturer") or "").strip()
    serial = str(host.get("serial_number") or "").strip()
    portal_url = _warranty_portal_url(manufacturer, serial)

    if not serial:
        return {
            "ok": True,
            "found": False,
            "manufacturer": manufacturer,
            "serial_number": "",
            "warranty_url": portal_url,
            "message": "Este host não possui número de série / Service Tag coletado.",
        }

    # 1) Tenta API oficial Dell TechDirect se configurada
    auto_data = None
    if "dell" in manufacturer.lower():
        auto_data = _try_dell_techdirect_api(serial)

    if auto_data and (auto_data.get("data_compra") or auto_data.get("data_garantia")):
        updates: Dict[str, Any] = {}
        if auto_data.get("data_compra"):
            updates["data_compra"] = auto_data["data_compra"]
        if auto_data.get("data_garantia"):
            updates["data_garantia"] = auto_data["data_garantia"]
        obs_prev = str(host.get("observacoes") or "").strip()
        note = f"Garantia via {auto_data.get('source', 'API')} | Tag: {serial}"
        if auto_data.get("plan"):
            note += f" | Plano: {auto_data['plan']}"
        if note not in obs_prev:
            updates["observacoes"] = f"{obs_prev}\n{note}".strip() if obs_prev else note
        updated_host = db.update_host_asset(host_id, updates)
        return {
            "ok": True,
            "found": True,
            "data": auto_data,
            "host": updated_host,
            "warranty_url": portal_url,
            "message": "Informações de garantia obtidas e preenchidas automaticamente!",
        }

    return {
        "ok": True,
        "found": False,
        "manufacturer": manufacturer,
        "serial_number": serial,
        "warranty_url": portal_url,
        "message": (
            f"O portal de {manufacturer or 'fabricante'} exige navegador/CAPTCHA (ou API key corporativa). "
            "A página oficial será aberta e o Serial foi copiado — use 'Importar texto' para preencher em 1 clique."
        ),
    }


@app.get("/api/tasks")
def api_list_tasks(request: Request, host_id: Optional[str] = None, limit: int = Query(default=100, ge=1, le=500)):
    if host_id:
        _assert_host_access(request, host_id)
        return {"tasks": db.list_tasks(host_id=host_id, limit=limit)}
    role = getattr(request.state, "role", "superadmin")
    if role != "superadmin":
        return {"tasks": []}
    return {"tasks": db.list_tasks(host_id=None, limit=limit)}


@app.post("/api/tasks")
def api_create_tasks(payload: CreateTaskPayload, request: Request):
    if not ENABLE_REMOTE_TASKS:
        raise HTTPException(
            status_code=403,
            detail="Execução remota está desabilitada nesta versão (modo apenas inventário).",
        )
    created = []
    for host_id in payload.host_ids:
        _assert_host_access(request, host_id)
        task_id = f"task_{uuid.uuid4().hex[:12]}"
        t = db.create_task(
            task_id=task_id,
            host_id=host_id,
            title=payload.title.strip(),
            shell=payload.shell,
            command=payload.command,
            timeout_seconds=payload.timeout_seconds,
        )
        created.append(t)
    if not created:
        raise HTTPException(status_code=400, detail="Nenhum host válido selecionado.")
    return {"ok": True, "count": len(created), "tasks": created}


@app.get("/api/templates")
def api_templates():
    return {"templates": TASK_TEMPLATES}


def _suggest_subnet_from_hosts(tenant_id: Optional[str]) -> str:
    try:
        hosts = db.list_hosts(tenant_id=tenant_id)
        for h in sorted(hosts, key=lambda x: (0 if x.get("status") == "online" else 1, 0 if x.get("has_agent") else 1)):
            ip = str(h.get("ip_address") or "").strip()
            parts = ip.split(".")
            if len(parts) == 4 and all(p.isdigit() for p in parts):
                a, b = int(parts[0]), int(parts[1])
                if (a == 10) or (a == 172 and 16 <= b <= 31) or (a == 192 and b == 168):
                    return f"{parts[0]}.{parts[1]}.{parts[2]}.0/24"
    except Exception:
        pass
    return "192.168.1.0/24"


@app.get("/api/discovery")
def api_discovery_state(request: Request):
    role = getattr(request.state, "role", "superadmin")
    is_cloud = bool(os.environ.get("VERCEL"))
    tenant_filter = None if role == "superadmin" else getattr(request.state, "tenant_id", "default")
    results = db.list_discovery_results(tenant_id=tenant_filter)
    raw_subnet = "" if (is_cloud or role != "superadmin") else discovery.detect_default_subnet()
    if not raw_subnet or raw_subnet.startswith("169.254."):
        suggested_subnet = _suggest_subnet_from_hosts(tenant_filter)
    else:
        suggested_subnet = raw_subnet
    return {
        "scan_running": False if is_cloud else (_scan_running if role == "superadmin" else False),
        "is_cloud": is_cloud,
        "default_subnet": suggested_subnet,
        "local_ip": "" if (is_cloud or role != "superadmin") else discovery.detect_local_ip(),
        "latest_scan": db.get_latest_discovery_scan() if role == "superadmin" else None,
        "results": results,
    }


def _run_discovery_worker(subnet: str, scan_ports: bool) -> None:
    global _scan_running
    scan_id = None
    try:
        import ipaddress
        net = ipaddress.ip_network(subnet.strip(), strict=False)
        total = max(1, sum(1 for _ in net.hosts()))
        scan_id = db.save_discovery_scan_start(str(net), total)
        found, checked = discovery.scan_subnet(str(net), scan_ports=scan_ports)
        db.upsert_discovery_results(found, str(net))
        db.sync_discovered_to_hosts()
        db.save_discovery_scan_finish(scan_id, len(found), status="completed")
    except Exception:
        if scan_id is not None:
            db.save_discovery_scan_finish(scan_id, 0, status="failed")
    finally:
        with _scan_lock:
            _scan_running = False


@app.post("/api/discovery/clear")
@app.delete("/api/discovery")
def api_clear_discovery(request: Request):
    """Remove todos os dispositivos descobertos (e hosts disc-* sem edição manual) para refazer a varredura."""
    _require_superadmin(request)
    return db.clear_discovery_results(also_remove_disc_hosts=True)


@app.post("/api/discovery/sync-to-hosts")
def api_sync_discovery_to_hosts(request: Request):
    """Importa todos os dispositivos descobertos para a lista de Computadores/Ativos."""
    _require_superadmin(request)
    count = db.sync_discovered_to_hosts()
    return {"ok": True, "synced": count}


def _diagnose_winrm_error(output_text: str, ip: str, server_url: str) -> str:
    low = (output_text or "").lower()
    if "servernottrusted" in low or "trustedhosts" in low:
        return (
            f"Destino {ip} não está em TrustedHosts neste servidor. "
            f"Execute no PowerShell (Admin) DESTE servidor: "
            f"Set-Item WSMan:\\localhost\\Client\\TrustedHosts -Value \"{ip}\" -Concatenate -Force"
        )
    if "winrmoperationtimeout" in low or "5985" in low:
        return (
            f"Porta WinRM (5985) inacessível em {ip}. "
            f"Execute no PowerShell (Admin) de {ip}: Enable-PSRemoting -SkipNetworkProfileCheck -Force"
        )
    if "access is denied" in low or "acesso negado" in low or "logon failure" in low:
        return (
            f"Acesso negado em {ip}. Verifique usuário/senha de Administrador "
            f"(o Windows bloqueia login remoto com senha em branco por padrão)."
        )
    if "impossível conectar" in low or "unable to connect" in low or "could not connect" in low:
        return (
            f"O destino {ip} não conseguiu acessar {server_url}. "
            f"Confirme se o servidor está rodando com --host 0.0.0.0 e porta liberada no Firewall."
        )
    return f"Falha WinRM em {ip}. Verifique se WinRM/PSRemoting está ativo no destino."


@app.post("/api/discovery/remote-install")
def api_discovery_remote_install(payload: RemoteInstallPayload, request: Request):
    """
    Gera ou envia comandos de instalação do agente SonarGrid pela rede para hosts selecionados sem agente.
    As credenciais (usuário/senha) nunca são salvas em disco nem em logs.
    """
    _require_superadmin(request)
    token = db.get_agent_token()
    local_ip = discovery.detect_local_ip()
    port = request.url.port or 8000
    default_url = (
        f"{request.url.scheme}://{local_ip}:{port}"
        if request.url.hostname in ("localhost", "127.0.0.1")
        else str(request.base_url).rstrip("/")
    )
    server_url = (payload.server_url or default_url).strip().rstrip("/")
    group = (payload.group_name or "Geral").strip().replace('"', "")
    scan_flag_sh = " --scan-local" if payload.scan_local else ""
    scan_flag_ps = " -ScanLocal" if payload.scan_local else ""
    scan_msi_val = "true" if payload.scan_local else "false"

    linux_cmd = (
        f'curl -fsSL "{server_url}/download/install_linux.sh" | '
        f'sudo bash -s -- --server "{server_url}" --token "{token}" --group "{group}"{scan_flag_sh}'
    )
    win_cmd = (
        f'irm "{server_url}/download/install_windows.ps1" -OutFile "$env:TEMP\\install_sg.ps1"; '
        f'powershell -ExecutionPolicy Bypass -File "$env:TEMP\\install_sg.ps1" '
        f'-ServerUrl "{server_url}" -Token "{token}" -Group "{group}"{scan_flag_ps}'
    )
    win_msi_cmd = (
        f'$msi = "$env:TEMP\\SonarGridAgent.msi"; '
        f'Invoke-WebRequest -Uri "{server_url}/download/SonarGridAgent.msi" -OutFile $msi -UseBasicParsing; '
        f'$a = "/i `"$msi`" /qn SERVER_URL=`"{server_url}`" AGENT_TOKEN=`"{token}`" GROUP_NAME=`"{group}`" SCAN_LOCAL=`"{scan_msi_val}`""; '
        f'$p = Start-Process msiexec.exe -ArgumentList $a -Wait -PassThru; '
        f'if ($p.ExitCode -ne 0) {{ throw "MSI exit code $($p.ExitCode)" }} else {{ "OK: MSI instalado com sucesso" }}'
    )

    targets = [t.strip() for t in payload.targets if t and t.strip()]
    results = []

    if payload.method == "command":
        for ip in targets:
            results.append({
                "ip": ip,
                "status": "command_ready",
                "message": "Comando pronto para copiar e executar no host.",
                "output": f"Linux:\n{linux_cmd}\n\nWindows (PowerShell Admin):\n{win_cmd}\n\nWindows MSI (sem Python):\n{win_msi_cmd}",
            })
        return {"ok": True, "method": "command", "linux_command": linux_cmd, "windows_command": win_cmd, "results": results}

    username = payload.username.strip()
    password = payload.password
    if not username:
        raise HTTPException(status_code=400, detail="Informe o usuário para instalação remota.")

    if payload.method == "ssh":
        ssh_bin = shutil.which("ssh")
        sshpass_bin = shutil.which("sshpass")
        if not ssh_bin:
            raise HTTPException(status_code=400, detail="Cliente 'ssh' não encontrado no servidor.")
        for ip in targets:
            if password and sshpass_bin:
                env_ssh = os.environ.copy()
                env_ssh["SSHPASS"] = password
                cmd = [
                    sshpass_bin, "-e", ssh_bin,
                    "-o", "StrictHostKeyChecking=no",
                    "-o", "ConnectTimeout=8",
                    f"{username}@{ip}",
                    linux_cmd,
                ]
            elif password and not sshpass_bin:
                results.append({
                    "ip": ip,
                    "status": "manual_required",
                    "message": "O servidor Windows não possui 'sshpass' instalado para enviar senha automaticamente via SSH. Copie e execute o comando abaixo (ou use chave SSH):",
                    "output": f'ssh {username}@{ip} \'{linux_cmd}\'',
                })
                continue
            else:
                env_ssh = os.environ.copy()
                cmd = [
                    ssh_bin,
                    "-o", "BatchMode=yes",
                    "-o", "StrictHostKeyChecking=no",
                    "-o", "ConnectTimeout=8",
                    f"{username}@{ip}",
                    linux_cmd,
                ]
            try:
                proc = subprocess.run(cmd, env=env_ssh, capture_output=True, text=True, errors="replace", timeout=90)
                ok = proc.returncode == 0
                results.append({
                    "ip": ip,
                    "status": "success" if ok else "failed",
                    "message": "Agente instalado via SSH." if ok else f"Falha SSH (código {proc.returncode}).",
                    "output": ((proc.stdout or "") + ("\n" + proc.stderr if proc.stderr else "")).strip()[:2000],
                })
            except subprocess.TimeoutExpired:
                results.append({"ip": ip, "status": "failed", "message": "Timeout na conexão SSH (90s).", "output": ""})
            except Exception as exc:
                results.append({"ip": ip, "status": "failed", "message": str(exc), "output": ""})
        return {"ok": True, "method": "ssh", "linux_command": linux_cmd, "windows_command": win_cmd, "results": results}

    # WinRM (Windows PowerShell Invoke-Command) — senha passada via variável de ambiente efêmera
    if os.name != "nt" and not shutil.which("pwsh"):
        raise HTTPException(status_code=400, detail="WinRM requer PowerShell no servidor (Windows ou pwsh).")
    ps_bin = "powershell" if os.name == "nt" else "pwsh"
    remote_script = win_msi_cmd if payload.method == "winrm_msi" else win_cmd

    for ip in targets:
        if not password:
            results.append({
                "ip": ip,
                "status": "manual_required",
                "message": "Informe a senha para executar via WinRM (o Windows bloqueia login remoto com senha em branco), ou execute o comando abaixo no host:",
                "output": remote_script,
            })
            continue
        safe_user = username.replace("'", "''")
        safe_ip = ip.replace("'", "''")
        ps_env = os.environ.copy()
        ps_env["SG_WINRM_PASS"] = password
        ps_script = (
            f"$sec = ConvertTo-SecureString $env:SG_WINRM_PASS -AsPlainText -Force; "
            f"$cred = New-Object System.Management.Automation.PSCredential('{safe_user}', $sec); "
            f"Invoke-Command -ComputerName '{safe_ip}' -Credential $cred -ScriptBlock {{ {remote_script} }}"
        )
        try:
            proc = subprocess.run(
                [ps_bin, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_script],
                env=ps_env,
                capture_output=True, text=True, errors="replace", timeout=150,
            )
            combined_out = ((proc.stdout or "") + ("\n" + proc.stderr if proc.stderr else "")).strip()
            ok = proc.returncode == 0
            results.append({
                "ip": ip,
                "status": "success" if ok else "failed",
                "message": "Agente instalado via WinRM." if ok else _diagnose_winrm_error(combined_out, ip, server_url),
                "output": combined_out[:2500],
            })
        except subprocess.TimeoutExpired:
            results.append({"ip": ip, "status": "failed", "message": "Timeout na execução WinRM (150s).", "output": ""})
        except Exception as exc:
            results.append({"ip": ip, "status": "failed", "message": str(exc), "output": ""})

    return {"ok": True, "method": payload.method, "linux_command": linux_cmd, "windows_command": win_cmd, "results": results}


@app.post("/api/discovery/scan")
def api_start_discovery_scan(payload: ScanRequestPayload):
    if os.environ.get("VERCEL"):
        raise HTTPException(
            status_code=400,
            detail="No modo nuvem, use o botão 'Net Scan via Agente' para varrer a rede local do cliente.",
        )
    global _scan_running
    subnet = (payload.subnet or "").strip() or discovery.detect_default_subnet()

    # Validação prévia do CIDR
    try:
        import ipaddress
        net = ipaddress.ip_network(subnet, strict=False)
        num_hosts = max(1, sum(1 for _ in net.hosts()))
        if num_hosts > discovery.MAX_SCAN_HOSTS:
            raise HTTPException(
                status_code=400,
                detail=f"Sub-rede muito grande ({num_hosts} hosts). Máximo permitido: {discovery.MAX_SCAN_HOSTS} (ex: /24).",
            )
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=400, detail="Formato CIDR inválido. Exemplo válido: 192.168.1.0/24")

    with _scan_lock:
        if _scan_running:
            return JSONResponse(status_code=409, content={"ok": False, "detail": "Já existe uma varredura em andamento."})
        _scan_running = True

    thread = threading.Thread(target=_run_discovery_worker, args=(str(net), payload.scan_ports), daemon=True)
    thread.start()
    return {"ok": True, "subnet": str(net), "message": "Varredura iniciada."}


@app.get("/api/settings")
def api_get_settings(request: Request):
    local_ip = discovery.detect_local_ip()
    port = request.url.port or 8000
    if request.url.hostname in ("localhost", "127.0.0.1"):
        server_url = f"{request.url.scheme}://{local_ip}:{port}"
    else:
        raw_host = (request.url.hostname or "").lower()
        prod_host = (os.getenv("VERCEL_PROJECT_PRODUCTION_URL") or "").strip().lower()
        public_override = (os.getenv("SONARGRID_PUBLIC_URL") or "").strip().rstrip("/")
        if public_override:
            server_url = public_override
        elif raw_host.startswith("sonargrid-agent-") and raw_host.endswith(".vercel.app"):
            server_url = f"https://{prod_host}" if prod_host else "https://sonargrid-agent.vercel.app"
        else:
            server_url = str(request.base_url).rstrip("/")
    role = getattr(request.state, "role", "superadmin")
    tenant_id = getattr(request.state, "tenant_id", "default") or "default"
    if role == "superadmin":
        agent_token = db.get_agent_token()
        t_default = db.get_tenant("default")
        tenant_name = (t_default or {}).get("name") or "Organização Principal"
        is_tenant_token = False
        effective_tid = "default"
    else:
        t = db.get_tenant(tenant_id)
        agent_token = (t or {}).get("agent_token", "")
        tenant_name = (t or {}).get("name") or tenant_id
        is_tenant_token = True
        effective_tid = tenant_id
    return {
        "agent_token": agent_token,
        "server_url": server_url,
        "local_ip": local_ip if role == "superadmin" else "",
        "default_subnet": discovery.detect_default_subnet() if role == "superadmin" else "",
        "offline_threshold_seconds": db.HOST_OFFLINE_THRESHOLD_SECONDS,
        "tenant_id": effective_tid,
        "tenant_name": tenant_name,
        "is_tenant_token": is_tenant_token,
    }


@app.post("/api/settings/rotate-token")
def api_rotate_token(request: Request):
    _require_superadmin(request)
    new_token = db.rotate_agent_token()
    _AGENT_TOKEN_CACHE["value"] = None
    return {"ok": True, "agent_token": new_token, "tenant_id": "default"}


# -----------------------------
# Assinatura, Planos & Webhooks (Asaas / Stripe)
# -----------------------------


class ChangePlanPayload(BaseModel):
    plan_id: str = Field(..., min_length=1)
    gateway: str = "manual"
    gateway_subscription_id: str = ""


class SimulateStatusPayload(BaseModel):
    status: str = Field(..., pattern="^(trialing|active|past_due|canceled)$")
    period_offset_days: Optional[int] = None


@app.get("/api/billing/plans")
def api_billing_plans():
    return {"plans": billing.list_plans()}


@app.get("/api/billing/status")
def api_billing_status(request: Request):
    role = getattr(request.state, "role", "superadmin")
    tenant_id = (
        (request.headers.get("x-tenant-id", "default").strip() or "default")
        if role == "superadmin"
        else getattr(request.state, "tenant_id", "default")
    )
    return billing.evaluate_subscription_access(tenant_id)


@app.get("/api/billing/events")
def api_billing_events(request: Request, limit: int = Query(default=50, ge=1, le=200)):
    _require_superadmin(request)
    tenant_id = request.headers.get("x-tenant-id", "default").strip() or "default"
    return {"events": billing.list_payment_events(tenant_id=tenant_id, limit=limit)}


@app.post("/api/billing/change-plan")
def api_billing_change_plan(payload: ChangePlanPayload, request: Request):
    _require_superadmin(request)
    tenant_id = request.headers.get("x-tenant-id", "default").strip() or "default"
    try:
        access = billing.change_plan(
            tenant_id=tenant_id,
            plan_id=payload.plan_id,
            gateway=payload.gateway,
            gateway_subscription_id=payload.gateway_subscription_id,
        )
        return {"ok": True, **access}
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.post("/api/billing/cancel")
def api_billing_cancel(request: Request):
    _require_superadmin(request)
    tenant_id = request.headers.get("x-tenant-id", "default").strip() or "default"
    try:
        access = billing.set_subscription_status(tenant_id=tenant_id, status="canceled")
        return {"ok": True, **access}
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.post("/api/billing/simulate-status")
def api_billing_simulate_status(payload: SimulateStatusPayload, request: Request):
    _require_superadmin(request)
    if not billing.ALLOW_BILLING_SIMULATION:
        raise HTTPException(status_code=403, detail="Simulação de assinatura desabilitada em produção.")
    tenant_id = request.headers.get("x-tenant-id", "default").strip() or "default"
    try:
        access = billing.set_subscription_status(
            tenant_id=tenant_id,
            status=payload.status,
            period_offset_days=payload.period_offset_days,
        )
        return {"ok": True, **access}
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.post("/api/webhooks/payments")
async def api_payments_webhook(
    request: Request,
    gateway: str = Query(default=""),
    asaas_access_token: Optional[str] = Header(default=None, alias="asaas-access-token"),
    stripe_signature: Optional[str] = Header(default=None, alias="stripe-signature"),
):
    raw_body = await request.body()
    try:
        import json as _json
        payload = _json.loads(raw_body.decode("utf-8")) if raw_body else {}
    except Exception:
        raise HTTPException(status_code=400, detail="Payload JSON inválido.")

    try:
        return billing.process_payment_webhook(
            gateway=gateway,
            payload=payload,
            raw_body=raw_body,
            asaas_token_header=asaas_access_token,
            stripe_sig_header=stripe_signature,
        )
    except PermissionError as e:
        raise HTTPException(status_code=401, detail=str(e))


# -----------------------------
# Painel de Administração do Dono (Superadmin) — Gestão de Tenants
# -----------------------------


class AdminCreateTenantPayload(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    slug: str = Field(default="", max_length=64)
    document: str = Field(default="", max_length=40)
    email: str = Field(default="", max_length=160)
    notes: str = Field(default="", max_length=500)
    agent_token: str = Field(default="", max_length=128)
    plan_id: str = Field(default="trial")
    status: str = Field(default="trialing", pattern="^(trialing|active|past_due|canceled)$")
    period_days: int = Field(default=30, ge=1, le=3650)
    db_mode: str = Field(default="dedicated_schema", pattern="^(dedicated_schema|dedicated_db|shared)$")
    db_url: str = Field(default="", max_length=512)
    db_schema: str = Field(default="", max_length=64)
    admin_username: str = Field(default="", max_length=64)
    admin_password: str = Field(default="", max_length=256)
    admin_role: str = Field(default="tenant_admin", pattern="^(tenant_admin|superadmin)$")


class AdminUpdateTenantPayload(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    document: Optional[str] = Field(default=None, max_length=40)
    email: Optional[str] = Field(default=None, max_length=160)
    notes: Optional[str] = Field(default=None, max_length=500)
    is_active: Optional[bool] = None
    rotate_token: bool = False


class AdminTenantDatabasePayload(BaseModel):
    db_mode: str = Field(default="dedicated_schema", pattern="^(dedicated_schema|dedicated_db|shared)$")
    db_url: str = Field(default="", max_length=512)
    db_schema: str = Field(default="", max_length=64)


class AdminTenantLicensePayload(BaseModel):
    plan_id: Optional[str] = None
    status: Optional[str] = Field(default=None, pattern="^(trialing|active|past_due|canceled)$")
    period_days: Optional[int] = Field(default=None, ge=1, le=3650)


class AdminTenantSubscriptionPayload(BaseModel):
    plan_id: Optional[str] = None
    status: Optional[str] = Field(default=None, pattern="^(trialing|active|past_due|canceled)$")
    period_offset_days: Optional[int] = Field(default=None, ge=-3650, le=3650)
    gateway: str = "manual"


def _issue_and_save_license(tenant_id: str) -> Optional[Dict[str, Any]]:
    tenant = db.get_tenant(tenant_id)
    if not tenant:
        return None
    access = billing.evaluate_subscription_access(tenant_id)
    sub = access.get("subscription") or {}
    plan_id = str(sub.get("plan_id") or "trial")
    status = str(access.get("status") or "trialing")
    max_assets = int((access.get("limits") or {}).get("max_assets", -1))
    now = time.time()
    expires_at = float(access.get("current_period_end") or (now + 30 * 86400))
    db_mode = str(tenant.get("db_mode") or "dedicated_schema")
    db_ref = (
        tenant.get("db_url_masked")
        if db_mode == "dedicated_db"
        else f"schema:{tenant.get('db_schema') or tenant_db.normalize_schema_name(tenant.get('slug') or '')}"
        if db_mode == "dedicated_schema"
        else "shared:public"
    )
    lic = tenant_db.generate_license_token(
        tenant_id=tenant_id,
        slug=str(tenant.get("slug") or tenant_id),
        plan_id=plan_id,
        status=status,
        max_assets=max_assets,
        expires_at=expires_at,
        db_mode=db_mode,
        db_ref=str(db_ref or ""),
        addons=access.get("enabled_addons") or [],
    )
    return db.update_tenant_db_and_license(
        tenant_id,
        license_token=lic,
        license_expires_at=expires_at,
        license_issued_at=now,
    )


class AdminCreateUserPayload(BaseModel):
    username: str = Field(..., min_length=3, max_length=64)
    password: str = Field(..., min_length=auth.MIN_PASSWORD_LEN, max_length=256)
    email: str = Field(default="", max_length=160)
    role: str = Field(default="tenant_admin", pattern="^(tenant_admin|superadmin)$")


@app.get("/api/admin/overview")
def api_admin_overview(request: Request):
    _require_superadmin(request)
    tenants = db.list_tenants()
    users = db.list_tenant_users()
    total_tenants = len(tenants)
    active_subs = sum(1 for t in tenants if t.get("subscription_status") == "active")
    trial_subs = sum(1 for t in tenants if t.get("subscription_status") == "trialing")
    past_due_subs = sum(1 for t in tenants if t.get("subscription_status") == "past_due")
    canceled_subs = sum(1 for t in tenants if t.get("subscription_status") in ("canceled", "none"))
    total_hosts = sum(int(t.get("hosts_count") or 0) for t in tenants)
    mrr_cents = 0
    addons_mrr_cents = 0
    total_active_addons = 0
    for t in tenants:
        t_addons_cents = int(t.get("addons_monthly_cents") or 0)
        total_active_addons += int(t.get("addons_count") or 0)
        if t.get("subscription_status") == "active":
            price = int(t.get("price_cents") or 0)
            cycle = t.get("billing_cycle") or "monthly"
            mrr_cents += int(price / 12) if cycle == "yearly" else price
            mrr_cents += t_addons_cents
            addons_mrr_cents += t_addons_cents
    return {
        "total_tenants": total_tenants,
        "active_tenants": active_subs,
        "trial_tenants": trial_subs,
        "past_due_tenants": past_due_subs,
        "canceled_tenants": canceled_subs,
        "total_hosts": total_hosts,
        "total_users": len(users),
        "mrr_cents": mrr_cents,
        "addons_mrr_cents": addons_mrr_cents,
        "total_active_addons": total_active_addons,
    }


@app.get("/api/admin/tenants")
def api_admin_list_tenants(request: Request):
    _require_superadmin(request)
    return {"tenants": db.list_tenants()}


@app.post("/api/admin/tenants")
def api_admin_create_tenant(payload: AdminCreateTenantPayload, request: Request):
    _require_superadmin(request)
    try:
        tenant = db.create_tenant(
            name=payload.name,
            slug=payload.slug,
            document=payload.document,
            email=payload.email,
            agent_token=payload.agent_token,
            notes=payload.notes,
        )
        tid = tenant["id"]
        # 1) Provisiona banco separado (dedicated_db) ou schema isolado (dedicated_schema)
        prov = tenant_db.provision_tenant_database(
            tenant_id=tid,
            slug=tenant["slug"],
            db_mode=payload.db_mode,
            db_url=payload.db_url,
            db_schema=payload.db_schema,
        )
        db.update_tenant_db_and_license(
            tid,
            db_mode=prov["db_mode"],
            db_url=payload.db_url.strip() if payload.db_mode == "dedicated_db" else "",
            db_schema=prov["db_schema"],
            db_status=prov["db_status"],
            db_error=prov["db_error"],
            db_provisioned_at=prov["db_provisioned_at"],
        )
        # 2) Configura assinatura inicial (teste ou venda)
        if payload.plan_id:
            try:
                billing.change_plan(tenant_id=tid, plan_id=payload.plan_id, gateway="manual")
                if payload.status:
                    billing.set_subscription_status(
                        tenant_id=tid,
                        status=payload.status,
                        period_offset_days=payload.period_days,
                    )
            except ValueError:
                pass
        # 3) Gera token de licença assinado vinculado ao tenant e ao banco
        _issue_and_save_license(tid)
        # 4) Cria usuário do cliente (opcional)
        created_user = None
        if payload.admin_username.strip():
            if len(payload.admin_password) < auth.MIN_PASSWORD_LEN:
                raise HTTPException(
                    status_code=400,
                    detail=f"A senha do usuário do tenant deve ter pelo menos {auth.MIN_PASSWORD_LEN} caracteres.",
                )
            created_user = db.create_tenant_user(
                username=payload.admin_username.strip(),
                password_hash=auth.hash_password(payload.admin_password),
                tenant_id=tid,
                role=payload.admin_role,
                email=payload.email.strip(),
            )
        return {"ok": True, "tenant": db.get_tenant(tid), "provisioning": prov, "user": created_user}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.patch("/api/admin/tenants/{tenant_id}")
def api_admin_update_tenant(tenant_id: str, payload: AdminUpdateTenantPayload, request: Request):
    _require_superadmin(request)
    updated = db.update_tenant(
        tenant_id=tenant_id,
        name=payload.name,
        document=payload.document,
        email=payload.email,
        notes=payload.notes,
        is_active=payload.is_active,
        rotate_token=payload.rotate_token,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Tenant não encontrado.")
    return {"ok": True, "tenant": updated}


@app.delete("/api/admin/tenants/{tenant_id}")
def api_admin_delete_tenant(tenant_id: str, request: Request):
    _require_superadmin(request)
    try:
        ok = db.delete_tenant(tenant_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not ok:
        raise HTTPException(status_code=404, detail="Tenant não encontrado.")
    billing.invalidate_subscription_cache(tenant_id)
    return {"ok": True}


@app.post("/api/admin/tenants/{tenant_id}/database")
def api_admin_configure_tenant_database(
    tenant_id: str,
    payload: AdminTenantDatabasePayload,
    request: Request,
):
    _require_superadmin(request)
    tenant = db.get_tenant(tenant_id)
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant não encontrado.")
    effective_url = payload.db_url.strip() or (
        db.get_tenant_raw_db_url(tenant_id) if payload.db_mode == "dedicated_db" else ""
    )
    prov = tenant_db.provision_tenant_database(
        tenant_id=tenant_id,
        slug=tenant["slug"],
        db_mode=payload.db_mode,
        db_url=effective_url,
        db_schema=payload.db_schema or tenant.get("db_schema") or "",
    )
    db.update_tenant_db_and_license(
        tenant_id,
        db_mode=prov["db_mode"],
        db_url=effective_url if payload.db_mode == "dedicated_db" else "",
        db_schema=prov["db_schema"],
        db_status=prov["db_status"],
        db_error=prov["db_error"],
        db_provisioned_at=prov["db_provisioned_at"],
    )
    updated = _issue_and_save_license(tenant_id) or db.get_tenant(tenant_id)
    return {"ok": bool(prov.get("ok")), "provisioning": prov, "tenant": updated}


@app.post("/api/admin/tenants/{tenant_id}/license")
def api_admin_issue_tenant_license(
    tenant_id: str,
    payload: AdminTenantLicensePayload,
    request: Request,
):
    _require_superadmin(request)
    if not db.get_tenant(tenant_id):
        raise HTTPException(status_code=404, detail="Tenant não encontrado.")
    try:
        if payload.plan_id:
            billing.change_plan(tenant_id=tenant_id, plan_id=payload.plan_id, gateway="manual")
        if payload.status or payload.period_days is not None:
            cur = billing.evaluate_subscription_access(tenant_id)
            billing.set_subscription_status(
                tenant_id=tenant_id,
                status=payload.status or cur.get("status") or "active",
                period_offset_days=payload.period_days,
            )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    updated = _issue_and_save_license(tenant_id)
    return {"ok": True, "tenant": updated}


@app.get("/api/license/verify")
def api_license_verify(token: str = Query(..., min_length=8)):
    return tenant_db.verify_license_token(token)


@app.post("/api/admin/tenants/{tenant_id}/subscription")
def api_admin_update_tenant_subscription(
    tenant_id: str,
    payload: AdminTenantSubscriptionPayload,
    request: Request,
):
    _require_superadmin(request)
    if not db.get_tenant(tenant_id):
        raise HTTPException(status_code=404, detail="Tenant não encontrado.")
    try:
        if payload.plan_id:
            access = billing.change_plan(
                tenant_id=tenant_id,
                plan_id=payload.plan_id,
                gateway=payload.gateway,
            )
            if payload.status or payload.period_offset_days is not None:
                access = billing.set_subscription_status(
                    tenant_id=tenant_id,
                    status=payload.status or access.get("status", "active"),
                    period_offset_days=payload.period_offset_days,
                )
            updated = _issue_and_save_license(tenant_id)
            return {"ok": True, **access, "license_token": (updated or {}).get("license_token", "")}
        if payload.status:
            access = billing.set_subscription_status(
                tenant_id=tenant_id,
                status=payload.status,
                period_offset_days=payload.period_offset_days,
            )
            updated = _issue_and_save_license(tenant_id)
            return {"ok": True, **access, "license_token": (updated or {}).get("license_token", "")}
        return {"ok": True, **billing.evaluate_subscription_access(tenant_id)}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/admin/tenants/{tenant_id}/users")
def api_admin_list_tenant_users(tenant_id: str, request: Request):
    _require_superadmin(request)
    return {"users": db.list_tenant_users(tenant_id=tenant_id)}


@app.post("/api/admin/tenants/{tenant_id}/users")
def api_admin_create_tenant_user(tenant_id: str, payload: AdminCreateUserPayload, request: Request):
    _require_superadmin(request)
    try:
        user = db.create_tenant_user(
            username=payload.username,
            password_hash=auth.hash_password(payload.password),
            tenant_id=tenant_id,
            role=payload.role,
            email=payload.email,
        )
        return {"ok": True, "user": user}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.delete("/api/admin/users/{user_id}")
def api_admin_delete_tenant_user(user_id: str, request: Request):
    _require_superadmin(request)
    if not db.delete_tenant_user(user_id):
        raise HTTPException(status_code=404, detail="Usuário não encontrado.")
    return {"ok": True}


class AssignHostTenantPayload(BaseModel):
    tenant_id: str = Field(..., min_length=1, max_length=64)


class AdminDelegatedScanPayload(BaseModel):
    host_id: str = Field(..., min_length=1, max_length=128)
    subnet: str = Field(..., min_length=7, max_length=64)
    scan_ports: bool = True
    snmp_enabled: bool = True
    snmp_community: str = Field(default="public", max_length=64)


@app.get("/api/admin/agents")
def api_admin_list_agents(request: Request):
    _require_superadmin(request)
    tenants_by_id = {t["id"]: t.get("name", t["id"]) for t in db.list_tenants()}
    agents = []
    for h in db.list_hosts(tenant_id=None):
        if not h.get("has_agent"):
            continue
        tid = h.get("tenant_id") or "default"
        agents.append(
            {
                "id": h["id"],
                "hostname": h.get("hostname") or h["id"],
                "alias": h.get("alias") or "",
                "ip_address": h.get("ip_address") or "",
                "os_name": h.get("os_name") or "",
                "agent_version": h.get("agent_version") or "",
                "status": h.get("status") or "offline",
                "last_seen": h.get("last_seen"),
                "tenant_id": tid,
                "tenant_name": tenants_by_id.get(tid, tid),
            }
        )
    return {"ok": True, "agents": agents}


@app.post("/api/admin/hosts/{host_id}/assign-tenant")
def api_admin_assign_host_tenant(host_id: str, payload: AssignHostTenantPayload, request: Request):
    _require_superadmin(request)
    host = db.get_host(host_id)
    if not host:
        raise HTTPException(status_code=404, detail="Host não encontrado.")
    target = db.get_tenant(payload.tenant_id.strip())
    if not target:
        raise HTTPException(status_code=404, detail="Tenant de destino não encontrado.")
    previous = host.get("tenant_id") or "default"
    if previous != target["id"]:
        db.retire_agent_token(db.current_agent_token(previous), previous, host_id=host_id)
    db.set_host_tenant(host_id, target["id"])
    return {
        "ok": True,
        "host_id": host_id,
        "tenant_id": target["id"],
        "tenant_name": target.get("name", target["id"]),
    }


@app.post("/api/admin/tenants/{tenant_id}/scan")
def api_admin_delegated_scan(tenant_id: str, payload: AdminDelegatedScanPayload, request: Request):
    _require_superadmin(request)
    target = db.get_tenant(tenant_id)
    if not target:
        raise HTTPException(status_code=404, detail="Tenant de destino não encontrado.")
    host = db.get_host(payload.host_id.strip())
    if not host or not host.get("has_agent"):
        raise HTTPException(status_code=404, detail="Agente executor não encontrado.")
    try:
        clean_subnet = _validate_private_subnet(payload.subnet)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    clean_comm = "".join(ch for ch in (payload.snmp_community or "public") if 32 <= ord(ch) <= 126).strip()[:64] or "public"
    req = db.create_scan_request(
        host_id=host["id"],
        subnet=clean_subnet,
        scan_ports=payload.scan_ports,
        snmp_enabled=payload.snmp_enabled,
        snmp_community=clean_comm,
        requested_by="admin_delegated",
        target_tenant_id=target["id"],
    )
    return {
        "ok": True,
        "request": req,
        "target_tenant_name": target.get("name", target["id"]),
        "agent_name": host.get("alias") or host.get("hostname") or host["id"],
    }


@app.post("/api/discovery/ping")
def api_discovery_ping(request: Request, payload: Dict[str, Any] = Body(default={})):
    """Dispara uma varredura rápida (ping) usando o agente online do tenant."""
    role = getattr(request.state, "role", "superadmin")
    tenant_id = getattr(request.state, "tenant_id", "default")
    tenant_filter = None if role == "superadmin" else tenant_id
    hosts = [h for h in db.list_hosts(tenant_id=tenant_filter) if h.get("has_agent")]
    online = [h for h in hosts if h.get("status") == "online"]
    chosen = online[0] if online else (hosts[0] if hosts else None)
    if not chosen:
        return {
            "ok": False,
            "message": "Nenhum agente online disponível neste tenant para executar o ping na LAN.",
        }
    subnet = str(payload.get("subnet") or "").strip() or _suggest_subnet_from_hosts(tenant_filter)
    req = db.create_scan_request(
        host_id=chosen["id"],
        subnet=subnet,
        scan_ports=False,
        snmp_enabled=False,
        requested_by="ping_quick",
        target_tenant_id="" if role == "superadmin" else tenant_id,
    )
    return {
        "ok": True,
        "message": f"Ping/varredura rápida agendado via {chosen.get('alias') or chosen.get('hostname')} ({subnet}).",
        "request": req,
    }


@app.get("/api/software")
def api_software_catalog(request: Request):
    """Lista o catálogo agregado de softwares instalados, SOs, antivírus e bancos SQL do tenant."""
    role = getattr(request.state, "role", "superadmin")
    tenant_filter = None if role == "superadmin" else getattr(request.state, "tenant_id", "default")
    items = db.list_software_catalog(tenant_id=tenant_filter)
    cfg = _load_updates_config(request)
    overrides = cfg.get("package_overrides") or {}
    tenant_host_ids = {h["id"] for h in db.list_hosts(tenant_id=tenant_filter)}
    detected: Dict[str, Dict[str, str]] = {}
    for t in db.list_tasks(limit=100):
        if (
            t.get("host_id") in tenant_host_ids
            and str(t.get("title") or "").startswith("[Check Update]")
            and t.get("status") == "success"
        ):
            parsed = _parse_winget_upgrades(str(t.get("stdout") or ""))
            for k, v in parsed.items():
                detected.setdefault(k, v)
    vendor_cache = vendor_versions.fetch_latest_versions(
        [sw["name"] for sw in items], force=False, db_module=db
    )
    vendor_keys = list(vendor_cache.keys())
    android_pkgs = [
        str(sw.get("publisher") or "").strip()
        for sw in items
        if vendor_versions.is_android_package(str(sw.get("publisher") or ""))
    ]
    play_cache = (
        vendor_versions.fetch_play_store_versions(
            android_pkgs, force=False, db_module=db, max_fetch=25, sonargrid_version=APP_VERSION
        )
        if android_pkgs
        else {}
    )
    for sw in items:
        meta = _lookup_vendor_meta(sw["name"], overrides)
        up = detected.get(meta["winget_id"].lower()) or detected.get(sw["name"].lower())
        pub_val = str(sw.get("publisher") or "").strip()
        play_entry = play_cache.get(pub_val.lower()) if vendor_versions.is_android_package(pub_val) else None
        vkey = vendor_versions.match_vendor_key(sw["name"], vendor_keys)
        v_entry = vendor_cache.get(vkey) if vkey else None
        if up and up.get("available"):
            sw["latest_version"] = up["available"]
            sw["version_source"] = "winget"
        elif play_entry and play_entry.get("version"):
            sw["latest_version"] = str(play_entry["version"])
            sw["version_source"] = str(play_entry.get("source") or "Google Play Store")
        elif v_entry and v_entry.get("version"):
            sw["latest_version"] = str(v_entry["version"])
            sw["version_source"] = str(v_entry.get("source") or "vendor")
        else:
            sw["latest_version"] = ""
            sw["version_source"] = ""
    return {"items": items, "total": len(items)}


def _dashboard_config_key(request: Request) -> str:
    tid = (getattr(request.state, "tenant_id", "default") or "default").strip() or "default"
    return f"dashboard_config_{tid}"


@app.get("/api/dashboard/config")
def api_get_dashboard_config(request: Request):
    raw = db.get_setting(_dashboard_config_key(request), "")
    if raw:
        try:
            data = json.loads(raw)
            if isinstance(data, dict):
                return {"config": data}
        except Exception:
            pass
    return {"config": None}


@app.post("/api/dashboard/config")
def api_save_dashboard_config(request: Request, payload: Dict[str, Any] = Body(default={})):
    cfg = payload.get("config")
    if not isinstance(cfg, dict):
        raise HTTPException(status_code=400, detail="Configuração inválida.")
    db.set_setting(_dashboard_config_key(request), json.dumps(cfg, ensure_ascii=False))
    return {"ok": True, "config": cfg}


def _reports_templates_key(request: Request) -> str:
    tid = (getattr(request.state, "tenant_id", "default") or "default").strip() or "default"
    return f"custom_reports_{tid}"


def _load_report_templates(request: Request) -> List[Dict[str, Any]]:
    raw = db.get_setting(_reports_templates_key(request), "")
    if raw:
        try:
            data = json.loads(raw)
            if isinstance(data, list):
                return [x for x in data if isinstance(x, dict)]
        except Exception:
            pass
    return []


@app.get("/api/reports/templates")
def api_list_report_templates(request: Request):
    templates = _load_report_templates(request)
    return {"templates": templates}


@app.post("/api/reports/templates")
def api_save_report_template(request: Request, payload: Dict[str, Any] = Body(default={})):
    name = str(payload.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Informe o nome do relatório.")
    templates = _load_report_templates(request)
    tid = str(payload.get("id") or "").strip() or f"rep_{secrets.token_hex(6)}"
    now = time.time()
    new_tpl = {
        "id": tid,
        "name": name[:120],
        "description": str(payload.get("description") or "").strip()[:300],
        "source": str(payload.get("source") or "hosts").strip(),
        "columns": list(payload.get("columns") or []),
        "rules": list(payload.get("rules") or []),
        "updated_at": now,
    }
    replaced = False
    for idx, cur in enumerate(templates):
        if cur.get("id") == tid:
            new_tpl["created_at"] = cur.get("created_at") or now
            templates[idx] = new_tpl
            replaced = True
            break
    if not replaced:
        new_tpl["created_at"] = now
        templates.insert(0, new_tpl)
    db.set_setting(_reports_templates_key(request), json.dumps(templates, ensure_ascii=False))
    return {"ok": True, "template": new_tpl, "templates": templates}


@app.delete("/api/reports/templates/{template_id}")
def api_delete_report_template(template_id: str, request: Request):
    templates = _load_report_templates(request)
    kept = [t for t in templates if str(t.get("id")) != template_id]
    if len(kept) == len(templates):
        raise HTTPException(status_code=404, detail="Relatório não encontrado.")
    db.set_setting(_reports_templates_key(request), json.dumps(kept, ensure_ascii=False))
    return {"ok": True, "templates": kept}


_VENDOR_PACKAGE_MAP: List[Dict[str, str]] = [
    {"match": "google chrome", "winget_id": "Google.Chrome", "apt_pkg": "google-chrome-stable", "vendor_url": "https://www.google.com/chrome/"},
    {"match": "mozilla firefox", "winget_id": "Mozilla.Firefox", "apt_pkg": "firefox", "vendor_url": "https://www.mozilla.org/firefox/"},
    {"match": "microsoft edge", "winget_id": "Microsoft.Edge", "apt_pkg": "microsoft-edge-stable", "vendor_url": "https://www.microsoft.com/edge"},
    {"match": "7-zip", "winget_id": "7zip.7zip", "apt_pkg": "p7zip-full", "vendor_url": "https://www.7-zip.org/"},
    {"match": "vlc", "winget_id": "VideoLAN.VLC", "apt_pkg": "vlc", "vendor_url": "https://www.videolan.org/vlc/"},
    {"match": "adobe acrobat", "winget_id": "Adobe.Acrobat.Reader.64-bit", "apt_pkg": "", "vendor_url": "https://get.adobe.com/reader/"},
    {"match": "notepad++", "winget_id": "Notepad++.Notepad++", "apt_pkg": "", "vendor_url": "https://notepad-plus-plus.org/"},
    {"match": "git", "winget_id": "Git.Git", "apt_pkg": "git", "vendor_url": "https://git-scm.com/downloads"},
    {"match": "python", "winget_id": "Python.Python.3.12", "apt_pkg": "python3", "vendor_url": "https://www.python.org/downloads/"},
    {"match": "node.js", "winget_id": "OpenJS.NodeJS.LTS", "apt_pkg": "nodejs", "vendor_url": "https://nodejs.org/"},
    {"match": "visual studio code", "winget_id": "Microsoft.VisualStudioCode", "apt_pkg": "code", "vendor_url": "https://code.visualstudio.com/"},
    {"match": "anydesk", "winget_id": "AnyDeskSoftwareGmbH.AnyDesk", "apt_pkg": "anydesk", "vendor_url": "https://anydesk.com/downloads"},
    {"match": "teamviewer", "winget_id": "TeamViewer.TeamViewer", "apt_pkg": "teamviewer", "vendor_url": "https://www.teamviewer.com/"},
    {"match": "winrar", "winget_id": "RARLab.WinRAR", "apt_pkg": "", "vendor_url": "https://www.win-rar.com/"},
    {"match": "zoom", "winget_id": "Zoom.Zoom", "apt_pkg": "zoom", "vendor_url": "https://zoom.us/download"},
    {"match": "slack", "winget_id": "SlackTechnologies.Slack", "apt_pkg": "slack-desktop", "vendor_url": "https://slack.com/downloads"},
    {"match": "discord", "winget_id": "Discord.Discord", "apt_pkg": "discord", "vendor_url": "https://discord.com/download"},
    {"match": "libreoffice", "winget_id": "TheDocumentFoundation.LibreOffice", "apt_pkg": "libreoffice", "vendor_url": "https://www.libreoffice.org/download/"},
    {"match": "filezilla", "winget_id": "TimKosse.FileZilla.Client", "apt_pkg": "filezilla", "vendor_url": "https://filezilla-project.org/"},
    {"match": "putty", "winget_id": "PuTTY.PuTTY", "apt_pkg": "putty", "vendor_url": "https://www.putty.org/"},
    {"match": "openvpn", "winget_id": "OpenVPNTechnologies.OpenVPNConnect", "apt_pkg": "openvpn", "vendor_url": "https://openvpn.net/client/"},
    {"match": "brave", "winget_id": "Brave.Brave", "apt_pkg": "brave-browser", "vendor_url": "https://brave.com/download/"},
    {"match": "postgresql", "winget_id": "PostgreSQL.PostgreSQL", "apt_pkg": "postgresql", "vendor_url": "https://www.postgresql.org/download/"},
    {"match": "java", "winget_id": "EclipseAdoptium.Temurin.21.JRE", "apt_pkg": "default-jre", "vendor_url": "https://adoptium.net/"},
    {"match": "dbeaver", "winget_id": "DBeaver.DBeaver.Community", "apt_pkg": "dbeaver-ce", "vendor_url": "https://dbeaver.io/download/"},
    {"match": "wireshark", "winget_id": "WiresharkFoundation.Wireshark", "apt_pkg": "wireshark", "vendor_url": "https://www.wireshark.org/download.html"},
]


def _updates_config_key(request: Request) -> str:
    tid = (getattr(request.state, "tenant_id", "default") or "default").strip() or "default"
    return f"updates_config_{tid}"


def _default_updates_config() -> Dict[str, Any]:
    return {
        "mode": "vendor",  # "vendor" | "fileserver"
        "file_server_url": "",
        "file_server_user": "",
        "file_server_path_pattern": "{software}/{software}.exe",
        "auto_check": False,
        "package_overrides": {},  # software_name_lower -> {"winget_id": "...", "local_file": "...", "vendor_url": "..."}
    }


def _load_updates_config(request: Request) -> Dict[str, Any]:
    cfg = _default_updates_config()
    raw = db.get_setting(_updates_config_key(request), "")
    if raw:
        try:
            data = json.loads(raw)
            if isinstance(data, dict):
                cfg.update(data)
        except Exception:
            pass
    if not isinstance(cfg.get("package_overrides"), dict):
        cfg["package_overrides"] = {}
    return cfg


def _lookup_vendor_meta(name: str, overrides: Dict[str, Any]) -> Dict[str, str]:
    low = (name or "").strip().lower()
    ov = overrides.get(low) if isinstance(overrides.get(low), dict) else {}
    found = {"winget_id": "", "apt_pkg": "", "vendor_url": "", "local_file": ""}
    matched_key = vendor_versions.match_vendor_key(low, [r["match"] for r in _VENDOR_PACKAGE_MAP])
    if matched_key:
        for row in _VENDOR_PACKAGE_MAP:
            if row["match"] == matched_key:
                found.update(row)
                break
    for k in ("winget_id", "apt_pkg", "vendor_url", "local_file"):
        if ov.get(k):
            found[k] = str(ov[k]).strip()
    return found


def _safe_ps_arg(val: str) -> str:
    """Escape a string safely for single-quoted PowerShell literals."""
    return (val or "").replace("'", "''").replace("\n", " ").replace("\r", " ").strip()


def _safe_pkg_token(val: str) -> str:
    """Allow only safe identifier characters for apt/winget package IDs."""
    import re as _re
    return _re.sub(r"[^a-zA-Z0-9._+\-]", "", (val or "").strip())


def _parse_winget_upgrades(stdout: str) -> Dict[str, Dict[str, str]]:
    """Parse `winget upgrade` table output into {name_or_id_lower: {version, available, id}}."""
    out: Dict[str, Dict[str, str]] = {}
    if not stdout:
        return out
    for line in stdout.splitlines():
        s = line.strip()
        if not s or s.startswith("-") or s.startswith("Name ") or s.startswith("Nome "):
            continue
        if "upgrades available" in s.lower() or "atualiza" in s.lower():
            continue
        parts = s.split()
        if len(parts) >= 4 and ("winget" in parts[-1].lower() or "." in parts[-3]):
            # Typical: <Name...> <Id> <Version> <Available> <Source>
            avail = parts[-2]
            cur_v = parts[-3]
            pkg_id = parts[-4]
            name = " ".join(parts[:-4]).strip()
            entry = {"id": pkg_id, "version": cur_v, "available": avail, "name": name}
            if pkg_id:
                out[pkg_id.lower()] = entry
            if name:
                out[name.lower()] = entry
    return out


@app.get("/api/updates/config")
def api_get_updates_config(request: Request):
    return {"config": _load_updates_config(request)}


@app.post("/api/updates/config")
def api_save_updates_config(request: Request, payload: Dict[str, Any] = Body(default={})):
    raw_cfg = payload.get("config") if isinstance(payload.get("config"), dict) else payload
    cur = _load_updates_config(request)
    mode = str(raw_cfg.get("mode") or cur["mode"]).strip().lower()
    if mode not in ("vendor", "fileserver"):
        mode = "vendor"
    if getattr(request.state, "role", "superadmin") != "superadmin" and (
        mode == "fileserver" or raw_cfg.get("file_server_url") or raw_cfg.get("package_overrides")
    ):
        raise HTTPException(status_code=403, detail="Origem personalizada é restrita ao administrador do software.")
    cur["mode"] = mode
    cur["file_server_url"] = str(raw_cfg.get("file_server_url") or "").strip()[:500]
    cur["file_server_user"] = str(raw_cfg.get("file_server_user") or "").strip()[:200]
    cur["file_server_path_pattern"] = str(raw_cfg.get("file_server_path_pattern") or "{software}/{software}.exe").strip()[:300]
    cur["auto_check"] = bool(raw_cfg.get("auto_check", False))
    if isinstance(raw_cfg.get("package_overrides"), dict):
        cur["package_overrides"] = raw_cfg["package_overrides"]
    db.set_setting(_updates_config_key(request), json.dumps(cur, ensure_ascii=False))
    return {"ok": True, "config": cur}


@app.get("/api/updates")
def api_list_updates(request: Request):
    role = getattr(request.state, "role", "superadmin")
    tenant_filter = None if role == "superadmin" else getattr(request.state, "tenant_id", "default")
    cfg = _load_updates_config(request)
    overrides = cfg.get("package_overrides") or {}
    hosts = db.list_hosts(tenant_id=tenant_filter)
    host_map = {h["id"]: h for h in hosts}
    tenant_host_ids = set(host_map.keys())

    # Collect recent update tasks scoped to this tenant
    all_tasks = db.list_tasks(limit=150)
    update_tasks = [
        t for t in all_tasks
        if t.get("host_id") in tenant_host_ids
        and (str(t.get("title") or "").startswith("[Update]") or str(t.get("title") or "").startswith("[Check Update]"))
    ]

    # Extract latest available versions reported by agents' `[Check Update]` tasks
    detected_upgrades: Dict[str, Dict[str, str]] = {}
    for t in update_tasks:
        if str(t.get("title") or "").startswith("[Check Update]") and t.get("status") == "success":
            parsed = _parse_winget_upgrades(str(t.get("stdout") or ""))
            for k, v in parsed.items():
                detected_upgrades.setdefault(k, v)

    # Also detect active/pending update task per software name
    active_sw_status: Dict[str, str] = {}
    for t in update_tasks:
        title = str(t.get("title") or "")
        if title.startswith("[Update] "):
            sw_part = title.replace("[Update] ", "", 1).split(" (", 1)[0].strip().lower()
            if sw_part and sw_part not in active_sw_status:
                active_sw_status[sw_part] = str(t.get("status") or "pending")

    catalog = db.list_software_catalog(tenant_id=tenant_filter)
    vendor_cache = vendor_versions.fetch_latest_versions(
        [sw["name"] for sw in catalog], force=False, db_module=db
    )
    vendor_keys = list(vendor_cache.keys())
    android_pkgs = [
        str(sw.get("publisher") or "").strip()
        for sw in catalog
        if vendor_versions.is_android_package(str(sw.get("publisher") or ""))
    ]
    play_cache = (
        vendor_versions.fetch_play_store_versions(
            android_pkgs, force=False, db_module=db, max_fetch=25, sonargrid_version=APP_VERSION
        )
        if android_pkgs
        else {}
    )
    items = []
    for sw in catalog:
        sw_name = sw["name"]
        low = sw_name.lower()
        if str(sw.get("type") or "").upper() == "SO":
            continue
        if low in ("sem agente", "desconhecido", "n/a", "windows", "android", "linux"):
            continue
        pub_val = str(sw.get("publisher") or "").strip()
        is_android_pkg = vendor_versions.is_android_package(pub_val)
        play_entry = play_cache.get(pub_val.lower()) if is_android_pkg else None
        meta = _lookup_vendor_meta(sw_name, overrides)
        up = detected_upgrades.get(meta["winget_id"].lower()) or detected_upgrades.get(low)
        vkey = vendor_versions.match_vendor_key(sw_name, vendor_keys)
        v_entry = vendor_cache.get(vkey) if vkey else None
        inst_ver = str(sw.get("version") or "")
        version_source = ""
        if up and up.get("available"):
            latest_ver = str(up["available"])
            version_source = "winget"
        elif play_entry and play_entry.get("version"):
            latest_ver = str(play_entry["version"])
            version_source = str(play_entry.get("source") or "Google Play Store")
        elif v_entry and v_entry.get("version"):
            latest_ver = str(v_entry["version"])
            version_source = str(v_entry.get("source") or "vendor")
        else:
            latest_ver = ""

        status = "unknown"
        if low in active_sw_status and active_sw_status[low] in ("pending", "running"):
            status = "updating"
        elif latest_ver:
            cmp_res = vendor_versions.compare_versions(inst_ver, latest_ver)
            if cmp_res == -1:
                status = "outdated"
            elif cmp_res is not None:
                status = "up_to_date"
            else:
                status = "outdated" if latest_ver != inst_ver else "up_to_date"
        elif meta["winget_id"] or meta["apt_pkg"] or meta["vendor_url"] or is_android_pkg:
            status = "tracked"

        sw_hosts = [
            {
                "id": hid,
                "name": host_map[hid].get("alias") or host_map[hid].get("hostname") or hid,
                "os_name": host_map[hid].get("os_name") or "",
                "status": host_map[hid].get("status") or "offline",
                "has_agent": bool(host_map[hid].get("has_agent")),
            }
            for hid in sw.get("host_ids", [])
            if hid in host_map
        ]

        items.append({
            "key": sw["key"],
            "name": sw_name,
            "version": inst_ver,
            "publisher": pub_val,
            "type": sw.get("type") or "",
            "platform": sw.get("platform") or "",
            "total": sw.get("total") or 0,
            "winget_id": meta["winget_id"],
            "apt_pkg": meta["apt_pkg"],
            "vendor_url": (
                vendor_versions.play_store_url(pub_val)
                if (is_android_pkg and pub_val.lower() != "com.sonargrid.agent")
                else meta["vendor_url"]
            ),
            "local_file": meta["local_file"],
            "latest_version": latest_ver,
            "version_source": version_source,
            "update_status": status,
            "hosts": sw_hosts,
            "host_ids": [h["id"] for h in sw_hosts],
        })

    # Sort outdated first, then tracked, then alphabetically
    rank = {"outdated": 0, "updating": 1, "tracked": 2, "up_to_date": 3, "unknown": 4}
    items.sort(key=lambda x: (rank.get(x["update_status"], 9), -x["total"], x["name"].lower()))

    return {
        "config": cfg,
        "items": items,
        "tasks": update_tasks[:40],
        "summary": {
            "total": len(items),
            "outdated": sum(1 for i in items if i["update_status"] == "outdated"),
            "tracked": sum(1 for i in items if i["update_status"] == "tracked"),
            "up_to_date": sum(1 for i in items if i["update_status"] == "up_to_date"),
            "updating": sum(1 for i in items if i["update_status"] == "updating"),
        },
    }


@app.post("/api/updates/check")
def api_updates_check(request: Request, payload: Dict[str, Any] = Body(default={})):
    """Consulta versões oficiais nos sites dos fabricantes, Google Play Store e agenda winget/apt nos agentes online."""
    role = getattr(request.state, "role", "superadmin")
    tenant_filter = None if role == "superadmin" else getattr(request.state, "tenant_id", "default")
    requested_host_ids = payload.get("host_ids") or []
    req_set = set(requested_host_ids) if requested_host_ids else None

    # 1. Verificação imediata nos sites/APIs oficiais dos fabricantes (servidor)
    catalog = db.list_software_catalog(tenant_id=tenant_filter)
    scoped_catalog = (
        [sw for sw in catalog if any(hid in req_set for hid in (sw.get("host_ids") or []))]
        if req_set
        else catalog
    )
    vendor_cache = vendor_versions.fetch_latest_versions(
        [sw["name"] for sw in scoped_catalog], force=True, db_module=db
    )
    vendor_count = sum(1 for v in vendor_cache.values() if v.get("version"))

    # 2. Verificação de apps Android na Google Play Store (em lotes para manter resposta rápida)
    android_pkgs = [
        str(sw.get("publisher") or "").strip()
        for sw in scoped_catalog
        if vendor_versions.is_android_package(str(sw.get("publisher") or ""))
    ]
    play_count = 0
    if android_pkgs:
        play_cache = vendor_versions.fetch_play_store_versions(
            android_pkgs, force=True, db_module=db, max_fetch=40, sonargrid_version=APP_VERSION
        )
        play_count = sum(1 for v in play_cache.values() if v.get("version"))

    # Pede a conferência do token em todos os agentes do escopo, inclusive Android
    _request_token_sync([
        h for h in db.list_hosts(tenant_id=tenant_filter)
        if h.get("has_agent") and (not req_set or h["id"] in req_set)
    ])

    # 3. Verificação complementar nos agentes online (winget / apt)
    hosts = [
        h for h in db.list_hosts(tenant_id=tenant_filter)
        if h.get("has_agent") and "android" not in (h.get("os_name") or "").lower()
    ]
    if req_set:
        hosts = [h for h in hosts if h["id"] in req_set]
    online_hosts = [h for h in hosts if h.get("status") == "online"]
    targets = online_hosts if online_hosts else hosts[:10]

    queued = 0
    for h in targets:
        os_low = (h.get("os_name") or "").lower()
        task_id = f"updchk_{secrets.token_hex(6)}"
        if "win" in os_low:
            shell = "powershell"
            cmd = vendor_versions.build_winget_check_ps()
        else:
            shell = "bash"
            cmd = "apt list --upgradable 2>/dev/null || true"
        db.create_task(
            task_id=task_id,
            host_id=h["id"],
            title="[Check Update] Verificação de softwares desatualizados",
            shell=shell,
            command=cmd,
            timeout_seconds=180,
            created_by=getattr(request.state, "user", "dashboard"),
        )
        queued += 1

    parts = []
    if vendor_count > 0:
        parts.append(f"{vendor_count} versão(ões) de fabricantes")
    if play_count > 0:
        parts.append(f"{play_count} app(s) Android na Play Store")
    if queued > 0:
        parts.append(f"winget/APT agendado em {queued} equipamento(s)")
    msg = (
        "Consulta concluída: " + ", ".join(parts) + "."
        if parts
        else "Verificação concluída."
    )
    return {
        "ok": True,
        "queued": queued,
        "vendor_checked": vendor_count,
        "android_checked": play_count,
        "message": msg,
    }


@app.post("/api/updates/apply")
def api_updates_apply(request: Request, payload: Dict[str, Any] = Body(default={})):
    """Envia tarefa silenciosa de atualização (direto do fabricante ou via File Server local)."""
    role = getattr(request.state, "role", "superadmin")
    tenant_filter = None if role == "superadmin" else getattr(request.state, "tenant_id", "default")
    cfg = _load_updates_config(request)
    if role != "superadmin":
        # Cliente só usa o catálogo oficial: sem URL, arquivo ou pacote escolhidos por ele
        if str(payload.get("source") or "").strip().lower() == "fileserver" or any(
            payload.get(k) for k in ("local_file", "file_server_url", "winget_id", "apt_pkg")
        ):
            raise HTTPException(status_code=403, detail="Origem personalizada é restrita ao administrador do software.")
        cfg = _default_updates_config()
    overrides = cfg.get("package_overrides") or {}
    source = str(payload.get("source") or cfg.get("mode") or "vendor").strip().lower()
    if source not in ("vendor", "fileserver"):
        source = "vendor"

    software_name = str(payload.get("software_name") or "").strip()
    if not software_name:
        raise HTTPException(status_code=400, detail="Informe o nome do software.")

    local_file_override = str(payload.get("local_file") or "").strip()
    file_server_url = str(payload.get("file_server_url") or cfg.get("file_server_url") or "").strip()
    if source == "fileserver" and not (file_server_url or local_file_override):
        raise HTTPException(status_code=400, detail="Configure a URL/caminho do File Server Local antes de atualizar por ele.")

    requested_host_ids = payload.get("host_ids") or []
    all_agent_hosts = [h for h in db.list_hosts(tenant_id=tenant_filter) if h.get("has_agent")]
    desktop_map = {h["id"]: h for h in all_agent_hosts if "android" not in (h.get("os_name") or "").lower()}
    if requested_host_ids:
        targets = [desktop_map[hid] for hid in requested_host_ids if hid in desktop_map]
    else:
        targets = list(desktop_map.values())
    if not targets:
        raise HTTPException(
            status_code=400,
            detail="Atualização remota silenciosa está disponível apenas para Windows e Linux (apps Android são atualizados pela Google Play Store).",
        )

    if software_name.lower().startswith("sonargrid agent"):
        now = time.time()
        rel = _fetch_latest_release(force=True)
        latest_ver = str(rel.get("version") or APP_VERSION).strip()
        for h in targets:
            db.set_setting(f"update_target_{h['id']}", str(now))
        return {
            "ok": True,
            "source": "ota",
            "queued": len(targets),
            "message": f"Atualização oficial OTA do SonarGrid Agent (v{latest_ver}) disparada para {len(targets)} equipamento(s).",
            "tasks": [],
        }

    meta = _lookup_vendor_meta(software_name, overrides)
    winget_id = _safe_pkg_token(str(payload.get("winget_id") or meta["winget_id"]))
    apt_pkg = _safe_pkg_token(str(payload.get("apt_pkg") or meta["apt_pkg"]))
    safe_name_ps = _safe_ps_arg(software_name)

    min_update_agent_ver = (3, 4, 17)
    outdated_agent_hosts = []
    queued_tasks = []
    for h in targets:
        cur_agent_ver = str(h.get("agent_version") or "").strip()
        if cur_agent_ver and _parse_semver(cur_agent_ver) < min_update_agent_ver:
            outdated_agent_hosts.append(f"{h.get('alias') or h.get('hostname') or h['id']} (v{cur_agent_ver})")
        os_low = (h.get("os_name") or "").lower()
        task_id = f"upd_{secrets.token_hex(6)}"
        if source == "fileserver":
            rel_file = local_file_override or meta["local_file"]
            if not rel_file:
                slug = _safe_pkg_token(software_name.lower().replace(" ", "_"))
                pat = str(cfg.get("file_server_path_pattern") or "{software}/{software}.exe")
                rel_file = pat.replace("{software}", slug)
            if rel_file.startswith(("http://", "https://", "\\\\")):
                full_ref = rel_file
            else:
                sep = "\\" if file_server_url.startswith("\\\\") else "/"
                full_ref = f"{file_server_url.rstrip('/\\\\')}{sep}{rel_file.lstrip('/\\\\')}"
            safe_ref = _safe_ps_arg(full_ref)
            if "win" in os_low:
                shell = "powershell"
                if full_ref.lower().startswith(("http://", "https://")):
                    ext = ".msi" if full_ref.lower().endswith(".msi") else ".exe"
                    cmd = (
                        f"$ErrorActionPreference='Stop'; "
                        f"$tmp=Join-Path $env:TEMP 'sg_update{ext}'; "
                        f"Invoke-WebRequest -Uri '{safe_ref}' -OutFile $tmp -UseBasicParsing; "
                        f"if ('{ext}' -eq '.msi') {{ Start-Process msiexec.exe -ArgumentList '/i',\"`\"$tmp`\"\",'/qn','/norestart' -Wait -PassThru | ForEach-Object {{ exit $_.ExitCode }} }} "
                        f"else {{ Start-Process $tmp -ArgumentList '/S' -Wait -PassThru | ForEach-Object {{ exit $_.ExitCode }} }}"
                    )
                else:
                    ext = ".msi" if full_ref.lower().endswith(".msi") else ".exe"
                    cmd = (
                        f"$ErrorActionPreference='Stop'; "
                        f"$pkg='{safe_ref}'; "
                        f"if (-not (Test-Path $pkg)) {{ Write-Error \"Arquivo nao encontrado: $pkg\"; exit 2 }}; "
                        f"if ('{ext}' -eq '.msi') {{ Start-Process msiexec.exe -ArgumentList '/i',\"`\"$pkg`\"\",'/qn','/norestart' -Wait -PassThru | ForEach-Object {{ exit $_.ExitCode }} }} "
                        f"else {{ Start-Process $pkg -ArgumentList '/S' -Wait -PassThru | ForEach-Object {{ exit $_.ExitCode }} }}"
                    )
            else:
                shell = "bash"
                cmd = (
                    f"set -e; TMP=/tmp/sg_update_pkg; curl -fsSL '{safe_ref}' -o \"$TMP\"; "
                    f"case '{safe_ref.lower()}' in *.deb) dpkg -i \"$TMP\" || apt-get install -f -y ;; *) chmod +x \"$TMP\" && \"$TMP\" ;; esac"
                )
        else:
            if "win" in os_low:
                shell = "powershell"
                cmd = vendor_versions.build_silent_winget_upgrade_ps(winget_id, safe_name_ps)
            else:
                shell = "bash"
                if apt_pkg:
                    cmd = f"apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install --only-upgrade -y {apt_pkg}"
                else:
                    cmd = f"echo 'Pacote APT nao mapeado para {safe_name_ps}' && exit 2"

        t = db.create_task(
            task_id=task_id,
            host_id=h["id"],
            title=f"[Update] {software_name} ({'File Server' if source == 'fileserver' else 'Fabricante'})",
            shell=shell,
            command=cmd,
            timeout_seconds=600,
            created_by=getattr(request.state, "user", "dashboard"),
        )
        queued_tasks.append(t)

    msg = f"Update de '{software_name}' ({'File Server Local' if source == 'fileserver' else 'Fabricante'}) agendado em {len(queued_tasks)} equipamento(s)."
    if outdated_agent_hosts:
        msg += f" Atenção: atualize o agente para v3.4.17+ em {', '.join(outdated_agent_hosts[:3])} para executar updates silenciosos."
    return {
        "ok": True,
        "source": source,
        "queued": len(queued_tasks),
        "outdated_agent_hosts": outdated_agent_hosts,
        "message": msg,
        "tasks": queued_tasks,
    }


# -----------------------------
# Add-ons SaaS (1-7) & Marketplace 1-Clique
# -----------------------------


def _resolve_tenant_id(request: Request, explicit_tenant_id: Optional[str] = None) -> str:
    clean_explicit = (explicit_tenant_id or "").strip()
    if auth.is_auth_disabled() or not auth.is_auth_enforced():
        return clean_explicit or (getattr(request.state, "tenant_id", None) or "default")
    role = getattr(request.state, "role", "tenant_admin")
    if role == "superadmin" and clean_explicit:
        return clean_explicit
    return (getattr(request.state, "tenant_id", None) or "default").strip() or "default"


def _require_addon_access(request: Request, addon_id: str, explicit_tenant_id: Optional[str] = None) -> str:
    tid = _resolve_tenant_id(request, explicit_tenant_id)
    if not addons.is_addon_enabled(tid, addon_id):
        raise HTTPException(
            status_code=403,
            detail=f"O add-on '{addon_id}' não está habilitado para este tenant. Ative em Administração > Add-ons (1 Clique).",
        )
    return tid


def _actor_username(request: Request) -> str:
    return str(getattr(request.state, "user", None) or "admin")


class AdminCatalogAddonPatch(BaseModel):
    price_cents: Optional[int] = Field(default=None, ge=0, le=100_000_000)
    name: Optional[str] = Field(default=None, max_length=140)
    description: Optional[str] = Field(default=None, max_length=500)


class AdminToggleTenantAddonPayload(BaseModel):
    enabled: bool
    custom_price_cents: Optional[int] = Field(default=None, ge=0, le=100_000_000)
    clear_custom_price: bool = False


class AdminBulkAddonsPayload(BaseModel):
    enabled: bool


class AgentTicketPayload(BaseModel):
    host_id: str = Field(..., min_length=1, max_length=128)
    title: str = Field(..., min_length=2, max_length=180)
    description: str = Field(default="", max_length=4000)
    priority: str = Field(default="media", max_length=20)
    category: str = Field(default="Suporte", max_length=60)
    requester_name: str = Field(default="", max_length=120)
    requester_email: str = Field(default="", max_length=160)


@app.get("/api/admin/addons")
def api_admin_list_addons_catalog(request: Request):
    _require_superadmin(request)
    return {"catalog": addons.list_catalog()}


@app.patch("/api/admin/addons/catalog/{addon_id}")
def api_admin_update_addon_catalog(addon_id: str, payload: AdminCatalogAddonPatch, request: Request):
    _require_superadmin(request)
    updated = addons.update_catalog_addon(
        addon_id,
        price_cents=payload.price_cents,
        name=payload.name,
        description=payload.description,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Add-on não encontrado no catálogo.")
    billing.invalidate_subscription_cache()
    return {"ok": True, "addon": updated}


@app.get("/api/admin/tenants/{tenant_id}/addons")
def api_admin_get_tenant_addons(tenant_id: str, request: Request):
    _require_superadmin(request)
    if not db.get_tenant(tenant_id):
        raise HTTPException(status_code=404, detail="Tenant não encontrado.")
    return addons.get_tenant_addons_state(tenant_id)


@app.post("/api/admin/tenants/{tenant_id}/addons/{addon_id}")
def api_admin_toggle_tenant_addon(
    tenant_id: str,
    addon_id: str,
    payload: AdminToggleTenantAddonPayload,
    request: Request,
):
    _require_superadmin(request)
    if not db.get_tenant(tenant_id):
        raise HTTPException(status_code=404, detail="Tenant não encontrado.")
    try:
        state = addons.set_tenant_addon(
            tenant_id,
            addon_id,
            enabled=payload.enabled,
            custom_price_cents=payload.custom_price_cents,
            enabled_by=_actor_username(request),
            clear_custom_price=payload.clear_custom_price,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    billing.invalidate_subscription_cache(tenant_id)
    try:
        _issue_and_save_license(tenant_id)
    except Exception:
        pass
    return {"ok": True, **state}


@app.post("/api/admin/tenants/{tenant_id}/addons-bulk")
def api_admin_bulk_tenant_addons(tenant_id: str, payload: AdminBulkAddonsPayload, request: Request):
    _require_superadmin(request)
    if not db.get_tenant(tenant_id):
        raise HTTPException(status_code=404, detail="Tenant não encontrado.")
    state = addons.bulk_set_tenant_addons(
        tenant_id,
        enabled=payload.enabled,
        enabled_by=_actor_username(request),
    )
    billing.invalidate_subscription_cache(tenant_id)
    try:
        _issue_and_save_license(tenant_id)
    except Exception:
        pass
    return {"ok": True, **state}


@app.get("/api/addons/my")
def api_addons_my(request: Request, tenant_id: Optional[str] = Query(default=None)):
    tid = _resolve_tenant_id(request, tenant_id)
    return addons.get_tenant_addons_state(tid)


# --- Add-on 1: Segurança, Compliance & Auditoria LGPD ---

@app.get("/api/addons/compliance")
def api_addon_compliance_get(request: Request, tenant_id: Optional[str] = Query(default=None)):
    tid = _require_addon_access(request, "security_compliance", tenant_id)
    return addons.evaluate_compliance(tid)


@app.post("/api/addons/compliance/policy")
def api_addon_compliance_policy(
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "security_compliance", tenant_id)
    policy = addons.save_compliance_policy(tid, payload)
    return {"ok": True, "policy": policy}


# --- Add-on 2: Gestão de Licenças & Contratos (SAM) ---

@app.get("/api/addons/licenses")
def api_addon_licenses_list(request: Request, tenant_id: Optional[str] = Query(default=None)):
    tid = _require_addon_access(request, "license_management", tenant_id)
    return addons.list_licenses(tid)


@app.post("/api/addons/licenses")
def api_addon_licenses_create(
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "license_management", tenant_id)
    try:
        lic = addons.create_license(tid, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "license": lic}


@app.patch("/api/addons/licenses/{lic_id}")
def api_addon_licenses_update(
    lic_id: str,
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "license_management", tenant_id)
    if not addons.update_license(tid, lic_id, payload):
        raise HTTPException(status_code=404, detail="Licença não encontrada.")
    return {"ok": True}


@app.delete("/api/addons/licenses/{lic_id}")
def api_addon_licenses_delete(
    lic_id: str,
    request: Request,
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "license_management", tenant_id)
    if not addons.delete_license(tid, lic_id):
        raise HTTPException(status_code=404, detail="Licença não encontrada.")
    return {"ok": True}


# --- Add-on 3: Help Desk / Chamados Integrados ao Ativo ---

@app.get("/api/addons/tickets")
def api_addon_tickets_list(
    request: Request,
    status: str = Query(default=""),
    host_id: str = Query(default=""),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "helpdesk_tickets", tenant_id)
    return addons.list_tickets(tid, status_filter=status, host_id=host_id)


@app.get("/api/addons/tickets/{ticket_id}")
def api_addon_tickets_detail(
    ticket_id: str,
    request: Request,
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "helpdesk_tickets", tenant_id)
    detail = addons.get_ticket_detail(tid, ticket_id, mark_read_for="admin")
    if not detail:
        raise HTTPException(status_code=404, detail="Chamado não encontrado.")
    return detail


@app.post("/api/addons/tickets")
def api_addon_tickets_create(
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "helpdesk_tickets", tenant_id)
    try:
        ticket = addons.create_ticket(tid, payload, source="web")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "ticket": ticket}


@app.patch("/api/addons/tickets/{ticket_id}")
def api_addon_tickets_update(
    ticket_id: str,
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "helpdesk_tickets", tenant_id)
    updated = addons.update_ticket(tid, ticket_id, payload)
    if not updated:
        raise HTTPException(status_code=404, detail="Chamado não encontrado.")
    return {"ok": True, "ticket": updated}


@app.post("/api/addons/tickets/{ticket_id}/comments")
def api_addon_tickets_comment(
    ticket_id: str,
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "helpdesk_tickets", tenant_id)
    body = str(payload.get("body") or "").strip()
    if not body:
        raise HTTPException(status_code=400, detail="Informe o texto do comentário.")
    role = str(getattr(request.state, "role", "agent"))
    comment = addons.add_ticket_comment(tid, ticket_id, author=_actor_username(request), role=role, body=body)
    if not comment:
        raise HTTPException(status_code=404, detail="Chamado não encontrado.")
    return {"ok": True, "comment": comment}


@app.delete("/api/addons/tickets/{ticket_id}")
def api_addon_tickets_delete(
    ticket_id: str,
    request: Request,
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "helpdesk_tickets", tenant_id)
    if not addons.delete_ticket(tid, ticket_id):
        raise HTTPException(status_code=404, detail="Chamado não encontrado.")
    return {"ok": True}


@app.post("/api/agent/tickets", dependencies=[Depends(verify_agent_token)])
def api_agent_create_ticket(payload: AgentTicketPayload, request: Request):
    tenant_id = getattr(request.state, "agent_tenant_id", None) or request.headers.get("x-tenant-id", "default").strip() or "default"
    if not addons.is_addon_enabled(tenant_id, "helpdesk_tickets"):
        raise HTTPException(status_code=403, detail="Módulo Help Desk não está habilitado para este tenant.")
    try:
        ticket = addons.create_ticket(tenant_id, payload.model_dump(), source="agent_tray")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "ticket": ticket}


@app.get("/api/agent/tickets/{host_id}", dependencies=[Depends(verify_agent_token)])
def api_agent_list_host_tickets(host_id: str, request: Request):
    tenant_id = getattr(request.state, "agent_tenant_id", None) or request.headers.get("x-tenant-id", "default").strip() or "default"
    if not addons.is_addon_enabled(tenant_id, "helpdesk_tickets"):
        return {"items": [], "unread_user_count": 0}
    return addons.list_host_tickets_with_comments(tenant_id, host_id)


@app.post("/api/agent/tickets/{ticket_id}/comments", dependencies=[Depends(verify_agent_token)])
def api_agent_ticket_reply(
    ticket_id: str,
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
):
    tenant_id = getattr(request.state, "agent_tenant_id", None) or request.headers.get("x-tenant-id", "default").strip() or "default"
    if not addons.is_addon_enabled(tenant_id, "helpdesk_tickets"):
        raise HTTPException(status_code=403, detail="Módulo Help Desk não está habilitado para este tenant.")
    body = str(payload.get("body") or "").strip()
    if not body:
        raise HTTPException(status_code=400, detail="Informe o texto da resposta.")
    author = str(payload.get("author") or "Usuário").strip()[:120]
    detail = addons.add_ticket_comment(tenant_id, ticket_id, author=author, role="user", body=body)
    if not detail:
        raise HTTPException(status_code=404, detail="Chamado não encontrado.")
    return {"ok": True, "ticket": detail}


@app.post("/api/agent/tickets/{ticket_id}/read", dependencies=[Depends(verify_agent_token)])
def api_agent_ticket_mark_read(ticket_id: str, request: Request):
    tenant_id = getattr(request.state, "agent_tenant_id", None) or request.headers.get("x-tenant-id", "default").strip() or "default"
    if not addons.is_addon_enabled(tenant_id, "helpdesk_tickets"):
        return {"ok": False}
    return {"ok": addons.mark_ticket_read(tenant_id, ticket_id, reader="user")}


# --- Add-on 4: Alertas Proativos (WhatsApp, Teams, Telegram, Webhook) ---

@app.get("/api/addons/alerts")
def api_addon_alerts_get(
    request: Request,
    limit: int = Query(default=80, ge=1, le=300),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "proactive_alerts", tenant_id)
    return {
        "config": addons.get_alerts_config(tid),
        **addons.list_alert_events(tid, limit=limit),
    }


@app.post("/api/addons/alerts/config")
def api_addon_alerts_config(
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "proactive_alerts", tenant_id)
    try:
        cfg = addons.save_alerts_config(tid, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "config": cfg}


@app.post("/api/addons/alerts/scan")
def api_addon_alerts_scan(request: Request, tenant_id: Optional[str] = Query(default=None)):
    tid = _require_addon_access(request, "proactive_alerts", tenant_id)
    return {"ok": True, **addons.scan_all_tenant_alerts(tid)}


@app.post("/api/addons/alerts/test")
def api_addon_alerts_test(request: Request, tenant_id: Optional[str] = Query(default=None)):
    tid = _require_addon_access(request, "proactive_alerts", tenant_id)
    return {"ok": True, **addons.send_test_alert(tid)}


@app.post("/api/addons/alerts/{event_id}/ack")
def api_addon_alerts_ack(
    event_id: int,
    request: Request,
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "proactive_alerts", tenant_id)
    if not addons.ack_alert_event(tid, event_id):
        raise HTTPException(status_code=404, detail="Evento de alerta não encontrado.")
    return {"ok": True}


# --- Add-on 5: Termo de Custódia Digital & Ciclo Patrimonial ---

@app.get("/api/addons/custody")
def api_addon_custody_list(request: Request, tenant_id: Optional[str] = Query(default=None)):
    tid = _require_addon_access(request, "asset_custody", tenant_id)
    return addons.list_custody_terms(tid)


@app.post("/api/addons/custody")
def api_addon_custody_create(
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "asset_custody", tenant_id)
    try:
        term = addons.create_custody_term(tid, payload, created_by=_actor_username(request))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "term": term}


@app.patch("/api/addons/custody/{term_id}")
def api_addon_custody_update(
    term_id: str,
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "asset_custody", tenant_id)
    status_val = str(payload.get("status") or "").strip()
    if not addons.update_custody_status(tid, term_id, status_val):
        raise HTTPException(status_code=404, detail="Termo não encontrado ou status inválido.")
    return {"ok": True}


@app.delete("/api/addons/custody/{term_id}")
def api_addon_custody_delete(
    term_id: str,
    request: Request,
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "asset_custody", tenant_id)
    if not addons.delete_custody_term(tid, term_id):
        raise HTTPException(status_code=404, detail="Termo não encontrado.")
    return {"ok": True}


@app.get("/api/public/custody/{sign_token}")
def api_public_custody_get(sign_token: str):
    term = addons.get_custody_by_token(sign_token)
    if not term:
        raise HTTPException(status_code=404, detail="Termo de custódia não encontrado.")
    return term


@app.get("/custody/{sign_token}", response_class=HTMLResponse)
def page_public_custody(sign_token: str):
    term = addons.get_custody_by_token(sign_token)
    if not term:
        return HTMLResponse(
            "<!doctype html><html lang='pt-BR'><body style='font-family:sans-serif;background:#0f172a;color:#e2e8f0;padding:48px;text-align:center'><h1>Termo não encontrado</h1><p>Verifique o link de assinatura.</p></body></html>",
            status_code=404,
        )
    return HTMLResponse(addons.render_custody_html(term))


@app.post("/custody/{sign_token}/sign", response_class=HTMLResponse)
async def page_public_custody_sign(sign_token: str, request: Request):
    term = addons.get_custody_by_token(sign_token)
    if not term:
        return HTMLResponse(
            "<!doctype html><html lang='pt-BR'><body style='font-family:sans-serif;background:#0f172a;color:#e2e8f0;padding:48px;text-align:center'><h1>Termo não encontrado</h1></body></html>",
            status_code=404,
        )
    raw_body = (await request.body()).decode("utf-8", errors="ignore")
    parsed = parse_qs(raw_body, keep_blank_values=True)
    signer_name = (parsed.get("signer_name") or [""])[0].strip()
    signer_doc = (parsed.get("signer_doc") or [""])[0].strip()
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    client_ip = forwarded or (request.client.host if request.client else "")
    try:
        signed_term = addons.sign_custody_by_token(sign_token, signer_name, signer_doc, client_ip=client_ip)
    except ValueError as exc:
        return HTMLResponse(addons.render_custody_html(term, error_msg=str(exc)), status_code=400)
    return HTMLResponse(addons.render_custody_html(signed_term, just_signed=True))


# --- Add-on 6: Controle de Endpoints (Bloqueio USB, Energia & Pop-ups) ---

@app.get("/api/addons/endpoint-control")
def api_addon_endpoint_control_list(request: Request, tenant_id: Optional[str] = Query(default=None)):
    tid = _require_addon_access(request, "endpoint_control", tenant_id)
    return addons.list_endpoint_control(tid)


@app.post("/api/addons/endpoint-control/policies")
def api_addon_endpoint_control_policy_upsert(
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "endpoint_control", tenant_id)
    try:
        policy = addons.upsert_endpoint_policy(tid, payload, updated_by=_actor_username(request))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "policy": policy}


@app.delete("/api/addons/endpoint-control/policies/{policy_id}")
def api_addon_endpoint_control_policy_delete(
    policy_id: str,
    request: Request,
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "endpoint_control", tenant_id)
    if not addons.delete_endpoint_policy(tid, policy_id):
        raise HTTPException(status_code=404, detail="Política não encontrada.")
    return {"ok": True}


@app.post("/api/addons/endpoint-control/popup")
def api_addon_endpoint_control_popup(
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "endpoint_control", tenant_id)
    try:
        msg = addons.queue_endpoint_popup(tid, payload, created_by=_actor_username(request))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "message": msg}


@app.post("/api/addons/endpoint-control/wol")
def api_addon_endpoint_control_wol(
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "endpoint_control", tenant_id)
    try:
        wol = addons.queue_endpoint_wol(tid, payload, created_by=_actor_username(request))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "wol": wol}


# --- Add-on 7: Produtividade & Uso Real de Softwares ---

@app.get("/api/addons/productivity")
def api_addon_productivity_overview(request: Request, tenant_id: Optional[str] = Query(default=None)):
    tid = _require_addon_access(request, "productivity_usage", tenant_id)
    return addons.get_productivity_overview(tid)


# --- Add-on 8: Acesso Remoto 1-Clique (RustDesk / AnyDesk) ---

@app.get("/api/addons/remote-access")
def api_addon_remote_access_get(request: Request, tenant_id: Optional[str] = Query(default=None)):
    tid = _require_addon_access(request, "remote_access", tenant_id)
    return addons.get_remote_access_overview(tid)


@app.post("/api/addons/remote-access/config")
def api_addon_remote_access_config(
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "remote_access", tenant_id)
    cfg = addons.save_remote_access_config(tid, payload)
    return {"ok": True, "config": cfg}


@app.post("/api/addons/remote-access/hosts/{host_id}")
def api_addon_remote_access_host_upsert(
    host_id: str,
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "remote_access", tenant_id)
    try:
        ep = addons.upsert_host_remote_access(tid, host_id, payload)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"ok": True, "endpoint": ep}


@app.post("/api/addons/remote-access/hosts/{host_id}/connect")
def api_addon_remote_access_connect(
    host_id: str,
    request: Request,
    payload: Dict[str, Any] = Body(default={}),
    tenant_id: Optional[str] = Query(default=None),
):
    tid = _require_addon_access(request, "remote_access", tenant_id)
    provider = str(payload.get("provider") or "").strip().lower()
    try:
        sess = addons.record_remote_session(tid, host_id, provider=provider, initiated_by=_actor_username(request))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "session": sess}


@app.get("/api/health")
def api_health():
    return {"status": "ok", "database": db.DB_BACKEND}


# Arquivos estáticos e SPA fallback (prioriza build React em frontend/dist; mantém server/static como backup)
FRONTEND_DIST = BASE_DIR.parent / "frontend" / "dist"
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
if (FRONTEND_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="react-assets")


@app.get("/styles.css")
def serve_styles():
    return FileResponse(str(STATIC_DIR / "styles.css"), media_type="text/css")


@app.get("/app.js")
def serve_app_js():
    return FileResponse(str(STATIC_DIR / "app.js"), media_type="application/javascript")


@app.get("/legacy")
def serve_legacy_index():
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/")
def serve_index():
    no_cache_headers = {
        "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
        "Pragma": "no-cache",
    }
    react_index = FRONTEND_DIST / "index.html"
    if react_index.exists():
        return FileResponse(str(react_index), headers=no_cache_headers)
    return FileResponse(str(STATIC_DIR / "index.html"), headers=no_cache_headers)
