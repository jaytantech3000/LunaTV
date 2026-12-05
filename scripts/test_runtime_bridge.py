import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT_PATH = Path(__file__).resolve().parent / "runtime-bridge.py"
SPEC = importlib.util.spec_from_file_location("runtime_bridge", SCRIPT_PATH)
assert SPEC and SPEC.loader
runtime_bridge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runtime_bridge)


class RuntimeBridgeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.repo_root = Path(self.temp_dir.name)
        self.actions = {
            "ok-cmd": [sys.executable, "-c", "print('build ok')"],
            "fail-cmd": [sys.executable, "-c", "import sys; print('boom'); sys.exit(1)"],
        }
        self.daemon = runtime_bridge.RuntimeBridgeDaemon(
            repo_root=self.repo_root,
            actions=self.actions,
        )

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_write_status_creates_expected_fields(self) -> None:
        self.daemon.write_status()
        status_path = self.repo_root / ".runtime" / "status.json"
        self.assertTrue(status_path.is_file())
        data = json.loads(status_path.read_text(encoding="utf-8"))
        self.assertIn("updated_at", data)
        self.assertIn("pid", data)
        self.assertIn("version", data)
        self.assertTrue(data["services"][0]["running"])

    def test_failed_build_unlinks_reload_and_stays_running(self) -> None:
        reload_path = self.repo_root / ".runtime" / "RELOAD"
        reload_path.parent.mkdir(parents=True, exist_ok=True)
        reload_path.write_text(
            json.dumps({"action": "fail-cmd", "build": True, "restart": True, "reason": "test-fail"}),
            encoding="utf-8",
        )

        handled = self.daemon.handle_reload_trigger()
        self.assertTrue(handled)
        self.assertFalse(reload_path.exists())
        self.assertFalse(self.daemon.should_exit)

        result = json.loads(
            (self.repo_root / ".runtime" / "reload-result.json").read_text(encoding="utf-8")
        )
        self.assertFalse(result["ok"])
        self.assertEqual(result["build_rc"], 1)
        self.assertIn("boom", result["build_output"])

    def test_successful_build_records_result_and_sets_restart_flag(self) -> None:
        reload_path = self.repo_root / ".runtime" / "RELOAD"
        reload_path.parent.mkdir(parents=True, exist_ok=True)
        reload_path.write_text(
            json.dumps({"action": "ok-cmd", "build": True, "restart": True, "reason": "test-ok"}),
            encoding="utf-8",
        )

        handled = self.daemon.handle_reload_trigger()
        self.assertTrue(handled)
        self.assertFalse(reload_path.exists())
        self.assertTrue(self.daemon.should_exit)

        result = json.loads(
            (self.repo_root / ".runtime" / "reload-result.json").read_text(encoding="utf-8")
        )
        self.assertTrue(result["ok"])
        self.assertEqual(result["build_rc"], 0)
        self.assertIn("build ok", result["build_output"])


if __name__ == "__main__":
    unittest.main()
