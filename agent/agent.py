#!/usr/bin/env python3
"""
SonarGrid Agent v2.0.0 (Windows & Linux)
Modo SaaS / Inventário:
- Lê configuração de config.json (gravado pelo instalador .msi) ou variáveis/CLI.
- Coleta hardware completo (fabricante, modelo, serial/BIOS, CPU, RAM, discos),
  SO, domínio, usuário logado, interfaces de rede, softwares instalados e serviços ativos.
- Opcionalmente escaneia a rede local (LAN) e envia dispositivos vizinhos para o SaaS.
- Execução remota de comandos DESABILITADA por padrão nesta v1 (ative com --allow-remote).
"""

import argparse
import hashlib
import ipaddress
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import tempfile
import sys
import time
import urllib.error
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

AGENT_VERSION = "3.4.24"

try:
    import psutil  # type: ignore

    HAS_PSUTIL = True
except ImportError:
    psutil = None
    HAS_PSUTIL = False


def get_default_config_paths() -> List[Path]:
    paths: List[Path] = []
    if getattr(sys, "frozen", False):
        paths.append(Path(sys.executable).parent / "config.json")
    else:
        paths.append(Path(__file__).parent / "config.json")
    if platform.system().lower() == "windows":
        prog_data = os.environ.get("PROGRAMDATA", r"C:\ProgramData")
        paths.append(Path(prog_data) / "SonarGridAgent" / "config.json")
    else:
        paths.append(Path("/etc/sonargrid/config.json"))
    paths.append(Path.home() / ".sonargrid" / "config.json")
    return paths


def load_config_file(explicit_path: Optional[str] = None) -> Dict[str, Any]:
    candidates = [Path(explicit_path)] if explicit_path else get_default_config_paths()
    for p in candidates:
        try:
            if p and p.exists():
                data = json.loads(p.read_text(encoding="utf-8-sig"))
                if isinstance(data, dict):
                    return data
        except Exception:
            pass
    return {}


def get_state_dir() -> Path:
    if platform.system().lower() == "windows":
        prog_data = os.environ.get("PROGRAMDATA", r"C:\ProgramData")
        d = Path(prog_data) / "SonarGridAgent"
        try:
            d.mkdir(parents=True, exist_ok=True)
            return d
        except Exception:
            pass
    d = Path.home() / ".sonargrid"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _sha(value: str) -> str:
    import hashlib
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _write_private_json(path: Path, data: Dict[str, Any]) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    if platform.system().lower() == "windows":
        subprocess.run(
            ["icacls", str(path), "/inheritance:r", "/grant:r", "*S-1-5-18:F", "*S-1-5-32-544:F"],
            capture_output=True, check=False,
        )
    else:
        os.chmod(path, 0o600)


def resolve_token(configured: str, state_dir: Path) -> str:
    """Linux: o serviço passa --token na linha de comando, então a troca fica em um arquivo do root."""
    if platform.system().lower() == "windows":
        return configured
    try:
        data = json.loads((state_dir / "token_override.json").read_text(encoding="utf-8"))
        if _sha(configured) in data.get("replaces", []) and data.get("token"):
            return str(data["token"])
    except Exception:
        pass
    return configured


def apply_token_sync(resp: Any, current: str, state_dir: Path, config_path: Optional[str] = None) -> str:
    """Grava token_update.json e, já na versão exigida, aplica o token. Devolve o token a usar.

    Só vale o que o servidor enviou nesta resposta; o arquivo em disco nunca é a fonte.
    """
    sync = resp.get("token_sync") if isinstance(resp, dict) else None
    if not isinstance(sync, dict):
        return current
    new = str(sync.get("token") or "").strip()
    after = str(sync.get("apply_after_version") or "")
    if not (4 <= len(new) <= 128) or not new.isprintable() or " " in new or new == current:
        return current
    pending = state_dir / "token_update.json"
    try:
        _write_private_json(pending, {"apply_after_version": after, "token": new})
        if _parse_semver_tuple(AGENT_VERSION) < _parse_semver_tuple(after):
            return current
        paths = [Path(config_path)] if config_path else get_default_config_paths()
        for p in paths:
            if p and p.exists():
                cfg = json.loads(p.read_text(encoding="utf-8-sig"))
                cfg["agent_token"] = new
                cfg.pop("token", None)
                # Escreve no próprio arquivo para preservar as permissões
                p.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
                break
        if platform.system().lower() != "windows":
            override = state_dir / "token_override.json"
            try:
                replaces = json.loads(override.read_text(encoding="utf-8")).get("replaces", [])
            except Exception:
                replaces = []
            _write_private_json(override, {"replaces": replaces + [_sha(current)], "token": new})
        pending.unlink(missing_ok=True)
        _safe_print("[SonarGrid] Token do agente atualizado para o da organização deste equipamento.")
        return new
    except Exception as exc:
        _safe_print(f"[SonarGrid] Falha ao atualizar o token: {exc}", is_error=True)
        return current


def get_host_id(state_dir: Path) -> str:
    id_file = state_dir / "host_id"
    if id_file.exists():
        saved = id_file.read_text(encoding="utf-8").strip()
        if saved:
            return saved

    hostname = socket.gethostname()
    node = uuid.getnode()
    digest = hashlib.sha256(f"{hostname}:{node}".encode("utf-8")).hexdigest()[:12]
    safe_host = "".join(c for c in hostname.lower() if c.isalnum() or c == "-")[:20] or "host"
    host_id = f"{safe_host}-{digest}"

    try:
        state_dir.mkdir(parents=True, exist_ok=True)
        id_file.write_text(host_id, encoding="utf-8")
    except Exception:
        pass
    return host_id


def get_local_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    except Exception:
        try:
            return socket.gethostbyname(socket.gethostname())
        except Exception:
            return "127.0.0.1"
    finally:
        s.close()


def get_mac_address() -> str:
    node = uuid.getnode()
    return ":".join(f"{(node >> i) & 0xff:02x}" for i in range(40, -1, -8))


def _run_powershell_json(script: str, timeout: int = 20) -> Any:
    try:
        utf8_prefix = (
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
            "$OutputEncoding = [System.Text.Encoding]::UTF8; "
        )
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", utf8_prefix + script],
            capture_output=True,
            text=True,
            timeout=timeout,
            encoding="utf-8",
            errors="replace",
        )
        out = (proc.stdout or "").strip()
        if proc.returncode == 0 and out:
            return json.loads(out)
    except Exception:
        pass
    return None


def _read_text(path: str) -> str:
    try:
        val = Path(path).read_text(encoding="utf-8", errors="ignore").strip()
        return val
    except Exception:
        return ""


def get_cpu_model() -> str:
    system = platform.system().lower()
    if system == "linux":
        try:
            with open("/proc/cpuinfo", "r", encoding="utf-8") as f:
                for line in f:
                    if "model name" in line.lower():
                        return line.split(":", 1)[1].strip()
        except Exception:
            pass
    elif system == "windows":
        data = _run_powershell_json("(Get-CimInstance Win32_Processor | Select-Object -First 1 -ExpandProperty Name) | ConvertTo-Json")
        if isinstance(data, str) and data.strip():
            return data.strip()
    return platform.processor() or platform.machine() or "Desconhecido"


def collect_system_identity() -> Dict[str, str]:
    system = platform.system().lower()
    info = {
        "manufacturer": "",
        "model": "",
        "serial_number": "",
        "domain": "",
        "logged_user": os.environ.get("USER") or os.environ.get("USERNAME") or "",
    }
    if system == "linux":
        info["manufacturer"] = _read_text("/sys/class/dmi/id/sys_vendor")
        info["model"] = _read_text("/sys/class/dmi/id/product_name")
        info["serial_number"] = _read_text("/sys/class/dmi/id/product_serial")
        try:
            fqdn = socket.getfqdn()
            if "." in fqdn:
                info["domain"] = fqdn.split(".", 1)[1]
        except Exception:
            pass
    elif system == "windows":
        ps = (
            "$cs = Get-CimInstance Win32_ComputerSystem; "
            "$bios = Get-CimInstance Win32_BIOS; "
            "@{manufacturer=[string]$cs.Manufacturer; model=[string]$cs.Model; "
            "serial_number=[string]$bios.SerialNumber; domain=[string]$cs.Domain; "
            "logged_user=[string]$cs.UserName} | ConvertTo-Json -Compress"
        )
        data = _run_powershell_json(ps)
        if isinstance(data, dict):
            for k in info:
                val = str(data.get(k) or "").strip()
                if val:
                    info[k] = val
    return info


def collect_disks_inventory() -> List[Dict[str, Any]]:
    disks: List[Dict[str, Any]] = []
    if HAS_PSUTIL:
        try:
            for part in psutil.disk_partitions(all=False):
                try:
                    usage = psutil.disk_usage(part.mountpoint)
                    disks.append({
                        "device": part.device,
                        "mountpoint": part.mountpoint,
                        "fstype": part.fstype,
                        "total_gb": round(usage.total / (1024 ** 3), 2),
                        "used_gb": round(usage.used / (1024 ** 3), 2),
                        "free_gb": round(usage.free / (1024 ** 3), 2),
                        "percent": round(usage.percent, 1),
                    })
                except Exception:
                    continue
        except Exception:
            pass
    if not disks:
        root = "C:\\" if platform.system().lower() == "windows" else "/"
        try:
            du = shutil.disk_usage(root)
            disks.append({
                "device": root,
                "mountpoint": root,
                "fstype": "",
                "total_gb": round(du.total / (1024 ** 3), 2),
                "used_gb": round(du.used / (1024 ** 3), 2),
                "free_gb": round(du.free / (1024 ** 3), 2),
                "percent": round((du.used / du.total * 100.0) if du.total > 0 else 0.0, 1),
            })
        except Exception:
            pass
    return disks


def collect_network_interfaces() -> List[Dict[str, Any]]:
    ifaces: List[Dict[str, Any]] = []
    if HAS_PSUTIL:
        try:
            addrs = psutil.net_if_addrs()
            stats = psutil.net_if_stats()
            for name, addr_list in addrs.items():
                ipv4 = ""
                mac = ""
                netmask = ""
                for a in addr_list:
                    fam = str(a.family)
                    if a.family == socket.AF_INET:
                        ipv4 = a.address
                        netmask = a.netmask or ""
                    elif "AF_LINK" in fam or "AF_PACKET" in fam or getattr(psutil, "AF_LINK", None) == a.family:
                        mac = a.address
                if not ipv4 and not mac:
                    continue
                st = stats.get(name)
                ifaces.append({
                    "name": name,
                    "ip": ipv4,
                    "netmask": netmask,
                    "mac": mac.replace("-", ":").lower() if mac else "",
                    "is_up": bool(st.isup) if st else True,
                    "speed_mbps": int(st.speed) if st else 0,
                })
        except Exception:
            pass
    if not ifaces:
        ifaces.append({
            "name": "primary",
            "ip": get_local_ip(),
            "netmask": "",
            "mac": get_mac_address(),
            "is_up": True,
            "speed_mbps": 0,
        })
    return ifaces


def _format_win_install_date(raw: str) -> str:
    s = str(raw or "").strip()
    if len(s) == 8 and s.isdigit():
        return f"{s[6:8]}/{s[4:6]}/{s[0:4]}"
    return s[:20]


def collect_installed_software(limit: int = 600) -> List[Dict[str, str]]:
    items: List[Dict[str, str]] = []
    seen = set()

    def _add(name: str, version: str = "", publisher: str = "", install_date: str = "", source: str = "") -> None:
        clean_name = str(name or "").strip()
        if not clean_name:
            return
        key = clean_name.lower()
        if key in seen:
            return
        seen.add(key)
        entry = {
            "name": clean_name,
            "version": str(version or "").strip(),
            "publisher": str(publisher or "").strip()[:80],
            "install_date": _format_win_install_date(install_date),
        }
        if source:
            entry["source"] = source
        items.append(entry)

    system = platform.system().lower()
    if system == "linux":
        if shutil.which("dpkg-query"):
            try:
                proc = subprocess.run(
                    ["dpkg-query", "-W", "-f=${Package}\t${Version}\t${Maintainer}\n"],
                    capture_output=True, text=True, timeout=15, errors="replace",
                )
                for line in (proc.stdout or "").splitlines():
                    parts = line.split("\t")
                    if parts and parts[0].strip():
                        _add(parts[0], parts[1] if len(parts) > 1 else "", parts[2] if len(parts) > 2 else "", source="apt")
            except Exception:
                pass
        elif shutil.which("rpm"):
            try:
                proc = subprocess.run(
                    ["rpm", "-qa", "--qf", "%{NAME}\t%{VERSION}-%{RELEASE}\t%{VENDOR}\n"],
                    capture_output=True, text=True, timeout=15, errors="replace",
                )
                for line in (proc.stdout or "").splitlines():
                    parts = line.split("\t")
                    if parts and parts[0].strip():
                        _add(parts[0], parts[1] if len(parts) > 1 else "", parts[2] if len(parts) > 2 else "", source="rpm")
            except Exception:
                pass
        if shutil.which("snap"):
            try:
                proc = subprocess.run(["snap", "list"], capture_output=True, text=True, timeout=10, errors="replace")
                for line in (proc.stdout or "").splitlines()[1:]:
                    parts = line.split()
                    if len(parts) >= 2:
                        _add(parts[0], parts[1], parts[3] if len(parts) > 3 else "", source="snap")
            except Exception:
                pass
        if shutil.which("flatpak"):
            try:
                proc = subprocess.run(
                    ["flatpak", "list", "--app", "--columns=name,version,application"],
                    capture_output=True, text=True, timeout=10, errors="replace",
                )
                for line in (proc.stdout or "").splitlines():
                    parts = line.split("\t")
                    if parts and parts[0].strip():
                        _add(parts[0], parts[1] if len(parts) > 1 else "", "", source="flatpak")
            except Exception:
                pass
    elif system == "windows":
        # 1) Leitura nativa via winreg (ultrarrápida, sem timeout e imune a erros de encoding do PowerShell)
        try:
            import winreg  # type: ignore

            def _scan_uninstall_key(root_hive, subkey_path: str, access_flag: int) -> None:
                try:
                    with winreg.OpenKey(root_hive, subkey_path, 0, winreg.KEY_READ | access_flag) as base:
                        count = winreg.QueryInfoKey(base)[0]
                        for i in range(count):
                            try:
                                child_name = winreg.EnumKey(base, i)
                                with winreg.OpenKey(base, child_name, 0, winreg.KEY_READ | access_flag) as app_key:
                                    def _qval(val_name: str, default=""):
                                        try:
                                            v, _ = winreg.QueryValueEx(app_key, val_name)
                                            return v
                                        except OSError:
                                            return default

                                    name = str(_qval("DisplayName", "") or "").strip()
                                    if not name:
                                        continue
                                    sys_comp = _qval("SystemComponent", 0)
                                    if str(sys_comp) == "1":
                                        continue
                                    rel_type = str(_qval("ReleaseType", "") or "").lower()
                                    if "update" in rel_type or "hotfix" in rel_type:
                                        continue
                                    version = str(_qval("DisplayVersion", "") or "").strip()
                                    publisher = str(_qval("Publisher", "") or "").strip()
                                    install_date = str(_qval("InstallDate", "") or "").strip()
                                    _add(name, version, publisher, install_date, "registry")
                            except OSError:
                                continue
                except OSError:
                    pass

            wow64_64 = getattr(winreg, "KEY_WOW64_64KEY", 0x0100)
            wow64_32 = getattr(winreg, "KEY_WOW64_32KEY", 0x0200)
            uninstall_rel = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"
            uninstall_wow = r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"

            _scan_uninstall_key(winreg.HKEY_LOCAL_MACHINE, uninstall_rel, wow64_64)
            _scan_uninstall_key(winreg.HKEY_LOCAL_MACHINE, uninstall_wow, wow64_32)
            _scan_uninstall_key(winreg.HKEY_LOCAL_MACHINE, uninstall_rel, wow64_32)
            _scan_uninstall_key(winreg.HKEY_CURRENT_USER, uninstall_rel, 0)

            # Todos os perfis de usuário carregados (funciona mesmo rodando como SYSTEM no MSI/tarefa agendada)
            try:
                with winreg.OpenKey(winreg.HKEY_USERS, "", 0, winreg.KEY_READ) as hku:
                    num_users = winreg.QueryInfoKey(hku)[0]
                    for u_idx in range(num_users):
                        try:
                            sid = winreg.EnumKey(hku, u_idx)
                            if sid.startswith("S-1-5-21-") and not sid.endswith("_Classes"):
                                _scan_uninstall_key(winreg.HKEY_USERS, f"{sid}\\{uninstall_rel}", 0)
                        except OSError:
                            continue
            except OSError:
                pass
        except Exception:
            pass

        # 2) Apps Microsoft Store (UWP / MSIX / Appx) — roda -AllUsers se for SYSTEM/Admin
        ps_appx = (
            "try { $pkgs = Get-AppxPackage -AllUsers -ErrorAction Stop } catch { $pkgs = Get-AppxPackage -ErrorAction SilentlyContinue }; "
            "$pkgs | Where-Object { -not $_.IsFramework -and -not $_.IsResourcePackage -and $_.SignatureKind -ne 'System' } | "
            "Select-Object @{n='name';e={[string]$_.Name}}, "
            "@{n='version';e={[string]$_.Version}}, "
            "@{n='publisher';e={[string]$_.Publisher}}, "
            "@{n='source';e={'appx'}} | "
            "Sort-Object name -Unique | "
            "Select-Object -First 200 | ConvertTo-Json -Compress"
        )
        appx_data = _run_powershell_json(ps_appx, timeout=25)
        if isinstance(appx_data, dict):
            appx_data = [appx_data]
        if isinstance(appx_data, list):
            for row in appx_data:
                if isinstance(row, dict) and row.get("name"):
                    pub = str(row.get("publisher", ""))
                    pub = re.sub(r"^CN=", "", pub).split(",")[0].strip()
                    _add(row.get("name", ""), row.get("version", ""), pub, "", "appx")

    items.sort(key=lambda x: x["name"].lower())
    return items[:limit]


def collect_services(limit: int = 80) -> List[Dict[str, str]]:
    services: List[Dict[str, str]] = []
    system = platform.system().lower()
    if system == "linux" and shutil.which("systemctl"):
        try:
            proc = subprocess.run(
                ["systemctl", "list-units", "--type=service", "--state=running", "--no-pager", "--no-legend"],
                capture_output=True, text=True, timeout=10, errors="replace",
            )
            for line in (proc.stdout or "").splitlines()[:limit]:
                parts = line.split(None, 4)
                if len(parts) >= 4:
                    services.append({
                        "name": parts[0],
                        "status": parts[3],
                        "display_name": parts[4] if len(parts) > 4 else parts[0],
                    })
        except Exception:
            pass
    elif system == "windows":
        ps = (
            f"Get-Service | Where-Object {{ $_.Status -eq 'Running' }} | Select-Object -First {limit} "
            "@{n='name';e={[string]$_.Name}}, @{n='status';e={[string]$_.Status}}, "
            "@{n='display_name';e={[string]$_.DisplayName}} | ConvertTo-Json -Compress"
        )
        data = _run_powershell_json(ps, timeout=15)
        if isinstance(data, dict):
            data = [data]
        if isinstance(data, list):
            for row in data:
                if isinstance(row, dict) and row.get("name"):
                    services.append({
                        "name": str(row.get("name", "")),
                        "status": str(row.get("status", "running")).lower(),
                        "display_name": str(row.get("display_name", "")),
                    })
    return services


def collect_processes(limit: int = 60) -> List[Dict[str, Any]]:
    procs: List[Dict[str, Any]] = []
    if HAS_PSUTIL:
        try:
            for p in psutil.process_iter(["pid", "name", "username", "cpu_percent", "memory_info"]):
                try:
                    info = p.info
                    mem_mb = round((info.get("memory_info").rss / (1024 * 1024)), 1) if info.get("memory_info") else 0.0
                    procs.append({
                        "pid": info.get("pid"),
                        "name": info.get("name") or "",
                        "user": info.get("username") or "",
                        "cpu_pct": round(float(info.get("cpu_percent") or 0), 1),
                        "ram_mb": mem_mb,
                    })
                except Exception:
                    continue
            procs.sort(key=lambda x: x["ram_mb"], reverse=True)
            return procs[:limit]
        except Exception:
            pass

    system = platform.system().lower()
    if system == "linux":
        try:
            proc = subprocess.run(
                ["ps", "-eo", "pid,user,pcpu,rss,comm", "--sort=-rss", "--no-headers"],
                capture_output=True, text=True, timeout=8, errors="replace",
            )
            for line in (proc.stdout or "").splitlines()[:limit]:
                parts = line.split(None, 4)
                if len(parts) >= 5:
                    procs.append({
                        "pid": int(parts[0]),
                        "user": parts[1],
                        "cpu_pct": float(parts[2]),
                        "ram_mb": round(float(parts[3]) / 1024.0, 1),
                        "name": parts[4].strip(),
                    })
        except Exception:
            pass
    elif system == "windows":
        ps = (
            f"Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First {limit} "
            "@{n='pid';e={$_.Id}}, @{n='name';e={[string]$_.ProcessName}}, "
            "@{n='ram_mb';e={[math]::Round($_.WorkingSet64/1MB,1)}}, "
            "@{n='cpu_pct';e={[math]::Round([double]$_.CPU,1)}} | ConvertTo-Json -Compress"
        )
        data = _run_powershell_json(ps, timeout=15)
        if isinstance(data, dict):
            data = [data]
        if isinstance(data, list):
            for r in data:
                if isinstance(r, dict) and r.get("name"):
                    procs.append({
                        "pid": r.get("pid"),
                        "name": str(r.get("name")),
                        "user": "",
                        "cpu_pct": float(r.get("cpu_pct") or 0),
                        "ram_mb": float(r.get("ram_mb") or 0),
                    })
    return procs


def _safe_list(val: Any) -> List[Any]:
    if isinstance(val, list):
        return val
    if isinstance(val, dict):
        return [val]
    return []


def collect_dossier_extras() -> Dict[str, Any]:
    system = platform.system().lower()
    result: Dict[str, Any] = {
        "device_class": "DESKTOP",
        "motherboard": {
            "manufacturer": "",
            "model": "",
            "version": "",
            "serial": "",
            "bios": "",
            "bios_date": "",
            "secure_boot": "",
        },
        "battery": "",
        "battery_info": {
            "status": "",
            "percent": None,
            "manufacturer": "",
            "serial": "",
            "health_pct": None,
        },
        "gateway": "",
        "ip_range": "",
        "external_host": "",
        "geolocation_enabled": "",
        "antivirus": "",
        "antivirus_status": "",
        "os_details": {
            "pkey_masked": "",
            "product_id": "",
            "install_date": "",
            "auto_update": "",
        },
        "cpu_physical_count": 1,
        "cpu_temp_c": None,
        "ram_slots": [],
        "physical_disks": [],
        "bitlocker_map": {},
        "user_profiles": [],
        "printers": [],
        "audio_devices": [],
        "gpus": [],
        "monitors": [],
    }

    if system == "linux":
        mb = result["motherboard"]
        mb["manufacturer"] = _read_text("/sys/class/dmi/id/board_vendor")
        mb["model"] = _read_text("/sys/class/dmi/id/board_name")
        mb["version"] = _read_text("/sys/class/dmi/id/board_version")
        mb["serial"] = _read_text("/sys/class/dmi/id/board_serial")
        mb["bios"] = _read_text("/sys/class/dmi/id/bios_version")
        mb["bios_date"] = _read_text("/sys/class/dmi/id/bios_date")
        chassis = _read_text("/sys/class/dmi/id/chassis_type")
        if chassis in ("8", "9", "10", "11", "14", "30", "31", "32"):
            result["device_class"] = "NOTEBOOK"

        # Secure Boot (UEFI efivars)
        try:
            efidir = Path("/sys/firmware/efi/efivars")
            if efidir.exists():
                for p in efidir.glob("SecureBoot-*"):
                    raw = p.read_bytes()
                    if len(raw) >= 5:
                        mb["secure_boot"] = "Ativado" if raw[-1] == 1 else "Desativado"
                    break
        except Exception:
            pass

        # Bateria detalhada
        for bat_name in ("BAT0", "BAT1"):
            base = Path(f"/sys/class/power_supply/{bat_name}")
            if not base.exists():
                continue
            cap = _read_text(str(base / "capacity"))
            st = _read_text(str(base / "status"))
            manuf = _read_text(str(base / "manufacturer"))
            serial = _read_text(str(base / "serial_number"))
            ef = _read_text(str(base / "energy_full")) or _read_text(str(base / "charge_full"))
            efd = _read_text(str(base / "energy_full_design")) or _read_text(str(base / "charge_full_design"))
            health = None
            try:
                if ef and efd and float(efd) > 0:
                    health = round(min(100.0, float(ef) / float(efd) * 100.0))
            except Exception:
                pass
            if cap:
                result["battery"] = f"{st} ({cap}%)" if st else f"{cap}%"
                result["battery_info"] = {
                    "status": st,
                    "percent": int(cap) if cap.isdigit() else None,
                    "manufacturer": manuf,
                    "serial": serial,
                    "health_pct": health,
                }
                result["device_class"] = "NOTEBOOK"
                break

        # CPU física & temperatura
        try:
            phys_ids = set()
            for line in Path("/proc/cpuinfo").read_text(encoding="utf-8", errors="ignore").splitlines():
                if line.startswith("physical id"):
                    phys_ids.add(line.split(":", 1)[1].strip())
            if phys_ids:
                result["cpu_physical_count"] = len(phys_ids)
        except Exception:
            pass
        try:
            for tz in sorted(Path("/sys/class/thermal").glob("thermal_zone*/temp")):
                val = tz.read_text(encoding="utf-8", errors="ignore").strip()
                if val.isdigit() and int(val) > 0:
                    temp = int(val) / 1000.0
                    if 10 <= temp <= 120:
                        result["cpu_temp_c"] = round(temp)
                        break
        except Exception:
            pass

        # Gateway padrão e faixa IP
        try:
            proc = subprocess.run(["ip", "route", "show", "default"], capture_output=True, text=True, timeout=5)
            m = re.search(r"default via (\d+\.\d+\.\d+\.\d+)", proc.stdout or "")
            if m:
                result["gateway"] = m.group(1)
        except Exception:
            pass
        try:
            ip_val = get_local_ip()
            if ip_val and not ip_val.startswith("127."):
                result["ip_range"] = str(ipaddress.ip_network(f"{ip_val}/24", strict=False))
        except Exception:
            pass

        # Discos físicos (lsblk)
        if shutil.which("lsblk"):
            try:
                proc = subprocess.run(
                    ["lsblk", "-J", "-d", "-o", "NAME,MODEL,SERIAL,SIZE,ROTA,TRAN,TYPE"],
                    capture_output=True, text=True, timeout=6, errors="replace",
                )
                data = json.loads(proc.stdout or "{}")
                for d in data.get("blockdevices") or []:
                    if d.get("type") != "disk":
                        continue
                    tran = str(d.get("tran") or "").upper()
                    rota = d.get("rota")
                    mtype = "SSD-NVMe" if tran == "NVME" else ("HDD" if rota in (True, 1, "1") else "SSD")
                    result["physical_disks"].append({
                        "model": str(d.get("model") or d.get("name") or "").strip(),
                        "media_type": mtype,
                        "serial": str(d.get("serial") or "").strip(),
                        "size_gb": str(d.get("size") or "").strip(),
                        "health_pct": None,
                    })
            except Exception:
                pass

        # Usuários locais (UID >= 1000 ou root)
        try:
            for line in Path("/etc/passwd").read_text(encoding="utf-8", errors="ignore").splitlines():
                parts = line.split(":")
                if len(parts) >= 3 and parts[2].isdigit():
                    uid = int(parts[2])
                    if uid == 0 or (1000 <= uid < 65534):
                        result["user_profiles"].append({
                            "name": parts[0],
                            "privilege": "Administrador" if uid == 0 else "Usuário",
                        })
        except Exception:
            pass

        # GPUs / Áudio (lspci)
        if shutil.which("lspci"):
            try:
                proc = subprocess.run(["lspci"], capture_output=True, text=True, timeout=5, errors="replace")
                for line in (proc.stdout or "").splitlines():
                    low = line.lower()
                    if "vga compatible controller" in low or "3d controller" in low:
                        result["gpus"].append({"name": line.split(":", 2)[-1].strip(), "vram_mb": None})
                    elif "audio device" in low:
                        result["audio_devices"].append(line.split(":", 2)[-1].strip())
            except Exception:
                pass

    elif system == "windows":
        ps = (
            "$bb=Get-CimInstance Win32_BaseBoard | Select-Object -First 1; "
            "$bios=Get-CimInstance Win32_BIOS | Select-Object -First 1; "
            "$os=Get-CimInstance Win32_OperatingSystem | Select-Object -First 1; "
            "$cs=Get-CimInstance Win32_ComputerSystem | Select-Object -First 1; "
            "$bat=Get-CimInstance Win32_Battery | Select-Object -First 1; "
            "$sb=''; try { $sb = if (Confirm-SecureBootUEFI) {'Ativado'} else {'Desativado'} } catch {}; "
            "$gw=(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -First 1 -ExpandProperty NextHop); "
            "$avObj=Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntivirusProduct -ErrorAction SilentlyContinue | Select-Object -First 1; "
            "$ram=@(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { "
            "  $t=switch([int]$_.SMBIOSMemoryType){20{'DDR'}21{'DDR2'}24{'DDR3'}26{'DDR4'}34{'DDR5'}default{''}}; "
            "  @{size_gb=[math]::Round($_.Capacity/1GB,0); speed=[int]$_.Speed; type=$t; serial=[string]$_.SerialNumber; slot=[string]$_.DeviceLocator} "
            "}); "
            "$pd=@(Get-PhysicalDisk -ErrorAction SilentlyContinue | ForEach-Object { "
            "  $bt=[string]$_.BusType; $mt=[string]$_.MediaType; "
            "  $label=if($bt -eq 'NVMe'){'SSD-NVMe'}elseif($mt){$mt}else{$bt}; "
            "  @{model=[string]$_.FriendlyName; media_type=$label; serial=[string]$_.SerialNumber; size_gb=[math]::Round($_.Size/1GB,0); health_pct=if($_.HealthStatus -eq 'Healthy'){95}else{60}} "
            "}); "
            "$bl=@{}; try { Get-BitLockerVolume -ErrorAction SilentlyContinue | ForEach-Object { $bl[$_.MountPoint] = if($_.ProtectionStatus -eq 'On'){'Ativado'}else{'Desativado'} } } catch {}; "
            "$gpus=@(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object { @{name=[string]$_.Name; vram_mb=[math]::Round([double]$_.AdapterRAM/1MB,0)} }); "
            "$audio=@(Get-CimInstance Win32_SoundDevice -ErrorAction SilentlyContinue | ForEach-Object { [string]$_.Name }); "
            "$printers=@(Get-CimInstance Win32_Printer -ErrorAction SilentlyContinue | Select-Object -First 20 | ForEach-Object { @{name=[string]$_.Name; port=[string]$_.PortName} }); "
            "$adminNames=@(); try { $adminNames = @(Get-LocalGroupMember -SID 'S-1-5-32-544' -ErrorAction SilentlyContinue | ForEach-Object { ($_.Name -split '\\\\')[-1].ToLower() }) } catch {}; "
            "$users=@(Get-LocalUser -ErrorAction SilentlyContinue | Where-Object { $_.Enabled } | Select-Object -First 25 | ForEach-Object { "
            "  $un=[string]$_.Name; $isAdmin=($adminNames -contains $un.ToLower()); "
            "  @{name=$un; privilege=if($isAdmin){'Administrador'}else{'Usuário'}} "
            "}); "
            "$mons=@(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorID -ErrorAction SilentlyContinue | ForEach-Object { "
            "  $mfg=([char[]]($_.ManufacturerName | Where-Object {$_ -gt 0}) -join '').Trim(); "
            "  $mod=([char[]]($_.UserFriendlyName | Where-Object {$_ -gt 0}) -join '').Trim(); "
            "  $ser=([char[]]($_.SerialNumberID | Where-Object {$_ -gt 0}) -join '').Trim(); "
            "  @{manufacturer=$mfg; model=$mod; serial=$ser; date=(Get-Date -Format 'dd/MM/yyyy')} "
            "}); "
            "$pk=''; try { $k=(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SoftwareProtectionPlatform' -ErrorAction SilentlyContinue).BackupProductKeyDefault; if($k -and $k.Length -ge 5){ $pk='XXXXX-XXXXX-XXXXX-XXXXX-'+$k.Substring($k.Length-5) } } catch {}; "
            "$pid=''; try { $pid=[string](Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' -ErrorAction SilentlyContinue).ProductId } catch {}; "
            "$au=''; try { $auVal=(Get-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU' -ErrorAction SilentlyContinue).NoAutoUpdate; $au=if($auVal -eq 1){'Desativado'}else{'Ativado'} } catch {}; "
            "$temp=$null; try { $tz=Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue | Select-Object -First 1; if($tz){ $temp=[math]::Round(($tz.CurrentTemperature/10)-273.15,0) } } catch {}; "
            "$bInfo=@{status=''; percent=$null; manufacturer=''; serial=''; health_pct=$null}; "
            "if($bat){ $bInfo.percent=[int]$bat.EstimatedChargeRemaining; $bInfo.status=if($bat.BatteryStatus -eq 2){'CHARGING'}else{'DISCHARGING'}; $bInfo.manufacturer=[string]$bat.Name; $bInfo.serial=[string]$bat.DeviceID }; "
            "@{mb_m=[string]$bb.Manufacturer; mb_p=[string]$bb.Product; mb_v=[string]$bb.Version; mb_s=[string]$bb.SerialNumber; "
            "bios=[string]$bios.SMBIOSBIOSVersion; bios_date=([string]$bios.ReleaseDate); secure_boot=$sb; "
            "cpu_phys=[int]$cs.NumberOfProcessors; cpu_temp=$temp; "
            "bat_pct=if($bat){[int]$bat.EstimatedChargeRemaining}else{-1}; bat_info=$bInfo; "
            "gw=[string]$gw; av=if($avObj){[string]$avObj.displayName}else{''}; "
            "os_install=if($os.InstallDate){$os.InstallDate.ToString('dd/MM/yyyy')}else{''}; "
            "pkey_masked=$pk; product_id=$pid; auto_update=$au; "
            "ram_slots=$ram; physical_disks=$pd; bitlocker=$bl; gpus=$gpus; audio=$audio; printers=$printers; users=$users; monitors=$mons} "
            "| ConvertTo-Json -Depth 5 -Compress"
        )
        data = _run_powershell_json(ps, timeout=30)
        if isinstance(data, dict):
            mb = result["motherboard"]
            mb["manufacturer"] = str(data.get("mb_m") or "").strip()
            mb["model"] = str(data.get("mb_p") or "").strip()
            mb["version"] = str(data.get("mb_v") or "").strip()
            mb["serial"] = str(data.get("mb_s") or "").strip()
            mb["bios"] = str(data.get("bios") or "").strip()
            mb["bios_date"] = str(data.get("bios_date") or "").strip()[:10]
            mb["secure_boot"] = str(data.get("secure_boot") or "").strip()

            result["cpu_physical_count"] = int(data.get("cpu_phys") or 1)
            result["cpu_temp_c"] = data.get("cpu_temp")

            bat_pct = data.get("bat_pct")
            if bat_pct is not None and int(bat_pct) >= 0:
                b_info = data.get("bat_info") or {}
                st = str(b_info.get("status") or "").strip()
                result["battery"] = f"{st} ({int(bat_pct)}%)" if st else f"{int(bat_pct)}%"
                result["battery_info"] = b_info
                result["device_class"] = "NOTEBOOK"

            result["gateway"] = str(data.get("gw") or "").strip()
            try:
                ip_val = get_local_ip()
                if ip_val and not ip_val.startswith("127."):
                    result["ip_range"] = str(ipaddress.ip_network(f"{ip_val}/24", strict=False))
            except Exception:
                pass
            result["antivirus"] = str(data.get("av") or "").strip()
            result["antivirus_status"] = "OK" if result["antivirus"] else ""
            result["os_details"] = {
                "pkey_masked": str(data.get("pkey_masked") or "").strip(),
                "product_id": str(data.get("product_id") or "").strip(),
                "install_date": str(data.get("os_install") or "").strip(),
                "auto_update": str(data.get("auto_update") or "").strip(),
            }
            result["ram_slots"] = _safe_list(data.get("ram_slots"))
            result["physical_disks"] = _safe_list(data.get("physical_disks"))
            if isinstance(data.get("bitlocker"), dict):
                result["bitlocker_map"] = data["bitlocker"]
            result["gpus"] = _safe_list(data.get("gpus"))
            result["audio_devices"] = [str(x).strip() for x in _safe_list(data.get("audio")) if str(x).strip()]
            result["printers"] = _safe_list(data.get("printers"))
            result["user_profiles"] = _safe_list(data.get("users"))
            result["monitors"] = _safe_list(data.get("monitors"))

    return result


# --- Coleta leve de métricas ---

def _linux_read_cpu_times() -> Tuple[int, int]:
    with open("/proc/stat", "r", encoding="utf-8") as f:
        parts = [int(x) for x in f.readline().split()[1:]]
    idle = parts[3] + (parts[4] if len(parts) > 4 else 0)
    return idle, sum(parts)


def _linux_read_mem() -> Tuple[float, float, float]:
    mem: Dict[str, int] = {}
    with open("/proc/meminfo", "r", encoding="utf-8") as f:
        for line in f:
            k, v = line.split(":", 1)
            mem[k.strip()] = int(v.strip().split()[0])
    total_mb = mem.get("MemTotal", 0) / 1024.0
    avail_mb = mem.get("MemAvailable", mem.get("MemFree", 0)) / 1024.0
    used_mb = max(0.0, total_mb - avail_mb)
    return total_mb, used_mb, (used_mb / total_mb * 100.0) if total_mb > 0 else 0.0


def _linux_read_uptime() -> float:
    with open("/proc/uptime", "r", encoding="utf-8") as f:
        return float(f.read().split()[0])


def _linux_read_net_bytes() -> Tuple[int, int]:
    sent = recv = 0
    with open("/proc/net/dev", "r", encoding="utf-8") as f:
        for line in f.readlines()[2:]:
            if ":" not in line:
                continue
            iface, data = line.split(":", 1)
            if iface.strip() == "lo":
                continue
            cols = data.split()
            if len(cols) >= 9:
                recv += int(cols[0])
                sent += int(cols[8])
    return sent, recv


def _windows_read_cpu_fallback() -> float:
    data = _run_powershell_json(
        "$p = Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average; "
        "@{cpu=[double]$p.Average} | ConvertTo-Json -Compress"
    )
    if isinstance(data, dict) and data.get("cpu") is not None:
        try:
            return round(max(0.0, min(100.0, float(data.get("cpu") or 0))), 1)
        except Exception:
            pass
    return 0.0


def _windows_read_ram_fallback() -> Tuple[float, float, float]:
    data = _run_powershell_json(
        "$os=Get-CimInstance Win32_OperatingSystem; "
        "@{t=[double]$os.TotalVisibleMemorySize; f=[double]$os.FreePhysicalMemory} | ConvertTo-Json -Compress"
    )
    if isinstance(data, dict):
        total_kb = float(data.get("t") or 0)
        free_kb = float(data.get("f") or 0)
        total_mb = total_kb / 1024.0
        used_mb = max(0.0, (total_kb - free_kb) / 1024.0)
        return total_mb, used_mb, (used_mb / total_mb * 100.0) if total_mb > 0 else 0.0
    return 0.0, 0.0, 0.0


class MetricsCollector:
    def __init__(self, inventory_interval: int = 600) -> None:
        self._last_net_ts = 0.0
        self._last_net_sent = 0
        self._last_net_recv = 0
        self._last_cpu_times: Optional[Tuple[int, int]] = None
        self._last_inventory_ts = 0.0
        self._inventory_interval = max(60, inventory_interval)
        self._cached_identity: Dict[str, str] = {}
        self._cpu_model = get_cpu_model()
        if HAS_PSUTIL:
            try:
                psutil.cpu_percent(interval=None)
            except Exception:
                pass

    def collect(self, host_id: str, group_name: str, force_inventory: bool = False) -> Dict[str, Any]:
        now = time.time()
        os_name = platform.system()
        os_version = platform.release()
        arch = platform.machine()
        cpu_cores = os.cpu_count() or 1

        cpu_pct = 0.0
        if HAS_PSUTIL:
            try:
                cpu_pct = float(psutil.cpu_percent(interval=0.2))
            except Exception:
                cpu_pct = 0.0
        elif os_name.lower() == "linux":
            try:
                idle1, total1 = self._last_cpu_times or _linux_read_cpu_times()
                if self._last_cpu_times is None:
                    time.sleep(0.2)
                idle2, total2 = _linux_read_cpu_times()
                self._last_cpu_times = (idle2, total2)
                dt = total2 - total1
                di = idle2 - idle1
                cpu_pct = ((dt - di) / dt * 100.0) if dt > 0 else 0.0
            except Exception:
                cpu_pct = 0.0

        elif os_name.lower() == "windows":
            cpu_pct = _windows_read_cpu_fallback()

        ram_total_mb = ram_used_mb = ram_pct = 0.0
        if HAS_PSUTIL:
            try:
                vm = psutil.virtual_memory()
                ram_total_mb = vm.total / (1024 * 1024)
                ram_used_mb = vm.used / (1024 * 1024)
                ram_pct = float(vm.percent)
            except Exception:
                pass
        elif os_name.lower() == "linux":
            try:
                ram_total_mb, ram_used_mb, ram_pct = _linux_read_mem()
            except Exception:
                pass
        elif os_name.lower() == "windows":
            ram_total_mb, ram_used_mb, ram_pct = _windows_read_ram_fallback()

        disk_total_gb = disk_used_gb = disk_pct = 0.0
        disk_root = "C:\\" if os_name.lower() == "windows" else "/"
        try:
            du = shutil.disk_usage(disk_root)
            disk_total_gb = du.total / (1024 ** 3)
            disk_used_gb = du.used / (1024 ** 3)
            disk_pct = (du.used / du.total * 100.0) if du.total > 0 else 0.0
        except Exception:
            pass

        uptime_seconds = 0.0
        if HAS_PSUTIL:
            try:
                uptime_seconds = max(0.0, now - psutil.boot_time())
            except Exception:
                pass
        elif os_name.lower() == "linux":
            try:
                uptime_seconds = _linux_read_uptime()
            except Exception:
                pass

        net_sent_kb = net_recv_kb = 0.0
        sent_bytes = recv_bytes = 0
        try:
            if HAS_PSUTIL:
                nio = psutil.net_io_counters()
                sent_bytes, recv_bytes = nio.bytes_sent, nio.bytes_recv
            elif os_name.lower() == "linux":
                sent_bytes, recv_bytes = _linux_read_net_bytes()
            if self._last_net_ts > 0 and (sent_bytes or recv_bytes):
                dt = max(0.1, now - self._last_net_ts)
                net_sent_kb = max(0.0, (sent_bytes - self._last_net_sent) / 1024.0 / dt)
                net_recv_kb = max(0.0, (recv_bytes - self._last_net_recv) / 1024.0 / dt)
            self._last_net_ts = now
            self._last_net_sent = sent_bytes
            self._last_net_recv = recv_bytes
        except Exception:
            pass

        inventory_payload: Optional[Dict[str, Any]] = None
        if force_inventory or (now - self._last_inventory_ts) >= self._inventory_interval or not self._cached_identity:
            self._cached_identity = collect_system_identity()
            dossier = collect_dossier_extras()
            bl_map = dossier.get("bitlocker_map") or {}
            disks_list = collect_disks_inventory()
            for dk in disks_list:
                mp = str(dk.get("mountpoint") or "").rstrip("\\")
                if mp in bl_map:
                    dk["bitlocker"] = bl_map[mp]
                elif str(dk.get("mountpoint") or "") in bl_map:
                    dk["bitlocker"] = bl_map[str(dk.get("mountpoint"))]
                dk.setdefault("type", "FIXED")

            inventory_payload = {
                "collected_at": now,
                "device_class": dossier.get("device_class", "DESKTOP"),
                "motherboard": dossier.get("motherboard", {}),
                "battery": dossier.get("battery", ""),
                "battery_info": dossier.get("battery_info", {}),
                "gateway": dossier.get("gateway", ""),
                "ip_range": dossier.get("ip_range", ""),
                "external_host": dossier.get("external_host", ""),
                "geolocation_enabled": dossier.get("geolocation_enabled", ""),
                "antivirus": dossier.get("antivirus", ""),
                "antivirus_status": dossier.get("antivirus_status", ""),
                "os_details": dossier.get("os_details", {}),
                "cpu_physical_count": dossier.get("cpu_physical_count", 1),
                "cpu_temp_c": dossier.get("cpu_temp_c"),
                "ram_slots": dossier.get("ram_slots", []),
                "physical_disks": dossier.get("physical_disks", []),
                "user_profiles": dossier.get("user_profiles", []),
                "printers": dossier.get("printers", []),
                "audio_devices": dossier.get("audio_devices", []),
                "gpus": dossier.get("gpus", []),
                "monitors": dossier.get("monitors", []),
                "boot_time": now - uptime_seconds if uptime_seconds > 0 else 0,
                "disks": disks_list,
                "interfaces": collect_network_interfaces(),
                "installed_software": collect_installed_software(limit=300),
                "running_services": collect_services(limit=80),
                "processes": collect_processes(limit=60),
            }
            self._last_inventory_ts = now

        ident = self._cached_identity
        return {
            "host_id": host_id,
            "hostname": socket.gethostname(),
            "ip_address": get_local_ip(),
            "mac_address": get_mac_address(),
            "os_name": os_name,
            "os_version": os_version,
            "arch": arch,
            "cpu_model": self._cpu_model,
            "cpu_cores": cpu_cores,
            "cpu_pct": round(cpu_pct, 1),
            "ram_total_mb": round(ram_total_mb, 1),
            "ram_used_mb": round(ram_used_mb, 1),
            "ram_pct": round(ram_pct, 1),
            "disk_total_gb": round(disk_total_gb, 2),
            "disk_used_gb": round(disk_used_gb, 2),
            "disk_pct": round(disk_pct, 1),
            "net_sent_kb": round(net_sent_kb, 2),
            "net_recv_kb": round(net_recv_kb, 2),
            "uptime_seconds": round(uptime_seconds, 0),
            "agent_version": AGENT_VERSION,
            "group_name": group_name,
            "manufacturer": ident.get("manufacturer", ""),
            "model": ident.get("model", ""),
            "serial_number": ident.get("serial_number", ""),
            "domain": ident.get("domain", ""),
            "logged_user": ident.get("logged_user", ""),
            "inventory": inventory_payload,
            "extra": {
                "python": platform.python_version(),
                "has_psutil": HAS_PSUTIL,
                "frozen": bool(getattr(sys, "frozen", False)),
                "platform_detail": platform.platform(),
            },
        }


# --- Scanner LAN opcional (para enviar vizinhos ao SaaS) ---

def _read_arp_map() -> Dict[str, str]:
    arp_map: Dict[str, str] = {}
    if platform.system().lower() == "linux":
        try:
            for line in Path("/proc/net/arp").read_text(encoding="utf-8").splitlines()[1:]:
                parts = line.split()
                if len(parts) >= 4 and parts[3] != "00:00:00:00:00:00":
                    arp_map[parts[0]] = parts[3].lower()
            if arp_map:
                return arp_map
        except Exception:
            pass
    try:
        proc = subprocess.run(["arp", "-a"], capture_output=True, text=True, timeout=6, errors="replace")
        pat = re.compile(r"(\d{1,3}(?:\.\d{1,3}){3}).*?([0-9a-fA-F]{2}(?:[:-][0-9a-fA-F]{2}){5})")
        for m in pat.finditer(proc.stdout or ""):
            mac = m.group(2).replace("-", ":").lower()
            if mac not in ("ff:ff:ff:ff:ff:ff", "00:00:00:00:00:00"):
                arp_map[m.group(1)] = mac
    except Exception:
        pass
    return arp_map


def _check_tcp_ports(ip_str: str, ports: Optional[List[int]] = None, timeout: float = 0.22) -> List[int]:
    open_ports: List[int] = []
    for port in (ports or [22, 53, 80, 135, 161, 443, 445, 554, 631, 3389, 5900, 8000, 8080, 9100, 10050]):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(timeout)
        try:
            if s.connect_ex((ip_str, port)) == 0:
                open_ports.append(port)
        except Exception:
            pass
        finally:
            s.close()
    return open_ports


def _ping_one(ip_str: str) -> Optional[Dict[str, Any]]:
    is_win = platform.system().lower() == "windows"
    cmd = ["ping", "-n", "1", "-w", "400", ip_str] if is_win else ["ping", "-c", "1", "-W", "1", ip_str]
    t0 = time.perf_counter()
    try:
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=1.8, errors="replace")
        if proc.returncode == 0:
            ms = round((time.perf_counter() - t0) * 1000, 1)
            m = re.search(r"time[=<]\s*([\d.]+)\s*ms", proc.stdout or "", re.IGNORECASE)
            if m:
                ms = round(float(m.group(1)), 1)
            try:
                hn, _, _ = socket.gethostbyaddr(ip_str)
            except Exception:
                hn = ""
            ports = _check_tcp_ports(ip_str)
            return {"ip_address": ip_str, "hostname": hn, "mac_address": "", "vendor": "", "model": "", "serial_number": "", "device_type": "", "http_title": "", "is_alive": True, "open_ports": ports, "latency_ms": ms}
    except Exception:
        pass
    return None


def _guess_lan_device_type(open_ports: List[int], vendor: str = "", hostname: str = "", http_title: str = "") -> str:
    ports = set(open_ports or [])
    blob = f"{vendor} {hostname} {http_title}".lower()
    if 9100 in ports or 631 in ports or any(k in blob for k in ("brother", "epson", "canon", "laserjet", "printer", "impressora")):
        return "Impressora"
    if 554 in ports or any(k in blob for k in ("hikvision", "dahua", "camera", "câmera", "ipcam", "nvr", "dvr", "intelbras")):
        return "Câmera / DVR"
    if 53 in ports or any(k in blob for k in ("zte", "zxhn", "mikrotik", "ubiquiti", "tp-link", "d-link", "cisco", "router", "roteador", "fiberhome", "arris", "sagemcom", "technicolor")):
        return "Roteador / Rede"
    if 445 in ports or 3389 in ports or 135 in ports:
        return "Windows"
    if 22 in ports:
        return "Linux / SSH"
    if "mac privado" in blob or any(k in blob for k in ("iphone", "ipad", "android", "galaxy", "xiaomi")):
        return "Dispositivo Móvel"
    if 80 in ports or 443 in ports or 8080 in ports:
        return "Dispositivo Web"
    return "Desconhecido"


_COMMON_OUI: Dict[str, str] = {
    "00:1a:2b": "Cisco", "00:1b:d5": "Cisco", "00:0c:29": "VMware", "00:50:56": "VMware",
    "08:00:27": "VirtualBox", "b8:27:eb": "Raspberry Pi", "dc:a6:32": "Raspberry Pi",
    "e4:5f:01": "Raspberry Pi", "18:d6:c7": "TP-Link", "50:c7:bf": "TP-Link",
    "c0:25:e9": "TP-Link", "30:b5:c2": "TP-Link", "f4:f2:6d": "TP-Link",
    "24:a4:3c": "Ubiquiti", "78:8a:20": "Ubiquiti", "f0:9f:c2": "Ubiquiti",
    "80:2a:a8": "Ubiquiti", "48:8f:5a": "MikroTik", "64:d1:54": "MikroTik",
    "cc:2d:e0": "MikroTik", "4c:5e:0c": "MikroTik", "d4:ca:6d": "MikroTik",
    "00:17:88": "Philips Hue", "00:11:32": "Synology", "00:08:9b": "QNAP",
    "3c:fd:fe": "Intel", "a4:34:d9": "Intel", "f8:75:a4": "Intel", "5c:cd:5b": "Intel",
    "58:a0:23": "Intel", "00:1e:67": "Intel", "d4:3d:7e": "MSI / Intel",
    "14:fe:b5": "Dell", "f0:4d:a2": "Dell", "b8:ca:3a": "Dell", "d0:67:e5": "Dell",
    "3c:a8:2a": "HP", "94:57:a5": "HP", "ec:8e:b5": "HP", "10:1f:74": "HP",
    "28:d2:44": "Lenovo", "68:f7:28": "Lenovo", "54:ee:75": "Lenovo",
    "c8:60:00": "ASUS", "04:d9:f5": "ASUS", "2c:fd:a1": "ASUS",
    "00:26:bb": "Apple", "a4:5e:60": "Apple", "f0:18:98": "Apple", "bc:92:6b": "Apple",
    "00:18:dd": "Silicondust", "00:1b:a9": "Brother", "30:05:5c": "Brother",
    "00:26:ab": "Epson", "9c:ae:d3": "Epson", "f8:d0:27": "Epson", "00:1e:8f": "Canon",
    "c0:56:e3": "Hikvision", "bc:ad:28": "Hikvision", "44:19:b6": "Hikvision",
    "a0:bd:1d": "Dahua", "e0:50:8b": "Dahua", "fc:23:cd": "Intelbras / DVR",
    "48:8f:4c": "MikroTik / Câmera", "30:42:40": "Intelbras / Rede",
    "28:c5:d2": "Intel", "64:32:a8": "Dell", "ec:0d:e4": "Mellanox / Realtek",
}


def _lookup_mac_vendor(mac: str) -> str:
    m = (mac or "").strip().lower().replace("-", ":")
    if not m or ":" not in m:
        return ""
    parts = m.split(":")
    if len(parts) < 3:
        return ""
    prefix = ":".join(parts[:3])
    if prefix in _COMMON_OUI:
        return _COMMON_OUI[prefix]
    try:
        if int(parts[0], 16) & 0x02:
            return "MAC Privado / Aleatório"
    except Exception:
        pass
    return ""


def _expand_private_targets(subnet_str: Optional[str]) -> Tuple[str, List[str]]:
    """Valida e expande apenas redes privadas RFC1918 (máximo 512 IPs)."""
    if not subnet_str:
        ip = get_local_ip()
        subnet_str = str(ipaddress.ip_network(f"{ip}/24", strict=False))
    s = subnet_str.strip()
    if "-" in s and "/" not in s:
        base, end_str = s.rsplit("-", 1)
        start_ip = ipaddress.IPv4Address(base.strip())
        end_octet = int(end_str.strip())
        if not start_ip.is_private or start_ip.is_loopback or start_ip.is_multicast:
            raise ValueError("Apenas redes privadas RFC1918 são permitidas.")
        prefix = ".".join(str(start_ip).split(".")[:3])
        start_octet = int(str(start_ip).split(".")[3])
        if end_octet < start_octet or end_octet > 254 or start_octet < 1:
            raise ValueError("Faixa de IPs inválida (1–254).")
        targets = [f"{prefix}.{i}" for i in range(start_octet, end_octet + 1)]
        return f"{prefix}.{start_octet}-{end_octet}", targets
    net = ipaddress.IPv4Network(s, strict=False)
    if not net.is_private or net.is_loopback or net.is_multicast:
        raise ValueError("Apenas redes privadas RFC1918 são permitidas.")
    if net.num_addresses > 512:
        raise ValueError("Limite de segurança: máximo de 512 IPs por varredura.")
    return str(net), [str(ip) for ip in net.hosts()][:510]


def _probe_netbios_name(ip_str: str, timeout: float = 0.5) -> str:
    """Consulta NetBIOS Node Status (UDP 137) para descobrir hostname Windows."""
    query = (
        b"\x80\x94\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00"
        b"\x20CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\x00"
        b"\x00\x21\x00\x01"
    )
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(timeout)
    try:
        sock.sendto(query, (ip_str, 137))
        data, _ = sock.recvfrom(1024)
        if len(data) < 57:
            return ""
        num_names = data[56]
        offset = 57
        for _ in range(min(num_names, 16)):
            if offset + 18 > len(data):
                break
            raw_name = data[offset : offset + 15].decode("ascii", errors="ignore").strip()
            suffix = data[offset + 15]
            flags = int.from_bytes(data[offset + 16 : offset + 18], "big")
            if suffix == 0x00 and not (flags & 0x8000) and raw_name:
                return raw_name.replace("\x00", "").strip()
            offset += 18
    except Exception:
        pass
    finally:
        sock.close()
    return ""


def _probe_http_title(ip_str: str, open_ports: List[int], timeout: float = 1.0) -> str:
    """Lê <title> ou header Server em portas web locais (limite seguro de 4 KB)."""
    import re as _re
    import ssl as _ssl
    for port in (80, 443, 8080, 8000, 8443):
        if port not in open_ports:
            continue
        scheme = "https" if port in (443, 8443) else "http"
        try:
            ctx = _ssl._create_unverified_context() if scheme == "https" else None
            req = urllib.request.Request(
                f"{scheme}://{ip_str}:{port}/",
                headers={"User-Agent": f"SonarGridAgent/{AGENT_VERSION}"},
            )
            with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
                server_hdr = str(resp.headers.get("Server") or "").strip()
                raw = resp.read(4096).decode("utf-8", errors="ignore")
                m = _re.search(r"<title[^>]*>(.*?)</title>", raw, flags=_re.IGNORECASE | _re.DOTALL)
                if m:
                    title = " ".join(m.group(1).split()).replace("\x00", "").strip()[:100]
                    if title:
                        return title
                if server_hdr:
                    return server_hdr[:80]
        except Exception:
            pass
    return ""


def _ber_len(n: int) -> bytes:
    if n < 0x80:
        return bytes([n])
    b = n.to_bytes((n.bit_length() + 7) // 8, "big")
    return bytes([0x80 | len(b)]) + b


def _ber_tlv(tag: int, val: bytes) -> bytes:
    return bytes([tag]) + _ber_len(len(val)) + val


def _ber_oid(oid_str: str) -> bytes:
    nums = [int(p) for p in oid_str.split(".")]
    out = bytearray([40 * nums[0] + nums[1]])
    for n in nums[2:]:
        if n == 0:
            out.append(0)
        else:
            chunk = bytearray()
            while n > 0:
                chunk.insert(0, (n & 0x7F) | (0x80 if chunk else 0x00))
                n >>= 7
            out.extend(chunk)
    return _ber_tlv(0x06, bytes(out))


def _ber_parse_len(buf: bytes, idx: int) -> Tuple[int, int]:
    first = buf[idx]
    idx += 1
    if first < 0x80:
        return first, idx
    num = first & 0x7F
    val = int.from_bytes(buf[idx : idx + num], "big")
    return val, idx + num


def _snmp_v2c_get(ip_str: str, oid_str: str, community: str = "public", timeout: float = 0.7) -> str:
    """SNMP v2c GET somente leitura (UDP 161). Nunca envia SET."""
    comm = (community or "public").encode("ascii", errors="ignore")[:64]
    if not comm:
        return ""
    varbind = _ber_tlv(0x30, _ber_oid(oid_str) + _ber_tlv(0x05, b""))
    pdu = _ber_tlv(
        0xA0,  # GetRequest-PDU
        _ber_tlv(0x02, b"\x01\x02")
        + _ber_tlv(0x02, b"\x00")
        + _ber_tlv(0x02, b"\x00")
        + _ber_tlv(0x30, varbind),
    )
    msg = _ber_tlv(0x30, _ber_tlv(0x02, b"\x01") + _ber_tlv(0x04, comm) + pdu)
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(timeout)
    try:
        sock.sendto(msg, (ip_str, 161))
        data, _ = sock.recvfrom(2048)
        # Parse minimal ASN.1 response to extract the value of the first varbind
        idx = 0
        if data[idx] != 0x30:
            return ""
        _, idx = _ber_parse_len(data, idx + 1)
        # version
        ln, idx = _ber_parse_len(data, idx + 1)
        idx += ln
        # community
        ln, idx = _ber_parse_len(data, idx + 1)
        idx += ln
        # GetResponse-PDU (0xA2)
        if data[idx] != 0xA2:
            return ""
        _, idx = _ber_parse_len(data, idx + 1)
        # req_id, err_status, err_index
        for _ in range(3):
            ln, idx = _ber_parse_len(data, idx + 1)
            idx += ln
        # varbind list
        if data[idx] != 0x30:
            return ""
        _, idx = _ber_parse_len(data, idx + 1)
        if data[idx] != 0x30:
            return ""
        _, idx = _ber_parse_len(data, idx + 1)
        # oid
        ln, idx = _ber_parse_len(data, idx + 1)
        idx += ln
        val_tag = data[idx]
        ln, idx = _ber_parse_len(data, idx + 1)
        if val_tag == 0x04:  # OCTET STRING
            return data[idx : idx + ln].decode("utf-8", errors="ignore").replace("\x00", "").strip()[:140]
    except Exception:
        pass
    finally:
        sock.close()
    return ""


def _enrich_discovered_item(
    item: Dict[str, Any],
    arp: Dict[str, str],
    scan_ports: bool,
    snmp_enabled: bool,
    snmp_community: str,
) -> Dict[str, Any]:
    ip = item["ip_address"]
    mac = arp.get(ip, "") or item.get("mac_address", "")
    item["mac_address"] = mac
    if scan_ports and not item.get("open_ports"):
        item["open_ports"] = _check_tcp_ports(ip)
    ports = item.get("open_ports") or []

    if not item.get("hostname"):
        nb = _probe_netbios_name(ip)
        if nb:
            item["hostname"] = nb

    if scan_ports and not item.get("http_title"):
        item["http_title"] = _probe_http_title(ip, ports)

    vendor = _lookup_mac_vendor(mac)
    model = item.get("model") or ""
    if snmp_enabled and (161 in ports or 9100 in ports or 631 in ports or any(p in ports for p in (80, 443))):
        sys_name = _snmp_v2c_get(ip, "1.3.6.1.2.1.1.5.0", snmp_community)
        sys_descr = _snmp_v2c_get(ip, "1.3.6.1.2.1.1.1.0", snmp_community)
        if sys_name and not item.get("hostname"):
            item["hostname"] = sys_name[:80]
        if sys_descr:
            model = sys_descr[:120]
            if not vendor:
                for kw in ("HP", "Epson", "Brother", "Canon", "Cisco", "MikroTik", "Ubiquiti", "TP-Link", "Dell", "Synology", "QNAP", "Intelbras", "Hikvision", "Dahua"):
                    if kw.lower() in sys_descr.lower():
                        vendor = kw
                        break

    item["vendor"] = vendor
    item["model"] = model
    item["device_type"] = _guess_lan_device_type(ports, vendor, item.get("hostname", ""), item.get("http_title", ""))
    return item


def scan_local_subnet(
    subnet_str: Optional[str] = None,
    scan_ports: bool = True,
    snmp_enabled: bool = True,
    snmp_community: str = "public",
) -> Tuple[str, List[Dict[str, Any]]]:
    label, targets = _expand_private_targets(subnet_str)
    target_set = set(targets)
    found: List[Dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=32) as ex:
        futs = [ex.submit(_ping_one, ip) for ip in targets]
        for f in as_completed(futs):
            res = f.result()
            if res:
                found.append(res)
    arp = _read_arp_map()
    found_ips = {item["ip_address"] for item in found}
    # Inclui hosts que bloquearam ICMP mas responderam ARP na faixa alvo
    for ip, mac in arp.items():
        if ip in found_ips or ip not in target_set:
            continue
        try:
            hn, _, _ = socket.gethostbyaddr(ip)
        except Exception:
            hn = ""
        found.append({
            "ip_address": ip, "hostname": hn, "mac_address": mac,
            "vendor": "", "model": "", "serial_number": "",
            "device_type": "", "http_title": "", "is_alive": True,
            "open_ports": [], "latency_ms": None,
        })
        found_ips.add(ip)

    if found:
        with ThreadPoolExecutor(max_workers=16) as ex:
            enriched = list(
                ex.map(
                    lambda it: _enrich_discovered_item(it, arp, scan_ports, snmp_enabled, snmp_community),
                    found,
                )
            )
        found = enriched
    return label, found


def _normalize_server_url(raw_url: str) -> str:
    import re as _re
    u = str(raw_url or "").strip().rstrip("/")
    if not os.environ.get("SONARGRID_KEEP_PREVIEW_URL"):
        if _re.match(r"^https?://sonargrid-agent-[a-z0-9-]+-[a-z0-9-]+\.vercel\.app$", u, flags=_re.IGNORECASE):
            return "https://sonargrid-agent.vercel.app"
    return u


def http_json(
    method: str,
    url: str,
    token: str,
    body: Optional[Dict[str, Any]] = None,
    timeout: int = 20,
    retries: int = 3,
) -> Dict[str, Any]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": f"SonarGridAgent/{AGENT_VERSION}",
    }
    if token:
        headers["X-Agent-Token"] = token

    retryable_codes = {408, 429, 500, 502, 503, 504}
    attempts = max(1, int(retries))
    last_exc: Optional[Exception] = None
    for attempt in range(1, attempts + 1):
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                err_raw = exc.read().decode("utf-8", errors="replace")[:300]
                if err_raw:
                    try:
                        detail = str(json.loads(err_raw).get("detail") or err_raw)
                    except Exception:
                        detail = err_raw
            except Exception:
                pass
            if detail:
                new_reason = f"{exc.reason} ({detail})"
                exc = urllib.error.HTTPError(exc.url, exc.code, new_reason, exc.headers, None)
            if exc.code in retryable_codes and attempt < attempts:
                time.sleep(1.2 * attempt)
                last_exc = exc
                continue
            raise exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_exc = exc
            if attempt < attempts:
                time.sleep(1.2 * attempt)
                continue
            raise
    if last_exc:
        raise last_exc
    return {}


def _clean_console_output(raw: bytes, limit: int = 20000) -> str:
    text = (raw or b"").decode("utf-8", errors="replace")
    cleaned_lines: List[str] = []
    for line in text.splitlines():
        if "\r" in line:
            parts = [p for p in line.split("\r") if p.strip()]
            line = parts[-1] if parts else ""
        cleaned_lines.append(line)
    return "\n".join(cleaned_lines).strip()[:limit]


def execute_task(task: Dict[str, Any]) -> Dict[str, Any]:
    """Executa apenas tarefas oficiais de verificação/atualização de software (upd_/updchk_).

    Qualquer outro comando remoto permanece bloqueado por política de segurança.
    """
    tid = str(task.get("id") or "").strip()
    if not tid.startswith(("upd_", "updchk_")):
        return {
            "status": "failed",
            "exit_code": 1,
            "stdout": "",
            "stderr": "Execução remota de comandos desativada por política de segurança (agente exclusivo de inventário).",
        }

    command = str(task.get("command") or "").strip()
    if not command:
        return {
            "status": "failed",
            "exit_code": 1,
            "stdout": "",
            "stderr": "Comando de atualização vazio.",
        }

    shell = str(task.get("shell") or "").strip().lower()
    try:
        timeout_sec = int(task.get("timeout_seconds") or 300)
    except Exception:
        timeout_sec = 300
    timeout_sec = max(30, min(600, timeout_sec))

    is_win = platform.system().lower() == "windows"
    if is_win or shell == "powershell":
        sys_root = os.environ.get("SystemRoot") or r"C:\Windows"
        ps_bin = os.path.join(sys_root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
        if not os.path.exists(ps_bin):
            ps_bin = "powershell.exe"
        ps_cmd = (
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
            "$OutputEncoding = [System.Text.Encoding]::UTF8; "
            + command
        )
        cmd_argv = [
            ps_bin,
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            ps_cmd,
        ]
    else:
        cmd_argv = ["/bin/bash", "-c", command]

    popen_kwargs: Dict[str, Any] = {
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "timeout": timeout_sec,
        "check": False,
    }
    if is_win:
        popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)

    try:
        proc = subprocess.run(cmd_argv, **popen_kwargs)
        stdout = _clean_console_output(proc.stdout or b"", 20000)
        stderr = _clean_console_output(proc.stderr or b"", 20000)
        return {
            "status": "success" if proc.returncode == 0 else "failed",
            "exit_code": int(proc.returncode),
            "stdout": stdout,
            "stderr": stderr,
        }
    except subprocess.TimeoutExpired:
        return {
            "status": "timeout",
            "exit_code": -1,
            "stdout": "",
            "stderr": f"Tempo limite excedido ({timeout_sec}s) ao executar atualização.",
        }
    except Exception as exc:
        return {
            "status": "failed",
            "exit_code": 1,
            "stdout": "",
            "stderr": f"Falha ao executar tarefa de atualização: {exc}",
        }


_AGENT_LOG_FILE: Optional[Any] = None
_STDIO_REDIRECTED_TO_LOG = False


def _setup_safe_stdio(state_dir: Path) -> None:
    """Garante log persistente em agent.log (com rotação em 2 MB) mesmo em Scheduled Task / --noconsole."""
    global _AGENT_LOG_FILE, _STDIO_REDIRECTED_TO_LOG
    log_path = state_dir / "agent.log"
    try:
        state_dir.mkdir(parents=True, exist_ok=True)
        if log_path.exists() and log_path.stat().st_size > 2 * 1024 * 1024:
            bak = state_dir / "agent.log.bak"
            if bak.exists():
                bak.unlink()
            log_path.rename(bak)
        _AGENT_LOG_FILE = open(log_path, "a", encoding="utf-8", buffering=1)
    except Exception:
        _AGENT_LOG_FILE = None

    if sys.stdout is None or sys.stderr is None:
        fallback = _AGENT_LOG_FILE
        if fallback is None:
            try:
                fallback = open(os.devnull, "w", encoding="utf-8")
            except Exception:
                fallback = None
        if sys.stdout is None:
            sys.stdout = fallback  # type: ignore[assignment]
            _STDIO_REDIRECTED_TO_LOG = True
        if sys.stderr is None:
            sys.stderr = fallback  # type: ignore[assignment]
            _STDIO_REDIRECTED_TO_LOG = True


def _safe_print(msg: str, is_error: bool = False) -> None:
    ts = time.strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] {msg}\n"
    stream = sys.stderr if is_error else sys.stdout
    if stream is not None:
        try:
            stream.write(line)
            stream.flush()
        except Exception:
            pass
    if _AGENT_LOG_FILE is not None and not _STDIO_REDIRECTED_TO_LOG:
        try:
            _AGENT_LOG_FILE.write(line)
            _AGENT_LOG_FILE.flush()
        except Exception:
            pass


_ACTIVE_SCAN_IDS: set = set()


def main() -> None:
    state_dir = get_state_dir()
    _setup_safe_stdio(state_dir)

    parser = argparse.ArgumentParser(description="SonarGrid Agent (Inventário & Descoberta)")
    parser.add_argument("--config", default=None, help="Caminho para config.json")
    parser.add_argument("--server", default=None, help="URL do servidor SonarGrid SaaS")
    parser.add_argument("--token", default=None, help="Token de autenticação do agente")
    parser.add_argument("--interval", type=int, default=None, help="Intervalo de heartbeat em segundos")
    parser.add_argument("--inventory-interval", type=int, default=None, help="Intervalo de inventário completo em segundos")
    parser.add_argument("--group", default=None, help="Grupo/sala/organização desta máquina")
    parser.add_argument("--scan-local", action="store_true", help="Escaneia a sub-rede LAN e envia dispositivos ao SaaS")
    parser.add_argument("--scan-subnet", default=None, help="Sub-rede CIDR para scanner LAN (padrão: /24 local)")
    parser.add_argument("--scan-interval", type=int, default=None, help="Intervalo entre scans LAN em segundos")
    parser.add_argument("--allow-remote", action="store_true", help="Permite execução remota de tarefas (desabilitado na v1)")
    parser.add_argument("--once", action="store_true", help="Executa apenas um ciclo completo e encerra")
    parser.add_argument("--diagnose", action="store_true", help="Testa conectividade, mostra diagnóstico e encerra")
    args = parser.parse_args()

    cfg = load_config_file(args.config)
    raw_server = args.server or os.environ.get("SONARGRID_SERVER") or cfg.get("server_url") or "http://127.0.0.1:8000"
    server_url = _normalize_server_url(raw_server)
    if server_url != str(raw_server).strip().rstrip("/"):
        _safe_print(f"[SonarGrid] URL de preview normalizada para produção: {server_url}")
    token = args.token if args.token is not None else (os.environ.get("SONARGRID_TOKEN") or cfg.get("agent_token") or cfg.get("token") or "")
    token = resolve_token(token, state_dir)
    interval = int(args.interval or os.environ.get("SONARGRID_INTERVAL") or cfg.get("interval") or 30)
    inv_interval = int(args.inventory_interval or cfg.get("inventory_interval") or 600)
    group_name = args.group or os.environ.get("SONARGRID_GROUP") or cfg.get("group_name") or cfg.get("group") or "Geral"
    scan_local = bool(args.scan_local or cfg.get("scan_local", False))
    scan_subnet = args.scan_subnet or cfg.get("scan_subnet") or None
    scan_interval = int(args.scan_interval or cfg.get("scan_interval") or 900)
    allow_remote = bool(args.allow_remote or cfg.get("allow_remote", False))

    host_id = get_host_id(state_dir)

    if args.diagnose:
        _safe_print(f"=== Diagnóstico SonarGrid Agent v{AGENT_VERSION} ===")
        _safe_print(f"State dir : {state_dir}")
        _safe_print(f"Host ID   : {host_id}")
        _safe_print(f"Local IP  : {get_local_ip()} | MAC: {get_mac_address()}")
        _safe_print(f"Server URL: {server_url}")
        _safe_print(f"Token     : {'CONFIGURADO (' + str(len(token)) + ' chars)' if token else 'AUSENTE!'}")
        try:
            health = http_json("GET", f"{server_url}/api/health", token="", timeout=10, retries=2)
            _safe_print(f"Health OK : {health}")
        except Exception as exc:
            _safe_print(f"Health ERRO: {exc}", is_error=True)
            sys.exit(1)
        return

    collector = MetricsCollector(inventory_interval=inv_interval)
    last_scan_ts = 0.0
    first_ok_logged = False

    _safe_print(
        f"[SonarGrid Agent v{AGENT_VERSION}] host_id={host_id} server={server_url} "
        f"group={group_name} mode={'full' if allow_remote else 'inventory'} scan_local={scan_local} psutil={HAS_PSUTIL}"
    )

    while True:
        hb_resp: Dict[str, Any] = {}
        try:
            hb_resp = _run_heartbeat_cycle(
                collector=collector,
                host_id=host_id,
                group_name=group_name,
                server_url=server_url,
                token=token,
                state_dir=state_dir,
                force_inventory=args.once,
            )
            token = apply_token_sync(hb_resp, token, state_dir, args.config)
            if not first_ok_logged:
                _safe_print(f"[SonarGrid] Heartbeat OK enviado para {server_url} (host_id={host_id})")
                first_ok_logged = True

            if isinstance(hb_resp, dict) and hb_resp.get("_updating_now"):
                _safe_print("[OTA] Encerrando processo atual para concluir atualização automática pelo Windows Installer.")
                break

            scan_req = hb_resp.get("scan_request") if isinstance(hb_resp, dict) else None
            req_id = str(scan_req.get("id") or "") if isinstance(scan_req, dict) else ""
            if isinstance(scan_req, dict) and req_id and req_id not in _ACTIVE_SCAN_IDS:
                _ACTIVE_SCAN_IDS.add(req_id)

                def _run_on_demand_scan(req_obj: Dict[str, Any]) -> None:
                    rid = str(req_obj.get("id") or "")
                    r_sub = str(req_obj.get("subnet") or "")
                    r_ports = bool(req_obj.get("scan_ports", True))
                    r_snmp = bool(req_obj.get("snmp_enabled", True))
                    r_comm = str(req_obj.get("snmp_community") or "public")
                    try:
                        _safe_print(f"[NetScan] Executando scan sob demanda {rid} em {r_sub} (ports={r_ports}, snmp={r_snmp})")
                        lbl, devs = scan_local_subnet(r_sub, scan_ports=r_ports, snmp_enabled=r_snmp, snmp_community=r_comm)
                        http_json(
                            "POST",
                            f"{server_url}/api/agent/discovery",
                            token,
                            body={
                                "host_id": host_id,
                                "subnet": lbl,
                                "devices": devs,
                                "scan_request_id": rid,
                            },
                            timeout=30,
                        )
                        _safe_print(f"[NetScan] Scan {rid} concluído: {len(devs)} dispositivos em {lbl}")
                    except Exception as scan_exc:
                        _safe_print(f"[NetScan] Falha no scan {rid}: {scan_exc}", is_error=True)
                        try:
                            http_json(
                                "POST",
                                f"{server_url}/api/agent/discovery",
                                token,
                                body={
                                    "host_id": host_id,
                                    "subnet": r_sub,
                                    "devices": [],
                                    "scan_request_id": rid,
                                    "error_msg": str(scan_exc)[:240],
                                },
                                timeout=20,
                            )
                        except Exception:
                            pass
                    finally:
                        _ACTIVE_SCAN_IDS.discard(rid)

                import threading as _threading
                _threading.Thread(target=_run_on_demand_scan, args=(scan_req,), daemon=True).start()

            if scan_local and (args.once or (time.time() - last_scan_ts) >= scan_interval):
                subnet, devices = scan_local_subnet(scan_subnet)
                http_json(
                    "POST",
                    f"{server_url}/api/agent/discovery",
                    token,
                    body={"host_id": host_id, "subnet": subnet, "devices": devices},
                    timeout=30,
                )
                last_scan_ts = time.time()
                _safe_print(f"[SonarGrid] Scan LAN enviado: {subnet} ({len(devices)} dispositivos)")

            try:
                res = http_json("GET", f"{server_url}/api/agent/tasks/{host_id}", token)
                pending_tasks = [
                    t for t in (res.get("tasks") or [])
                    if isinstance(t, dict)
                    and str(t.get("id") or "")
                    and (allow_remote or str(t.get("id") or "").startswith(("upd_", "updchk_")))
                ]
                if pending_tasks:
                    def _run_tasks_batch(tasks_batch: List[Dict[str, Any]]) -> None:
                        with _TASK_WORKER_LOCK:
                            need_inv_refresh = False
                            for task in tasks_batch:
                                tid = str(task.get("id") or "")
                                title = str(task.get("title") or tid)
                                try:
                                    _safe_print(f"[Update] Executando tarefa {tid}: {title}")
                                    outcome = execute_task(task)
                                    _safe_print(
                                        f"[Update] Tarefa {tid} finalizada: status={outcome.get('status')} exit={outcome.get('exit_code')}"
                                    )
                                    http_json(
                                        "POST",
                                        f"{server_url}/api/agent/tasks/{tid}/result",
                                        token,
                                        body=outcome,
                                        timeout=30,
                                    )
                                    if tid.startswith("upd_") and outcome.get("status") == "success":
                                        need_inv_refresh = True
                                except Exception as t_exc:
                                    _safe_print(f"[Update] Erro ao processar tarefa {tid}: {t_exc}", is_error=True)
                                finally:
                                    _ACTIVE_TASK_IDS.discard(tid)
                            if need_inv_refresh:
                                try:
                                    collector._last_inventory_ts = 0.0
                                    _safe_print("[Update] Atualizando inventário de softwares imediatamente após update...")
                                    _run_heartbeat_cycle(
                                        collector=collector,
                                        host_id=host_id,
                                        group_name=group_name,
                                        server_url=server_url,
                                        token=token,
                                        state_dir=state_dir,
                                        force_inventory=True,
                                    )
                                except Exception as inv_exc:
                                    _safe_print(f"[Update] Falha ao reenviar inventário pós-update: {inv_exc}", is_error=True)

                    fresh_batch = []
                    for t in pending_tasks:
                        tid = str(t.get("id") or "")
                        if tid not in _ACTIVE_TASK_IDS:
                            _ACTIVE_TASK_IDS.add(tid)
                            fresh_batch.append(t)
                    if fresh_batch:
                        if args.once:
                            _run_tasks_batch(fresh_batch)
                        else:
                            import threading as _threading
                            _threading.Thread(target=_run_tasks_batch, args=(fresh_batch,), daemon=True).start()
            except Exception as task_exc:
                _safe_print(f"[Update] Falha ao consultar tarefas pendentes: {task_exc}", is_error=True)
        except urllib.error.HTTPError as e:
            _safe_print(f"[SonarGrid] Erro HTTP {e.code}: {e.reason}", is_error=True)
        except Exception as e:
            _safe_print(f"[SonarGrid] Falha na comunicação: {e}", is_error=True)

        if isinstance(hb_resp, dict) and hb_resp.get("_updating_now"):
            _safe_print("[OTA] Encerrando processo atual para concluir atualização automática pelo Windows Installer.")
            break
        if args.once:
            break
        sleep_until = time.time() + max(5, interval)
        updating_now = False
        while time.time() < sleep_until:
            if _check_apply_update_flag(state_dir):
                updating_now = True
                break
            remaining = sleep_until - time.time()
            if remaining <= 0:
                break
            time.sleep(min(2.0, remaining))
        if updating_now:
            _safe_print("[OTA] Encerrando processo atual para permitir atualização limpa pelo Windows Installer.")
            break


_UPDATE_ATTEMPTS: Dict[str, float] = {}
_UPDATE_COOLDOWN_SECONDS = 300.0
_ACTIVE_TASK_IDS: set = set()
_TASK_WORKER_LOCK = __import__("threading").Lock()


def _parse_semver_tuple(ver: str) -> tuple:
    import re as _re
    cleaned = str(ver or "").strip().lstrip("vV").split("-", 1)[0]
    nums = [int(p) for p in _re.findall(r"\d+", cleaned)[:4]]
    while len(nums) < 3:
        nums.append(0)
    return tuple(nums[:3])


# Versão -> (url, sha256) recebidos do servidor nesta execução. Nunca lido de disco gravável por usuários.
_TRUSTED_RELEASE: Dict[str, Tuple[str, str]] = {}


def _install_trusted_msi(state_dir: Path, latest_ver: str) -> bool:
    """Baixa para uma pasta exclusiva do agente (SYSTEM), confere o SHA-256 e só então instala."""
    trusted = _TRUSTED_RELEASE.get(latest_ver)
    if not trusted:
        return False
    url, sha = trusted
    base = Path(os.environ.get("SystemRoot") or r"C:\Windows") / "Temp"
    secure_dir = Path(tempfile.mkdtemp(prefix="sg_ota_", dir=str(base) if base.is_dir() else None))
    msi_path = secure_dir / f"SonarGridAgent-{latest_ver}.msi"
    if not _download_and_verify_msi(url, msi_path, sha):
        return False
    _record_updating_from(state_dir, latest_ver)
    return bool(_launch_msi_silent(msi_path, secure_dir, latest_ver))


def _download_and_verify_msi(url: str, dest: Path, expected_sha256: str = "") -> bool:
    import hashlib
    req = urllib.request.Request(url, headers={"User-Agent": f"SonarGridAgent/{AGENT_VERSION}"})
    sha = hashlib.sha256()
    tmp = dest.with_suffix(".msi.part")
    with urllib.request.urlopen(req, timeout=120) as resp, open(tmp, "wb") as fh:
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            fh.write(chunk)
            sha.update(chunk)
    actual = sha.hexdigest().lower()
    expected = (expected_sha256 or "").strip().lower()
    if not expected or actual != expected:
        _safe_print(f"[OTA] Falha SHA-256! esperado={expected[:12]}... obtido={actual[:12]}...", is_error=True)
        try:
            tmp.unlink()
        except Exception:
            pass
        return False
    if dest.exists():
        try:
            dest.unlink()
        except Exception:
            pass
    tmp.rename(dest)
    return True


def _record_updating_from(state_dir: Path, latest_ver: str) -> None:
    try:
        (state_dir / "updating_from.json").write_text(
            json.dumps(
                {
                    "from_version": AGENT_VERSION,
                    "target_version": latest_ver,
                    "ts": time.time(),
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
    except Exception:
        pass


def _build_ota_batch_content(msiexec_bin: str, msi_path: Path, log_path: Path) -> str:
    """Gera script .cmd limpo (sem escape \\\" do list2cmdline que quebra cmd.exe /c)."""
    return (
        "@echo off\r\n"
        "ping 127.0.0.1 -n 4 >nul\r\n"
        f'"{msiexec_bin}" /i "{msi_path}" /qn /norestart REBOOT=ReallySuppress /L*V "{log_path}"\r\n'
        "schtasks /Delete /F /TN SonarGridAgentOTA >nul 2>&1\r\n"
    )


def _launch_msi_silent(msi_path: Path, state_dir: Path, latest_ver: str) -> bool:
    _record_updating_from(state_dir, latest_ver)
    log_path = state_dir / "update.log"
    bat_path = state_dir / "run_ota_update.cmd"
    sys_root = os.environ.get("SystemRoot") or r"C:\Windows"
    cmd_bin = os.path.join(sys_root, "System32", "cmd.exe")
    msiexec_bin = os.path.join(sys_root, "System32", "msiexec.exe")
    schtasks_bin = os.path.join(sys_root, "System32", "schtasks.exe")
    if not os.path.exists(cmd_bin):
        cmd_bin = "cmd.exe"
    if not os.path.exists(msiexec_bin):
        msiexec_bin = "msiexec.exe"
    if not os.path.exists(schtasks_bin):
        schtasks_bin = "schtasks.exe"

    bat_content = _build_ota_batch_content(msiexec_bin, msi_path, log_path)
    bat_path.write_text(bat_content, encoding="utf-8")

    no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)

    # 1) Caminho preferencial: tarefa one-shot SYSTEM independente (fora do Job Object de SonarGridAgent,
    # evitando que 'schtasks /End /TN SonarGridAgent' mate o proprio msiexec durante o upgrade)
    try:
        tr_value = f'"{bat_path}"' if " " in str(bat_path) else str(bat_path)
        c_res = subprocess.run(
            [
                schtasks_bin,
                "/Create",
                "/F",
                "/TN",
                "SonarGridAgentOTA",
                "/SC",
                "ONCE",
                "/ST",
                "00:00",
                "/RU",
                "SYSTEM",
                "/RL",
                "HIGHEST",
                "/TR",
                tr_value,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=15,
            check=False,
            creationflags=no_window if platform.system().lower() == "windows" else 0,
        )
        if c_res.returncode == 0:
            r_res = subprocess.run(
                [schtasks_bin, "/Run", "/TN", "SonarGridAgentOTA"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=15,
                check=False,
                creationflags=no_window if platform.system().lower() == "windows" else 0,
            )
            if r_res.returncode == 0:
                _safe_print(
                    f"[OTA] Windows Installer (msiexec.exe) agendado via tarefa independente SonarGridAgentOTA para v{latest_ver}."
                )
                return True
    except Exception as sch_exc:
        _safe_print(f"[OTA] Fallback de agendamento direto (schtasks indisponível: {sch_exc})")

    # 2) Fallback direto via arquivo .cmd (sem aspas internas no argumento -> zero corrupcao por list2cmdline)
    base_flags = (
        getattr(subprocess, "DETACHED_PROCESS", 0x00000008)
        | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
        | no_window
    )
    breakaway_flag = getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0x01000000)
    try:
        subprocess.Popen(
            [cmd_bin, "/c", str(bat_path)],
            creationflags=base_flags | breakaway_flag,
            close_fds=True,
        )
    except OSError:
        subprocess.Popen(
            [cmd_bin, "/c", str(bat_path)],
            creationflags=base_flags,
            close_fds=True,
        )
    _safe_print(f"[OTA] Windows Installer (msiexec.exe) agendado em 3s via {bat_path.name} para v{latest_ver}.")
    return True


def _write_agent_status(
    state_dir: Path,
    host_id: str,
    server_url: str,
    active_addons: Optional[List[str]] = None,
) -> None:
    try:
        st_path = state_dir / "agent_status.json"
        addons_list: List[str] = []
        if isinstance(active_addons, list):
            addons_list = [str(a).strip() for a in active_addons if str(a).strip()]
        elif st_path.exists():
            try:
                prev = json.loads(st_path.read_text(encoding="utf-8"))
                if isinstance(prev.get("addons"), list):
                    addons_list = [str(a).strip() for a in prev["addons"] if str(a).strip()]
            except Exception:
                addons_list = []
        st_path.write_text(
            json.dumps(
                {
                    "version": AGENT_VERSION,
                    "host_id": host_id,
                    "server_url": server_url,
                    "last_heartbeat": time.time(),
                    "addons": addons_list,
                    "helpdesk_enabled": "helpdesk_tickets" in addons_list,
                    "productivity_enabled": "productivity_usage" in addons_list,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
    except Exception:
        pass


def _send_wol_magic_packet(mac_address: str) -> bool:
    import socket
    clean_hex = "".join(ch for ch in str(mac_address or "") if ch.lower() in "0123456789abcdef")
    if len(clean_hex) != 12:
        return False
    packet = b"\xff" * 6 + bytes.fromhex(clean_hex) * 16
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.sendto(packet, ("255.255.255.255", 9))
        return True
    except Exception:
        return False
    finally:
        try:
            sock.close()
        except Exception:
            pass


def _apply_endpoint_control_directives(directives: Dict[str, Any], state_dir: Path) -> Dict[str, Any]:
    """Aplica diretivas do Add-on 6 (Bloqueio USB, desligamento agendado, WoL e fila de pop-ups para a bandeja)."""
    applied: Dict[str, Any] = {
        "usb_changed": False,
        "shutdown_triggered": False,
        "popups_added": 0,
        "wol_sent": 0,
    }
    if not isinstance(directives, dict):
        return applied

    state_path = state_dir / "endpoint_policy_state.json"
    pol_state: Dict[str, Any] = {
        "usb_storage": "inherit",
        "last_shutdown_date": "",
        "seen_popup_ids": [],
        "seen_wol_ids": [],
    }
    if state_path.exists():
        try:
            loaded = json.loads(state_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                pol_state.update(loaded)
        except Exception:
            pass

    dirty = False

    # 1) Bloqueio / liberacao de USB Storage (Windows HKLM\...\USBSTOR Start=4/3)
    usb_mode = str(directives.get("usb_storage") or "inherit").strip().lower()
    if usb_mode in ("allow", "block") and usb_mode != pol_state.get("usb_storage"):
        if platform.system().lower() == "windows":
            try:
                import winreg
                key_path = r"SYSTEM\CurrentControlSet\Services\USBSTOR"
                with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, key_path, 0, winreg.KEY_SET_VALUE) as key:
                    winreg.SetValueEx(key, "Start", 0, winreg.REG_DWORD, 4 if usb_mode == "block" else 3)
                pol_state["usb_storage"] = usb_mode
                applied["usb_changed"] = True
                dirty = True
            except Exception as exc:
                _safe_print(f"[ENDPOINT] Falha ao ajustar USBSTOR ({usb_mode}): {exc}", is_error=True)
        else:
            pol_state["usb_storage"] = usb_mode
            applied["usb_changed"] = True
            dirty = True

    # 2) Desligamento agendado diario (janela de 5 minutos, uma vez por dia)
    shut_hhmm = str(directives.get("auto_shutdown_time") or "").strip()
    if len(shut_hhmm) == 5 and shut_hhmm[2] == ":":
        try:
            target_h, target_m = int(shut_hhmm[:2]), int(shut_hhmm[3:])
            now_lt = time.localtime()
            today_str = time.strftime("%Y-%m-%d", now_lt)
            now_mins = now_lt.tm_hour * 60 + now_lt.tm_min
            target_mins = target_h * 60 + target_m
            if (
                0 <= target_h <= 23
                and 0 <= target_m <= 59
                and pol_state.get("last_shutdown_date") != today_str
                and target_mins <= now_mins <= target_mins + 5
            ):
                pol_state["last_shutdown_date"] = today_str
                dirty = True
                applied["shutdown_triggered"] = True
                if platform.system().lower() == "windows":
                    subprocess.Popen(
                        [
                            "shutdown",
                            "/s",
                            "/t",
                            "60",
                            "/c",
                            "Desligamento automatico agendado pela TI (SonarGrid).",
                        ],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
        except Exception as exc:
            _safe_print(f"[ENDPOINT] Erro no desligamento agendado: {exc}", is_error=True)

    # 3) Wake-on-LAN (Magic Packet UDP 255.255.255.255:9)
    seen_wol = [str(x) for x in (pol_state.get("seen_wol_ids") or [])]
    wol_targets = directives.get("wol_targets") if isinstance(directives.get("wol_targets"), list) else []
    for wt in wol_targets:
        if not isinstance(wt, dict):
            continue
        wid = str(wt.get("id") or "").strip()
        mac = str(wt.get("mac") or "").strip()
        if not wid or not mac or wid in seen_wol:
            continue
        if _send_wol_magic_packet(mac):
            applied["wol_sent"] += 1
        seen_wol.append(wid)
        dirty = True
    if len(seen_wol) > 100:
        seen_wol = seen_wol[-100:]
    pol_state["seen_wol_ids"] = seen_wol

    # 4) Mensagens pop-up corporativas gravadas em tray_messages.json (exibidas pela bandeja na sessao do usuario)
    seen_popups = [str(x) for x in (pol_state.get("seen_popup_ids") or [])]
    popups = directives.get("popup_messages") if isinstance(directives.get("popup_messages"), list) else []
    new_popups: List[Dict[str, Any]] = []
    for pm in popups:
        if not isinstance(pm, dict):
            continue
        pid = str(pm.get("id") or "").strip()
        if not pid or pid in seen_popups:
            continue
        new_popups.append({
            "id": pid,
            "title": str(pm.get("title") or "Aviso da TI")[:140],
            "body": str(pm.get("body") or "")[:1200],
            "severity": str(pm.get("severity") or "info")[:20],
            "ts": float(pm.get("ts") or time.time()),
            "shown": False,
        })
        seen_popups.append(pid)
        dirty = True
    if new_popups:
        msg_path = state_dir / "tray_messages.json"
        existing_msgs: List[Dict[str, Any]] = []
        if msg_path.exists():
            try:
                raw_m = json.loads(msg_path.read_text(encoding="utf-8"))
                if isinstance(raw_m, list):
                    existing_msgs = [m for m in raw_m if isinstance(m, dict)]
            except Exception:
                existing_msgs = []
        merged = (existing_msgs + new_popups)[-30:]
        try:
            msg_path.write_text(json.dumps(merged, ensure_ascii=False), encoding="utf-8")
            applied["popups_added"] = len(new_popups)
        except Exception as exc:
            _safe_print(f"[ENDPOINT] Erro ao gravar tray_messages.json: {exc}", is_error=True)
    if len(seen_popups) > 100:
        seen_popups = seen_popups[-100:]
    pol_state["seen_popup_ids"] = seen_popups

    if dirty:
        try:
            state_path.write_text(json.dumps(pol_state, ensure_ascii=False), encoding="utf-8")
        except Exception:
            pass
    return applied


def _cleanup_applied_update_files(state_dir: Path) -> None:
    ready_path = state_dir / "update_ready.json"
    flag_path = state_dir / "apply_update.flag"
    try:
        if ready_path.exists():
            info = json.loads(ready_path.read_text(encoding="utf-8"))
            ver = str(info.get("version") or "")
            if ver and _parse_semver_tuple(ver) <= _parse_semver_tuple(AGENT_VERSION):
                ready_path.unlink(missing_ok=True)
                flag_path.unlink(missing_ok=True)
    except Exception:
        pass


def _verify_file_sha256(file_path: Path, expected_sha: str) -> bool:
    if not expected_sha:
        return True
    import hashlib
    h = hashlib.sha256()
    with open(file_path, "rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest().lower() == expected_sha.strip().lower()


def _check_apply_update_flag(state_dir: Path) -> bool:
    """A flag da bandeja apenas pede a instalação: URL, hash e arquivo nunca vêm dela."""
    if platform.system().lower() != "windows":
        return False
    flag_path = state_dir / "apply_update.flag"
    if not flag_path.exists() or not _TRUSTED_RELEASE:
        # Sem dados do servidor ainda (agente recém-iniciado): mantém a flag para o próximo ciclo
        return False
    try:
        latest_ver = max(_TRUSTED_RELEASE, key=_parse_semver_tuple)
        flag_path.unlink(missing_ok=True)
        (state_dir / "update_ready.json").unlink(missing_ok=True)
        if _parse_semver_tuple(latest_ver) <= _parse_semver_tuple(AGENT_VERSION):
            return False
        return _install_trusted_msi(state_dir, latest_ver)
    except Exception as exc:
        _safe_print(f"[OTA] Erro ao processar confirmação da bandeja: {exc}", is_error=True)
        return False


def _maybe_apply_windows_update(update_info: Any, state_dir: Path) -> bool:
    if platform.system().lower() != "windows":
        return False
    if not isinstance(update_info, dict):
        return False
    if not update_info.get("available"):
        return False

    latest_ver = str(update_info.get("latest_version") or "").strip().lstrip("vV")
    msi_url = str(update_info.get("msi_url") or "").strip()
    expected_sha = str(update_info.get("msi_sha256") or "").strip().lower()
    force_now = bool(update_info.get("force"))
    if not latest_ver or not msi_url:
        return False
    if _parse_semver_tuple(latest_ver) <= _parse_semver_tuple(AGENT_VERSION):
        return False
    if not expected_sha or not msi_url.startswith("https://"):
        _safe_print(f"[OTA] Atualização {latest_ver} ignorada: sem SHA-256 ou sem HTTPS.", is_error=True)
        return False
    _TRUSTED_RELEASE[latest_ver] = (msi_url, expected_sha)

    msi_path = state_dir / f"SonarGridAgent-{latest_ver}.msi"
    ready_path = state_dir / "update_ready.json"

    # Se o MSI desta versão já está pronto e verificado em disco, reutiliza sem baixar novamente
    already_staged = False
    if ready_path.exists() and msi_path.exists():
        try:
            cur_ready = json.loads(ready_path.read_text(encoding="utf-8"))
            if str(cur_ready.get("version") or "").strip() == latest_ver:
                already_staged = True
        except Exception:
            already_staged = False
    if not already_staged and msi_path.exists() and expected_sha:
        try:
            if _verify_file_sha256(msi_path, expected_sha):
                already_staged = True
        except Exception:
            already_staged = False

    if not already_staged:
        now = time.time()
        last_try = _UPDATE_ATTEMPTS.get(latest_ver, 0.0)
        cooldown = 30.0 if force_now else _UPDATE_COOLDOWN_SECONDS
        if (now - last_try) < cooldown:
            return False
        _UPDATE_ATTEMPTS[latest_ver] = now
        try:
            _safe_print(f"[OTA] Nova versão detectada ({AGENT_VERSION} -> {latest_ver}). Pré-baixando {msi_url}...")
            ok = _download_and_verify_msi(msi_url, msi_path, expected_sha)
            if not ok:
                return False
            ready_path.write_text(
                json.dumps(
                    {
                        "version": latest_ver,
                        "msi_path": str(msi_path),
                        "sha256": expected_sha,
                        "msi_url": msi_url,
                        "ts": time.time(),
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            _safe_print(f"[OTA] MSI v{latest_ver} pronto para atualização na bandeja do Windows.")
        except Exception as exc:
            _safe_print(f"[OTA] Falha ao baixar atualização {latest_ver}: {exc}", is_error=True)
            return False

    # Se o administrador clicou em 'Atualizar todos (1 clique)' no painel (force=True), aplica silenciosamente já
    if force_now:
        ready_path.unlink(missing_ok=True)
        _safe_print(f"[OTA] Atualização remota forçada pelo console. Instalando silenciosamente v{latest_ver}...")
        return _install_trusted_msi(state_dir, latest_ver)

    return False


def _detect_remote_access_ids() -> Dict[str, str]:
    """Detecta localmente IDs instalados de AnyDesk e RustDesk sem dependencias extras."""
    out: Dict[str, str] = {}
    sys_name = platform.system().lower()
    anydesk_paths: List[Path] = []
    rustdesk_paths: List[Path] = []

    if sys_name == "windows":
        prog_data = os.environ.get("ProgramData") or r"C:\ProgramData"
        app_data = os.environ.get("APPDATA") or ""
        anydesk_paths.append(Path(prog_data) / "AnyDesk" / "system.conf")
        if app_data:
            anydesk_paths.append(Path(app_data) / "AnyDesk" / "system.conf")
            rustdesk_paths.append(Path(app_data) / "RustDesk" / "config" / "RustDesk.toml")
        rustdesk_paths.append(Path(r"C:\Windows\ServiceProfiles\LocalService\AppData\Roaming\RustDesk\config\RustDesk.toml"))
        rustdesk_paths.append(Path(prog_data) / "RustDesk" / "config" / "RustDesk.toml")
    else:
        anydesk_paths.extend([Path("/etc/anydesk/system.conf"), Path.home() / ".anydesk" / "system.conf"])
        rustdesk_paths.extend([
            Path.home() / ".config" / "rustdesk" / "RustDesk.toml",
            Path("/root/.config/rustdesk/RustDesk.toml"),
        ])

    for p in anydesk_paths:
        try:
            if not p.exists():
                continue
            for line in p.read_text(encoding="utf-8", errors="ignore").splitlines():
                if line.startswith("ad.anynet.id="):
                    val = line.split("=", 1)[1].strip()
                    if val:
                        out["anydesk_id"] = val[:64]
                        break
            if out.get("anydesk_id"):
                break
        except Exception:
            pass

    for p in rustdesk_paths:
        try:
            if not p.exists():
                continue
            for line in p.read_text(encoding="utf-8", errors="ignore").splitlines():
                stripped = line.strip()
                if stripped.startswith("id") and "=" in stripped:
                    key, raw_val = stripped.split("=", 1)
                    if key.strip() == "id":
                        val = raw_val.strip().strip("'\"")
                        if val:
                            out["rustdesk_id"] = val[:64]
                            break
            if out.get("rustdesk_id"):
                break
        except Exception:
            pass

    return out


def _run_heartbeat_cycle(
    collector: MetricsCollector,
    host_id: str,
    group_name: str,
    server_url: str,
    token: str,
    state_dir: Path,
    force_inventory: bool,
) -> Dict[str, Any]:
    _cleanup_applied_update_files(state_dir)
    if _check_apply_update_flag(state_dir):
        return {"_updating_now": True}
    payload = collector.collect(host_id=host_id, group_name=group_name, force_inventory=force_inventory)
    usage_path = state_dir / "usage_metrics.json"
    if usage_path.exists():
        try:
            usage_data = json.loads(usage_path.read_text(encoding="utf-8"))
            if isinstance(usage_data, dict):
                extra_obj = payload.get("extra") if isinstance(payload.get("extra"), dict) else {}
                extra_obj["usage_metrics"] = usage_data
                payload["extra"] = extra_obj
        except Exception:
            pass
    try:
        rem_ids = _detect_remote_access_ids()
        if rem_ids:
            extra_obj = payload.get("extra") if isinstance(payload.get("extra"), dict) else {}
            extra_obj["remote_access"] = rem_ids
            payload["extra"] = extra_obj
    except Exception:
        pass
    resp = http_json("POST", f"{server_url}/api/agent/heartbeat", token, body=payload, timeout=30)
    out = resp if isinstance(resp, dict) else {}
    _write_agent_status(state_dir, host_id, server_url, active_addons=out.get("addons") if isinstance(out.get("addons"), list) else None)
    if isinstance(out.get("endpoint_control"), dict):
        try:
            _apply_endpoint_control_directives(out["endpoint_control"], state_dir)
        except Exception as exc:
            _safe_print(f"[ENDPOINT] Falha ao aplicar diretivas: {exc}", is_error=True)
    if isinstance(out.get("ticket_alerts"), list):
        try:
            (state_dir / "ticket_alerts.json").write_text(
                json.dumps(out["ticket_alerts"], ensure_ascii=False),
                encoding="utf-8",
            )
        except Exception:
            pass
    if out.get("update"):
        if _maybe_apply_windows_update(out.get("update"), state_dir):
            out["_updating_now"] = True
    return out


if __name__ == "__main__":
    main()
