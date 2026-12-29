#!/usr/bin/env python3
"""
Automação da criação, agendamento, execução e exportação de scans no Nessus
para monitorar a aplicação SonarGrid via API REST (https://localhost:8834).

Uso rápido:
  export NESSUS_ACCESS_KEY="sua_access_key"
  export NESSUS_SECRET_KEY="sua_secret_key"
  python3 scripts/nessus_monitor.py --launch --wait
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


DEFAULT_NESSUS_URL = os.environ.get("NESSUS_URL", "https://localhost:8834")
DEFAULT_TARGET_URL = os.environ.get("SONARGRID_TARGET_URL", "https://sonargrid-agent.vercel.app/")
DEFAULT_SCAN_NAME = "SonarGrid - Web Monitor"
DEFAULT_TIMEZONE = "America/Sao_Paulo"

# Ordem de preferência para escolher automaticamente o melhor template disponível
TEMPLATE_PREFERENCE = (
    "was",
    "webapp",
    "web_app_tests",
    "webapp_tests",
    "basic",
    "advanced",
)


class NessusAPIError(RuntimeError):
    """Erro retornado pela API do Nessus."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(f"HTTP {status}: {message}")
        self.status = status
        self.message = message


class NessusClient:
    """Cliente leve (apenas stdlib) para a API REST do Nessus."""

    def __init__(
        self,
        base_url: str,
        access_key: Optional[str] = None,
        secret_key: Optional[str] = None,
        verify_ssl: bool = False,
        timeout: int = 30,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.access_key = access_key
        self.secret_key = secret_key
        self.session_token: Optional[str] = None
        self.timeout = timeout

        if verify_ssl:
            self._ssl_ctx = ssl.create_default_context()
        else:
            self._ssl_ctx = ssl._create_unverified_context()

    def _headers(self, extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
        headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
        }
        if self.access_key and self.secret_key:
            headers["X-ApiKeys"] = f"accessKey={self.access_key}; secretKey={self.secret_key}"
        elif self.session_token:
            headers["X-Cookie"] = f"token={self.session_token}"
        if extra:
            headers.update(extra)
        return headers

    def request(
        self,
        method: str,
        path: str,
        payload: Optional[Dict[str, Any]] = None,
        raw: bool = False,
    ) -> Any:
        url = f"{self.base_url}{path}"
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        req = urllib.request.Request(
            url,
            data=data,
            headers=self._headers(),
            method=method.upper(),
        )
        try:
            with urllib.request.urlopen(req, context=self._ssl_ctx, timeout=self.timeout) as resp:
                body = resp.read()
                if raw:
                    return body
                if not body:
                    return {}
                return json.loads(body.decode("utf-8"))
        except urllib.error.HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(err_body)
                msg = parsed.get("error") or parsed.get("message") or err_body
            except json.JSONDecodeError:
                msg = err_body or exc.reason
            raise NessusAPIError(exc.code, str(msg)) from exc
        except urllib.error.URLError as exc:
            raise RuntimeError(
                f"Não foi possível conectar ao Nessus em {self.base_url}: {exc.reason}"
            ) from exc

    def login(self, username: str, password: str) -> str:
        res = self.request("POST", "/session", {"username": username, "password": password})
        token = res.get("token")
        if not token:
            raise RuntimeError("Falha ao autenticar no Nessus: token não retornado.")
        self.session_token = token
        return token

    def list_templates(self) -> List[Dict[str, Any]]:
        res = self.request("GET", "/editor/scan/templates")
        return res.get("templates", [])

    def list_scans(self) -> List[Dict[str, Any]]:
        res = self.request("GET", "/scans")
        return res.get("scans") or []

    def get_scan(self, scan_id: int) -> Dict[str, Any]:
        return self.request("GET", f"/scans/{scan_id}")

    def create_scan(self, template_uuid: str, settings: Dict[str, Any]) -> Dict[str, Any]:
        return self.request("POST", "/scans", {"uuid": template_uuid, "settings": settings})

    def update_scan(self, scan_id: int, template_uuid: str, settings: Dict[str, Any]) -> Dict[str, Any]:
        return self.request("PUT", f"/scans/{scan_id}", {"uuid": template_uuid, "settings": settings})

    def launch_scan(self, scan_id: int) -> Dict[str, Any]:
        return self.request("POST", f"/scans/{scan_id}/launch", {})

    def export_scan(self, scan_id: int, fmt: str = "html") -> int:
        res = self.request("POST", f"/scans/{scan_id}/export", {"format": fmt})
        file_id = res.get("file")
        if file_id is None:
            raise RuntimeError(f"Exportação não retornou file_id: {res}")
        return int(file_id)

    def export_status(self, scan_id: int, file_id: int) -> str:
        res = self.request("GET", f"/scans/{scan_id}/export/{file_id}/status")
        return str(res.get("status", ""))

    def download_export(self, scan_id: int, file_id: int) -> bytes:
        return self.request("GET", f"/scans/{scan_id}/export/{file_id}/download", raw=True)


def normalize_target_for_template(target_url: str, template_name: str) -> str:
    """
    Templates WAS aceitam URL completa (https://...).
    Templates de rede (basic/advanced) esperam apenas o hostname/IP.
    """
    parsed = urllib.parse.urlparse(target_url if "://" in target_url else f"https://{target_url}")
    host = parsed.hostname or target_url
    is_was = any(k in template_name.lower() for k in ("was", "webapp"))
    if is_was and "test" not in template_name.lower():
        return target_url if "://" in target_url else f"https://{host}/"
    return host


def select_template(
    templates: List[Dict[str, Any]],
    preferred: Optional[str] = None,
) -> Dict[str, Any]:
    if not templates:
        raise RuntimeError("Nenhum template de scan encontrado no Nessus.")

    if preferred:
        pref_lower = preferred.lower()
        for tpl in templates:
            if (
                str(tpl.get("name", "")).lower() == pref_lower
                or str(tpl.get("uuid", "")).lower() == pref_lower
                or pref_lower in str(tpl.get("title", "")).lower()
            ):
                return tpl
        available = ", ".join(f"{t.get('name')} ({t.get('title')})" for t in templates)
        raise RuntimeError(f"Template '{preferred}' não encontrado. Disponíveis: {available}")

    for candidate in TEMPLATE_PREFERENCE:
        for tpl in templates:
            if str(tpl.get("name", "")).lower() == candidate:
                return tpl

    return templates[0]


def build_scan_settings(
    name: str,
    target_url: str,
    template_name: str,
    schedule: str = "weekly",
    timezone: str = DEFAULT_TIMEZONE,
) -> Dict[str, Any]:
    target = normalize_target_for_template(target_url, template_name)
    settings: Dict[str, Any] = {
        "name": name,
        "description": f"Monitoramento automatizado do SonarGrid ({target_url})",
        "text_targets": target,
    }

    # Configurações seguras para aplicação hospedada na Vercel (evita port scan agressivo/WAF)
    is_was = any(k in template_name.lower() for k in ("was", "webapp"))
    if not is_was:
        settings.update(
            {
                "portscan_range": "443",
                "ping_the_remote_host": "no",
                "scan_webapps": "yes",
            }
        )

    if schedule and schedule.lower() != "none":
        sched_upper = schedule.upper()
        # Próxima execução padrão: amanhã às 03:00
        next_run = (datetime.now() + timedelta(days=1)).replace(
            hour=3, minute=0, second=0, microsecond=0
        )
        rrules_map = {
            "DAILY": "FREQ=DAILY;INTERVAL=1",
            "WEEKLY": "FREQ=WEEKLY;INTERVAL=1;BYDAY=SU",
            "MONTHLY": "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1",
        }
        settings["enabled"] = True
        settings["launch"] = sched_upper
        settings["starttime"] = next_run.strftime("%Y%m%dT%H%M%S")
        settings["timezone"] = timezone
        if sched_upper in rrules_map:
            settings["rrules"] = rrules_map[sched_upper]

    return settings


def find_scan_by_name(scans: List[Dict[str, Any]], name: str) -> Optional[Dict[str, Any]]:
    for scan in scans:
        if str(scan.get("name", "")).strip() == name.strip():
            return scan
    return None


def summarize_scan(scan_detail: Dict[str, Any]) -> Tuple[str, Dict[str, int]]:
    info = scan_detail.get("info", {})
    status = str(info.get("status", "unknown"))
    counts = {"critical": 0, "high": 0, "medium": 0, "low": 0, "info": 0}
    severity_map = {4: "critical", 3: "high", 2: "medium", 1: "low", 0: "info"}

    for vuln in scan_detail.get("vulnerabilities") or []:
        sev_name = severity_map.get(vuln.get("severity"), "info")
        counts[sev_name] += int(vuln.get("count", 1))

    return status, counts


def wait_for_scan(client: NessusClient, scan_id: int, poll_interval: int = 10) -> Dict[str, Any]:
    terminal_states = {"completed", "aborted", "canceled", "imported"}
    last_status = ""
    while True:
        detail = client.get_scan(scan_id)
        status, counts = summarize_scan(detail)
        if status != last_status:
            print(f"[Nessus] Status do scan {scan_id}: {status}")
            last_status = status
        if status.lower() in terminal_states:
            print(
                "[Nessus] Resumo: "
                f"Critical={counts['critical']} | High={counts['high']} | "
                f"Medium={counts['medium']} | Low={counts['low']} | Info={counts['info']}"
            )
            return detail
        time.sleep(poll_interval)


def export_report(
    client: NessusClient,
    scan_id: int,
    fmt: str,
    output_dir: Path,
) -> Path:
    file_id = client.export_scan(scan_id, fmt=fmt)
    for _ in range(60):
        if client.export_status(scan_id, file_id) == "ready":
            break
        time.sleep(2)
    else:
        raise TimeoutError("Tempo esgotado aguardando a exportação do relatório no Nessus.")

    content = client.download_export(scan_id, file_id)
    output_dir.mkdir(parents=True, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    out_path = output_dir / f"nessus_sonargrid_{scan_id}_{ts}.{fmt}"
    out_path.write_bytes(content)
    return out_path


def authenticate_client(args: argparse.Namespace) -> NessusClient:
    access_key = args.access_key or os.environ.get("NESSUS_ACCESS_KEY")
    secret_key = args.secret_key or os.environ.get("NESSUS_SECRET_KEY")

    client = NessusClient(
        base_url=args.url,
        access_key=access_key,
        secret_key=secret_key,
        verify_ssl=args.verify_ssl,
    )

    if access_key and secret_key:
        return client

    username = args.username or os.environ.get("NESSUS_USERNAME")
    password = args.password or os.environ.get("NESSUS_PASSWORD")
    if not username:
        username = input("Usuário do Nessus: ").strip()
    if not password:
        password = getpass.getpass("Senha do Nessus: ")

    client.login(username, password)
    return client


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Configura e executa o monitoramento do SonarGrid no Nessus via API."
    )
    parser.add_argument("--url", default=DEFAULT_NESSUS_URL, help="URL do Nessus (padrão: https://localhost:8834)")
    parser.add_argument("--target", default=DEFAULT_TARGET_URL, help="URL/host alvo do SonarGrid")
    parser.add_argument("--name", default=DEFAULT_SCAN_NAME, help="Nome do scan no Nessus")
    parser.add_argument("--template", default=None, help="Nome, título ou UUID do template do Nessus")
    parser.add_argument(
        "--schedule",
        choices=["none", "daily", "weekly", "monthly"],
        default="weekly",
        help="Frequência de agendamento automático (padrão: weekly)",
    )
    parser.add_argument("--timezone", default=DEFAULT_TIMEZONE, help="Fuso horário do agendamento")
    parser.add_argument("--access-key", default=None, help="Nessus Access Key (ou env NESSUS_ACCESS_KEY)")
    parser.add_argument("--secret-key", default=None, help="Nessus Secret Key (ou env NESSUS_SECRET_KEY)")
    parser.add_argument("--username", default=None, help="Usuário Nessus (fallback caso não use API Keys)")
    parser.add_argument("--password", default=None, help="Senha Nessus (fallback caso não use API Keys)")
    parser.add_argument("--verify-ssl", action="store_true", help="Validar certificado TLS do Nessus")
    parser.add_argument("--list-templates", action="store_true", help="Lista templates disponíveis e sai")
    parser.add_argument("--status", action="store_true", help="Mostra o status atual do scan e sai")
    parser.add_argument("--launch", action="store_true", help="Dispara o scan imediatamente após criar/atualizar")
    parser.add_argument("--wait", action="store_true", help="Aguarda o término do scan e exibe resumo")
    parser.add_argument(
        "--export",
        choices=["html", "csv", "nessus", "pdf"],
        default=None,
        help="Exporta o relatório do scan após concluir",
    )
    parser.add_argument(
        "--output-dir",
        default="reports/nessus",
        help="Diretório de saída para relatórios exportados (padrão: reports/nessus)",
    )
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)
    client = authenticate_client(args)

    if args.list_templates:
        templates = client.list_templates()
        print("Templates disponíveis no Nessus:")
        for tpl in templates:
            print(f"  - name={tpl.get('name')} | title={tpl.get('title')} | uuid={tpl.get('uuid')}")
        return 0

    scans = client.list_scans()
    existing = find_scan_by_name(scans, args.name)

    if args.status:
        if not existing:
            print(f"Scan '{args.name}' não encontrado no Nessus.")
            return 1
        detail = client.get_scan(int(existing["id"]))
        status, counts = summarize_scan(detail)
        print(f"Scan '{args.name}' (id={existing['id']}): status={status}")
        print(
            f"Vulnerabilidades: Critical={counts['critical']}, High={counts['high']}, "
            f"Medium={counts['medium']}, Low={counts['low']}, Info={counts['info']}"
        )
        return 0

    templates = client.list_templates()
    tpl = select_template(templates, args.template)
    tpl_uuid = str(tpl["uuid"])
    tpl_name = str(tpl.get("name", ""))
    settings = build_scan_settings(
        name=args.name,
        target_url=args.target,
        template_name=tpl_name,
        schedule=args.schedule,
        timezone=args.timezone,
    )

    if existing:
        scan_id = int(existing["id"])
        client.update_scan(scan_id, tpl_uuid, settings)
        print(f"[Nessus] Scan atualizado: '{args.name}' (id={scan_id}, template={tpl_name})")
    else:
        created = client.create_scan(tpl_uuid, settings)
        scan_obj = created.get("scan") or created
        scan_id = int(scan_obj["id"])
        print(f"[Nessus] Scan criado: '{args.name}' (id={scan_id}, template={tpl_name})")

    if args.launch:
        client.launch_scan(scan_id)
        print(f"[Nessus] Scan {scan_id} iniciado!")

    if args.wait:
        wait_for_scan(client, scan_id)

    if args.export:
        out_path = export_report(client, scan_id, args.export, Path(args.output_dir))
        print(f"[Nessus] Relatório exportado para: {out_path}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
