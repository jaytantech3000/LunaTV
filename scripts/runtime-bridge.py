#!/usr/bin/env python3
"""
Repo-local .runtime/ bridge watcher for LunaTV.

Protocol files under <repo>/.runtime/ (gitignored):
  - status.json        : written atomically on startup and every ~30s
  - RELOAD             : trigger file written by the agent; unlinked immediately
  - reload-result.json : written atomically after handling RELOAD
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
RUNTIME_DIR_NAME = ".runtime"
STATUS_FILE_NAME = "status.json"
RELOAD_FILE_NAME = "RELOAD"
RESULT_FILE_NAME = "reload-result.json"

DEFAULT_ACTION = "verify"
ACTIONS: dict[str, list[str]] = {
    "verify": [
        "bash",
        "-lc",
        "cargo test --workspace && pnpm typecheck && pnpm test -- src/lib/online-vod-prefetch.test.ts src/lib/playback-rebuffer-guard.test.ts",
    ],
    "cargo-test": ["cargo", "test", "--workspace"],
    "cargo-check": ["cargo", "check", "--workspace"],
    "typecheck": ["pnpm", "typecheck"],
    "frontend-test": [
        "pnpm",
        "test",
        "--",
        "src/lib/online-vod-prefetch.test.ts",
        "src/lib/playback-rebuffer-guard.test.ts",
    ],
    "build-frontend": ["pnpm", "desktop:build:frontend"],
    "ci-status": ["gh", "run", "list", "-R", "jaytantech3000/LunaTV", "-L", "5"],
    "ci-view": ["gh", "run", "view", "-R", "jaytantech3000/LunaTV"],
    "push-desktop": ["git", "push", "origin", "desktop", "--tags"],
}


def build_enriched_env(base_env: dict[str, str] | None = None) -> dict[str, str]:
    env = dict(os.environ if base_env is None else base_env)
    home = Path.home()
    extra_dirs = [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        str(home / ".cargo" / "bin"),
        str(home / ".volta" / "bin"),
        str(home / ".fnm" / "current" / "bin"),
        str(home / ".local" / "share" / "pnpm"),
        str(home / "Library" / "pnpm"),
    ]
    nvm_bins = sorted(glob.glob(str(home / ".nvm" / "versions" / "node" / "*" / "bin")))
    if nvm_bins:
        extra_dirs.append(nvm_bins[-1])

    existing = [p for p in env.get("PATH", "").split(os.pathsep) if p]
    merged: list[str] = []
    for path_item in extra_dirs + existing:
        if path_item and path_item not in merged:
            merged.append(path_item)
    env["PATH"] = os.pathsep.join(merged)
    return env


def atomic_write_json(target_path: Path, payload: dict[str, Any]) -> None:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{target_path.name}.tmp.",
        dir=str(target_path.parent),
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, target_path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def current_repo_version(repo_root: Path) -> str:
    try:
        sha = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=str(repo_root),
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=5,
        ).strip()
        status_out = subprocess.check_output(
            ["git", "status", "--porcelain"],
            cwd=str(repo_root),
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=5,
        )
        dirty_count = len([line for line in status_out.splitlines() if line.strip()])
        return f"{sha}-dirty({dirty_count})" if dirty_count else sha
    except Exception:
        return "unknown"


class RuntimeBridgeDaemon:
    def __init__(
        self,
        repo_root: Path = REPO_ROOT,
        actions: dict[str, list[str]] | None = None,
    ) -> None:
        self.repo_root = repo_root
        self.runtime_dir = repo_root / RUNTIME_DIR_NAME
        self.status_path = self.runtime_dir / STATUS_FILE_NAME
        self.reload_path = self.runtime_dir / RELOAD_FILE_NAME
        self.result_path = self.runtime_dir / RESULT_FILE_NAME
        self.actions = actions if actions is not None else ACTIONS
        self.recent_logs: deque[str] = deque(maxlen=20)
        self.last_action_ok: bool | None = None
        self.should_exit = False

    def log(self, message: str) -> None:
        stamp = datetime.now().strftime("%H:%M:%S")
        line = f"[{stamp}] {message}"
        self.recent_logs.append(line)
        print(line, flush=True)

    def write_status(self) -> None:
        try:
            now_utc = datetime.now(timezone.utc)
            payload = {
                "updated_at": now_utc.isoformat(),
                "updated_local": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                "pid": os.getpid(),
                "version": current_repo_version(self.repo_root),
                "services": [
                    {
                        "name": "runtime-bridge",
                        "pid": os.getpid(),
                        "running": True,
                    }
                ],
                "available_actions": sorted(self.actions.keys()),
                "last_action_ok": self.last_action_ok,
                "recent_logs": list(self.recent_logs),
            }
            atomic_write_json(self.status_path, payload)
        except Exception as error:
            print(f"failed to write status.json: {error}", file=sys.stderr, flush=True)

    def handle_reload_trigger(self) -> bool:
        if not self.reload_path.exists():
            return False

        raw_trigger = ""
        try:
            raw_trigger = self.reload_path.read_text(encoding="utf-8").strip()
        except Exception:
            raw_trigger = ""
        finally:
            try:
                self.reload_path.unlink(missing_ok=True)
            except OSError:
                pass

        trigger: dict[str, Any] = {}
        if raw_trigger:
            try:
                parsed = json.loads(raw_trigger)
                if isinstance(parsed, dict):
                    trigger = parsed
            except json.JSONDecodeError:
                trigger = {"reason": raw_trigger}

        reason = str(trigger.get("reason") or "manual-trigger")
        action = str(trigger.get("action") or DEFAULT_ACTION)
        do_build = bool(trigger.get("build", True))
        do_restart = bool(trigger.get("restart", False))
        previous_version = current_repo_version(self.repo_root)

        self.log(f"received RELOAD (action={action}, build={do_build}, reason={reason})")

        build_rc = 0
        build_output = ""
        ok = True

        if do_build:
            raw_tag = trigger.get("tag")
            raw_run_id = trigger.get("run_id")
            if action == "push-desktop" and isinstance(raw_tag, str) and raw_tag.strip():
                cmd = ["git", "push", "origin", "desktop", raw_tag.strip()]
            elif action == "ci-view" and raw_run_id is not None:
                cmd = ["gh", "run", "view", "-R", "jaytantech3000/LunaTV", str(raw_run_id).strip()]
                if trigger.get("log_failed"):
                    cmd.append("--log-failed")
            else:
                cmd = self.actions.get(action)
            if not cmd:
                ok = False
                build_rc = 2
                build_output = f"Unknown action '{action}'. Available: {', '.join(sorted(self.actions.keys()))}"
            else:
                env = build_enriched_env()
                try:
                    proc = subprocess.run(
                        cmd,
                        cwd=str(self.repo_root),
                        env=env,
                        capture_output=True,
                        text=True,
                        timeout=900,
                    )
                    build_rc = proc.returncode
                    combined = (proc.stdout or "") + ("\n" + proc.stderr if proc.stderr else "")
                    build_output = combined.strip()[-8000:]
                    ok = build_rc == 0
                except subprocess.TimeoutExpired as exc:
                    ok = False
                    build_rc = 124
                    build_output = f"Command timed out after 900s: {exc}"
                except Exception as exc:
                    ok = False
                    build_rc = 1
                    build_output = f"Failed to execute action '{action}': {exc}"

        self.last_action_ok = ok
        restarting = bool(ok and do_restart)
        result_payload = {
            "ok": ok,
            "at": datetime.now(timezone.utc).isoformat(),
            "reason": reason,
            "action": action,
            "build": do_build,
            "build_rc": build_rc,
            "build_output": build_output,
            "restarting": restarting,
            "previous_version": previous_version,
        }
        atomic_write_json(self.result_path, result_payload)

        if ok:
            self.log(f"action '{action}' succeeded (rc=0)")
            if restarting:
                self.should_exit = True
        else:
            self.log(f"action '{action}' failed (rc={build_rc}); staying alive")

        self.write_status()
        return True

    def run_forever(self, status_interval_seconds: float = 30.0) -> None:
        self.runtime_dir.mkdir(parents=True, exist_ok=True)
        self.log(f"runtime-bridge started (pid={os.getpid()}, repo={self.repo_root})")
        self.write_status()
        last_status_at = time.monotonic()

        while not self.should_exit:
            self.handle_reload_trigger()
            if self.should_exit:
                break
            now = time.monotonic()
            if now - last_status_at >= status_interval_seconds:
                self.write_status()
                last_status_at = now
            time.sleep(1.0)


def main() -> int:
    parser = argparse.ArgumentParser(description="LunaTV .runtime/ bridge watcher")
    parser.add_argument(
        "--once",
        action="store_true",
        help="Write status, handle one pending RELOAD if present, then exit.",
    )
    args = parser.parse_args()

    daemon = RuntimeBridgeDaemon(REPO_ROOT)

    def _handle_signal(_signum: int, _frame: Any) -> None:
        daemon.log("received stop signal, exiting")
        daemon.should_exit = True

    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    if args.once:
        daemon.write_status()
        daemon.handle_reload_trigger()
        return 0

    daemon.run_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
