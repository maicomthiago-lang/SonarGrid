import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import nessus_monitor as nm  # noqa: E402


class TestNessusMonitor(unittest.TestCase):
    def test_normalize_target_for_was_vs_network(self):
        self.assertEqual(
            nm.normalize_target_for_template("https://sonargrid-agent.vercel.app/", "was"),
            "https://sonargrid-agent.vercel.app/",
        )
        self.assertEqual(
            nm.normalize_target_for_template("https://sonargrid-agent.vercel.app/", "basic"),
            "sonargrid-agent.vercel.app",
        )
        self.assertEqual(
            nm.normalize_target_for_template("https://sonargrid-agent.vercel.app/", "web_app_tests"),
            "sonargrid-agent.vercel.app",
        )

    def test_select_template_preference_and_override(self):
        templates = [
            {"name": "advanced", "title": "Advanced Scan", "uuid": "u-adv"},
            {"name": "basic", "title": "Basic Network Scan", "uuid": "u-basic"},
            {"name": "was", "title": "Web Application Scan", "uuid": "u-was"},
        ]
        self.assertEqual(nm.select_template(templates)["uuid"], "u-was")
        self.assertEqual(nm.select_template(templates, "basic")["uuid"], "u-basic")
        self.assertEqual(nm.select_template(templates, "u-adv")["uuid"], "u-adv")

    def test_build_scan_settings_network_safe_defaults(self):
        settings = nm.build_scan_settings(
            name="SonarGrid - Web Monitor",
            target_url="https://sonargrid-agent.vercel.app/",
            template_name="basic",
            schedule="weekly",
        )
        self.assertEqual(settings["text_targets"], "sonargrid-agent.vercel.app")
        self.assertEqual(settings["portscan_range"], "443")
        self.assertEqual(settings["ping_the_remote_host"], "no")
        self.assertEqual(settings["scan_webapps"], "yes")
        self.assertTrue(settings["enabled"])
        self.assertEqual(settings["launch"], "WEEKLY")

    def test_summarize_scan(self):
        detail = {
            "info": {"status": "completed"},
            "vulnerabilities": [
                {"severity": 4, "count": 1},
                {"severity": 2, "count": 3},
                {"severity": 0, "count": 5},
            ],
        }
        status, counts = nm.summarize_scan(detail)
        self.assertEqual(status, "completed")
        self.assertEqual(counts, {"critical": 1, "high": 0, "medium": 3, "low": 0, "info": 5})

    @patch("nessus_monitor.NessusClient")
    def test_main_creates_and_launches_scan(self, mock_client_cls):
        client = MagicMock()
        mock_client_cls.return_value = client
        client.list_scans.return_value = []
        client.list_templates.return_value = [
            {"name": "basic", "title": "Basic Network Scan", "uuid": "u-basic"}
        ]
        client.create_scan.return_value = {"scan": {"id": 42}}

        rc = nm.main([
            "--access-key", "ak",
            "--secret-key", "sk",
            "--launch",
        ])
        self.assertEqual(rc, 0)
        client.create_scan.assert_called_once()
        client.launch_scan.assert_called_once_with(42)


if __name__ == "__main__":
    unittest.main()
