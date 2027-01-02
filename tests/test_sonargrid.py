"""
Suíte automatizada de testes do SonarGrid (zero dependências externas além de FastAPI/stdlib).
Executar com: python3 -m unittest discover -s tests -v
"""

import asyncio
import hashlib
import hmac
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlsplit

ROOT_DIR = Path(__file__).resolve().parent.parent
SERVER_DIR = ROOT_DIR / "server"
AGENT_DIR = ROOT_DIR / "agent"
for p in (str(SERVER_DIR), str(AGENT_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

# Isola banco SQLite temporário antes de importar módulos do servidor
_TMP_DIR = tempfile.mkdtemp(prefix="sonargrid_test_")
os.environ["SONARGRID_DB_PATH"] = os.path.join(_TMP_DIR, "test.db")
for _k in ("SONARGRID_DATABASE_URL", "DATABASE_URL", "POSTGRES_URL", "POSTGRES_URL_NON_POOLING", "POSTGRES_PRISMA_URL"):
    os.environ.pop(_k, None)

import agent as sg_agent  # noqa: E402
import auth  # noqa: E402
import billing  # noqa: E402
import database as db  # noqa: E402
import main as server_main  # noqa: E402


def asgi_request(
    method: str,
    path: str,
    body: Optional[Any] = None,
    headers: Optional[Dict[str, str]] = None,
    cookies: Optional[Dict[str, str]] = None,
) -> Tuple[int, Dict[str, str], Any]:
    """Executa uma requisição HTTP diretamente contra a aplicação ASGI FastAPI."""
    parsed = urlsplit(path)
    raw_body = b""
    req_headers: List[Tuple[bytes, bytes]] = [(b"host", b"sonargrid-agent.vercel.app")]
    if body is not None:
        raw_body = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        req_headers.append((b"content-type", b"application/json"))
        req_headers.append((b"content-length", str(len(raw_body)).encode("ascii")))
    if cookies:
        cookie_str = "; ".join(f"{k}={v}" for k, v in cookies.items())
        req_headers.append((b"cookie", cookie_str.encode("utf-8")))
    for k, v in (headers or {}).items():
        req_headers.append((k.lower().encode("latin-1"), v.encode("latin-1")))

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method.upper(),
        "scheme": "https",
        "path": parsed.path,
        "raw_path": parsed.path.encode("utf-8"),
        "query_string": parsed.query.encode("utf-8"),
        "headers": req_headers,
        "client": ("127.0.0.1", 54321),
        "server": ("sonargrid-agent.vercel.app", 443),
    }

    sent = False
    status_code = 500
    resp_headers: Dict[str, str] = {}
    chunks: List[bytes] = []

    async def receive() -> Dict[str, Any]:
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": raw_body, "more_body": False}
        return {"type": "http.disconnect"}

    async def send(message: Dict[str, Any]) -> None:
        nonlocal status_code
        if message["type"] == "http.response.start":
            status_code = int(message["status"])
            for hk, hv in message.get("headers", []):
                k_str = hk.decode("latin-1").lower()
                v_str = hv.decode("latin-1")
                resp_headers[k_str] = f"{resp_headers[k_str]}, {v_str}" if k_str in resp_headers else v_str
        elif message["type"] == "http.response.body":
            chunks.append(message.get("body", b""))

    asyncio.run(server_main.app(scope, receive, send))
    full = b"".join(chunks)
    try:
        parsed_json = json.loads(full.decode("utf-8")) if full else {}
    except Exception:
        parsed_json = full.decode("utf-8", errors="replace")
    return status_code, resp_headers, parsed_json


def _extract_cookie(headers: Dict[str, str], name: str) -> str:
    sc = headers.get("set-cookie", "")
    for part in sc.split(";"):
        part = part.strip()
        if part.startswith(f"{name}="):
            return part.split("=", 1)[1]
    return ""


class SonarGridTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        import ratelimit as _rl
        _rl.reset_memory_limits()
        billing.invalidate_subscription_cache()
        self.db_file = Path(tempfile.mkdtemp(prefix="sg_case_")) / "case.db"
        db.DB_PATH = self.db_file
        db._HOST_LIST_COLS_CACHE.clear()
        db.init_db()
        auth._invalidate_auth_cache()
        auth._secret_cache = None
        auth._failures.clear()
        billing.invalidate_subscription_cache()
        server_main._AGENT_TOKEN_CACHE["value"] = None
        # Testes funcionais rodam sem login; os de autenticação religam a proteção
        os.environ["SONARGRID_AUTH_DISABLED"] = "1"
        self.addCleanup(os.environ.pop, "SONARGRID_AUTH_DISABLED", None)

    def test_sql_pg_translation_escapes_percent_and_or_ignore(self) -> None:
        sql = "INSERT OR IGNORE INTO hosts (id, hostname) VALUES (?, ?) -- LIKE 'disc-%'"
        translated = db._translate_sql_to_pg(sql, escape_percent=True)
        self.assertIn("%s, %s", translated)
        self.assertIn("disc-%%", translated)
        self.assertTrue(translated.endswith("ON CONFLICT DO NOTHING"))

    def test_console_auth_setup_login_and_session_invalidation(self) -> None:
        os.environ.pop("SONARGRID_AUTH_DISABLED", None)
        # Antes de configurar senha: setup_required=True, enforced=False
        code, hdrs, st = asgi_request("GET", "/api/auth/status")
        self.assertEqual(code, 200)
        self.assertTrue(st["setup_required"])
        self.assertTrue(st["enforced"])
        code, _, _ = asgi_request("GET", "/api/settings")
        self.assertEqual(code, 401)
        self.assertEqual(hdrs.get("x-frame-options"), "DENY")
        self.assertEqual(hdrs.get("x-content-type-options"), "nosniff")

        # Setup com token errado é bloqueado (403)
        code, _, _ = asgi_request(
            "POST",
            "/api/auth/setup",
            {"username": "admin", "password": "StrongPassword123!", "agent_token": "errado"},
        )
        self.assertEqual(code, 403)

        # Setup com token real ativa proteção imediatamente
        real_token = db.get_agent_token()
        code, setup_hdrs, res = asgi_request(
            "POST",
            "/api/auth/setup",
            {"username": "admin", "password": "StrongPassword123!", "agent_token": real_token},
        )
        self.assertEqual(code, 200)
        self.assertTrue(res["ok"])
        sess = _extract_cookie(setup_hdrs, auth.SESSION_COOKIE)
        self.assertTrue(sess)

        # Agora chamadas sem cookie recebem 401 AUTH_REQUIRED
        code, _, err = asgi_request("GET", "/api/hosts")
        self.assertEqual(code, 401)
        self.assertEqual(err.get("code"), "AUTH_REQUIRED")

        # Com cookie de sessão válido, /api/hosts retorna 200
        code, _, ok_hosts = asgi_request("GET", "/api/hosts", cookies={auth.SESSION_COOKIE: sess})
        self.assertEqual(code, 200)
        self.assertIn("hosts", ok_hosts)

        # Alterar senha invalida o token de sessão anterior
        code, chg_hdrs, _ = asgi_request(
            "POST",
            "/api/auth/change-password",
            {"current_password": "StrongPassword123!", "new_password": "NewStrongPassword456!"},
            cookies={auth.SESSION_COOKIE: sess},
        )
        self.assertEqual(code, 200)
        new_sess = _extract_cookie(chg_hdrs, auth.SESSION_COOKIE)
        code_old, _, _ = asgi_request("GET", "/api/hosts", cookies={auth.SESSION_COOKIE: sess})
        self.assertEqual(code_old, 401)
        code_new, _, _ = asgi_request("GET", "/api/hosts", cookies={auth.SESSION_COOKIE: new_sess})
        self.assertEqual(code_new, 200)

    def test_heartbeat_deduplicates_discovered_host_and_omits_heavy_inventory_in_list(self) -> None:
        token = db.get_agent_token()
        now = time.time()
        with db.get_conn() as conn:
            conn.execute(
                "INSERT INTO discovery_results (ip_address, hostname, mac_address, discovered_at) VALUES (?, ?, ?, ?)",
                ("192.168.1.50", "Acer-Nitro5", "aa:bb:cc:dd:ee:ff", now),
            )
            conn.execute(
                "INSERT INTO hosts (id, hostname, ip_address, mac_address, alias, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)",
                ("disc-aabbccddeeff", "Acer-Nitro5", "192.168.1.50", "aa:bb:cc:dd:ee:ff", "Notebook Lab", now, now),
            )

        # Sem token -> 401
        code, _, _ = asgi_request("POST", "/api/agent/heartbeat", {"host_id": "acer-1", "hostname": "Acer-Nitro5"})
        self.assertEqual(code, 401)

        # Com token -> correlaciona disc-*, preserva alias manual e grava inventário
        hb_payload = {
            "host_id": "acer-nitro5-aabbccddeeff",
            "hostname": "Acer-Nitro5",
            "ip_address": "192.168.1.50",
            "mac_address": "aa:bb:cc:dd:ee:ff",
            "os_name": "Windows",
            "os_version": "11",
            "agent_version": "3.4.2",
            "cpu_pct": 18.5,
            "ram_pct": 42.0,
            "disk_pct": 55.0,
            "inventory": {"software": [{"name": "Python 3.12", "version": "3.12.0"}]},
        }
        code, _, hb_res = asgi_request(
            "POST",
            "/api/agent/heartbeat",
            hb_payload,
            headers={"X-Agent-Token": token},
        )
        self.assertEqual(code, 200)
        self.assertTrue(hb_res["ok"])

        hosts = db.list_hosts()
        self.assertEqual(len(hosts), 1)
        self.assertEqual(hosts[0]["id"], "acer-nitro5-aabbccddeeff")
        self.assertEqual(hosts[0]["alias"], "Notebook Lab")
        self.assertNotIn("inventory", hosts[0])

        full_host = db.get_host("acer-nitro5-aabbccddeeff")
        self.assertIsNotNone(full_host)
        assert full_host is not None
        self.assertEqual(len(full_host["inventory"]["software"]), 1)

    def test_clear_discovery_preserves_agents_and_edited_assets(self) -> None:
        now = time.time()
        with db.get_conn() as conn:
            conn.execute(
                "INSERT INTO discovery_results (ip_address, hostname, discovered_at) VALUES ('192.168.1.10', 'sw1', ?), ('192.168.1.11', 'rt1', ?)",
                (now, now),
            )
            conn.execute(
                "INSERT INTO hosts (id, hostname, ip_address, agent_version, first_seen, last_seen) VALUES ('agent-real', 'PC1', '192.168.1.5', '3.4.2', ?, ?)",
                (now, now),
            )
            conn.execute(
                "INSERT INTO hosts (id, hostname, ip_address, first_seen, last_seen) VALUES ('disc-temp', 'sw1', '192.168.1.10', ?, ?)",
                (now, now),
            )
            conn.execute(
                "INSERT INTO hosts (id, hostname, ip_address, patrimonio, first_seen, last_seen) VALUES ('disc-edited', 'rt1', '192.168.1.11', 'PAT-001', ?, ?)",
                (now, now),
            )

        res = db.clear_discovery_results(also_remove_disc_hosts=True)
        self.assertEqual(res["removed_discovery"], 2)
        self.assertEqual(res["removed_disc_hosts"], 1)
        ids = sorted(h["id"] for h in db.list_hosts())
        self.assertEqual(ids, ["agent-real", "disc-edited"])

    def test_unsigned_webhooks_rejected_and_stripe_replay_blocked(self) -> None:
        code, _, _ = asgi_request(
            "POST",
            "/api/webhooks/payments?gateway=asaas",
            {"event": "PAYMENT_CONFIRMED", "payment": {"id": "pay_1"}},
        )
        self.assertEqual(code, 401)

        secret = "whsec_test_secret"
        raw = b'{"id":"evt_1","type":"invoice.paid"}'
        old_ts = int(time.time()) - 900
        old_sig = hmac.new(secret.encode(), f"{old_ts}.".encode() + raw, hashlib.sha256).hexdigest()
        self.assertFalse(billing.verify_stripe_signature(raw, f"t={old_ts},v1={old_sig}", secret))

        fresh_ts = int(time.time())
        fresh_sig = hmac.new(secret.encode(), f"{fresh_ts}.".encode() + raw, hashlib.sha256).hexdigest()
        self.assertTrue(billing.verify_stripe_signature(raw, f"t={fresh_ts},v1={fresh_sig}", secret))

    def test_agent_preview_url_normalization_and_rfc1918_guard(self) -> None:
        self.assertEqual(
            sg_agent._normalize_server_url("https://sonargrid-agent-3lduddo5u-maicomthiago-2828.vercel.app/"),
            "https://sonargrid-agent.vercel.app",
        )
        self.assertEqual(
            sg_agent._normalize_server_url("http://192.168.1.10:8000/"),
            "http://192.168.1.10:8000",
        )
        self.assertEqual(sg_agent._parse_semver_tuple("3.4.2-android"), (3, 4, 2))
        with self.assertRaises(ValueError):
            sg_agent._expand_private_targets("8.8.8.0/24")

    def test_reinstalled_agent_updates_existing_row_version_in_place(self) -> None:
        token = db.get_agent_token()
        # Heartbeat inicial na v3.3.2-android
        code1, _, _ = asgi_request(
            "POST",
            "/api/agent/heartbeat",
            {
                "host_id": "2306epn60g-old111111111",
                "hostname": "Xiaomi-2306EPN60G",
                "ip_address": "10.129.56.252",
                "mac_address": "02:00:00:00:00:00",
                "os_name": "Android",
                "agent_version": "3.3.2-android",
            },
            headers={"X-Agent-Token": token},
        )
        self.assertEqual(code1, 200)

        # Reinstalação do APK gera novo host_id, mas deve atualizar o mesmo registro para 3.4.3-android
        code2, _, res2 = asgi_request(
            "POST",
            "/api/agent/heartbeat",
            {
                "host_id": "2306epn60g-new222222222",
                "hostname": "Xiaomi-2306EPN60G",
                "ip_address": "10.129.56.253",
                "mac_address": "02:00:00:00:00:00",
                "os_name": "Android",
                "agent_version": "3.4.3-android",
            },
            headers={"X-Agent-Token": token},
        )
        self.assertEqual(code2, 200)
        self.assertEqual(res2["host_id"], "2306epn60g-old111111111")

        hosts = db.list_hosts()
        self.assertEqual(len(hosts), 1)
        self.assertEqual(hosts[0]["agent_version"], "3.4.3-android")

    def test_tenant_isolation_and_owner_admin_guards(self) -> None:
        os.environ.pop("SONARGRID_AUTH_DISABLED", None)
        master_token = db.get_agent_token()
        # Configura senha do dono (superadmin)
        code, hdrs, _ = asgi_request(
            "POST",
            "/api/auth/setup",
            {"username": "owner", "password": "OwnerPassword123!", "agent_token": master_token},
        )
        self.assertEqual(code, 200)
        owner_cookie = hdrs["set-cookie"].split(";", 1)[0]

        # Dono cria dois tenants com schema isolado, licença e usuários próprios
        code, _, res_a = asgi_request(
            "POST",
            "/api/admin/tenants",
            {
                "name": "Cliente Alpha",
                "slug": "alpha",
                "plan_id": "trial",
                "status": "active",
                "period_days": 30,
                "db_mode": "dedicated_schema",
                "admin_username": "alpha_admin",
                "admin_password": "AlphaPassword123!",
            },
            headers={"Cookie": owner_cookie},
        )
        self.assertEqual(code, 200)
        tok_a = res_a["tenant"]["agent_token"]
        lic_a = res_a["tenant"]["license_token"]
        self.assertTrue(lic_a.startswith("SG-LIC-"))

        code, _, res_b = asgi_request(
            "POST",
            "/api/admin/tenants",
            {
                "name": "Cliente Beta",
                "slug": "beta",
                "plan_id": "trial",
                "status": "active",
                "period_days": 30,
                "db_mode": "dedicated_schema",
                "admin_username": "beta_admin",
                "admin_password": "BetaPassword123!",
            },
            headers={"Cookie": owner_cookie},
        )
        self.assertEqual(code, 200)
        tok_b = res_b["tenant"]["agent_token"]

        # Verifica licença pública
        code, _, ver = asgi_request("GET", f"/api/license/verify?token={lic_a}")
        self.assertEqual(code, 200)
        self.assertTrue(ver["valid"])
        self.assertEqual(ver["slug"], "alpha")

        # Agente do tenant A e agente do tenant B enviam heartbeats
        code, _, _ = asgi_request(
            "POST",
            "/api/agent/heartbeat",
            {"host_id": "host-alpha-1", "hostname": "PC-ALPHA", "ip_address": "10.0.1.10"},
            headers={"X-Agent-Token": tok_a},
        )
        self.assertEqual(code, 200)
        code, _, _ = asgi_request(
            "POST",
            "/api/agent/heartbeat",
            {"host_id": "host-beta-1", "hostname": "PC-BETA", "ip_address": "10.0.2.10"},
            headers={"X-Agent-Token": tok_b},
        )
        self.assertEqual(code, 200)

        # Login do cliente Alpha
        code, hdrs_a, login_a = asgi_request(
            "POST",
            "/api/auth/login",
            {"username": "alpha_admin", "password": "AlphaPassword123!"},
        )
        self.assertEqual(code, 200)
        self.assertFalse(login_a["is_superadmin"])
        cookie_a = hdrs_a["set-cookie"].split(";", 1)[0]

        # Alpha vê apenas o próprio host em /api/hosts e /api/overview
        code, _, hosts_a = asgi_request("GET", "/api/hosts", headers={"Cookie": cookie_a})
        self.assertEqual(code, 200)
        self.assertEqual([h["id"] for h in hosts_a["hosts"]], ["host-alpha-1"])

        code, _, ov_a = asgi_request("GET", "/api/overview", headers={"Cookie": cookie_a})
        self.assertEqual(code, 200)
        self.assertEqual(ov_a["hosts_total"], 1)

        # GET /api/tasks não deve dar 403 no login do tenant_admin (deve retornar lista vazia)
        code, _, tasks_a = asgi_request("GET", "/api/tasks", headers={"Cookie": cookie_a})
        self.assertEqual(code, 200)
        self.assertEqual(tasks_a["tasks"], [])

        # Alpha NÃO acessa host de Beta (404)
        for method, path in (
            ("GET", "/api/hosts/host-beta-1"),
            ("PATCH", "/api/hosts/host-beta-1"),
            ("DELETE", "/api/hosts/host-beta-1"),
            ("GET", "/api/hosts/host-beta-1/softwares"),
        ):
            code, _, _ = asgi_request(method, path, {} if method == "PATCH" else None, headers={"Cookie": cookie_a})
            self.assertEqual(code, 404, f"{method} {path} should be 404 for tenant A")

        # Alpha NÃO acessa rotas de admin/billing/rotação/discovery (403)
        for method, path, body in (
            ("GET", "/api/admin/overview", None),
            ("GET", "/api/admin/tenants", None),
            ("POST", "/api/billing/change-plan", {"plan_id": "trial"}),
            ("POST", "/api/settings/rotate-token", {}),
            ("POST", "/api/agent/update-settings", {"auto_update_enabled": False}),
            ("POST", "/api/agent/trigger-update", {}),
            ("DELETE", "/api/discovery", None),
            ("POST", "/api/hosts/deduplicate", {}),
        ):
            code, _, _ = asgi_request(method, path, body, headers={"Cookie": cookie_a})
            self.assertEqual(code, 403, f"{method} {path} should be 403 for tenant A")

        # Alpha recebe apenas o PRÓPRIO agent_token em /api/settings
        code, _, set_a = asgi_request("GET", "/api/settings", headers={"Cookie": cookie_a})
        self.assertEqual(code, 200)
        self.assertEqual(set_a["agent_token"], tok_a)
        self.assertNotEqual(set_a["agent_token"], master_token)

        # Dono vê ambos os hosts
        code, _, owner_hosts = asgi_request("GET", "/api/hosts", headers={"Cookie": owner_cookie})
        self.assertEqual(code, 200)
        self.assertEqual(sorted(h["id"] for h in owner_hosts["hosts"]), ["host-alpha-1", "host-beta-1"])

        # Discovery isolado por tenant: agente de Alpha reporta dispositivo LAN
        code, _, disc_post = asgi_request(
            "POST",
            "/api/agent/discovery",
            {
                "host_id": "host-alpha-1",
                "subnet": "10.0.1.0/24",
                "devices": [{"ip_address": "10.0.1.50", "hostname": "PRINTER-ALPHA", "open_ports": [9100]}],
            },
            headers={"X-Agent-Token": tok_a},
        )
        self.assertEqual(code, 200)
        self.assertEqual(disc_post["received"], 1)

        # Alpha enxerga PRINTER-ALPHA em GET /api/discovery
        code, _, disc_a = asgi_request("GET", "/api/discovery", headers={"Cookie": cookie_a})
        self.assertEqual(code, 200)
        self.assertEqual([d["ip_address"] for d in disc_a["results"]], ["10.0.1.50"])

        # Beta NÃO enxerga PRINTER-ALPHA
        code, hdrs_b, _ = asgi_request(
            "POST",
            "/api/auth/login",
            {"username": "beta_admin", "password": "BetaPassword123!"},
        )
        self.assertEqual(code, 200)
        cookie_b = hdrs_b["set-cookie"].split(";", 1)[0]
        code, _, disc_b = asgi_request("GET", "/api/discovery", headers={"Cookie": cookie_b})
        self.assertEqual(code, 200)
        self.assertEqual(disc_b["results"], [])

    def test_windows_ota_launcher_uses_clean_cmd_file_without_escaped_quotes(self) -> None:
        from unittest import mock
        import subprocess as _sp

        state_dir = Path(tempfile.mkdtemp(prefix="sg_ota_"))
        msi_path = state_dir / "SonarGridAgent-3.4.18.msi"
        msi_path.write_bytes(b"fake-msi")

        # 1) Caminho preferencial via tarefa independente SonarGridAgentOTA
        run_calls = []

        def fake_run(argv, **kwargs):
            run_calls.append(argv)
            m = mock.MagicMock()
            m.returncode = 0
            return m

        with mock.patch.object(sg_agent.subprocess, "run", side_effect=fake_run), \
             mock.patch.object(sg_agent.subprocess, "Popen") as mock_popen:
            ok = sg_agent._launch_msi_silent(msi_path, state_dir, "3.4.18")
            self.assertTrue(ok)
            self.assertEqual(len(run_calls), 2)
            self.assertIn("SonarGridAgentOTA", run_calls[0])
            self.assertIn("/Run", run_calls[1])
            mock_popen.assert_not_called()

        bat_path = state_dir / "run_ota_update.cmd"
        self.assertTrue(bat_path.exists())
        bat_text = bat_path.read_text(encoding="utf-8")
        self.assertIn("/i ", bat_text)
        self.assertIn("/qn /norestart REBOOT=ReallySuppress", bat_text)
        self.assertNotIn('\\"', bat_text)

        # 2) Fallback Popen quando schtasks falha: nunca deve gerar \" em list2cmdline
        popen_calls = []

        def fake_run_fail(argv, **kwargs):
            m = mock.MagicMock()
            m.returncode = 1
            return m

        def fake_popen(argv, **kwargs):
            popen_calls.append(argv)
            return mock.MagicMock()

        with mock.patch.object(sg_agent.subprocess, "run", side_effect=fake_run_fail), \
             mock.patch.object(sg_agent.subprocess, "Popen", side_effect=fake_popen):
            ok = sg_agent._launch_msi_silent(msi_path, state_dir, "3.4.18")
            self.assertTrue(ok)
            self.assertEqual(len(popen_calls), 1)
            rendered = _sp.list2cmdline(popen_calls[0])
            self.assertNotIn('\\"', rendered)
            self.assertTrue(popen_calls[0][2].endswith("run_ota_update.cmd"))

    def test_software_update_tasks_winget_scripts_and_agent_ota_routing(self) -> None:
        import vendor_versions

        # 1) execute_task bloqueia tarefas arbitrárias e executa upd_/updchk_
        blocked = sg_agent.execute_task({"id": "task_123", "command": "echo hi", "shell": "bash"})
        self.assertEqual(blocked["status"], "failed")
        self.assertIn("política de segurança", blocked["stderr"])

        allowed = sg_agent.execute_task({"id": "upd_abc123", "command": "echo ok_update", "shell": "bash"})
        self.assertEqual(allowed["status"], "success")
        self.assertIn("ok_update", allowed["stdout"])

        # 2) Scripts PowerShell winget para SYSTEM
        ps_id = vendor_versions.build_silent_winget_upgrade_ps("Google.Chrome", "Google Chrome")
        self.assertIn("Microsoft.DesktopAppInstaller_*_x64__8wekyb3d8bbwe", ps_id)
        self.assertIn("--include-unknown", ps_id)
        self.assertIn("-1978335189", ps_id)
        self.assertIn("-1978335212", ps_id)
        self.assertIn("install --id 'Google.Chrome'", ps_id)

        ps_name = vendor_versions.build_silent_winget_upgrade_ps("", "CustomApp 2.4.1 (x64)")
        self.assertIn("--name 'CustomApp 2.4.1 (x64)'", ps_name)
        self.assertIn("--name 'CustomApp'", ps_name)

        # 3) /api/updates/apply roteia SonarGrid Agent para OTA e avisa agente < v3.4.17
        now = time.time()
        with db.get_conn() as conn:
            conn.execute(
                "INSERT INTO hosts (id, hostname, os_name, agent_version, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)",
                ("win-old-1", "DESKTOP-6BR83EV", "Windows", "3.4.16", now, now),
            )
        code, _, res_ota = asgi_request(
            "POST",
            "/api/updates/apply",
            {"software_name": "SonarGrid Agent v3.4.16", "host_ids": ["win-old-1"]},
        )
        self.assertEqual(code, 200)
        self.assertEqual(res_ota["source"], "ota")
        self.assertTrue(float(db.get_setting("update_target_win-old-1", "0") or 0) > 0)

        code, _, res_sw = asgi_request(
            "POST",
            "/api/updates/apply",
            {"software_name": "Google Chrome", "host_ids": ["win-old-1"]},
        )
        self.assertEqual(code, 200)
        self.assertEqual(res_sw["queued"], 1)
        self.assertIn("v3.4.17+", res_sw["message"])

        # 4) Tarefas presas em running expiram automaticamente para timeout em list_tasks()
        stale_id = "upd_stale_001"
        db.create_task(stale_id, "win-old-1", "[Update] Google Chrome", "powershell", "echo test", timeout_seconds=300)
        with db.get_conn() as conn:
            conn.execute("UPDATE tasks SET status = 'running', started_at = ? WHERE id = ?", (now - 1500, stale_id))
        tasks = db.list_tasks(host_id="win-old-1", limit=10)
        stale_row = next(t for t in tasks if t["id"] == stale_id)
        self.assertEqual(stale_row["status"], "timeout")

    def test_windows_tray_script_ascii_left_click_menu_and_download_fallback(self) -> None:
        tray_path = ROOT_DIR / "installer" / "windows" / "sonargrid_tray.ps1"
        raw_bytes = tray_path.read_bytes()
        bad_bytes = [i for i, b in enumerate(raw_bytes) if b > 127]
        self.assertEqual(bad_bytes, [], f"Non-ASCII bytes found at positions: {bad_bytes[:10]}")

        text = raw_bytes.decode("ascii")
        # Verifica balanceamento basico de chaves e parenteses fora de comentarios
        in_block_comment = False
        brace_balance = 0
        paren_balance = 0
        for line in text.splitlines():
            stripped = line.strip()
            if stripped.startswith("<#"):
                in_block_comment = True
            if in_block_comment:
                if "#>" in stripped:
                    in_block_comment = False
                continue
            if stripped.startswith("#"):
                continue
            in_single = False
            in_double = False
            i = 0
            while i < len(line):
                ch = line[i]
                if ch == "`" and in_double:
                    i += 2
                    continue
                if ch == "'" and not in_double:
                    in_single = not in_single
                elif ch == '"' and not in_single:
                    in_double = not in_double
                elif not in_single and not in_double:
                    if ch == "#":
                        break
                    if ch == "{":
                        brace_balance += 1
                    elif ch == "}":
                        brace_balance -= 1
                    elif ch == "(":
                        paren_balance += 1
                    elif ch == ")":
                        paren_balance -= 1
                i += 1
        self.assertEqual(brace_balance, 0, f"Unbalanced braces: {brace_balance}")
        self.assertEqual(paren_balance, 0, f"Unbalanced parens: {paren_balance}")

        # Verifica abertura do menu no clique esquerdo
        for token in ("add_MouseUp", "MouseButtons]::Left", "ShowContextMenu"):
            self.assertIn(token, text)

        # Verifica opcao de download e fluxo nao-bloqueante / fallback navegador
        for token in (
            "$itemDownload",
            "Baixar instalador",
            "Trigger-DownloadInstaller",
            "DownloadFileTaskAsync",
            "Open-BrowserDownload",
            "/select,",
        ):
            self.assertIn(token, text)

        # Verifica deteccao de falha e destaque no balao/menu
        for token in (
            "Set-UpdateFailedState",
            "$script:lastUpdateFailed",
            "$script:balloonAction",
            '"download_msi"',
        ):
            self.assertIn(token, text)

        # Verifica hooks dos Add-ons (Help Desk, Pop-ups corporativos, Produtividade)
        for token in (
            "Load-AgentConfig",
            "$cfg.agent_token",
            "Show-SupportTicketDialog",
            "ticket_number",
            "Check-CorporatePopupMessages",
            "usage_metrics.json",
        ):
            self.assertIn(token, text)

        # Verifica que /download/SonarGridAgent.msi responde sem exigir cookie de autenticacao
        code, _, _ = asgi_request("GET", "/download/SonarGridAgent.msi")
        self.assertIn(code, (200, 302))

    def test_addons_one_click_activation_billing_and_all_seven_modules(self) -> None:
        os.environ.pop("SONARGRID_AUTH_DISABLED", None)
        import tenant_db

        master_token = db.get_agent_token()
        code, hdrs, _ = asgi_request(
            "POST",
            "/api/auth/setup",
            {"username": "owner", "password": "OwnerPassword123!", "agent_token": master_token},
        )
        self.assertEqual(code, 200)
        owner_cookie = hdrs["set-cookie"].split(";", 1)[0]

        # Cria tenant comercial ativo
        code, _, res_t = asgi_request(
            "POST",
            "/api/admin/tenants",
            {
                "name": "Acme Addons",
                "slug": "acme-addons",
                "plan_id": "pro_monthly",
                "status": "active",
                "period_days": 30,
                "db_mode": "dedicated_schema",
                "admin_username": "acme_admin",
                "admin_password": "AcmePassword123!",
            },
            headers={"Cookie": owner_cookie},
        )
        self.assertEqual(code, 200)
        tid = res_t["tenant"]["id"]
        tok_t = res_t["tenant"]["agent_token"]

        code, hdrs_t, _ = asgi_request(
            "POST",
            "/api/auth/login",
            {"username": "acme_admin", "password": "AcmePassword123!"},
        )
        self.assertEqual(code, 200)
        cookie_t = hdrs_t["set-cookie"].split(";", 1)[0]

        # 1) Catalogo tem exatamente os 8 add-ons (incluindo add-on 8 remote_access)
        code, _, cat_res = asgi_request("GET", "/api/admin/addons", headers={"Cookie": owner_cookie})
        self.assertEqual(code, 200)
        cat_ids = [c["id"] for c in cat_res["catalog"]]
        self.assertEqual(len(cat_ids), 8)
        self.assertIn("remote_access", cat_ids)

        # 2) Antes da ativacao, todas as rotas de add-ons retornam 403
        for path in (
            "/api/addons/compliance",
            "/api/addons/licenses",
            "/api/addons/tickets",
            "/api/addons/alerts",
            "/api/addons/custody",
            "/api/addons/endpoint-control",
            "/api/addons/productivity",
            "/api/addons/remote-access",
        ):
            code, _, _ = asgi_request("GET", path, headers={"Cookie": cookie_t})
            self.assertEqual(code, 403, f"Expected 403 before enabling for {path}")

        # 3) Ativacao em 1 clique + billing/MRR/licenca SG-LIC
        code, _, tog = asgi_request(
            "POST",
            f"/api/admin/tenants/{tid}/addons/security_compliance",
            {"enabled": True},
            headers={"Cookie": owner_cookie},
        )
        self.assertEqual(code, 200)
        self.assertIn("security_compliance", tog["enabled_ids"])
        self.assertEqual(tog["addons_monthly_cents"], 14900)

        code, _, ov = asgi_request("GET", "/api/admin/overview", headers={"Cookie": owner_cookie})
        self.assertEqual(code, 200)
        self.assertGreaterEqual(ov["addons_mrr_cents"], 14900)
        self.assertGreaterEqual(ov["total_active_addons"], 1)

        t_info = db.get_tenant(tid)
        lic_check = tenant_db.verify_license_token(t_info["license_token"])
        self.assertTrue(lic_check["valid"])
        self.assertIn("security_compliance", lic_check["addons"])

        # 4) Ativa todos os 8 em 1 clique (bulk)
        code, _, bulk = asgi_request(
            "POST",
            f"/api/admin/tenants/{tid}/addons-bulk",
            {"enabled": True},
            headers={"Cookie": owner_cookie},
        )
        self.assertEqual(code, 200)
        self.assertEqual(len(bulk["enabled_ids"]), 8)

        # Heartbeat com inventario para exercitar compliance, alertas, endpoints, produtividade e acesso remoto
        code, _, hb = asgi_request(
            "POST",
            "/api/agent/heartbeat",
            {
                "host_id": "acme-pc-01",
                "hostname": "ACME-NB-01",
                "ip_address": "10.10.0.15",
                "os_name": "Windows 11 Pro",
                "cpu_pct": 95.0,
                "ram_pct": 80.0,
                "disk_pct": 60.0,
                "logged_user": "maria.silva",
                "inventory": {
                    "antivirus": "",
                    "antivirus_status": "disabled",
                    "disks": [{"mountpoint": "C:", "type": "FIXED", "bitlocker": "off"}],
                    "installed_software": [{"name": "uTorrent 3.5", "version": "3.5"}],
                },
                "extra": {
                    "usage_metrics": {
                        "date": "2026-12-31",
                        "active_seconds": 3600,
                        "idle_seconds": 600,
                        "top_apps": {"chrome": 2400, "excel": 1200},
                    },
                    "remote_access": {
                        "rustdesk_id": "123456789",
                        "anydesk_id": "987654321",
                    },
                },
            },
            headers={"X-Agent-Token": tok_t},
        )
        self.assertEqual(code, 200)
        self.assertEqual(len(hb.get("addons") or []), 8)
        self.assertIn("endpoint_control", hb)

        # Add-on 1: Compliance LGPD
        code, _, comp = asgi_request("GET", "/api/addons/compliance", headers={"Cookie": cookie_t})
        self.assertEqual(code, 200)
        self.assertGreaterEqual(comp["summary"]["no_bitlocker"], 1)
        self.assertGreaterEqual(comp["summary"]["forbidden_software_hits"], 1)

        # Add-on 2: Licencas SAM
        code, _, lic = asgi_request(
            "POST",
            "/api/addons/licenses",
            {"software_name": "uTorrent", "seats_purchased": 1, "unit_cost_cents": 5000, "billing_cycle": "monthly"},
            headers={"Cookie": cookie_t},
        )
        self.assertEqual(code, 200)
        self.assertTrue(lic["ok"])

        # Add-on 3: Help Desk via agente (bandeja Windows) + alertas bidirecionais
        code, _, atk = asgi_request(
            "POST",
            "/api/agent/tickets",
            {"host_id": "acme-pc-01", "title": "Impressora sem rede", "priority": "high"},
            headers={"X-Agent-Token": tok_t},
        )
        self.assertEqual(code, 200)
        self.assertEqual(atk["ticket"]["source"], "agent_tray")
        self.assertEqual(atk["ticket"]["host_id"], "acme-pc-01")
        tk_id = atk["ticket"]["id"]

        code, _, tlist1 = asgi_request("GET", "/api/addons/tickets", headers={"Cookie": cookie_t})
        self.assertEqual(code, 200)
        self.assertEqual(tlist1["summary"]["unread_admin_count"], 1)

        # Admin abre o chamado -> marca como lido para admin
        code, _, tdet = asgi_request("GET", f"/api/addons/tickets/{tk_id}", headers={"Cookie": cookie_t})
        self.assertEqual(code, 200)
        self.assertFalse(tdet["unread_for_admin"])

        # Admin responde -> gera alerta para a bandeja do usuario
        code, _, adm_rep = asgi_request(
            "POST",
            f"/api/addons/tickets/{tk_id}/comments",
            {"body": "Pode reiniciar a impressora?"},
            headers={"Cookie": cookie_t},
        )
        self.assertEqual(code, 200)

        code, _, host_tks = asgi_request("GET", "/api/agent/tickets/acme-pc-01", headers={"X-Agent-Token": tok_t})
        self.assertEqual(code, 200)
        self.assertEqual(host_tks["unread_user_count"], 1)

        # Usuario responde pela bandeja -> alerta volta para o admin
        code, _, usr_rep = asgi_request(
            "POST",
            f"/api/agent/tickets/{tk_id}/comments",
            {"author": "Maria", "body": "Reiniciei e voltou a imprimir!"},
            headers={"X-Agent-Token": tok_t},
        )
        self.assertEqual(code, 200)
        self.assertFalse(usr_rep["ticket"]["unread_for_user"])
        self.assertTrue(usr_rep["ticket"]["unread_for_admin"])

        # Add-on 4: Alertas Proativos
        code, _, alerts = asgi_request("GET", "/api/addons/alerts", headers={"Cookie": cookie_t})
        self.assertEqual(code, 200)
        self.assertGreaterEqual(len(alerts["events"]), 1)

        # Add-on 5: Termo de Custodia Digital + pagina publica + assinatura POST form-urlencoded
        code, _, cst = asgi_request(
            "POST",
            "/api/addons/custody",
            {"host_id": "acme-pc-01", "term_type": "entrega", "employee_name": "Maria Silva", "employee_doc": "123.456.789-00"},
            headers={"Cookie": cookie_t},
        )
        self.assertEqual(code, 200)
        sign_token = cst["term"]["sign_token"]

        code, _, html_get = asgi_request("GET", f"/custody/{sign_token}")
        self.assertEqual(code, 200)
        self.assertIn("<form", str(html_get))
        self.assertNotIn("<script", str(html_get).lower())

        import addons as _addons
        signed = _addons.sign_custody_by_token(sign_token, "Maria Silva", "123.456.789-00", client_ip="10.10.0.15")
        self.assertEqual(signed["status"], "signed")
        self.assertTrue(len(signed["signature_hash"]) == 64)

        # Add-on 6: Controle de Endpoints + aplicacao local no agente
        code, _, pol = asgi_request(
            "POST",
            "/api/addons/endpoint-control/policies",
            {"scope_type": "tenant", "usb_storage": "block", "auto_shutdown_time": "23:30"},
            headers={"Cookie": cookie_t},
        )
        self.assertEqual(code, 200)
        code, _, pop = asgi_request(
            "POST",
            "/api/addons/endpoint-control/popup",
            {"title": "Manutencao", "body": "Salve seus arquivos.", "target_type": "all"},
            headers={"Cookie": cookie_t},
        )
        self.assertEqual(code, 200)

        code, _, hb2 = asgi_request(
            "POST",
            "/api/agent/heartbeat",
            {"host_id": "acme-pc-01", "hostname": "ACME-NB-01"},
            headers={"X-Agent-Token": tok_t},
        )
        self.assertEqual(code, 200)
        directives = hb2["endpoint_control"]
        self.assertEqual(directives["usb_storage"], "block")
        self.assertEqual(directives["auto_shutdown_time"], "23:30")
        self.assertGreaterEqual(len(directives["popup_messages"]), 1)

        tmp_state = Path(tempfile.mkdtemp(prefix="sg_ep_"))
        applied = sg_agent._apply_endpoint_control_directives(directives, tmp_state)
        self.assertTrue(applied["usb_changed"])
        self.assertGreaterEqual(applied["popups_added"], 1)
        self.assertTrue((tmp_state / "tray_messages.json").exists())

        # Add-on 7: Produtividade
        code, _, prod = asgi_request("GET", "/api/addons/productivity", headers={"Cookie": cookie_t})
        self.assertEqual(code, 200)
        self.assertGreaterEqual(prod["summary"]["total_active_seconds"], 3600)

        # Add-on 8: Acesso Remoto 1-Clique (RustDesk / AnyDesk)
        code, _, ra = asgi_request("GET", "/api/addons/remote-access", headers={"Cookie": cookie_t})
        self.assertEqual(code, 200)
        self.assertEqual(ra["summary"]["with_rustdesk"], 1)
        self.assertEqual(ra["summary"]["with_anydesk"], 1)
        code, _, conn_res = asgi_request(
            "POST",
            "/api/addons/remote-access/hosts/acme-pc-01/connect",
            {"provider": "rustdesk"},
            headers={"Cookie": cookie_t},
        )
        self.assertEqual(code, 200)
        self.assertEqual(conn_res["session"]["connect_uri"], "rustdesk://123456789")
        code, _, ra2 = asgi_request("GET", "/api/addons/remote-access", headers={"Cookie": cookie_t})
        self.assertEqual(code, 200)
        self.assertEqual(ra2["summary"]["total_sessions"], 1)


if __name__ == "__main__":
    unittest.main()
