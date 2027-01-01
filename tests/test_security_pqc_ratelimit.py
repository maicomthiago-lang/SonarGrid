import os
import secrets
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

import auth  # noqa: E402
import quantum_crypto as qc  # noqa: E402
import ratelimit as rl  # noqa: E402
import database as db  # noqa: E402


class TestSecurityPqcAndRateLimit(unittest.TestCase):
    def setUp(self):
        rl.reset_memory_limits()
        os.environ["SONARGRID_TRUST_PROXY_HEADERS"] = "true"
        db.DB_PATH = Path(tempfile.mkdtemp(prefix="sonargrid_security_test_")) / "test.db"
        db._PG_MAX_IDLE_SECONDS = float(os.environ.get("SONARGRID_PG_MAX_IDLE", "240"))
        db.init_db()

    def test_auth_rate_limit_blocks_after_limit(self):
        ip = "203.0.113.10"
        for i in range(rl.AUTH_LIMIT):
            allowed, limit, remaining, retry, tier = rl.check_rate_limit("/api/auth/login", ip)
            self.assertTrue(allowed)
            self.assertEqual(limit, rl.AUTH_LIMIT)
            self.assertEqual(tier, "auth")
            self.assertEqual(remaining, rl.AUTH_LIMIT - (i + 1))
        allowed, limit, remaining, retry, tier = rl.check_rate_limit("/api/auth/login", ip)
        self.assertFalse(allowed)
        self.assertEqual(remaining, 0)
        self.assertGreater(retry, 0)
        self.assertEqual(tier, "auth")

    def test_webhooks_are_exempt_from_rate_limit(self):
        ip = "198.51.100.5"
        for _ in range(25):
            allowed, _, _, _, tier = rl.check_rate_limit("/api/webhooks/stripe", ip)
            self.assertTrue(allowed)
            self.assertEqual(tier, "exempt")
            allowed2, _, _, _, tier2 = rl.check_rate_limit("/api/webhooks/asaas", ip)
            self.assertTrue(allowed2)
            self.assertEqual(tier2, "exempt")

    def test_extract_client_ip_prefers_x_real_ip_and_first_xff(self):
        self.assertEqual(
            rl.extract_client_ip({"x-real-ip": "1.2.3.4", "x-forwarded-for": "5.6.7.8, 9.9.9.9"}),
            "1.2.3.4",
        )
        self.assertEqual(
            rl.extract_client_ip({"x-forwarded-for": "5.6.7.8, 9.9.9.9"}),
            "5.6.7.8",
        )

    def test_aes256_gcm_quantum_safe_roundtrip(self):
        old = os.environ.get("QUANTUM_MASTER_AES256_KEY")
        os.environ["QUANTUM_MASTER_AES256_KEY"] = secrets.token_hex(32)
        try:
            secret_text = "sg_tenant_api_key_super_secret_2026"
            enc = qc.encrypt_quantum_safe(secret_text)
            self.assertTrue(enc.startswith(qc.AES256_PREFIX))
            self.assertNotIn(secret_text, enc)
            dec = qc.decrypt_quantum_safe(enc)
            self.assertEqual(dec, secret_text)
            # Tampered ciphertext must fail authentication
            with self.assertRaises(Exception):
                qc.decrypt_quantum_safe(enc[:-2] + ("AA" if not enc.endswith("AA") else "BB"))
        finally:
            if old is None:
                os.environ.pop("QUANTUM_MASTER_AES256_KEY", None)
            else:
                os.environ["QUANTUM_MASTER_AES256_KEY"] = old

    def test_quantum_hashes_and_hs512_session_tokens(self):
        self.assertEqual(len(qc.quantum_hash_sha384("sonargrid")), 96)
        self.assertEqual(len(qc.quantum_hash_sha512("sonargrid")), 128)
        old_cache = auth._secret_cache
        auth._secret_cache = secrets.token_bytes(64)
        try:
            token = auth.create_session_token("admin", role="superadmin", tenant_id="default")
            self.assertTrue(token.startswith("hs512."))
            info = auth.validate_session_info(token)
            self.assertIsNotNone(info)
            self.assertEqual(info["username"], "admin")
        finally:
            auth._secret_cache = old_cache


if __name__ == "__main__":
    unittest.main()
