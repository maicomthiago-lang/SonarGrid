"""Consulta oficial de versões atuais em sites/APIs dos fabricantes e helpers PowerShell seguros."""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

_CACHE_TTL_SECONDS = 6 * 3600.0
_CACHE_KEY = "vendor_versions_cache_v1"
_MEM_LOCK = threading.Lock()
_MEM_CACHE: Dict[str, Dict[str, Any]] = {}  # vendor_key -> {"version": str, "ts": float, "source": str}

_USER_AGENT = "Mozilla/5.0 (compatible; SonarGrid-Updater/1.0)"
_HTTP_TIMEOUT = 5.0


def _http_get_text(url: str, max_bytes: int = 1_600_000) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
    with urllib.request.urlopen(req, timeout=_HTTP_TIMEOUT) as resp:
        return resp.read(max_bytes).decode("utf-8", errors="replace")


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _gh_latest_tag(repo: str) -> str:
    """Resolve latest GitHub release tag via HEAD redirect (no API rate limit)."""
    req = urllib.request.Request(
        f"https://github.com/{repo}/releases/latest",
        method="HEAD",
        headers={"User-Agent": _USER_AGENT},
    )
    opener = urllib.request.build_opener(_NoRedirectHandler)
    try:
        opener.open(req, timeout=_HTTP_TIMEOUT)
    except urllib.error.HTTPError as exc:
        loc = str(exc.headers.get("Location") or "")
        if "/tag/" in loc:
            return loc.split("/tag/", 1)[1].split("?", 1)[0].strip()
    return ""


def _clean_version(raw: str) -> str:
    val = str(raw or "").strip()
    if not val:
        return ""
    # Strip common prefixes/suffixes like "v2.56.1.windows.2" or "21.0.13.1+2-LTS"
    val = re.sub(r"^[vV](?=\d)", "", val)
    m = re.match(r"(\d+(?:\.\d+){1,3})", val)
    return m.group(1) if m else val


def parse_version_tuple(ver: str) -> Optional[Tuple[int, ...]]:
    cleaned = _clean_version(ver)
    nums = re.findall(r"\d+", cleaned)
    if not nums:
        return None
    return tuple(int(n) for n in nums[:4])


def compare_versions(installed: str, latest: str) -> Optional[int]:
    """Compare installed vs latest: -1 outdated, 0 equal, 1 newer, None unknown."""
    a = parse_version_tuple(installed)
    b = parse_version_tuple(latest)
    if not a or not b:
        return None
    max_len = max(len(a), len(b))
    ap = a + (0,) * (max_len - len(a))
    bp = b + (0,) * (max_len - len(b))
    if ap < bp:
        return -1
    if ap > bp:
        return 1
    return 0


def _fetch_chrome() -> str:
    data = json.loads(
        _http_get_text(
            "https://versionhistory.googleapis.com/v1/chrome/platforms/win64/channels/stable/versions?pageSize=1",
            max_bytes=16_384,
        )
    )
    vers = data.get("versions") or []
    return _clean_version(vers[0].get("version") if vers else "")


def _fetch_edge() -> str:
    data = json.loads(
        _http_get_text("https://edgeupdates.microsoft.com/api/products?view=enterprise", max_bytes=1_000_000)
    )
    stable = next((p for p in data if p.get("Product") == "Stable"), None)
    if not stable:
        return ""
    for rel in stable.get("Releases") or []:
        if rel.get("Platform") == "Windows" and rel.get("Architecture") == "x64":
            return _clean_version(rel.get("ProductVersion") or "")
    return ""


def _fetch_firefox() -> str:
    data = json.loads(_http_get_text("https://product-details.mozilla.org/1.0/firefox_versions.json", max_bytes=16_384))
    return _clean_version(data.get("LATEST_FIREFOX_VERSION") or "")


def _fetch_vscode() -> str:
    data = json.loads(
        _http_get_text("https://update.code.visualstudio.com/api/update/win32-x64/stable/latest", max_bytes=16_384)
    )
    return _clean_version(data.get("productVersion") or "")


def _fetch_vlc() -> str:
    txt = _http_get_text("https://update.videolan.org/vlc/status-win-x64", max_bytes=8_192)
    first = txt.splitlines()[0].strip() if txt else ""
    return _clean_version(first)


def _fetch_nodejs_lts() -> str:
    data = json.loads(_http_get_text("https://nodejs.org/dist/index.json", max_bytes=600_000))
    for item in data:
        if item.get("lts"):
            return _clean_version(item.get("version") or "")
    return _clean_version(data[0].get("version") if data else "")


def _fetch_endoflife(product: str) -> str:
    data = json.loads(_http_get_text(f"https://endoflife.date/api/{product}.json", max_bytes=64_000))
    if isinstance(data, list) and data:
        return _clean_version(str(data[0].get("latest") or ""))
    return ""


def _fetch_adoptium_java21() -> str:
    data = json.loads(
        _http_get_text(
            "https://api.adoptium.net/v3/info/release_versions?release_type=ga&version=[21,22)&page_size=1",
            max_bytes=16_384,
        )
    )
    vers = data.get("versions") or []
    return _clean_version(vers[0].get("openjdk_version") if vers else "")


def _fetch_winrar() -> str:
    html = _http_get_text("https://www.win-rar.com/whatsnew.html", max_bytes=80_000)
    m = re.search(r"WinRAR\s+(\d+\.\d+(?:\.\d+)?)", html)
    return _clean_version(m.group(1) if m else "")


def _fetch_wireshark() -> str:
    xml = _http_get_text(
        "https://www.wireshark.org/update/0/Wireshark/0.0.0/Windows/x86-64/en-US/stable.xml",
        max_bytes=16_384,
    )
    m = re.search(r'sparkle:shortVersionString="([^"]+)"', xml) or re.search(r'sparkle:version="([^"]+)"', xml)
    return _clean_version(m.group(1) if m else "")


_VENDOR_FETCHERS: Dict[str, Tuple[str, Callable[[], str]]] = {
    "google chrome": ("Google VersionHistory API", _fetch_chrome),
    "microsoft edge": ("Microsoft Edge Updates API", _fetch_edge),
    "mozilla firefox": ("Mozilla Product Details API", _fetch_firefox),
    "visual studio code": ("VS Code Update API", _fetch_vscode),
    "vlc": ("VideoLAN Update Feed", _fetch_vlc),
    "node.js": ("Node.js Official Dist", _fetch_nodejs_lts),
    "python": ("Python (endoflife.date)", lambda: _fetch_endoflife("python")),
    "libreoffice": ("LibreOffice (endoflife.date)", lambda: _fetch_endoflife("libreoffice")),
    "postgresql": ("PostgreSQL (endoflife.date)", lambda: _fetch_endoflife("postgresql")),
    "git": ("Git for Windows Releases", lambda: _clean_version(_gh_latest_tag("git-for-windows/git"))),
    "7-zip": ("7-Zip Official Releases", lambda: _clean_version(_gh_latest_tag("ip7z/7zip"))),
    "notepad++": ("Notepad++ Official Releases", lambda: _clean_version(_gh_latest_tag("notepad-plus-plus/notepad-plus-plus"))),
    "brave": ("Brave Official Releases", lambda: _clean_version(_gh_latest_tag("brave/brave-browser"))),
    "dbeaver": ("DBeaver Official Releases", lambda: _clean_version(_gh_latest_tag("dbeaver/dbeaver"))),
    "java": ("Eclipse Adoptium API", _fetch_adoptium_java21),
    "winrar": ("WinRAR Official Site", _fetch_winrar),
    "wireshark": ("Wireshark Official Feed", _fetch_wireshark),
}


def match_vendor_key(software_name: str, catalog_matches: Iterable[str]) -> str:
    """Match software name cleanly using word boundaries for short tokens (git, java, vlc)."""
    low = (software_name or "").strip().lower()
    if not low:
        return ""
    for key in catalog_matches:
        k = key.lower()
        if len(k) <= 4 or k in ("git", "java", "vlc", "zoom", "brave", "putty", "slack", "python"):
            if re.search(rf"(?<![a-z0-9]){re.escape(k)}(?![a-z0-9])", low):
                return k
        elif k in low:
            return k
    return ""


def _load_persisted_cache(db_module: Any) -> None:
    if db_module is None:
        return
    try:
        raw = db_module.get_setting(_CACHE_KEY, "")
        if not raw:
            return
        data = json.loads(raw)
        if not isinstance(data, dict):
            return
        with _MEM_LOCK:
            for k, v in data.items():
                if isinstance(v, dict) and v.get("version"):
                    prev = _MEM_CACHE.get(k)
                    if not prev or float(v.get("ts") or 0) > float(prev.get("ts") or 0):
                        _MEM_CACHE[k] = v
    except Exception:
        pass


def _save_persisted_cache(db_module: Any) -> None:
    if db_module is None:
        return
    try:
        with _MEM_LOCK:
            payload = dict(_MEM_CACHE)
        db_module.set_setting(_CACHE_KEY, json.dumps(payload, ensure_ascii=False))
    except Exception:
        pass


def get_cached_vendor_versions(db_module: Any = None) -> Dict[str, Dict[str, Any]]:
    """Return cached vendor versions without doing outbound network calls."""
    with _MEM_LOCK:
        empty = not _MEM_CACHE
    if empty and db_module is not None:
        _load_persisted_cache(db_module)
    with _MEM_LOCK:
        return dict(_MEM_CACHE)


def fetch_latest_versions(
    software_names: Iterable[str],
    *,
    force: bool = False,
    db_module: Any = None,
    max_workers: int = 8,
) -> Dict[str, Dict[str, Any]]:
    """Fetch official latest versions for matching softwares (cached 6h unless force=True)."""
    if db_module is not None:
        with _MEM_LOCK:
            is_empty = not _MEM_CACHE
        if is_empty:
            _load_persisted_cache(db_module)

    needed_keys = set()
    fetcher_keys = list(_VENDOR_FETCHERS.keys())
    for name in software_names:
        matched = match_vendor_key(name, fetcher_keys)
        if matched:
            needed_keys.add(matched)

    now = time.time()
    to_fetch: List[str] = []
    with _MEM_LOCK:
        for k in sorted(needed_keys):
            entry = _MEM_CACHE.get(k)
            if force or not entry or not entry.get("version") or (now - float(entry.get("ts") or 0)) > _CACHE_TTL_SECONDS:
                to_fetch.append(k)

    updated_any = False
    if to_fetch:
        def _run(key: str) -> Tuple[str, str, str]:
            src, fn = _VENDOR_FETCHERS[key]
            try:
                ver = fn()
                return key, ver, src
            except Exception:
                return key, "", src

        with ThreadPoolExecutor(max_workers=min(max_workers, len(to_fetch))) as pool:
            futs = [pool.submit(_run, k) for k in to_fetch]
            for fut in as_completed(futs):
                k, ver, src = fut.result()
                if ver:
                    with _MEM_LOCK:
                        _MEM_CACHE[k] = {"version": ver, "ts": now, "source": src}
                    updated_any = True

    if updated_any and db_module is not None:
        _save_persisted_cache(db_module)

    with _MEM_LOCK:
        return dict(_MEM_CACHE)


def _ps_winget_resolver() -> str:
    """PowerShell snippet that locates winget.exe even when running as NT AUTHORITY\\SYSTEM."""
    return (
        "$wg = (Get-Command winget.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source); "
        "if (-not $wg) { "
        "$wg = Get-ChildItem -Path \"$env:ProgramFiles\\WindowsApps\" -Filter 'winget.exe' -Recurse -ErrorAction SilentlyContinue "
        "| Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName }; "
        "if (-not $wg) { Write-Error 'winget.exe nao encontrado nesta maquina (Windows App Installer ausente).'; exit 127 }; "
    )


def build_winget_check_ps() -> str:
    """SYSTEM-safe PowerShell command to list upgradable packages via winget."""
    return (
        _ps_winget_resolver()
        + "& $wg upgrade --accept-source-agreements --disable-interactivity"
    )


def build_silent_winget_upgrade_ps(winget_id: str, safe_name_ps: str) -> str:
    """SYSTEM-safe PowerShell command to silently upgrade a single package via winget."""
    if winget_id:
        selector = f"--id '{winget_id}' -e"
    else:
        selector = f"--name '{safe_name_ps}'"
    return (
        _ps_winget_resolver()
        + f"& $wg upgrade {selector} --silent --accept-package-agreements --accept-source-agreements --disable-interactivity"
    )
