"""
Autenticação do console SonarGrid.

- Senha do administrador: variável de ambiente SONARGRID_ADMIN_PASSWORD (prioritária)
  ou hash PBKDF2-SHA256 salvo na tabela settings (definido no primeiro acesso).
- Sessão: cookie HttpOnly assinado com HMAC-SHA256 (segredo em SONARGRID_SECRET_KEY
  ou gerado uma única vez e persistido no banco, compartilhado entre instâncias serverless).
- Proteção contra força bruta: PBKDF2 com 200k iterações + limite de tentativas por IP.
"""

import base64
import hashlib
import hmac
import os
import secrets
import threading
import time
from typing import Dict, List, Optional, Tuple

import database as db

SESSION_COOKIE = "sg_session"
SESSION_TTL_SECONDS = int(os.environ.get("SONARGRID_SESSION_TTL", str(7 * 86400)))
PBKDF2_ITERATIONS = 200_000
MIN_PASSWORD_LEN = 8

_LOGIN_WINDOW_SECONDS = 15 * 60
_LOGIN_MAX_FAILURES = 10
_failures: Dict[str, List[float]] = {}
_failures_lock = threading.Lock()

_secret_cache: Optional[bytes] = None


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64d(txt: str) -> bytes:
    pad = "=" * (-len(txt) % 4)
    return base64.urlsafe_b64decode(txt + pad)


def hash_password(password: str, salt: Optional[bytes] = None, iterations: int = PBKDF2_ITERATIONS) -> str:
    salt = salt or secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return f"pbkdf2_sha256${iterations}${_b64e(salt)}${_b64e(dk)}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        algo, iters, salt_b64, hash_b64 = encoded.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), _b64d(salt_b64), int(iters))
        return hmac.compare_digest(dk, _b64d(hash_b64))
    except Exception:
        return False


_DUMMY_PASSWORD_HASH = hash_password(secrets.token_urlsafe(24), iterations=PBKDF2_ITERATIONS)


_auth_cfg_cache: Dict[str, object] = {"hash": None, "user": None, "ts": 0.0}
_AUTH_CFG_TTL = 10.0


def _invalidate_auth_cache() -> None:
    _auth_cfg_cache["ts"] = 0.0


def _cached_admin_cfg() -> Tuple[str, str]:
    now = time.time()
    if _auth_cfg_cache["hash"] is None or (now - float(_auth_cfg_cache["ts"])) > _AUTH_CFG_TTL:
        _auth_cfg_cache["hash"] = db.get_setting("admin_password_hash", "") or ""
        _auth_cfg_cache["user"] = db.get_setting("admin_username", "admin") or "admin"
        _auth_cfg_cache["ts"] = now
    return str(_auth_cfg_cache["hash"] or ""), str(_auth_cfg_cache["user"] or "admin")


def _env_password() -> str:
    return (os.environ.get("SONARGRID_ADMIN_PASSWORD") or "").strip()


def admin_username() -> str:
    env_u = (os.environ.get("SONARGRID_ADMIN_USER") or "").strip()
    if env_u:
        return env_u
    _, u = _cached_admin_cfg()
    return (u or "admin").strip()


def is_auth_disabled() -> bool:
    """Permite desativar a autenticação apenas explicitamente (ex.: laboratório isolado)."""
    return (os.environ.get("SONARGRID_AUTH_DISABLED") or "").strip().lower() in ("1", "true", "yes")


def setup_required() -> bool:
    if is_auth_disabled() or _env_password():
        return False
    pwd_hash, _ = _cached_admin_cfg()
    return not bool(pwd_hash)


def is_auth_enforced() -> bool:
    """Sessão obrigatória sempre, inclusive antes do primeiro acesso (só SONARGRID_AUTH_DISABLED desliga)."""
    return not is_auth_disabled()


def _session_secret() -> bytes:
    global _secret_cache
    if _secret_cache:
        return _secret_cache
    env_secret = (os.environ.get("SONARGRID_SECRET_KEY") or "").strip()
    if env_secret:
        raw = env_secret.encode("utf-8")
        _secret_cache = raw if len(raw) >= 64 else hashlib.sha512(raw).digest()
        return _secret_cache
    stored = db.get_setting("session_secret", "") or ""
    if not stored:
        stored = secrets.token_hex(64)
        db.set_setting("session_secret", stored)
        # Relê para evitar corrida entre instâncias (a última gravação vence para todos)
        stored = db.get_setting("session_secret", stored) or stored
    raw = stored.encode("utf-8")
    _secret_cache = raw if len(raw) >= 64 else hashlib.sha512(raw).digest()
    return _secret_cache


def _password_version() -> str:
    """Muda quando a senha muda, invalidando sessões antigas (hash SHA-512 resistente a colisões)."""
    pwd_hash, _ = _cached_admin_cfg()
    src = _env_password() or pwd_hash
    return hashlib.sha512(src.encode("utf-8")).hexdigest()[:16]


def _tenant_password_version(user: Optional[Dict]) -> str:
    """Muda quando a senha do usuário do tenant muda, invalidando as sessões antigas dele."""
    return hashlib.sha512(str((user or {}).get("password_hash") or "").encode("utf-8")).hexdigest()[:16]


def create_session_token(username: str, role: str = "superadmin", tenant_id: str = "default") -> str:
    exp = int(time.time()) + SESSION_TTL_SECONDS
    pwd_ver = _password_version() if role == "superadmin" else _tenant_password_version(db.get_tenant_user_by_username(username))
    payload = f"{username}|{exp}|{pwd_ver}|{role}|{tenant_id}"
    sig = hmac.new(_session_secret(), payload.encode("utf-8"), hashlib.sha512).digest()
    return f"hs512.{_b64e(payload.encode('utf-8'))}.{_b64e(sig)}"


def validate_session_info(token: Optional[str]) -> Optional[Dict[str, str]]:
    if not token or "." not in token:
        return None
    try:
        if token.startswith("hs512."):
            _, payload_b64, sig_b64 = token.split(".", 2)
            payload = _b64d(payload_b64)
            expected = hmac.new(_session_secret(), payload, hashlib.sha512).digest()
            if not hmac.compare_digest(expected, _b64d(sig_b64)):
                return None
        else:
            # Backward compatibility for legacy HS256 sessions during rollout
            payload_b64, sig_b64 = token.split(".", 1)
            payload = _b64d(payload_b64)
            expected = hmac.new(_session_secret(), payload, hashlib.sha256).digest()
            if not hmac.compare_digest(expected, _b64d(sig_b64)):
                return None
        parts = payload.decode("utf-8").split("|")
        if len(parts) < 3:
            return None
        username, exp_s, pwd_ver = parts[0], parts[1], parts[2]
        role = parts[3] if len(parts) >= 4 else "superadmin"
        tenant_id = parts[4] if len(parts) >= 5 else "default"
        if int(exp_s) < int(time.time()):
            return None
        if role == "superadmin":
            if not hmac.compare_digest(pwd_ver, _password_version()):
                return None
        else:
            tu = db.get_tenant_user_by_username(username)
            if not tu or not tu.get("is_active") or not tu.get("tenant_active"):
                return None
            if not hmac.compare_digest(pwd_ver, _tenant_password_version(tu)):
                return None
            tenant_id = tu["tenant_id"]
            role = tu["role"]
        return {"username": username, "role": role, "tenant_id": tenant_id}
    except Exception:
        return None


def validate_session_token(token: Optional[str]) -> Optional[str]:
    info = validate_session_info(token)
    return info["username"] if info else None


def check_credentials_info(username: str, password: str) -> Optional[Dict[str, str]]:
    uname = (username or "").strip()
    if hmac.compare_digest(uname.lower(), admin_username().lower()):
        env_pwd = _env_password()
        if env_pwd:
            if hmac.compare_digest((password or "").encode("utf-8"), env_pwd.encode("utf-8")):
                return {"username": admin_username(), "role": "superadmin", "tenant_id": "default"}
            return None
        stored, _ = _cached_admin_cfg()
        if bool(stored) and verify_password(password or "", stored):
            return {"username": admin_username(), "role": "superadmin", "tenant_id": "default"}
        return None

    tu = db.get_tenant_user_by_username(uname)
    if tu and tu.get("is_active") and tu.get("tenant_active"):
        if verify_password(password or "", tu.get("password_hash") or ""):
            try:
                db.touch_tenant_user_login(tu["id"])
            except Exception:
                pass
            return {
                "username": tu["username"],
                "role": tu.get("role") or "tenant_admin",
                "tenant_id": tu["tenant_id"],
            }
        return None

    # Tempo de resposta constante para usuário inexistente (uma única verificação PBKDF2)
    verify_password(password or "", _DUMMY_PASSWORD_HASH)
    return None


def check_credentials(username: str, password: str) -> bool:
    return check_credentials_info(username, password) is not None


def set_admin_password(password: str, username: str = "admin") -> None:
    db.set_setting("admin_password_hash", hash_password(password))
    db.set_setting("admin_username", (username or "admin").strip() or "admin")
    _invalidate_auth_cache()


def rate_limited(ip: str) -> Tuple[bool, int]:
    now = time.time()
    with _failures_lock:
        lst = [t for t in _failures.get(ip, []) if now - t < _LOGIN_WINDOW_SECONDS]
        _failures[ip] = lst
        if len(lst) >= _LOGIN_MAX_FAILURES:
            retry = int(_LOGIN_WINDOW_SECONDS - (now - lst[0])) + 1
            return True, max(1, retry)
    return False, 0


def register_failure(ip: str) -> None:
    with _failures_lock:
        _failures.setdefault(ip, []).append(time.time())


def clear_failures(ip: str) -> None:
    with _failures_lock:
        _failures.pop(ip, None)
