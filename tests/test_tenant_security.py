"""Regressões de segurança: isolamento entre clientes e troca de senha."""

import unittest

import test_sonargrid as base
from test_sonargrid import asgi_request, auth, billing, db, os


class TenantSecurityTests(unittest.TestCase):
    def setUp(self) -> None:
        base.SonarGridTestSuite.setUp(self)
        os.environ.pop("SONARGRID_AUTH_DISABLED", None)
        auth.set_admin_password("OwnerPassword123!", "owner")
        for slug in ("a", "b"):
            t = db.create_tenant(name=f"Cliente {slug}", slug=slug, agent_token=f"tok_{slug}_123456")
            db.create_tenant_user(f"user_{slug}", auth.hash_password("ClientPass123!"), t["id"])
            billing.change_plan(t["id"], next(p["id"] for p in billing.list_plans() if p["billing_cycle"] != "trial"))
        billing.invalidate_subscription_cache()

    def _login(self, user: str, password: str) -> dict:
        code, hdrs, _ = asgi_request("POST", "/api/auth/login", {"username": user, "password": password})
        self.assertEqual(code, 200)
        return {"Cookie": hdrs["set-cookie"].split(";", 1)[0]}

    def _beat(self, slug: str, host: str):
        return asgi_request(
            "POST", "/api/agent/heartbeat", {"host_id": host, "hostname": host},
            headers={"X-Agent-Token": f"tok_{slug}_123456"},
        )[0]

    def test_client_password_change_never_touches_owner(self) -> None:
        cookie = self._login("user_a", "ClientPass123!")
        code, hdrs, _ = asgi_request(
            "POST", "/api/auth/change-password",
            {"current_password": "ClientPass123!", "new_password": "OtherPass456!"}, headers=cookie,
        )
        self.assertEqual(code, 200)
        # A sessão antiga deixa de valer; a nova (emitida na troca) continua sem acesso de dono.
        self.assertEqual(asgi_request("GET", "/api/admin/tenants", headers=cookie)[0], 401)
        cookie = {"Cookie": hdrs["set-cookie"].split(";", 1)[0]}
        self.assertTrue(auth.check_credentials("owner", "OwnerPassword123!"))
        self.assertEqual(asgi_request("GET", "/api/admin/tenants", headers=cookie)[0], 403)
        self._login("user_a", "OtherPass456!")

    def test_agent_cannot_reach_another_tenant_host(self) -> None:
        self.assertEqual(self._beat("b", "pc-b"), 200)
        self.assertEqual(self._beat("a", "pc-b"), 403)
        code, _, _ = asgi_request("GET", "/api/agent/tasks/pc-b", headers={"X-Agent-Token": "tok_a_123456"})
        self.assertEqual(code, 403)

    def test_client_cannot_choose_update_source(self) -> None:
        cookie = self._login("user_a", "ClientPass123!")
        code, _, _ = asgi_request(
            "POST", "/api/updates/apply",
            {"software_name": "x", "source": "fileserver", "local_file": "https://evil.example/x.exe"},
            headers=cookie,
        )
        self.assertEqual(code, 403)

    def test_rotated_token_is_replaced_by_the_host_tenant_token_after_check(self) -> None:
        self.assertEqual(self._beat("b", "pc-b"), 200)
        tenant = db.get_host("pc-b")["tenant_id"]
        new = db.update_tenant(tenant, rotate_token=True)["agent_token"]

        def beat():
            return asgi_request(
                "POST", "/api/agent/heartbeat",
                {"host_id": "pc-b", "hostname": "pc-b", "agent_version": "99.0.0"},
                headers={"X-Agent-Token": "tok_b_123456"},
            )

        self.assertNotIn("token_sync", beat()[2])  # sem clique, nada é entregue
        cookie = self._login("owner", "OwnerPassword123!")
        asgi_request("POST", "/api/updates/check", {}, headers=cookie)
        self.assertEqual(beat()[2]["token_sync"]["token"], new)


if __name__ == "__main__":
    unittest.main()
