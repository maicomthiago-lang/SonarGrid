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
    """PowerShell snippet that locates winget.exe cleanly even when running as NT AUTHORITY\\SYSTEM."""
    return (
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
        "$OutputEncoding = [System.Text.Encoding]::UTF8; "
        "$wg = (Get-Command winget.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source); "
        "if (-not $wg) { "
        "$wg = (Resolve-Path \"$env:ProgramFiles\\WindowsApps\\Microsoft.DesktopAppInstaller_*_x64__8wekyb3d8bbwe\\winget.exe\" -ErrorAction SilentlyContinue "
        "| Sort-Object Path -Descending | Select-Object -First 1 -ExpandProperty Path) }; "
        "if (-not $wg) { "
        "$wg = (Resolve-Path \"$env:ProgramFiles\\WindowsApps\\Microsoft.DesktopAppInstaller_*\\winget.exe\" -ErrorAction SilentlyContinue "
        "| Sort-Object Path -Descending | Select-Object -First 1 -ExpandProperty Path) }; "
        "if (-not $wg) { Write-Error 'winget.exe nao encontrado nesta maquina (Windows App Installer ausente).'; exit 127 }; "
        "$wgDir = Split-Path -Parent $wg; "
        "if ($wgDir -and ($env:PATH -notlike \"*$wgDir*\")) { $env:PATH = \"$wgDir;$env:PATH\" }; "
    )


def _strip_version_arch_suffix(name: str) -> str:
    """Remove trailing version/arch suffixes like '7-Zip 23.01 (x64)' -> '7-Zip'."""
    s = (name or "").strip()
    s = re.sub(r"\s*\((?:x64|x86|64-bit|32-bit|64-bit x64|pt-BR|en-US)[^)]*\)\s*$", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s+v?\d+(?:\.\d+){1,3}(?:[\w.\-]*)?\s*$", "", s, flags=re.IGNORECASE)
    return s.strip()


def build_winget_check_ps() -> str:
    """SYSTEM-safe PowerShell command to list upgradable packages via winget."""
    return (
        _ps_winget_resolver()
        + "& $wg upgrade --source winget --accept-source-agreements --disable-interactivity"
    )


def build_silent_winget_upgrade_ps(winget_id: str, safe_name_ps: str) -> str:
    """SYSTEM-safe PowerShell command to silently upgrade a single package via winget."""
    common_flags = (
        "--source winget --silent --include-unknown "
        "--accept-package-agreements --accept-source-agreements --disable-interactivity"
    )
    if winget_id:
        return (
            _ps_winget_resolver()
            + f"& $wg upgrade --id '{winget_id}' -e {common_flags}; "
            + "$rc = $LASTEXITCODE; "
            + "if ($rc -eq -1978335189) { Write-Output 'Software ja esta na versao mais recente disponivel no winget.'; exit 0 }; "
            + "if ($rc -eq -1978335212) { "
            + f"Write-Output 'Pacote nao correlacionado no ARP; aplicando instalacao/upgrade silencioso via winget install ({winget_id})...'; "
            + f"& $wg install --id '{winget_id}' -e --source winget --silent --accept-package-agreements --accept-source-agreements --disable-interactivity --force; "
            + "$rc = $LASTEXITCODE; "
            + "if ($rc -eq -1978335189) { $rc = 0 } "
            + "}; "
            + "exit $rc"
        )

    cleaned = _strip_version_arch_suffix(safe_name_ps).replace("'", "''")
    fallback_block = ""
    if cleaned and cleaned.lower() != safe_name_ps.lower():
        fallback_block = (
            "if ($rc -eq -1978335212) { "
            f"& $wg upgrade --name '{cleaned}' {common_flags}; "
            "$rc = $LASTEXITCODE; "
            "if ($rc -eq -1978335189) { Write-Output 'Software ja esta na versao mais recente disponivel no winget.'; exit 0 } "
            "}; "
        )
    return (
        _ps_winget_resolver()
        + f"& $wg upgrade --name '{safe_name_ps}' {common_flags}; "
        + "$rc = $LASTEXITCODE; "
        + "if ($rc -eq -1978335189) { Write-Output 'Software ja esta na versao mais recente disponivel no winget.'; exit 0 }; "
        + fallback_block
        + "exit $rc"
    )


_ANDROID_PKG_RE = re.compile(r"^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$")
_PLAY_NEG_TTL_SECONDS = 30 * 60.0


def is_android_package(val: str) -> bool:
    """Return True if val looks like an Android applicationId (e.g. com.whatsapp)."""
    s = (val or "").strip()
    if not s or " " in s or len(s) > 120:
        return False
    return bool(_ANDROID_PKG_RE.match(s))


def play_store_url(package_name: str) -> str:
    return f"https://play.google.com/store/apps/details?id={package_name}"


def _fetch_play_store_version(package_name: str) -> str:
    """Fetch current version string from Google Play Store public app page."""
    url = f"https://play.google.com/store/apps/details?id={package_name}&hl=en&gl=US"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
            ),
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    with urllib.request.urlopen(req, timeout=4.0) as resp:
        html = resp.read(1_800_000).decode("utf-8", errors="replace")
    # Play Store embeds review/metadata version strings as: ]]],"2.26.36.74",null,
    cands = re.findall(r'\]\]\],"(\d+\.\d+(?:\.\d+){0,3})",null,', html)
    if not cands:
        return ""
    best = max(set(cands), key=lambda v: parse_version_tuple(v) or (0,))
    return _clean_version(best)


def fetch_play_store_versions(
    packages: Iterable[str],
    *,
    force: bool = False,
    db_module: Any = None,
    max_workers: int = 8,
    max_fetch: int = 25,
    sonargrid_version: str = "",
) -> Dict[str, Dict[str, Any]]:
    """Fetch latest Android app versions from Google Play Store with 6h cache.

    Returns a dict keyed by lowercase package name: {"version": str, "ts": float, "source": str}.
    """
    if db_module is not None:
        with _MEM_LOCK:
            is_empty = not _MEM_CACHE
        if is_empty:
            _load_persisted_cache(db_module)

    clean_pkgs = sorted({(p or "").strip().lower() for p in packages if is_android_package(p)})
    now = time.time()
    result: Dict[str, Dict[str, Any]] = {}
    to_fetch: List[str] = []

    with _MEM_LOCK:
        for pkg in clean_pkgs:
            if pkg == "com.sonargrid.agent" and sonargrid_version:
                result[pkg] = {
                    "version": _clean_version(sonargrid_version),
                    "ts": now,
                    "source": "SonarGrid Release",
                }
                continue
            ckey = f"android:{pkg}"
            entry = _MEM_CACHE.get(ckey)
            if entry:
                age = now - float(entry.get("ts") or 0)
                has_ver = bool(entry.get("version"))
                ttl = _CACHE_TTL_SECONDS if has_ver else _PLAY_NEG_TTL_SECONDS
                if not force and age < ttl:
                    if has_ver:
                        result[pkg] = entry
                    continue
                if has_ver and not force:
                    result[pkg] = entry
            to_fetch.append(pkg)

    to_fetch = to_fetch[:max_fetch]
    updated_any = False
    if to_fetch:
        def _run(pkg: str) -> Tuple[str, str]:
            try:
                return pkg, _fetch_play_store_version(pkg)
            except Exception:
                return pkg, ""

        with ThreadPoolExecutor(max_workers=min(max_workers, len(to_fetch))) as pool:
            futs = [pool.submit(_run, p) for p in to_fetch]
            for fut in as_completed(futs):
                pkg, ver = fut.result()
                entry = {"version": ver, "ts": now, "source": "Google Play Store"}
                with _MEM_LOCK:
                    _MEM_CACHE[f"android:{pkg}"] = entry
                if ver:
                    result[pkg] = entry
                updated_any = True

    if updated_any and db_module is not None:
        _save_persisted_cache(db_module)

    return result

