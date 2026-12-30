#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Integration tests for scripts/wt.sh isolated wt/<slug> worktree management."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import pathlib
import subprocess
import sys
import tempfile
import threading
import unittest

sys.dont_write_bytecode = True

SCRIPT_TESTS_DIR = str(pathlib.Path(__file__).resolve().parent)
if SCRIPT_TESTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_TESTS_DIR)

from shell_helpers import resolve_bash_executable, run_cmd

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
WT_SCRIPT = REPO_ROOT / "scripts" / "wt.sh"
BASH_EXECUTABLE = resolve_bash_executable()


def parse_kv(output: str) -> dict[str, str]:
    """Parses key=value lines emitted by scripts/wt.sh commands."""
    parsed: dict[str, str] = {}
    for line in output.splitlines():
        if "=" in line:
            key, value = line.split("=", 1)
            parsed[key.strip()] = value.strip()
    return parsed


class MockConversationServer:
    """Loopback stub for Antigravity ConversationService Get/UpdateConversation."""

    def __init__(
        self,
        initial_titles: dict[str, str],
        csrf_token: str = "test-csrf",
        initial_run_states: dict[str, str] | None = None,
    ) -> None:
        self.titles: dict[str, str] = dict(initial_titles)
        self.run_states: dict[str, str] = dict(initial_run_states or {})
        self.csrf_token = csrf_token
        self.requests: list[tuple[str, dict[str, object]]] = []
        self._lock = threading.Lock()
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                content_length = int(self.headers.get("Content-Length", "0"))
                raw_body = self.rfile.read(content_length)
                try:
                    payload = json.loads(raw_body.decode("utf-8"))
                except json.JSONDecodeError:
                    self._send_json(400, {"error": "invalid json"})
                    return

                if self.headers.get("x-antigravity-csrf-token") != owner.csrf_token:
                    self._send_json(403, {"error": "invalid csrf"})
                    return
                if self.headers.get("Connect-Protocol-Version") != "1":
                    self._send_json(400, {"error": "missing connect header"})
                    return

                with owner._lock:
                    owner.requests.append((self.path, payload))
                    conversation_id = str(payload.get("conversationId", ""))
                    if self.path == "/product.v1.ConversationService/GetConversation":
                        if conversation_id not in owner.titles:
                            self._send_json(404, {"error": "not found"})
                            return
                        title = owner.titles[conversation_id]
                        run_state = owner.run_states.get(conversation_id, "RUN_STATE_IDLE")
                        self._send_json(
                            200,
                            {
                                "id": conversation_id,
                                "annotations": {"title": title} if title else {},
                                "state": {"runState": run_state, "summary": "fallback prompt summary"},
                            },
                        )
                        return

                    if self.path == "/product.v1.ConversationService/UpdateConversation":
                        if conversation_id not in owner.titles:
                            self._send_json(404, {"error": "not found"})
                            return
                        annotations = payload.get("annotations")
                        if not isinstance(annotations, dict) or "title" not in annotations:
                            self._send_json(400, {"error": "missing title"})
                            return
                        owner.titles[conversation_id] = str(annotations["title"])
                        self._send_json(
                            200,
                            {
                                "id": conversation_id,
                                "annotations": {"title": owner.titles[conversation_id]},
                            },
                        )
                        return

                self._send_json(404, {"error": "unknown method"})

            def _send_json(self, status_code: int, body: dict[str, object]) -> None:
                encoded = json.dumps(body).encode("utf-8")
                self.send_response(status_code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

            def log_message(self, _format: str, *_args: object) -> None:
                return

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.address = f"127.0.0.1:{self._server.server_port}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def env_for(self, conversation_id: str) -> dict[str, str]:
        return {
            "ANTIGRAVITY_LS_ADDRESS": self.address,
            "ANTIGRAVITY_CSRF_TOKEN": self.csrf_token,
            "ANTIGRAVITY_CONVERSATION_ID": conversation_id,
        }

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)


class WorktreeScriptTests(unittest.TestCase):
    """Verifies scripts/wt.sh create, list, status, merge-squash, rollback, cleanup, and discard."""

    def setUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory(prefix="stratomicon-files-wt-test-")
        self.base_dir = pathlib.Path(self._temp_dir.name).resolve()
        self.repo_dir = self.base_dir / "demo-repo"
        self.repo_dir.mkdir(parents=True, exist_ok=True)
        self.wt_base = self.base_dir / "demo-repo-wt"

        run_cmd(["git", "init", "-b", "main"], cwd=self.repo_dir)
        run_cmd(["git", "config", "user.name", "Test User"], cwd=self.repo_dir)
        run_cmd(["git", "config", "user.email", "test@example.com"], cwd=self.repo_dir)

        (self.repo_dir / ".gitignore").write_text(
            "/build\n/dist\n",
            encoding="utf-8",
            newline="\n",
        )
        (self.repo_dir / "shared.txt").write_text(
            "line 1\n",
            encoding="utf-8",
            newline="\n",
        )
        run_cmd(["git", "add", "-A"], cwd=self.repo_dir)
        run_cmd(["git", "commit", "-m", "Initial commit"], cwd=self.repo_dir)

    def tearDown(self) -> None:
        self._temp_dir.cleanup()

    def run_wt(
        self,
        *args: str,
        cwd: pathlib.Path | None = None,
        env: dict[str, str] | None = None,
        check: bool = True,
    ) -> subprocess.CompletedProcess[str]:
        isolated_env = {
            "ANTIGRAVITY_LS_ADDRESS": "",
            "ANTIGRAVITY_CSRF_TOKEN": "",
            "ANTIGRAVITY_CONVERSATION_ID": "",
            "STRATOMICON_WT_DISABLE_TITLE": "",
        }
        if env:
            isolated_env.update(env)
        return run_cmd(
            [BASH_EXECUTABLE, str(WT_SCRIPT), *args],
            cwd=cwd or self.repo_dir,
            env=isolated_env,
            check=check,
        )

    def test_create_list_and_status_from_dirty_main(self) -> None:
        """Creating a worktree ignores uncommitted main edits and configures local-only wt/* branch."""
        (self.repo_dir / "shared.txt").write_text(
            "dirty main edit\n",
            encoding="utf-8",
            newline="\n",
        )
        (self.repo_dir / "untracked_main.txt").write_text(
            "wip\n",
            encoding="utf-8",
            newline="\n",
        )

        created = self.run_wt("create", "fix-docs")
        meta = parse_kv(created.stdout)
        self.assertEqual(meta["slug"], "fix-docs")
        self.assertEqual(meta["branch"], "wt/fix-docs")
        self.assertEqual(meta["base_ref"], "main")

        wt_path = pathlib.Path(meta["worktree"])
        self.assertEqual(wt_path, self.wt_base / "fix-docs")
        self.assertTrue(wt_path.is_dir())

        # Worktree has clean main HEAD contents, not dirty main edits.
        self.assertEqual(
            (wt_path / "shared.txt").read_text(encoding="utf-8"),
            "line 1\n",
        )
        self.assertFalse((wt_path / "untracked_main.txt").exists())

        # Primary main checkout retains its uncommitted edits untouched.
        self.assertEqual(
            (self.repo_dir / "shared.txt").read_text(encoding="utf-8"),
            "dirty main edit\n",
        )
        self.assertTrue((self.repo_dir / "untracked_main.txt").exists())

        # Branch has no upstream tracking configured.
        upstream = run_cmd(
            ["git", "rev-parse", "--abbrev-ref", "wt/fix-docs@{upstream}"],
            cwd=self.repo_dir,
            check=False,
        )
        self.assertNotEqual(upstream.returncode, 0)

        listed = self.run_wt("list", "--porcelain")
        lines = [line for line in listed.stdout.splitlines() if line.strip()]
        self.assertEqual(len(lines), 1)
        fields = lines[0].split("\t")
        self.assertEqual(fields[0], "fix-docs")
        self.assertEqual(fields[1], "wt/fix-docs")
        self.assertEqual(fields[3], "0")
        self.assertEqual(fields[4], "0")
        self.assertEqual(fields[5], "clean")

        status = self.run_wt("status", "wt/fix-docs")
        status_meta = parse_kv(status.stdout)
        self.assertEqual(status_meta["slug"], "fix-docs")
        self.assertEqual(status_meta["primary_dirty"], "dirty")
        self.assertEqual(status_meta["worktree_dirty"], "clean")
        self.assertEqual(status_meta["has_upstream"], "no")

    def test_slug_validation_and_prefix_isolation(self) -> None:
        """Invalid slugs are rejected and non-wt branches are never listed or deleted."""
        invalid_slugs = [
            "../escape",
            "feature/bad",
            "UpperCase",
            "-leading-dash",
            "trailing-dot.",
            "bad.lock",
            "two..dots",
            "has space",
            "",
            "all",
            "list",
            "discard",
        ]
        for bad_slug in invalid_slugs:
            result = self.run_wt("create", bad_slug, check=False)
            self.assertNotEqual(result.returncode, 0, f"Expected failure for slug {bad_slug!r}")

        # Duplicate creation must fail cleanly.
        self.run_wt("create", "dup-task")
        dup = self.run_wt("create", "dup-task", check=False)
        self.assertNotEqual(dup.returncode, 0)

        # Create a non-wt sibling branch/worktree and verify scripts/wt.sh ignores and protects it.
        other_wt = self.base_dir / "demo-repo-feature"
        run_cmd(
            ["git", "worktree", "add", "-b", "other-feature", str(other_wt), "main"],
            cwd=self.repo_dir,
        )
        listed = self.run_wt("list", "--porcelain")
        self.assertIn("dup-task", listed.stdout)
        self.assertNotIn("other-feature", listed.stdout)

        discard_other = self.run_wt("discard", "other-feature", check=False)
        self.assertNotEqual(discard_other.returncode, 0)
        self.assertTrue(other_wt.is_dir())

    def test_preflight_merge_squash_and_cleanup_happy_path(self) -> None:
        """Preflight enforces clean main/worktree, squash stages changes, cleanup deletes branch."""
        created = parse_kv(self.run_wt("create", "add-widget").stdout)
        wt_path = pathlib.Path(created["worktree"])

        # Preflight fails with 0 commits ahead.
        zero_commits = self.run_wt("preflight-merge", "add-widget", check=False)
        self.assertNotEqual(zero_commits.returncode, 0)

        # Commit 1: implementation.
        (wt_path / "widget.txt").write_text("v1\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "-A"], cwd=wt_path)
        run_cmd(["git", "commit", "-m", "Add widget"], cwd=wt_path)

        # Commit 2: audit/optimization pass.
        (wt_path / "widget.txt").write_text("v2\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "-A"], cwd=wt_path)
        run_cmd(["git", "commit", "-m", "Optimize widget"], cwd=wt_path)

        # Dirty worktree blocks preflight.
        (wt_path / "scratch.txt").write_text("tmp\n", encoding="utf-8", newline="\n")
        dirty_wt = self.run_wt("preflight-merge", "add-widget", check=False)
        self.assertNotEqual(dirty_wt.returncode, 0)
        (wt_path / "scratch.txt").unlink()

        # Dirty main blocks preflight.
        (self.repo_dir / "shared.txt").write_text("dirty\n", encoding="utf-8", newline="\n")
        dirty_main = self.run_wt("preflight-merge", "add-widget", check=False)
        self.assertNotEqual(dirty_main.returncode, 0)
        run_cmd(["git", "checkout", "--", "shared.txt"], cwd=self.repo_dir)

        # Configured upstream on wt/* blocks preflight.
        run_cmd(["git", "config", "branch.wt/add-widget.remote", "."], cwd=self.repo_dir)
        run_cmd(
            ["git", "config", "branch.wt/add-widget.merge", "refs/heads/main"],
            cwd=self.repo_dir,
        )
        upstream_fail = self.run_wt("preflight-merge", "add-widget", check=False)
        self.assertNotEqual(upstream_fail.returncode, 0)
        run_cmd(
            ["git", "config", "--unset", "branch.wt/add-widget.remote"],
            cwd=self.repo_dir,
        )
        run_cmd(
            ["git", "config", "--unset", "branch.wt/add-widget.merge"],
            cwd=self.repo_dir,
        )

        # Happy-path squash merge into main.
        merged = self.run_wt("merge-squash", "add-widget")
        self.assertEqual(merged.returncode, 0)
        self.assertEqual(
            (self.repo_dir / "widget.txt").read_text(encoding="utf-8"),
            "v2\n",
        )

        # Cleanup refuses while main still has uncommitted squashed changes.
        premature_cleanup = self.run_wt("cleanup", "add-widget", check=False)
        self.assertNotEqual(premature_cleanup.returncode, 0)
        self.assertTrue(wt_path.is_dir())

        # Commit on main, then run cleanup.
        run_cmd(["git", "commit", "-m", "Add optimized widget"], cwd=self.repo_dir)
        cleaned = self.run_wt("cleanup", "add-widget")
        self.assertEqual(cleaned.returncode, 0)
        self.assertFalse(wt_path.exists())

        branch_check = run_cmd(
            ["git", "show-ref", "--verify", "refs/heads/wt/add-widget"],
            cwd=self.repo_dir,
            check=False,
        )
        self.assertNotEqual(branch_check.returncode, 0)
        self.assertIn("No active wt/* worktrees.", self.run_wt("list").stdout)

    def test_merge_squash_conflict_restores_clean_main(self) -> None:
        """Merge conflicts restore main cleanly and keep the wt/* branch intact."""
        created = parse_kv(self.run_wt("create", "conflict-task").stdout)
        wt_path = pathlib.Path(created["worktree"])

        (wt_path / "shared.txt").write_text("from worktree\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "-A"], cwd=wt_path)
        run_cmd(["git", "commit", "-m", "Edit shared in worktree"], cwd=wt_path)

        (self.repo_dir / "shared.txt").write_text("from main\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "-A"], cwd=self.repo_dir)
        run_cmd(["git", "commit", "-m", "Edit shared in main"], cwd=self.repo_dir)

        conflict = self.run_wt("merge-squash", "conflict-task", check=False)
        self.assertNotEqual(conflict.returncode, 0)
        self.assertIn("shared.txt", conflict.stderr + conflict.stdout)

        # Primary main checkout is completely clean after conflict rollback.
        main_status = run_cmd(["git", "status", "--porcelain"], cwd=self.repo_dir).stdout
        self.assertEqual(main_status.strip(), "")
        self.assertEqual(
            (self.repo_dir / "shared.txt").read_text(encoding="utf-8"),
            "from main\n",
        )
        self.assertTrue(wt_path.is_dir())

    def test_rollback_main_restores_head_and_preserves_ignored_and_worktree(self) -> None:
        """rollback-main discards squashed files while keeping ignored build and dist dirs."""
        build_dir = self.repo_dir / "build"
        dist_dir = self.repo_dir / "dist"
        build_dir.mkdir(exist_ok=True)
        dist_dir.mkdir(exist_ok=True)
        (build_dir / "stamp").write_text("keep\n", encoding="utf-8", newline="\n")
        (dist_dir / "artifact.nomp").write_text("keep\n", encoding="utf-8", newline="\n")

        created = parse_kv(self.run_wt("create", "rollback-task").stdout)
        wt_path = pathlib.Path(created["worktree"])
        (wt_path / "shared.txt").write_text("changed\n", encoding="utf-8", newline="\n")
        (wt_path / "brand_new.txt").write_text("new file\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "-A"], cwd=wt_path)
        run_cmd(["git", "commit", "-m", "Add new file"], cwd=wt_path)

        self.run_wt("merge-squash", "rollback-task")
        (self.repo_dir / "extra_untracked.txt").write_text(
            "temp\n",
            encoding="utf-8",
            newline="\n",
        )

        rolled_back = self.run_wt("rollback-main")
        self.assertEqual(rolled_back.returncode, 0)

        main_status = run_cmd(["git", "status", "--porcelain"], cwd=self.repo_dir).stdout
        self.assertEqual(main_status.strip(), "")
        self.assertEqual(
            (self.repo_dir / "shared.txt").read_text(encoding="utf-8"),
            "line 1\n",
        )
        self.assertFalse((self.repo_dir / "brand_new.txt").exists())
        self.assertFalse((self.repo_dir / "extra_untracked.txt").exists())
        self.assertTrue((build_dir / "stamp").is_file())
        self.assertTrue((dist_dir / "artifact.nomp").is_file())
        self.assertTrue(wt_path.is_dir())

    def test_discard_guards_dirty_worktree_and_allows_force(self) -> None:
        """discard refuses dirty worktrees without --force and removes them with --force."""
        created = parse_kv(self.run_wt("create", "abort-task").stdout)
        wt_path = pathlib.Path(created["worktree"])
        (wt_path / "unsaved.txt").write_text("draft\n", encoding="utf-8", newline="\n")

        blocked = self.run_wt("discard", "abort-task", check=False)
        self.assertNotEqual(blocked.returncode, 0)
        self.assertIn("unsaved.txt", blocked.stderr + blocked.stdout)
        self.assertTrue(wt_path.is_dir())

        forced = self.run_wt("discard", "abort-task", "--force")
        self.assertEqual(forced.returncode, 0)
        self.assertFalse(wt_path.exists())
        branch_check = run_cmd(
            ["git", "show-ref", "--verify", "refs/heads/wt/abort-task"],
            cwd=self.repo_dir,
            check=False,
        )
        self.assertNotEqual(branch_check.returncode, 0)

        # Clean worktree discards without --force.
        clean_created = parse_kv(self.run_wt("create", "clean-abort").stdout)
        clean_path = pathlib.Path(clean_created["worktree"])
        self.assertEqual(self.run_wt("discard", "clean-abort").returncode, 0)
        self.assertFalse(clean_path.exists())

    def test_invocation_from_worktree_wrong_base_and_missing_dir_cleanup(self) -> None:
        """Handles calls from inside a worktree, non-main primary branch, and missing dirs."""
        created = parse_kv(self.run_wt("create", "inside-wt").stdout)
        wt_path = pathlib.Path(created["worktree"])

        # Running list/status from inside the worktree resolves primary root correctly.
        listed_from_wt = self.run_wt("list", "--porcelain", cwd=wt_path)
        self.assertIn("inside-wt\twt/inside-wt", listed_from_wt.stdout)

        (wt_path / "extra.txt").write_text("added\n", encoding="utf-8", newline="\n")
        (wt_path / "shared.txt").write_text("from inside-wt\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "-A"], cwd=wt_path)
        run_cmd(["git", "commit", "-m", "Edit shared and add extra"], cwd=wt_path)

        # Primary checkout on non-main branch blocks preflight-merge.
        run_cmd(["git", "checkout", "-b", "temp-other"], cwd=self.repo_dir)
        wrong_branch = self.run_wt("preflight-merge", "inside-wt", check=False)
        self.assertNotEqual(wrong_branch.returncode, 0)
        run_cmd(["git", "checkout", "main"], cwd=self.repo_dir)
        run_cmd(["git", "branch", "-D", "temp-other"], cwd=self.repo_dir)

        # Conflict that also introduces a new file leaves zero stray untracked files on main.
        (self.repo_dir / "shared.txt").write_text("main change\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "-A"], cwd=self.repo_dir)
        run_cmd(["git", "commit", "-m", "Conflicting main edit"], cwd=self.repo_dir)
        conflict = self.run_wt("merge-squash", "inside-wt", check=False)
        self.assertNotEqual(conflict.returncode, 0)
        self.assertFalse((self.repo_dir / "extra.txt").exists())
        self.assertEqual(
            run_cmd(["git", "status", "--porcelain"], cwd=self.repo_dir).stdout.strip(),
            "",
        )

        # Manually removing the worktree directory still allows clean discard and prune.
        for child in sorted(wt_path.rglob("*"), reverse=True):
            if child.is_file() or child.is_symlink():
                child.unlink()
            else:
                child.rmdir()
        wt_path.rmdir()
        self.assertEqual(self.run_wt("discard", "inside-wt").returncode, 0)
        self.assertIn("No active wt/* worktrees.", self.run_wt("list").stdout)

    def test_mid_rebase_detached_worktree_stays_visible_and_discardable_and_guards_cwd(self) -> None:
        """Detached mid-rebase wt/* worktrees remain visible in list, refuse self-cwd delete, and discard cleanly."""
        created = parse_kv(self.run_wt("create", "rebase-case").stdout)
        wt_path = pathlib.Path(created["worktree"])

        (wt_path / "shared.txt").write_text("branch edit\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "-A"], cwd=wt_path)
        run_cmd(["git", "commit", "-m", "Branch change"], cwd=wt_path)

        (self.repo_dir / "shared.txt").write_text("main edit\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "-A"], cwd=self.repo_dir)
        run_cmd(["git", "commit", "-m", "Main conflict change"], cwd=self.repo_dir)

        # Trigger a real conflicted rebase inside the worktree (leaving detached HEAD + rebase-merge/).
        rebase_proc = run_cmd(["git", "rebase", "main"], cwd=wt_path, check=False)
        self.assertNotEqual(rebase_proc.returncode, 0)

        listed = self.run_wt("list", "--porcelain")
        self.assertIn("rebase-case\twt/rebase-case", listed.stdout)
        self.assertIn("\trebasing\t", listed.stdout)

        status_meta = parse_kv(self.run_wt("status", "rebase-case").stdout)
        self.assertEqual(status_meta["rebase_in_progress"], "true")
        self.assertEqual(status_meta["worktree_head"], "DETACHED")

        # Mid-rebase worktree must be rejected by preflight-merge, merge-squash, and cleanup.
        for command in ("preflight-merge", "merge-squash", "cleanup"):
            blocked = self.run_wt(command, "rebase-case", check=False)
            self.assertNotEqual(blocked.returncode, 0, f"Expected {command} to reject mid-rebase worktree")
            self.assertIn("rebase", (blocked.stderr + blocked.stdout).lower())
            self.assertTrue(wt_path.is_dir())

        # Running discard from inside the worktree itself must fail closed with a clear message.
        inside_discard = self.run_wt("discard", "rebase-case", "--force", cwd=wt_path, check=False)
        self.assertNotEqual(inside_discard.returncode, 0)
        self.assertTrue(wt_path.is_dir())

        # Running discard --force from primary root removes the mid-rebase worktree and branch cleanly.
        discarded = self.run_wt("discard", "rebase-case", "--force")
        self.assertEqual(discarded.returncode, 0)
        self.assertFalse(wt_path.exists())
        self.assertIn("No active wt/* worktrees.", self.run_wt("list").stdout)

    def test_clean_paused_rebase_and_detached_head_rejected_by_merge_and_cleanup(self) -> None:
        """Clean mid-rebase and detached-HEAD worktrees are rejected by preflight-merge, merge-squash, and cleanup."""
        created = parse_kv(self.run_wt("create", "detach-guard").stdout)
        wt_path = pathlib.Path(created["worktree"])

        (wt_path / "feature.txt").write_text("v1\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "-A"], cwd=wt_path)
        run_cmd(["git", "commit", "-m", "Add feature"], cwd=wt_path)

        # Case 1: Clean detached HEAD (not rebasing).
        run_cmd(["git", "checkout", "--detach", "HEAD"], cwd=wt_path)
        detached_status = parse_kv(self.run_wt("status", "detach-guard").stdout)
        self.assertEqual(detached_status["rebase_in_progress"], "false")
        self.assertEqual(detached_status["worktree_head"], "DETACHED")
        self.assertEqual(detached_status["worktree_dirty"], "clean")

        for command in ("preflight-merge", "merge-squash", "cleanup"):
            blocked = self.run_wt(command, "detach-guard", check=False)
            self.assertNotEqual(blocked.returncode, 0, f"Expected {command} to reject detached HEAD")
            self.assertIn("DETACHED", blocked.stderr + blocked.stdout)
            self.assertTrue(wt_path.is_dir())

        # Re-attach branch and start a clean interactive rebase paused at an edit stop.
        run_cmd(["git", "checkout", "wt/detach-guard"], cwd=wt_path)
        seq_editor = self.base_dir / "edit_todo.py"
        seq_editor.write_text(
            "import pathlib, sys\n"
            "todo = pathlib.Path(sys.argv[1])\n"
            "text = todo.read_text(encoding='utf-8')\n"
            "todo.write_text(text.replace('pick ', 'edit ', 1), encoding='utf-8', newline='\\n')\n",
            encoding="utf-8",
            newline="\n",
        )
        python_posix = pathlib.Path(sys.executable).as_posix()
        run_cmd(
            ["git", "rebase", "-i", "main"],
            cwd=wt_path,
            env={"GIT_SEQUENCE_EDITOR": f'"{python_posix}" -B "{seq_editor.as_posix()}"'},
        )
        paused_status = parse_kv(self.run_wt("status", "detach-guard").stdout)
        self.assertEqual(paused_status["rebase_in_progress"], "true")
        self.assertEqual(paused_status["worktree_dirty"], "clean")

        for command in ("preflight-merge", "merge-squash", "cleanup"):
            blocked = self.run_wt(command, "detach-guard", check=False)
            self.assertNotEqual(blocked.returncode, 0, f"Expected {command} to reject clean paused rebase")
            self.assertIn("rebase", (blocked.stderr + blocked.stdout).lower())
            self.assertTrue(wt_path.is_dir())

        # Finish rebase -> preflight-merge, merge-squash, commit, and cleanup all succeed.
        run_cmd(["git", "rebase", "--continue"], cwd=wt_path)
        reattached_status = parse_kv(self.run_wt("status", "detach-guard").stdout)
        self.assertEqual(reattached_status["rebase_in_progress"], "false")
        self.assertEqual(reattached_status["worktree_head"], "wt/detach-guard")

        self.assertEqual(self.run_wt("preflight-merge", "detach-guard").returncode, 0)
        self.assertEqual(self.run_wt("merge-squash", "detach-guard").returncode, 0)
        run_cmd(["git", "commit", "-m", "Land detach-guard"], cwd=self.repo_dir)
        self.assertEqual(self.run_wt("cleanup", "detach-guard").returncode, 0)
        self.assertFalse(wt_path.exists())

    def test_title_command_transitions_without_worktree_and_idempotency(self) -> None:
        """title active/ready/clear works without any worktree, handles fallbacks, UTF-8, and idempotency."""
        server = MockConversationServer(
            {
                "conv-a": "Aufgabe A",
                "conv-empty": "",
                "conv-utf8": "Umlaut-Änderung für Prüfung",
                "conv-plain": "Regular chat",
                "conv-spaced": "WT: MERGE : RUN : WT: Aufgabe B",
                "conv-prefix-only": "WT: MERGE: RUN:   ",
            }
        )
        self.addCleanup(server.close)

        # active prefixes an existing title even before any worktree exists.
        self.run_wt("title", "active", env=server.env_for("conv-a"))
        self.assertEqual(server.titles["conv-a"], "WT: Aufgabe A")

        # Repeated active is idempotent and avoids redundant UpdateConversation calls.
        updates_before = sum(
            1 for path, _ in server.requests if path.endswith("/UpdateConversation")
        )
        self.run_wt("title", "active", env=server.env_for("conv-a"))
        updates_after = sum(
            1 for path, _ in server.requests if path.endswith("/UpdateConversation")
        )
        self.assertEqual(updates_before, updates_after)

        # ready switches WT: -> WT: MERGE:, merging -> WT: MERGE: RUN:, active -> WT:.
        self.run_wt("title", "ready", env=server.env_for("conv-a"))
        self.assertEqual(server.titles["conv-a"], "WT: MERGE: Aufgabe A")
        self.run_wt("title", "merging", env=server.env_for("conv-a"))
        self.assertEqual(server.titles["conv-a"], "WT: MERGE: RUN: Aufgabe A")
        self.run_wt("title", "active", env=server.env_for("conv-a"))
        self.assertEqual(server.titles["conv-a"], "WT: Aufgabe A")

        # clear strips WT:, WT: MERGE:, or WT: MERGE: RUN: back to base title.
        self.run_wt("title", "merging", env=server.env_for("conv-a"))
        self.assertEqual(server.titles["conv-a"], "WT: MERGE: RUN: Aufgabe A")
        self.run_wt("title", "clear", env=server.env_for("conv-a"))
        self.assertEqual(server.titles["conv-a"], "Aufgabe A")

        # clear leaves unrelated titles completely untouched.
        updates_before_plain = sum(
            1 for path, _ in server.requests if path.endswith("/UpdateConversation")
        )
        self.run_wt("title", "clear", env=server.env_for("conv-plain"))
        updates_after_plain = sum(
            1 for path, _ in server.requests if path.endswith("/UpdateConversation")
        )
        self.assertEqual(server.titles["conv-plain"], "Regular chat")
        self.assertEqual(updates_before_plain, updates_after_plain)

        # Empty title uses --fallback (stripping any accidental prefix in fallback).
        self.run_wt(
            "title",
            "active",
            "--fallback",
            "WT: Neue Aufgabe",
            env=server.env_for("conv-empty"),
        )
        self.assertEqual(server.titles["conv-empty"], "WT: Neue Aufgabe")

        # UTF-8 titles round-trip losslessly.
        self.run_wt("title", "active", env=server.env_for("conv-utf8"))
        self.assertEqual(server.titles["conv-utf8"], "WT: Umlaut-Änderung für Prüfung")
        self.run_wt("title", "ready", env=server.env_for("conv-utf8"))
        self.assertEqual(server.titles["conv-utf8"], "WT: MERGE: Umlaut-Änderung für Prüfung")
        self.run_wt("title", "clear", env=server.env_for("conv-utf8"))
        self.assertEqual(server.titles["conv-utf8"], "Umlaut-Änderung für Prüfung")

        # Repeated or irregularly spaced prefixes normalize cleanly, and prefix-only titles are never blanked.
        self.run_wt("title", "clear", env=server.env_for("conv-spaced"))
        self.assertEqual(server.titles["conv-spaced"], "Aufgabe B")
        self.run_wt("title", "clear", env=server.env_for("conv-prefix-only"))
        self.assertEqual(server.titles["conv-prefix-only"], "WT: MERGE: RUN:   ")

    def test_worktree_lifecycle_hooks_sync_and_restore_titles_across_conversations(self) -> None:
        """create/ready/cleanup/discard sync titles in same and cross-conversation flows without breaking on errors."""
        server = MockConversationServer(
            {
                "conv-task": "Aufgabe A",
                "conv-merge": "Merge runner",
                "conv-discard": "Aborted task",
            }
        )
        self.addCleanup(server.close)

        # Task conversation creates worktree -> title becomes WT: Aufgabe A and branch binds conv-task.
        created = parse_kv(
            self.run_wt("create", "task-a", env=server.env_for("conv-task")).stdout
        )
        wt_path = pathlib.Path(created["worktree"])
        self.assertEqual(server.titles["conv-task"], "WT: Aufgabe A")

        # Commit in worktree and mark ready for merge.
        (wt_path / "feature.txt").write_text("done\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "-A"], cwd=wt_path)
        run_cmd(["git", "commit", "-m", "Implement task A"], cwd=wt_path)
        self.run_wt("title", "ready", "--slug", "task-a", env=server.env_for("conv-task"))
        self.assertEqual(server.titles["conv-task"], "WT: MERGE: Aufgabe A")

        # Starting merge marks both running merge conversation and originating task conversation WT: MERGE: RUN:.
        self.run_wt("title", "merging", "--slug", "task-a", env=server.env_for("conv-merge"))
        self.assertEqual(server.titles["conv-task"], "WT: MERGE: RUN: Aufgabe A")
        self.assertEqual(server.titles["conv-merge"], "WT: MERGE: RUN: Merge runner")

        # Rollback returns originating task to WT: MERGE: when downgraded via ready, without clearing to base.
        self.run_wt("merge-squash", "task-a", env=server.env_for("conv-merge"))
        self.run_wt("rollback-main", env=server.env_for("conv-merge"))
        self.assertEqual(server.titles["conv-task"], "WT: MERGE: RUN: Aufgabe A")
        self.run_wt("title", "ready", "--slug", "task-a", env=server.env_for("conv-task"))
        self.assertEqual(server.titles["conv-task"], "WT: MERGE: Aufgabe A")

        # Successful merge + cleanup from separate conversation restores both conversations to base titles.
        self.run_wt("title", "merging", "--slug", "task-a", env=server.env_for("conv-merge"))
        self.assertEqual(server.titles["conv-task"], "WT: MERGE: RUN: Aufgabe A")
        self.assertEqual(server.titles["conv-merge"], "WT: MERGE: RUN: Merge runner")
        self.run_wt("merge-squash", "task-a", env=server.env_for("conv-merge"))
        run_cmd(["git", "commit", "-m", "Land task A"], cwd=self.repo_dir)
        self.run_wt("cleanup", "task-a", env=server.env_for("conv-merge"))
        self.assertEqual(server.titles["conv-task"], "Aufgabe A")
        self.assertEqual(server.titles["conv-merge"], "Merge runner")

        # Discard clears WT: prefix back to base title.
        self.run_wt("create", "discard-a", env=server.env_for("conv-discard"))
        self.assertEqual(server.titles["conv-discard"], "WT: Aborted task")
        self.run_wt("discard", "discard-a", env=server.env_for("conv-discard"))
        self.assertEqual(server.titles["conv-discard"], "Aborted task")

        # Unreachable Antigravity server never fails worktree operations.
        dead_env = {
            "ANTIGRAVITY_LS_ADDRESS": "127.0.0.1:1",
            "ANTIGRAVITY_CSRF_TOKEN": "dead",
            "ANTIGRAVITY_CONVERSATION_ID": "conv-dead",
        }
        self.assertEqual(self.run_wt("title", "active", env=dead_env).returncode, 0)
        self.assertEqual(self.run_wt("create", "offline-wt", env=dead_env).returncode, 0)
        self.assertEqual(self.run_wt("discard", "offline-wt", env=dead_env).returncode, 0)

    def test_install_hooks_blocks_wt_push_and_preserves_custom_hooks_without_force(self) -> None:
        """install-hooks installs managed pre-push hook blocking wt/* pushes and honoring --force."""
        installed = self.run_wt("install-hooks")
        self.assertIn("Installed Stratomicon pre-push hook", installed.stdout)

        hook_path = self.repo_dir / ".git" / "hooks" / "pre-push"
        self.assertTrue(hook_path.is_file())
        hook_text = hook_path.read_text(encoding="utf-8")
        self.assertIn("STRATOMICON-MANAGED-PRE-PUSH-HOOK", hook_text)
        self.assertIn("scripts/verify.sh --push", hook_text)

        blocked = subprocess.run(
            [BASH_EXECUTABLE, str(hook_path)],
            cwd=str(self.repo_dir),
            input="refs/heads/wt/demo 1111111111111111111111111111111111111111 refs/heads/wt/demo 0000000000000000000000000000000000000000\n",
            text=True,
            encoding="utf-8",
            capture_output=True,
            timeout=30,
            check=False,
        )
        self.assertNotEqual(blocked.returncode, 0)
        self.assertIn("Refusing to push local-only worktree branch", blocked.stderr)

        # Custom non-managed hook is preserved unless --force is passed.
        hook_path.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8", newline="\n")
        refused = self.run_wt("install-hooks", check=False)
        self.assertNotEqual(refused.returncode, 0)
        forced = self.run_wt("install-hooks", "--force")
        self.assertIn("Installed Stratomicon pre-push hook", forced.stdout)

    def test_ready_list_origin_only_and_wtc_prefix_isolation(self) -> None:
        """ready-list classifies WT: MERGE: worktrees fail-closed and --origin-only preserves runner titles."""
        server = MockConversationServer(
            {
                "conv-ready": "Ready task",
                "conv-active": "Active task",
                "conv-running": "Running task",
                "conv-campaign": "Campaign task",
                "conv-runner": "Batch merge",
            },
            initial_run_states={
                "conv-running": "RUN_STATE_RUNNING",
            },
        )
        self.addCleanup(server.close)

        # 1. Create ready, active, running, and WTC campaign worktrees with 1 commit each.
        for slug, conv_id, extra_args in (
            ("ready-one", "conv-ready", ()),
            ("active-one", "conv-active", ()),
            ("running-one", "conv-running", ()),
            ("campaign-one", "conv-campaign", ("--prefix", "WTC")),
        ):
            created = parse_kv(
                self.run_wt("create", slug, *extra_args, env=server.env_for(conv_id)).stdout
            )
            wt_path = pathlib.Path(created["worktree"])
            (wt_path / f"{slug}.txt").write_text("done\n", encoding="utf-8", newline="\n")
            run_cmd(["git", "add", "-A"], cwd=wt_path)
            run_cmd(["git", "commit", "-m", f"Add {slug}"], cwd=wt_path)

        self.assertEqual(server.titles["conv-campaign"], "WTC: Campaign task")
        self.run_wt("title", "ready", "--slug", "ready-one", env=server.env_for("conv-ready"))
        self.run_wt("title", "ready", "--slug", "running-one", env=server.env_for("conv-running"))
        self.run_wt("title", "ready", "--slug", "campaign-one", env=server.env_for("conv-campaign"))
        self.assertEqual(server.titles["conv-campaign"], "WTC: MERGE: Campaign task")

        # 2. ready-list classifies only ready-one as ready; skips active, running, and WTC campaign.
        queue_out = self.run_wt(
            "ready-list", "--porcelain", env=server.env_for("conv-runner")
        ).stdout.splitlines()
        rows_by_slug = {line.split("\t")[2]: line.split("\t") for line in queue_out if line.strip()}
        self.assertEqual(rows_by_slug["ready-one"][0], "ready")
        self.assertEqual(rows_by_slug["ready-one"][1], "ready")
        self.assertEqual(rows_by_slug["active-one"][0], "skip")
        self.assertEqual(rows_by_slug["active-one"][1], "conversation_active")
        self.assertEqual(rows_by_slug["running-one"][0], "skip")
        self.assertEqual(rows_by_slug["running-one"][1], "conversation_running")
        self.assertEqual(rows_by_slug["campaign-one"][0], "skip")
        self.assertEqual(rows_by_slug["campaign-one"][1], "conversation_campaign")

        # 3. Batch runner uses --origin-only so runner keeps WT: MERGE: RUN: while origin transitions and clears.
        self.run_wt("title", "merging", env=server.env_for("conv-runner"))
        self.assertEqual(server.titles["conv-runner"], "WT: MERGE: RUN: Batch merge")
        self.run_wt(
            "title",
            "merging",
            "--slug",
            "ready-one",
            "--origin-only",
            env=server.env_for("conv-runner"),
        )
        self.assertEqual(server.titles["conv-ready"], "WT: MERGE: RUN: Ready task")
        self.assertEqual(server.titles["conv-runner"], "WT: MERGE: RUN: Batch merge")

        self.run_wt("merge-squash", "ready-one", env=server.env_for("conv-runner"))
        run_cmd(["git", "commit", "-m", "Land ready-one"], cwd=self.repo_dir)
        self.run_wt("cleanup", "ready-one", "--origin-only", env=server.env_for("conv-runner"))
        self.assertEqual(server.titles["conv-ready"], "Ready task")
        self.assertEqual(server.titles["conv-runner"], "WT: MERGE: RUN: Batch merge")

        # Cleanup remaining test worktrees.
        for slug in ("active-one", "running-one", "campaign-one"):
            self.run_wt("discard", slug, env=server.env_for("conv-runner"))


if __name__ == "__main__":
    unittest.main()
