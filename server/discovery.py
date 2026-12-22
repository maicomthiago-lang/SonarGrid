"""
Descoberta ativa de hosts na rede local (ping sweep, tabela ARP, DNS reverso e portas TCP).
Funciona em Linux e Windows sem exigir privilégios de root ou bibliotecas externas.
"""

import ipaddress
import platform
import re
import socket
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Dict, List, Optional, Tuple

COMMON_PORTS = [22, 80, 135, 443, 445, 3389, 5900, 8000, 8080, 10050]
MAX_SCAN_HOSTS = 512


def detect_local_ip() -> str:
    """Descobre o IP principal da interface conectada à rede local."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
    except Exception:
        try:
            ip = socket.gethostbyname(socket.gethostname())
        except Exception:
            ip = "127.0.0.1"
    finally:
        s.close()
    return ip


def detect_default_subnet() -> str:
    """Retorna a sub-rede /24 padrão com base no IP local."""
    ip = detect_local_ip()
    try:
        net = ipaddress.ip_network(f"{ip}/24", strict=False)
        return str(net)
    except Exception:
        return "192.168.1.0/24"


def read_arp_table() -> Dict[str, str]:
    """Lê a tabela ARP do sistema operacional e devolve {ip: mac}."""
    arp_map: Dict[str, str] = {}
    system = platform.system().lower()

    if system == "linux":
        try:
            with open("/proc/net/arp", "r", encoding="utf-8") as f:
                lines = f.readlines()[1:]
            for line in lines:
                parts = line.split()
                if len(parts) >= 4:
                    ip_addr, mac = parts[0], parts[3]
                    if mac and mac != "00:00:00:00:00:00":
                        arp_map[ip_addr] = mac.lower()
            if arp_map:
                return arp_map
        except Exception:
            pass

    # Fallback genérico usando comando arp -a (Windows/macOS/Linux)
    try:
        proc = subprocess.run(
            ["arp", "-a"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        pattern = re.compile(
            r"(\d{1,3}(?:\.\d{1,3}){3}).*?([0-9a-fA-F]{2}(?:[:-][0-9a-fA-F]{2}){5})"
        )
        for match in pattern.finditer(proc.stdout or ""):
            ip_addr = match.group(1)
            mac = match.group(2).replace("-", ":").lower()
            if mac != "ff:ff:ff:ff:ff:ff" and mac != "00:00:00:00:00:00":
                arp_map[ip_addr] = mac
    except Exception:
        pass

    return arp_map


def ping_host(ip_str: str, timeout_ms: int = 450) -> Tuple[bool, Optional[float]]:
    """Executa um único ping ICMP e retorna (is_alive, latency_ms)."""
    system = platform.system().lower()
    if system == "windows":
        cmd = ["ping", "-n", "1", "-w", str(timeout_ms), ip_str]
    else:
        timeout_sec = max(1, round(timeout_ms / 1000))
        cmd = ["ping", "-c", "1", "-W", str(timeout_sec), ip_str]

    start = time.perf_counter()
    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=max(1.5, timeout_ms / 1000 + 1.0),
        )
        elapsed_ms = (time.perf_counter() - start) * 1000
        if proc.returncode == 0:
            # Tenta extrair RTT exato da saída
            m = re.search(r"time[=<]\s*([\d.]+)\s*ms", proc.stdout or "", re.IGNORECASE)
            if m:
                return True, round(float(m.group(1)), 1)
            return True, round(elapsed_ms, 1)
    except Exception:
        pass
    return False, None


def check_tcp_ports(ip_str: str, ports: Optional[List[int]] = None, timeout: float = 0.25) -> List[int]:
    """Verifica rapidamente quais portas TCP estão abertas em um IP."""
    open_ports: List[int] = []
    for port in (ports or COMMON_PORTS):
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


def resolve_hostname(ip_str: str) -> str:
    """Resolve DNS reverso com fallback vazio."""
    try:
        host, _, _ = socket.gethostbyaddr(ip_str)
        return host
    except Exception:
        return ""


def _probe_single_ip(ip_str: str, scan_ports: bool) -> Optional[Dict]:
    alive, latency = ping_host(ip_str)
    open_ports: List[int] = []

    if alive:
        if scan_ports:
            open_ports = check_tcp_ports(ip_str)
    else:
        # Fallback: host pode bloquear ICMP mas responder TCP (ex: Windows Firewall)
        if scan_ports:
            open_ports = check_tcp_ports(ip_str, ports=[22, 80, 443, 445, 3389, 8080], timeout=0.18)
            if open_ports:
                alive = True

    if not alive:
        return None

    return {
        "ip_address": ip_str,
        "hostname": resolve_hostname(ip_str),
        "mac_address": "",
        "is_alive": True,
        "open_ports": open_ports,
        "latency_ms": latency,
    }


def scan_subnet(subnet_str: str, scan_ports: bool = True, max_workers: int = 48) -> Tuple[List[Dict], int]:
    """
    Varre uma sub-rede CIDR em paralelo e retorna (hosts_encontrados, total_ips_verificados).
    """
    net = ipaddress.ip_network(subnet_str.strip(), strict=False)
    hosts_to_scan = [str(ip) for ip in net.hosts()]
    if not hosts_to_scan:
        hosts_to_scan = [str(net.network_address)]

    if len(hosts_to_scan) > MAX_SCAN_HOSTS:
        raise ValueError(
            f"Faixa muito grande ({len(hosts_to_scan)} IPs). Use uma sub-rede com até {MAX_SCAN_HOSTS} hosts (ex: /24)."
        )

    found: List[Dict] = []
    workers = min(max_workers, max(4, len(hosts_to_scan)))
    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures = [executor.submit(_probe_single_ip, ip, scan_ports) for ip in hosts_to_scan]
        for fut in as_completed(futures):
            try:
                res = fut.result()
                if res:
                    found.append(res)
            except Exception:
                pass

    # Enriquecer com MAC da tabela ARP após a varredura
    arp_map = read_arp_table()
    for item in found:
        mac = arp_map.get(item["ip_address"], "")
        if mac:
            item["mac_address"] = mac

    found.sort(key=lambda x: ipaddress.ip_address(x["ip_address"]))
    return found, len(hosts_to_scan)
