"""
Distributed Rate Limiting for SonarGrid (FastAPI / Vercel Serverless).

- Uses Upstash Redis REST API (sliding window) when UPSTASH_REDIS_REST_URL and
  UPSTASH_REDIS_REST_TOKEN are configured.
- Falls back cleanly to a thread-safe in-memory sliding window limiter when
  Upstash env vars are absent (local dev, CI tests, or initial rollout).
- Exempts payment gateway webhooks so legitimate Stripe/Asaas events are never dropped.
"""

import json
import os
import threading
import time
import ipaddress
import urllib.error
import urllib.request
from typing import Dict, List, Tuple

# Auth routes: strict sliding window (5 requests per 15 minutes per IP)
AUTH_LIMIT = int(os.environ.get("RATE_LIMIT_AUTH_MAX", "5"))
AUTH_WINDOW_SECONDS = int(os.environ.get("RATE_LIMIT_AUTH_WINDOW", str(15 * 60)))

# General API routes: sliding window (100 requests per 60 seconds per IP)
API_LIMIT = int(os.environ.get("RATE_LIMIT_API_MAX", "100"))
API_WINDOW_SECONDS = int(os.environ.get("RATE_LIMIT_API_WINDOW", "60"))

AUTH_STRICT_PREFIXES = (
    "/api/auth/login",
    "/api/auth/setup",
    "/api/auth/register",
    "/api/auth/forgot",
    "/api/auth/reset",
    "/api/auth/password",
    "/api/auth/token",
)

WEBHOOK_EXEMPT_PREFIXES = (
    "/api/webhooks/stripe",
    "/api/webhooks/asaas",
    "/api/billing/webhook",
)

_mem_lock = threading.Lock()
_mem_buckets: Dict[str, List[float]] = {}


def extract_client_ip(headers, fallback_host: str = "unknown") -> str:
    """Extract a validated client IP, optionally trusting proxy headers."""
    trust_proxy = os.environ.get("SONARGRID_TRUST_PROXY_HEADERS", "false").strip().lower() in ("1", "true", "yes")
    if trust_proxy:
        real_ip = (headers.get("x-real-ip") or "").strip()
        if real_ip:
            try:
                return str(ipaddress.ip_address(real_ip))[:64]
            except ValueError:
                pass
        xff = (headers.get("x-forwarded-for") or "").strip()
        if xff:
            first = xff.split(",", 1)[0].strip()
            try:
                return str(ipaddress.ip_address(first))[:64]
            except ValueError:
                pass
    try:
        return str(ipaddress.ip_address((fallback_host or "unknown").strip()))[:64]
    except ValueError:
        return "unknown"


def _upstash_config() -> Tuple[str, str]:
    url = (os.environ.get("UPSTASH_REDIS_REST_URL") or "").strip().rstrip("/")
    token = (os.environ.get("UPSTASH_REDIS_REST_TOKEN") or "").strip()
    return url, token


def _upstash_pipeline(commands: List[List[object]]) -> List[dict]:
    url, token = _upstash_config()
    req = urllib.request.Request(
        f"{url}/pipeline",
        data=json.dumps(commands).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=2.5) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _check_upstash_sliding_window(
    key: str,
    limit: int,
    window_seconds: int,
) -> Tuple[bool, int, int]:
    """
    Atomic Redis sorted-set sliding window via Upstash REST pipeline.
    Returns (allowed, remaining, retry_after_seconds).
    """
    now_ms = int(time.time() * 1000)
    window_ms = window_seconds * 1000
    min_ms = now_ms - window_ms
    member = f"{now_ms}-{os.urandom(4).hex()}"

    res = _upstash_pipeline(
        [
            ["ZREMRANGEBYSCORE", key, "-inf", min_ms],
            ["ZADD", key, now_ms, member],
            ["ZCARD", key],
            ["PEXPIRE", key, window_ms],
        ]
    )
    count = int(res[2].get("result", 1))
    if count > limit:
        # Remove the rejected request timestamp so blocked bursts don't extend forever
        try:
            _upstash_pipeline([["ZREM", key, member]])
        except Exception:
            pass
        return False, 0, max(1, window_seconds)
    return True, max(0, limit - count), 0


_MEM_MAX_BUCKETS = int(os.environ.get("RATE_LIMIT_MEM_MAX_BUCKETS", "10000"))
_mem_last_prune = 0.0


def _prune_memory_buckets_locked(now: float) -> None:
    """Prune expired entries and enforce an upper bound on tracked keys (caller holds _mem_lock)."""
    global _mem_last_prune
    max_window = max(AUTH_WINDOW_SECONDS, API_WINDOW_SECONDS)
    if (now - _mem_last_prune) < 60.0 and len(_mem_buckets) < _MEM_MAX_BUCKETS:
        return
    _mem_last_prune = now
    cutoff = now - max_window
    stale_keys = [k for k, v in _mem_buckets.items() if not v or v[-1] <= cutoff]
    for k in stale_keys:
        _mem_buckets.pop(k, None)
    if len(_mem_buckets) >= _MEM_MAX_BUCKETS:
        # Evict oldest buckets first based on their most recent timestamp
        overflow = len(_mem_buckets) - _MEM_MAX_BUCKETS + 1
        oldest = sorted(_mem_buckets.items(), key=lambda item: item[1][-1] if item[1] else 0.0)[:overflow]
        for k, _ in oldest:
            _mem_buckets.pop(k, None)


def _check_memory_sliding_window(
    key: str,
    limit: int,
    window_seconds: int,
) -> Tuple[bool, int, int]:
    now = time.time()
    cutoff = now - window_seconds
    with _mem_lock:
        _prune_memory_buckets_locked(now)
        bucket = [t for t in _mem_buckets.get(key, []) if t > cutoff]
        if len(bucket) >= limit:
            _mem_buckets[key] = bucket
            retry_after = max(1, int(window_seconds - (now - bucket[0])) + 1)
            return False, 0, retry_after
        bucket.append(now)
        _mem_buckets[key] = bucket
        return True, max(0, limit - len(bucket)), 0


def check_rate_limit(path: str, ip: str) -> Tuple[bool, int, int, int, str]:
    """
    Evaluate sliding-window rate limit for (path, ip).
    Returns (allowed, limit, remaining, retry_after, tier).
    """
    if path.startswith(WEBHOOK_EXEMPT_PREFIXES):
        return True, API_LIMIT, API_LIMIT, 0, "exempt"

    if path.startswith(AUTH_STRICT_PREFIXES):
        limit, window, tier = AUTH_LIMIT, AUTH_WINDOW_SECONDS, "auth"
    else:
        limit, window, tier = API_LIMIT, API_WINDOW_SECONDS, "api"

    key = f"sg:rl:{tier}:{ip}"
    url, token = _upstash_config()
    if url and token:
        try:
            allowed, remaining, retry_after = _check_upstash_sliding_window(key, limit, window)
            return allowed, limit, remaining, retry_after, tier
        except (urllib.error.URLError, TimeoutError, ValueError, KeyError, OSError):
            # Fail open to in-memory fallback if Upstash is temporarily unreachable
            pass

    allowed, remaining, retry_after = _check_memory_sliding_window(key, limit, window)
    return allowed, limit, remaining, retry_after, tier


def reset_memory_limits() -> None:
    """Helper for automated tests to clear in-memory buckets."""
    with _mem_lock:
        _mem_buckets.clear()
