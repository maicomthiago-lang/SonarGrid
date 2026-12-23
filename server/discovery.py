"""
Descoberta ativa de hosts na rede local (ping sweep, tabela ARP, DNS reverso e portas TCP).
Funciona em Linux e Windows sem exigir privilégios de root ou bibliotecas externas.
"""

import html
import ipaddress
import platform
import re
import socket
import ssl
import struct
import subprocess
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Dict, List, Optional, Tuple

COMMON_PORTS = [22, 53, 80, 135, 161, 443, 445, 554, 631, 3389, 5900, 8000, 8080, 9100, 10050]
MAX_SCAN_HOSTS = 512

# Prefixos OUI (primeiros 3 octetos do MAC) dos fabricantes mais comuns
OUI_VENDORS: Dict[str, str] = {
    "00:00:5e": "IANA / Virtual",
    "00:03:ff": "Microsoft Hyper-V",
    "00:0c:29": "VMware",
    "00:50:56": "VMware",
    "08:00:27": "VirtualBox",
    "00:15:5d": "Microsoft Hyper-V",
    "00:1a:11": "Google",
    "00:1b:63": "Apple",
    "00:1c:b3": "Apple",
    "00:1f:f3": "Apple",
    "14:7d:da": "Apple",
    "28:cf:da": "Apple",
    "3c:15:c2": "Apple",
    "40:6c:8f": "Apple",
    "60:03:08": "Apple",
    "70:de:e2": "Apple",
    "78:4f:43": "Apple",
    "8c:85:90": "Apple",
    "a4:5e:60": "Apple",
    "ac:bc:32": "Apple",
    "b8:09:8a": "Apple",
    "bc:52:b7": "Apple",
    "c8:69:cd": "Apple",
    "d0:03:4b": "Apple",
    "dc:a9:04": "Apple",
    "f0:18:98": "Apple",
    "f4:0f:24": "Apple",
    "f8:ff:c2": "Apple",
    "00:1e:c2": "Apple",
    "00:07:ab": "Samsung",
    "00:12:fb": "Samsung",
    "00:15:99": "Samsung",
    "00:16:32": "Samsung",
    "00:24:54": "Samsung",
    "18:3a:2d": "Samsung",
    "24:4b:03": "Samsung",
    "34:23:ba": "Samsung",
    "50:01:bb": "Samsung",
    "5c:0a:5b": "Samsung",
    "78:47:1d": "Samsung",
    "84:25:db": "Samsung",
    "94:35:0a": "Samsung",
    "a8:06:00": "Samsung",
    "bc:14:85": "Samsung",
    "cc:07:ab": "Samsung",
    "d0:22:be": "Samsung",
    "e4:7c:f9": "Samsung",
    "fc:a1:3e": "Samsung",
    "00:02:b3": "Intel",
    "00:03:47": "Intel",
    "00:0e:35": "Intel",
    "00:13:ce": "Intel",
    "00:1b:21": "Intel",
    "00:1f:3b": "Intel",
    "00:24:d7": "Intel",
    "3c:a9:f4": "Intel",
    "48:51:b7": "Intel",
    "5c:51:4f": "Intel",
    "68:05:ca": "Intel",
    "78:92:9c": "Intel",
    "80:86:f2": "Intel",
    "8c:a9:82": "Intel",
    "a4:34:d9": "Intel",
    "b4:6b:fc": "Intel",
    "dc:53:60": "Intel",
    "f4:4d:30": "Intel",
    "f8:16:54": "Intel",
    "00:14:22": "Dell",
    "00:1a:a0": "Dell",
    "00:21:9b": "Dell",
    "14:fe:b5": "Dell",
    "18:03:73": "Dell",
    "24:b6:fd": "Dell",
    "34:17:eb": "Dell",
    "54:9f:35": "Dell",
    "74:86:7a": "Dell",
    "84:8f:69": "Dell",
    "98:90:96": "Dell",
    "b8:ac:6f": "Dell",
    "d4:be:d9": "Dell",
    "f8:bc:12": "Dell",
    "00:10:83": "HP",
    "00:14:38": "HP",
    "00:17:08": "HP",
    "00:1e:0b": "HP",
    "00:21:5a": "HP",
    "00:25:b3": "HP",
    "10:1f:74": "HP",
    "2c:44:fd": "HP",
    "3c:d9:2b": "HP",
    "64:51:06": "HP",
    "80:c1:6e": "HP",
    "a0:d3:c1": "HP",
    "b4:b5:2f": "HP",
    "c8:cb:b8": "HP",
    "d4:c9:ef": "HP",
    "fc:15:b4": "HP",
    "00:1a:6b": "Lenovo / IBM",
    "00:21:cc": "Lenovo",
    "28:d2:44": "Lenovo",
    "40:b0:34": "Lenovo",
    "50:7b:9d": "Lenovo",
    "60:57:18": "Lenovo",
    "8c:16:45": "Lenovo",
    "98:fa:9b": "Lenovo",
    "c8:5b:76": "Lenovo",
    "e8:6a:64": "Lenovo",
    "00:01:4a": "Sony",
    "00:13:15": "Sony",
    "00:1d:ba": "Sony",
    "1c:7b:21": "Sony",
    "70:9e:29": "Sony",
    "f8:d0:ac": "Sony",
    "00:1c:62": "LG",
    "00:e0:91": "LG",
    "10:68:3f": "LG",
    "20:3d:bd": "LG",
    "34:4d:f7": "LG",
    "58:a2:b5": "LG",
    "64:bc:0c": "LG",
    "78:5d:c8": "LG",
    "a8:23:fe": "LG",
    "cc:2d:8c": "LG",
    "00:0a:eb": "TP-Link",
    "00:23:cd": "TP-Link",
    "00:27:19": "TP-Link",
    "10:fe:ed": "TP-Link",
    "14:cc:20": "TP-Link",
    "18:a6:f7": "TP-Link",
    "1c:3b:f3": "TP-Link",
    "30:b5:c2": "TP-Link",
    "50:c7:bf": "TP-Link",
    "54:c8:0f": "TP-Link",
    "60:e3:27": "TP-Link",
    "64:66:b3": "TP-Link",
    "70:4f:57": "TP-Link",
    "74:da:38": "Edimax",
    "78:8c:b5": "TP-Link",
    "90:f6:52": "TP-Link",
    "98:da:c4": "TP-Link",
    "a0:f3:c1": "TP-Link",
    "b0:4e:26": "TP-Link",
    "c0:4a:00": "TP-Link",
    "c4:6e:1f": "TP-Link",
    "d8:07:b6": "TP-Link",
    "e8:94:f6": "TP-Link",
    "ec:08:6b": "TP-Link",
    "f4:ec:38": "TP-Link",
    "f8:1a:67": "TP-Link",
    "00:05:5d": "D-Link",
    "00:17:9a": "D-Link",
    "00:1c:f0": "D-Link",
    "00:22:b0": "D-Link",
    "1c:7e:e5": "D-Link",
    "28:10:7b": "D-Link",
    "c8:be:19": "D-Link",
    "00:0c:43": "Ralink / MediaTek",
    "00:15:6d": "Ubiquiti",
    "00:27:22": "Ubiquiti",
    "04:18:d6": "Ubiquiti",
    "24:a4:3c": "Ubiquiti",
    "44:d9:e7": "Ubiquiti",
    "68:72:51": "Ubiquiti",
    "74:83:c2": "Ubiquiti",
    "78:8a:20": "Ubiquiti",
    "80:2a:a8": "Ubiquiti",
    "b4:fb:e4": "Ubiquiti",
    "dc:9f:db": "Ubiquiti",
    "f0:9f:c2": "Ubiquiti",
    "00:0c:42": "MikroTik",
    "08:55:31": "MikroTik",
    "18:fd:74": "MikroTik",
    "48:8f:5a": "MikroTik",
    "4c:5e:0c": "MikroTik",
    "64:d1:54": "MikroTik",
    "6c:3b:6b": "MikroTik",
    "74:4d:28": "MikroTik",
    "b8:69:f4": "MikroTik",
    "cc:2d:e0": "MikroTik",
    "d4:ca:6d": "MikroTik",
    "e4:8d:8c": "MikroTik",
    "00:01:42": "Cisco",
    "00:0b:be": "Cisco",
    "00:1b:54": "Cisco",
    "00:24:97": "Cisco",
    "58:bc:27": "Cisco",
    "00:1d:aa": "DrayTek",
    "00:1e:58": "D-Link",
    "00:1f:c6": "ASUS",
    "04:d9:f5": "ASUS",
    "08:60:6e": "ASUS",
    "10:c3:7b": "ASUS",
    "1c:87:2c": "ASUS",
    "2c:4d:54": "ASUS",
    "38:d5:47": "ASUS",
    "40:b0:76": "ASUS",
    "50:46:5d": "ASUS",
    "60:45:cb": "ASUS",
    "70:8b:cd": "ASUS",
    "ac:9e:17": "ASUS",
    "b0:6e:bf": "ASUS",
    "d8:50:e6": "ASUS",
    "f4:6d:04": "ASUS",
    "00:1f:e2": "Acer / Foxconn",
    "08:9e:01": "Acer",
    "20:6a:8a": "Acer",
    "7c:d3:0a": "Acer",
    "98:5f:d3": "Acer",
    "b8:27:eb": "Raspberry Pi",
    "dc:a6:32": "Raspberry Pi",
    "e4:5f:01": "Raspberry Pi",
    "28:cd:c1": "Raspberry Pi",
    "d8:3a:dd": "Raspberry Pi",
    "24:0a:c4": "Espressif (IoT)",
    "24:6f:28": "Espressif (IoT)",
    "30:ae:a4": "Espressif (IoT)",
    "3c:71:bf": "Espressif (IoT)",
    "80:7d:3a": "Espressif (IoT)",
    "84:cc:a8": "Espressif (IoT)",
    "a4:cf:12": "Espressif (IoT)",
    "b4:e6:2d": "Espressif (IoT)",
    "c4:4f:33": "Espressif (IoT)",
    "cc:50:e3": "Espressif (IoT)",
    "ec:fa:bc": "Espressif (IoT)",
    "00:18:82": "Huawei",
    "00:25:9e": "Huawei",
    "00:46:4b": "Huawei",
    "04:c0:6f": "Huawei",
    "14:b9:68": "Huawei",
    "20:08:ed": "Huawei",
    "28:31:52": "Huawei",
    "48:46:fb": "Huawei",
    "70:72:3c": "Huawei",
    "80:b6:86": "Huawei",
    "a4:dc:be": "Huawei",
    "c8:d1:5e": "Huawei",
    "e0:19:1d": "Huawei",
    "f4:c7:14": "Huawei",
    "04:cf:8c": "Xiaomi",
    "14:f6:5a": "Xiaomi",
    "28:6c:07": "Xiaomi",
    "34:ce:00": "Xiaomi",
    "50:64:2b": "Xiaomi",
    "64:09:80": "Xiaomi",
    "78:11:dc": "Xiaomi",
    "7c:1d:d9": "Xiaomi",
    "8c:be:be": "Xiaomi",
    "98:fa:e3": "Xiaomi",
    "a4:50:46": "Xiaomi",
    "b0:e2:35": "Xiaomi",
    "c4:0b:cb": "Xiaomi",
    "d4:97:0b": "Xiaomi",
    "f0:b4:29": "Xiaomi",
    "f8:a4:5f": "Xiaomi",
    "00:1b:a9": "Brother",
    "00:80:77": "Brother",
    "30:05:5c": "Brother",
    "b4:22:00": "Brother",
    "00:00:48": "Epson",
    "00:26:ab": "Epson",
    "44:d2:44": "Epson",
    "64:eb:8c": "Epson",
    "a4:d7:3c": "Epson",
    "00:00:85": "Canon",
    "00:1e:8f": "Canon",
    "18:0c:ac": "Canon",
    "34:9f:7b": "Canon",
    "84:ba:3b": "Canon",
    "00:1f:c1": "Amazon",
    "0c:47:c9": "Amazon",
    "18:74:2e": "Amazon",
    "34:d2:70": "Amazon",
    "40:b4:cd": "Amazon",
    "44:65:0d": "Amazon",
    "68:37:e9": "Amazon",
    "74:c2:46": "Amazon",
    "84:d6:d0": "Amazon",
    "a0:02:dc": "Amazon",
    "ac:63:be": "Amazon",
    "f0:27:2d": "Amazon",
    "f0:d2:f1": "Amazon",
    "fc:a6:67": "Amazon",
    "00:e0:4c": "Realtek",
    "00:13:f7": "SMC Networks",
    "54:ef:44": "Lumi / Aqara (IoT)",
    "d8:5d:4c": "TP-Link",
    "00:12:17": "Cisco / Linksys",
    "00:18:39": "Cisco / Linksys",
    "00:1d:7e": "Cisco / Linksys",
    "00:22:6b": "Cisco / Linksys",
    "c0:56:27": "Belkin",
    "00:14:6c": "Netgear",
    "00:1b:2f": "Netgear",
    "00:24:b2": "Netgear",
    "20:4e:7f": "Netgear",
    "a0:21:b7": "Netgear",
    "c0:3f:0e": "Netgear",
    "e0:46:9a": "Netgear",
    "00:08:9b": "QNAP",
    "00:11:32": "Synology",
    "00:17:61": "ZKTeco",
    "00:1c:c0": "Intel",
    "3c:ef:8c": "Dahua (Câmera)",
    "4c:11:bf": "Dahua (Câmera)",
    "a0:bd:1d": "Dahua (Câmera)",
    "b4:a3:82": "Hikvision (Câmera)",
    "c0:56:e3": "Hikvision (Câmera)",
    "44:19:b6": "Hikvision (Câmera)",
    "bc:ad:28": "Hikvision (Câmera)",
    "c4:2f:90": "Hikvision (Câmera)",
    "30:42:40": "ZTE",
    "00:15:eb": "ZTE",
    "00:19:c6": "ZTE",
    "00:1e:73": "ZTE",
    "00:22:93": "ZTE",
    "00:26:ed": "ZTE",
    "34:4b:50": "ZTE",
    "54:22:f8": "ZTE",
    "68:1a:b2": "ZTE",
    "70:9f:2d": "ZTE",
    "84:74:2a": "ZTE",
    "98:f5:37": "ZTE",
    "c8:64:c7": "ZTE",
    "d0:15:4a": "ZTE",
    "f4:6d:e2": "ZTE",
    "50:8a:06": "Tuya Smart (IoT)",
    "68:57:2d": "Tuya Smart (IoT)",
    "70:89:76": "Tuya Smart (IoT)",
    "d8:f1:5b": "Tuya Smart (IoT)",
    "00:1a:3f": "Intelbras",
    "d8:0d:17": "TP-Link",
    "b0:95:75": "TP-Link",
    "00:19:2d": "Nokia",
    "00:24:03": "Nokia",
    "14:c9:13": "LG Electronics",
    "48:45:20": "Intel",
    "58:a0:23": "Acer / Lite-On",
    "a8:1e:84": "Acer",
    "00:1d:d8": "Microsoft",
    "00:22:48": "Microsoft",
    "7c:1e:52": "Microsoft",
    "e0:d5:5e": "Giga-Byte",
    "1c:1b:0d": "Giga-Byte",
    "40:8d:5c": "Giga-Byte",
    "00:e0:18": "ASUS",
    "04:92:26": "ASUS",
    "08:bf:b8": "ASUS",
    "10:7b:44": "ASUS",
    "24:4b:fe": "ASUS",
    "3c:7c:3f": "ASUS",
    "88:d7:f6": "ASUS",
    "00:1f:3c": "Motorola / Intel",
    "00:08:0e": "Motorola / Arris",
    "00:15:a2": "Motorola / Arris",
    "00:1a:ad": "Motorola / Arris",
    "e4:f8:9c": "Motorola",
    "f8:cf:c5": "Motorola",
    "cc:c0:79": "Motorola",
    "00:23:be": "Arris",
    "00:1d:d4": "Arris",
    "10:56:11": "Arris",
    "44:32:c8": "Sagemcom",
    "7c:03:d8": "Sagemcom",
    "e8:f1:b0": "Sagemcom",
    "00:1e:69": "Technicolor",
    "30:91:8f": "Technicolor",
    "a4:b1:e9": "Technicolor",
    "00:1e:40": "FiberHome",
    "24:fd:52": "FiberHome",
    "c4:71:fe": "FiberHome",
    "00:23:69": "Cisco / Linksys",
    "00:1a:70": "Cisco / Linksys",
    "3c:8c:f8": "Cisco",
    "54:78:1a": "Cisco",
}


def lookup_mac_vendor(mac: str) -> str:
    """Identifica o fabricante provável pelos 3 primeiros octetos (OUI) do MAC."""
    if not mac:
        return ""
    norm = mac.strip().lower().replace("-", ":")
    parts = norm.split(":")
    if len(parts) < 3:
        return ""
    prefix = ":".join(parts[:3])
    if prefix in OUI_VENDORS:
        return OUI_VENDORS[prefix]
    # Verifica bit de endereço administrado localmente (LAA - MAC aleatório de celulares/Windows)
    try:
        first_byte = int(parts[0], 16)
        if first_byte & 0x02:
            return "MAC Privado / Aleatório"
    except Exception:
        pass
    return ""


def probe_http_info(ip_str: str, open_ports: List[int], timeout: float = 1.3) -> Dict[str, str]:
    """Extrai <title>, cabeçalho Server e realm (WWW-Authenticate) de interfaces HTTP/HTTPS."""
    info = {"title": "", "server": "", "realm": ""}
    candidates = []
    for p, scheme in ((80, "http"), (443, "https"), (8080, "http"), (8000, "http")):
        if p in open_ports:
            candidates.append((scheme, p))
    if not candidates:
        return info

    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE

    def _parse_headers(headers) -> None:
        if not info["server"]:
            srv = (headers.get("Server") or "").strip()
            if srv:
                info["server"] = srv[:80]
        if not info["realm"]:
            auth = (headers.get("WWW-Authenticate") or "").strip()
            m_realm = re.search(r'realm="([^"]+)"', auth, re.IGNORECASE)
            if m_realm:
                info["realm"] = html.unescape(m_realm.group(1)).strip()[:80]

    for scheme, port in candidates:
        default_port = 80 if scheme == "http" else 443
        url = f"{scheme}://{ip_str}" if port == default_port else f"{scheme}://{ip_str}:{port}"
        try:
            req = urllib.request.Request(
                url,
                headers={"User-Agent": "SonarGridDiscovery/2.2", "Accept": "text/html"},
            )
            with urllib.request.urlopen(req, timeout=timeout, context=ctx if scheme == "https" else None) as resp:
                _parse_headers(resp.headers)
                raw = resp.read(16384).decode("utf-8", errors="replace")
                m = re.search(r"<title[^>]*>(.*?)</title>", raw, re.IGNORECASE | re.DOTALL)
                if m and not info["title"]:
                    title = re.sub(r"\s+", " ", html.unescape(m.group(1))).strip()
                    if title:
                        info["title"] = title[:120]
                if info["title"]:
                    return info
        except urllib.error.HTTPError as he:
            # 401/403 são muito comuns em câmeras IP, roteadores e impressoras
            _parse_headers(he.headers)
        except Exception:
            continue
    return info


def grab_http_title(ip_str: str, open_ports: List[int], timeout: float = 1.2) -> str:
    """Mantido por compatibilidade: retorna o melhor resumo HTTP disponível."""
    info = probe_http_info(ip_str, open_ports, timeout=timeout)
    return info["title"] or info["realm"] or info["server"]


def probe_rtsp_info(ip_str: str, timeout: float = 1.0) -> str:
    """Consulta banner RTSP (porta 554) de câmeras IP / DVR / NVR."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(timeout)
        s.connect((ip_str, 554))
        req = f"OPTIONS rtsp://{ip_str}:554/ RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: SonarGrid/2.2\r\n\r\n"
        s.sendall(req.encode("ascii"))
        resp = s.recv(1024).decode("utf-8", errors="replace")
        s.close()
        m = re.search(r"^Server:\s*(.+)$", resp, re.IGNORECASE | re.MULTILINE)
        if m:
            return m.group(1).strip()[:80]
    except Exception:
        pass
    return ""


def probe_netbios_name(ip_str: str, timeout: float = 0.7) -> str:
    """Consulta o nome NetBIOS (UDP 137) — útil em Windows, NAS e impressoras."""
    query = (
        b"\x81\x23\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00"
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
        for _ in range(num_names):
            if offset + 18 > len(data):
                break
            raw_name = data[offset : offset + 15].decode("ascii", errors="ignore").strip()
            suffix = data[offset + 15]
            flags = struct.unpack(">H", data[offset + 16 : offset + 18])[0]
            is_group = bool(flags & 0x8000)
            if raw_name and suffix == 0x00 and not is_group:
                return raw_name
            offset += 18
    except Exception:
        pass
    finally:
        sock.close()
    return ""


def _parse_upnp_xml(location: str, timeout: float = 1.5) -> Dict[str, str]:
    info: Dict[str, str] = {}
    try:
        req = urllib.request.Request(location, headers={"User-Agent": "SonarGridDiscovery/2.2"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            xml_bytes = resp.read(32768)
        root = ET.fromstring(xml_bytes)

        def _find_tag(tag_name: str) -> str:
            for el in root.iter():
                if el.tag.lower().endswith("}" + tag_name.lower()) or el.tag.lower() == tag_name.lower():
                    if el.text and el.text.strip():
                        return el.text.strip()[:100]
            return ""

        info["manufacturer"] = _find_tag("manufacturer")
        info["model"] = _find_tag("modelName") or _find_tag("modelNumber")
        info["friendly_name"] = _find_tag("friendlyName")
        info["serial_number"] = _find_tag("serialNumber")
        info["upnp_type"] = _find_tag("deviceType")
    except Exception:
        pass
    return info


def discover_upnp_devices(timeout: float = 2.0) -> Dict[str, Dict[str, str]]:
    """Descoberta SSDP/UPnP na LAN: extrai fabricante, modelo, serial e nome amigável de TVs, roteadores, impressoras e câmeras."""
    msg = (
        "M-SEARCH * HTTP/1.1\r\n"
        "HOST: 239.255.255.250:1900\r\n"
        'MAN: "ssdp:discover"\r\n'
        "MX: 1\r\n"
        "ST: ssdp:all\r\n"
        "\r\n"
    ).encode("utf-8")
    locations: Dict[str, str] = {}
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    sock.settimeout(timeout)
    try:
        sock.sendto(msg, ("239.255.255.250", 1900))
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                data, addr = sock.recvfrom(4096)
            except socket.timeout:
                break
            ip_addr = addr[0]
            if ip_addr in locations:
                continue
            text = data.decode("utf-8", errors="ignore")
            m = re.search(r"^LOCATION:\s*(\S+)", text, re.IGNORECASE | re.MULTILINE)
            if m:
                locations[ip_addr] = m.group(1).strip()
    except Exception:
        pass
    finally:
        sock.close()

    results: Dict[str, Dict[str, str]] = {}
    if not locations:
        return results
    with ThreadPoolExecutor(max_workers=min(12, len(locations))) as ex:
        fut_map = {ex.submit(_parse_upnp_xml, loc): ip for ip, loc in locations.items()}
        for fut in as_completed(fut_map):
            ip = fut_map[fut]
            try:
                parsed = fut.result()
                if any(parsed.values()):
                    results[ip] = parsed
            except Exception:
                pass
    return results


def guess_device_type(open_ports: List[int], vendor: str = "", hostname: str = "", http_title: str = "") -> str:
    """Classifica o tipo provável do dispositivo com base em portas, fabricante, hostname e título web."""
    ports = set(open_ports or [])
    blob = f"{vendor} {hostname} {http_title}".lower()

    if 9100 in ports or 631 in ports or any(k in blob for k in ("brother", "epson", "canon", "laserjet", "deskjet", "printer", "impressora", "officejet")):
        return "Impressora"
    if 554 in ports or any(k in blob for k in ("hikvision", "dahua", "camera", "câmera", "ipcam", "nvr", "dvr", "intelbras")):
        return "Câmera / DVR"
    if any(k in blob for k in ("vmware", "virtualbox", "hyper-v")):
        return "Máquina Virtual"
    if any(k in blob for k in ("synology", "qnap", "nas")):
        return "NAS / Storage"
    if 53 in ports or any(k in blob for k in ("mikrotik", "ubiquiti", "tp-link", "d-link", "cisco", "linksys", "netgear", "draytek", "zte", "zxhn", "fiberhome", "arris", "sagemcom", "technicolor", "mitrastar", "router", "roteador", "gateway", "modem", "archer", "unifi", "openwrt")):
        return "Roteador / Rede"
    if 445 in ports or 3389 in ports or 135 in ports:
        return "Windows"
    if 10050 in ports or (22 in ports and any(k in blob for k in ("raspberry", "ubuntu", "debian", "centos", "linux", "server"))):
        return "Linux / Servidor"
    if 22 in ports:
        return "Linux / SSH"
    if any(k in blob for k in ("espressif", "iot", "aqara", "tuya", "sonoff", "echo", "amazon")):
        return "IoT / Automação"
    if any(k in blob for k in ("tv", "bravia", "webos", "chromecast", "roku", "firetv")):
        return "Smart TV / Mídia"
    if any(k in blob for k in ("iphone", "ipad", "android", "galaxy", "redmi", "xiaomi", "mac privado")):
        return "Dispositivo Móvel"
    if any(k in blob for k in ("dell", "hp", "lenovo", "acer", "asus", "apple", "intel", "realtek")):
        return "Computador / Notebook"
    if 80 in ports or 443 in ports or 8080 in ports:
        return "Dispositivo Web"
    return "Desconhecido"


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
            errors="replace",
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
            errors="replace",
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

    http_info = probe_http_info(ip_str, open_ports) if open_ports else {"title": "", "server": "", "realm": ""}
    rtsp_banner = probe_rtsp_info(ip_str) if 554 in open_ports else ""
    hostname = resolve_hostname(ip_str) or probe_netbios_name(ip_str)
    web_summary = http_info["title"] or http_info["realm"] or rtsp_banner or http_info["server"]

    return {
        "ip_address": ip_str,
        "hostname": hostname,
        "mac_address": "",
        "vendor": "",
        "model": "",
        "serial_number": "",
        "device_type": "",
        "http_title": web_summary,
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

    # Enriquecer com MAC (ARP), UPnP/SSDP (fabricante/modelo/serial/nome), OUI e tipo provável
    arp_map = read_arp_table()
    found_ips = {item["ip_address"] for item in found}

    # Inclui hosts que bloquearam ICMP/TCP (ex: Windows Firewall), mas responderam ARP na sub-rede!
    for ip, mac in arp_map.items():
        if ip in found_ips:
            continue
        try:
            ip_obj = ipaddress.ip_address(ip)
            if ip_obj not in net or ip_obj == net.network_address or ip_obj == net.broadcast_address:
                continue
        except Exception:
            continue
        open_ports = check_tcp_ports(ip, timeout=0.22) if scan_ports else []
        http_info = probe_http_info(ip, open_ports) if open_ports else {"title": "", "server": "", "realm": ""}
        rtsp_banner = probe_rtsp_info(ip) if 554 in open_ports else ""
        hostname = resolve_hostname(ip) or probe_netbios_name(ip)
        web_summary = http_info["title"] or http_info["realm"] or rtsp_banner or http_info["server"]
        found.append({
            "ip_address": ip,
            "hostname": hostname,
            "mac_address": mac,
            "vendor": "",
            "model": "",
            "serial_number": "",
            "device_type": "",
            "http_title": web_summary,
            "is_alive": True,
            "open_ports": open_ports,
            "latency_ms": None,
        })
        found_ips.add(ip)

    upnp_map = discover_upnp_devices(timeout=2.0)

    for item in found:
        ip = item["ip_address"]
        mac = arp_map.get(ip, "")
        if mac:
            item["mac_address"] = mac
        vendor = lookup_mac_vendor(item.get("mac_address", ""))
        upnp = upnp_map.get(ip, {})

        if upnp.get("manufacturer"):
            vendor = upnp["manufacturer"]
        if upnp.get("model"):
            item["model"] = upnp["model"]
        if upnp.get("serial_number"):
            item["serial_number"] = upnp["serial_number"]
        if not item.get("hostname") and upnp.get("friendly_name"):
            item["hostname"] = upnp["friendly_name"]

        # Se for roteador ZTE e http_title trouxer o modelo (ex: ZXHN H199A), preenche model
        if not item.get("model") and item.get("http_title"):
            ht = item["http_title"].strip()
            if ht and ht.lower() not in ("ok", "index", "login", "welcome", "home"):
                if "zxhn" in ht.lower() or "archer" in ht.lower() or "laserjet" in ht.lower() or "ecotank" in ht.lower():
                    item["model"] = ht

        item["vendor"] = vendor
        item["device_type"] = guess_device_type(
            item.get("open_ports", []),
            vendor=f"{vendor} {upnp.get('upnp_type', '')}",
            hostname=item.get("hostname", ""),
            http_title=f"{item.get('http_title', '')} {item.get('model', '')}",
        )

    found.sort(key=lambda x: ipaddress.ip_address(x["ip_address"]))
    return found, len(hosts_to_scan)
