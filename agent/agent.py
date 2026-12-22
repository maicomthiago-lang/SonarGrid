#!/usr/bin/env python3
"""
SonarGrid Student Agent (Linux & Windows)
Coleta métricas de hardware/SO/rede da máquina, envia ao dashboard central
e executa tarefas remotas (Bash / PowerShell / CMD) com retorno de saída.

Funciona com `psutil` (recomendado) ou apenas com a biblioteca padrão do Python.
"""

import argparse
import hashlib
import json
import os
import platform
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

AGENT_VERSION = "1.0.0"

try:
    import psutil  # type: ignore

    HAS_PSUTIL = True
except ImportError:
    psutil = None
    HAS_PSUTIL = False


def get_host_id(state_dir: Path) -> str:
    """Retorna um identificador estável para esta máquina."""
    id_file = state_dir / "host_id"
    if id_file.exists():
        saved = id_file.read_text(encoding="utf-8").strip()
        if saved:
            return saved

    hostname = socket.gethostname()
    node = uuid.getnode()
    raw = f"{hostname}:{node}"
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]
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
    mac = ":".join(f"{(node >> i) & 0xff:02x}" for i in range(40, -1, -8))
    return mac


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
    return platform.processor() or platform.machine() or "Desconhecido"


def _linux_read_cpu_times() -> Tuple[int, int]:
    with open("/proc/stat", "r", encoding="utf-8") as f:
        line = f.readline()
    parts = [int(x) for x in line.split()[1:]]
    idle = parts[3] + (parts[4] if len(parts) > 4 else 0)
    total = sum(parts)
    return idle, total


def _linux_read_mem() -> Tuple[float, float, float]:
    mem: Dict[str, int] = {}
    with open("/proc/meminfo", "r", encoding="utf-8") as f:
        for line in f:
            k, v = line.split(":", 1)
            mem[k.strip()] = int(v.strip().split()[0])
    total_mb = mem.get("MemTotal", 0) / 1024.0
    avail_mb = mem.get("MemAvailable", mem.get("MemFree", 0)) / 1024.0
    used_mb = max(0.0, total_mb - avail_mb)
    pct = (used_mb / total_mb * 100.0) if total_mb > 0 else 0.0
    return total_mb, used_mb, pct


def _linux_read_uptime() -> float:
    with open("/proc/uptime", "r", encoding="utf-8") as f:
        return float(f.read().split()[0])


def _linux_read_net_bytes() -> Tuple[int, int]:
    sent = 0
    recv = 0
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


def _windows_read_ram_fallback() -> Tuple[float, float, float]:
    try:
        cmd = [
            "powershell",
            "-NoProfile",
            "-Command",
            "$os=Get-CimInstance Win32_OperatingSystem; \"$($os.TotalVisibleMemorySize),$($os.FreePhysicalMemory)\"",
        ]
        out = subprocess.check_output(cmd, text=True, timeout=5).strip()
        total_kb, free_kb = [float(x) for x in out.split(",")]
        total_mb = total_kb / 1024.0
        used_mb = max(0.0, (total_kb - free_kb) / 1024.0)
        pct = (used_mb / total_mb * 100.0) if total_mb > 0 else 0.0
        return total_mb, used_mb, pct
    except Exception:
        return 0.0, 0.0, 0.0


class MetricsCollector:
    """Coleta métricas com cálculo diferencial de rede e CPU."""

    def __init__(self) -> None:
        self._last_net_ts = 0.0
        self._last_net_sent = 0
        self._last_net_recv = 0
        self._last_cpu_times: Optional[Tuple[int, int]] = None

        if HAS_PSUTIL:
            try:
                psutil.cpu_percent(interval=None)
            except Exception:
                pass

    def collect(self, host_id: str, group_name: str) -> Dict[str, Any]:
        now = time.time()
        os_name = platform.system()
        os_version = platform.release()
        arch = platform.machine()
        cpu_cores = os.cpu_count() or 1

        # CPU
        cpu_pct = 0.0
        if HAS_PSUTIL:
            try:
                cpu_pct = float(psutil.cpu_percent(interval=0.25))
            except Exception:
                cpu_pct = 0.0
        elif os_name.lower() == "linux":
            try:
                idle1, total1 = self._last_cpu_times or _linux_read_cpu_times()
                if self._last_cpu_times is None:
                    time.sleep(0.25)
                idle2, total2 = _linux_read_cpu_times()
                self._last_cpu_times = (idle2, total2)
                dt = total2 - total1
                di = idle2 - idle1
                cpu_pct = ((dt - di) / dt * 100.0) if dt > 0 else 0.0
            except Exception:
                cpu_pct = 0.0

        # Memória RAM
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

        # Disco (raiz do sistema)
        disk_total_gb = disk_used_gb = disk_pct = 0.0
        disk_root = "C:\\" if os_name.lower() == "windows" else "/"
        try:
            du = shutil.disk_usage(disk_root)
            disk_total_gb = du.total / (1024 ** 3)
            disk_used_gb = du.used / (1024 ** 3)
            disk_pct = (du.used / du.total * 100.0) if du.total > 0 else 0.0
        except Exception:
            pass

        # Uptime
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

        # Rede (KB/s)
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

        # Usuário atual e detalhes extras
        current_user = ""
        try:
            current_user = os.environ.get("USER") or os.environ.get("USERNAME") or ""
        except Exception:
            pass

        return {
            "host_id": host_id,
            "hostname": socket.gethostname(),
            "ip_address": get_local_ip(),
            "mac_address": get_mac_address(),
            "os_name": os_name,
            "os_version": os_version,
            "arch": arch,
            "cpu_model": get_cpu_model(),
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
            "extra": {
                "user": current_user,
                "python": platform.python_version(),
                "has_psutil": HAS_PSUTIL,
                "platform_detail": platform.platform(),
            },
        }


def http_json(method: str, url: str, token: str, body: Optional[Dict[str, Any]] = None, timeout: int = 15) -> Dict[str, Any]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {
        "Content-Type": "application/json",
        "User-Agent": f"SonarGridAgent/{AGENT_VERSION}",
    }
    if token:
        headers["X-Agent-Token"] = token
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {}


def execute_task(task: Dict[str, Any]) -> Dict[str, Any]:
    """Executa um comando/script remoto no shell apropriado do SO."""
    command = task.get("command") or ""
    shell_pref = (task.get("shell") or "auto").lower()
    timeout_sec = int(task.get("timeout_seconds") or 120)
    system = platform.system().lower()

    if shell_pref == "auto":
        shell_pref = "powershell" if system == "windows" else "bash"

    if shell_pref == "powershell":
        cmd_list = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command]
    elif shell_pref == "cmd":
        cmd_list = ["cmd", "/c", command]
    elif shell_pref == "sh":
        cmd_list = ["/bin/sh", "-c", command]
    else:
        bash_bin = shutil.which("bash") or "/bin/sh"
        cmd_list = [bash_bin, "-c", command]

    try:
        proc = subprocess.run(
            cmd_list,
            capture_output=True,
            text=True,
            timeout=timeout_sec,
        )
        return {
            "status": "success" if proc.returncode == 0 else "failed",
            "exit_code": proc.returncode,
            "stdout": proc.stdout or "",
            "stderr": proc.stderr or "",
        }
    except subprocess.TimeoutExpired as exc:
        return {
            "status": "timeout",
            "exit_code": -1,
            "stdout": exc.stdout if isinstance(exc.stdout, str) else "",
            "stderr": f"Execução excedeu o limite de {timeout_sec}s.",
        }
    except Exception as exc:
        return {
            "status": "failed",
            "exit_code": -1,
            "stdout": "",
            "stderr": f"Erro ao executar tarefa: {exc}",
        }


def run_cycle(server_url: str, token: str, host_id: str, group_name: str, collector: MetricsCollector) -> None:
    payload = collector.collect(host_id=host_id, group_name=group_name)
    hb_url = f"{server_url}/api/agent/heartbeat"
    http_json("POST", hb_url, token, body=payload)

    # Busca tarefas pendentes
    poll_url = f"{server_url}/api/agent/tasks/{host_id}"
    res = http_json("GET", poll_url, token)
    tasks: List[Dict[str, Any]] = res.get("tasks") or []
    for task in tasks:
        task_id = task["id"]
        print(f"[SonarGrid] Executando tarefa {task_id}: {task.get('title', '')}", flush=True)
        outcome = execute_task(task)
        result_url = f"{server_url}/api/agent/tasks/{task_id}/result"
        http_json("POST", result_url, token, body=outcome, timeout=30)
        print(f"[SonarGrid] Tarefa {task_id} concluída com status={outcome['status']} code={outcome['exit_code']}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="SonarGrid Student Agent")
    parser.add_argument("--server", default=os.environ.get("SONARGRID_SERVER", "http://127.0.0.1:8000"), help="URL do servidor central")
    parser.add_argument("--token", default=os.environ.get("SONARGRID_TOKEN", ""), help="Token de autenticação do agente")
    parser.add_argument("--interval", type=int, default=int(os.environ.get("SONARGRID_INTERVAL", "10")), help="Intervalo de envio em segundos")
    parser.add_argument("--group", default=os.environ.get("SONARGRID_GROUP", "Laboratório"), help="Grupo/sala desta máquina")
    parser.add_argument("--once", action="store_true", help="Executa apenas um ciclo de envio e sai")
    args = parser.parse_args()

    server_url = args.server.rstrip("/")
    state_dir = Path.home() / ".sonargrid"
    host_id = get_host_id(state_dir)
    collector = MetricsCollector()

    print(f"[SonarGrid Agent v{AGENT_VERSION}] host_id={host_id} server={server_url} psutil={HAS_PSUTIL}", flush=True)

    if args.once:
        run_cycle(server_url, args.token, host_id, args.group, collector)
        return

    while True:
        try:
            run_cycle(server_url, args.token, host_id, args.group, collector)
        except urllib.error.HTTPError as e:
            print(f"[SonarGrid] Erro HTTP {e.code}: {e.reason}", file=sys.stderr, flush=True)
        except Exception as e:
            print(f"[SonarGrid] Falha na comunicação: {e}", file=sys.stderr, flush=True)
        time.sleep(max(3, args.interval))


if __name__ == "__main__":
    main()
