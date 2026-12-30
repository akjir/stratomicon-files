#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Integration tests for scripts/verify.sh scoped modes, stamp safety, parallel runners, and reporter."""

from __future__ import annotations

import json
import os
import pathlib
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import unittest

sys.dont_write_bytecode = True

SCRIPT_TESTS_DIR = str(pathlib.Path(__file__).resolve().parent)
if SCRIPT_TESTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_TESTS_DIR)

from shell_helpers import CommandExecutionError, resolve_bash_executable, run_cmd

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
VERIFY_SCRIPT = REPO_ROOT / "scripts" / "verify.sh"
IMPACT_SCRIPT = REPO_ROOT / "scripts" / "impact-scope.py"
REPORTER_SCRIPT = REPO_ROOT / "scripts" / "node-test-reporter.mjs"
BASH_EXECUTABLE = resolve_bash_executable()


class VerifyScriptTests(unittest.TestCase):
    """Verifies scripts/verify.sh scoped verification, quiet/verbose reporter, stamps, and process safety."""

    def setUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory(prefix="stratomicon-files-verify-")
        self.repo_dir = pathlib.Path(self._temp_dir.name).resolve()

        run_cmd(["git", "init", "-b", "main"], cwd=self.repo_dir)
        run_cmd(["git", "config", "user.name", "Test User"], cwd=self.repo_dir)
        run_cmd(["git", "config", "user.email", "test@example.com"], cwd=self.repo_dir)

        scripts_dir = self.repo_dir / "scripts"
        scripts_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(VERIFY_SCRIPT, scripts_dir / "verify.sh")
        shutil.copy2(IMPACT_SCRIPT, scripts_dir / "impact-scope.py")
        shutil.copy2(REPORTER_SCRIPT, scripts_dir / "node-test-reporter.mjs")
        (scripts_dir / "check-rules.py").write_text(
            "#!/usr/bin/env python3\n"
            "import sys\n"
            'print("STUB_RULES_ARGS:" + " ".join(sys.argv[1:]))\n',
            encoding="utf-8",
            newline="\n",
        )
        (scripts_dir / "pack-plugin.sh").write_text(
            "#!/usr/bin/env bash\n"
            'echo "Packed stub.nomp (10 bytes, 1 files)"\n',
            encoding="utf-8",
            newline="\n",
        )
        (scripts_dir / "pack-plugin.sh").chmod(0o755)

        (self.repo_dir / "ui").mkdir(parents=True, exist_ok=True)
        (self.repo_dir / "ui" / "main.js").write_text("export const ok = true;\n", encoding="utf-8", newline="\n")

        tests_dir = self.repo_dir / "tests"
        tests_dir.mkdir(parents=True, exist_ok=True)
        (tests_dir / "sample_branch.test.mjs").write_text(
            'import test from "node:test";\n'
            'import assert from "node:assert/strict";\n'
            'import { ok } from "../ui/main.js";\n'
            'test("sample branch test passes", () => { assert.equal(ok, true); });\n',
            encoding="utf-8",
            newline="\n",
        )
        (tests_dir / "package_parity.test.mjs").write_text(
            'import test from "node:test";\n'
            'import assert from "node:assert/strict";\n'
            'test("package parity stub passes", () => { assert.equal(1, 1); });\n',
            encoding="utf-8",
            newline="\n",
        )
        (tests_dir / "scripts").mkdir(parents=True, exist_ok=True)
        (tests_dir / "scripts" / "test_stub.py").write_text(
            "import unittest\n"
            "class StubTest(unittest.TestCase):\n"
            "    def test_ok(self):\n"
            "        self.assertTrue(True)\n",
            encoding="utf-8",
            newline="\n",
        )
        (self.repo_dir / "docs").mkdir(parents=True, exist_ok=True)
        (self.repo_dir / "docs" / "note.md").write_text("# Note\n", encoding="utf-8", newline="\n")

        run_cmd(["git", "add", "-A"], cwd=self.repo_dir)
        run_cmd(["git", "commit", "-m", "Initial commit"], cwd=self.repo_dir)

    def tearDown(self) -> None:
        self._temp_dir.cleanup()

    def _make_stub_bin(self, scripts: dict[str, str]) -> pathlib.Path:
        stub_dir = pathlib.Path(tempfile.mkdtemp(prefix="stratomicon-files-stubs-"))
        self.addCleanup(shutil.rmtree, stub_dir, True)
        for name, body in scripts.items():
            target = stub_dir / name
            target.write_text(body, encoding="utf-8", newline="\n")
            target.chmod(target.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        return stub_dir

    def test_since_detects_committed_branch_changes_and_quiet_vs_verbose_output(self) -> None:
        """--since main detects committed branch diffs and uses compact reporter unless --verbose."""
        run_cmd(["git", "checkout", "-b", "wt/demo"], cwd=self.repo_dir)
        (self.repo_dir / "tests" / "sample_branch.test.mjs").write_text(
            'import test from "node:test";\n'
            'import assert from "node:assert/strict";\n'
            'test("updated branch test passes", () => { assert.equal(2, 2); });\n',
            encoding="utf-8",
            newline="\n",
        )
        run_cmd(["git", "add", "-A"], cwd=self.repo_dir)
        run_cmd(["git", "commit", "-m", "Update node test"], cwd=self.repo_dir)

        plain = run_cmd([BASH_EXECUTABLE, "scripts/verify.sh", "--changed"], cwd=self.repo_dir)
        self.assertIn("No modified or untracked workspace files detected", plain.stdout)

        since_res = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed", "--since", "main"],
            cwd=self.repo_dir,
        )
        self.assertIn("node-tests:   1 file(s)", since_res.stdout)
        self.assertIn("Node tests PASSED: 1 passed, 0 failed", since_res.stdout)

        verbose_res = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed", "--since", "main", "--verbose"],
            cwd=self.repo_dir,
        )
        self.assertIn("updated branch test passes", verbose_res.stdout)
        self.assertIn("STUB_RULES_ARGS:--paths tests/sample_branch.test.mjs", verbose_res.stdout)

        # Standalone --since main implies --changed and picks up uncommitted doc edits too.
        (self.repo_dir / "docs" / "note.md").write_text("# Updated Note\n", encoding="utf-8", newline="\n")
        combined = run_cmd([BASH_EXECUTABLE, "scripts/verify.sh", "--since", "main"], cwd=self.repo_dir)
        self.assertIn("rules:        full", combined.stdout)
        self.assertIn("node-tests:   1 file(s)", combined.stdout)

    def test_compact_reporter_prints_full_failure_details(self) -> None:
        """Compact node-test-reporter.mjs prints failing file, test name, and assertion on failure."""
        failing = self.repo_dir / "tests" / "fail_demo.test.mjs"
        failing.write_text(
            'import test from "node:test";\n'
            'import assert from "node:assert/strict";\n'
            'test("intentional red check", () => { assert.equal(1, 2, "expected mismatch marker"); });\n',
            encoding="utf-8",
            newline="\n",
        )
        res = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed"],
            cwd=self.repo_dir,
            check=False,
        )
        self.assertNotEqual(res.returncode, 0)
        combined = f"{res.stdout}\n{res.stderr}"
        self.assertIn("FAIL tests/fail_demo.test.mjs :: intentional red check", combined)
        self.assertIn("expected mismatch marker", combined)
        self.assertIn("Node tests FAILED: 0 passed, 1 failed", combined)

    def test_cli_validation_rejects_invalid_flags_values_and_incompatible_modes(self) -> None:
        """Validates mutually exclusive flags, empty values, invalid refs, and env timeouts."""
        for bad_args, extra_env in (
            (["--changed", "--since", "nonexistent-ref"], {}),
            (["--full", "--since", "main"], {}),
            (["--push", "--mode", "merge"], {}),
            (["--fast", "--since", "main"], {}),
            (["--fast", "--if-dirty"], {}),
            (["--mode", "unknown"], {}),
            (["--since", ""], {}),
            (["--changed"], {"STRATOMICON_RULES_TIMEOUT_SECS": "0"}),
            (["--changed"], {"STRATOMICON_NODE_SUITE_TIMEOUT_SECS": "abc"}),
            (["--changed"], {"STRATOMICON_PACK_TIMEOUT_SECS": "-5"}),
            (["--changed"], {"STRATOMICON_SCRIPT_TEST_WORKERS": "0"}),
        ):
            res = run_cmd(
                [BASH_EXECUTABLE, "scripts/verify.sh", *bad_args],
                cwd=self.repo_dir,
                env=extra_env,
                check=False,
            )
            self.assertEqual(
                res.returncode,
                2,
                f"expected exit 2 for {bad_args} env={extra_env}, got {res.returncode}:\n{res.stdout}\n{res.stderr}",
            )

        (self.repo_dir / "docs" / "note.md").write_text("# Unstaged\n", encoding="utf-8", newline="\n")
        staged_empty = run_cmd([BASH_EXECUTABLE, "scripts/verify.sh", "--staged"], cwd=self.repo_dir)
        self.assertIn("--staged", staged_empty.stdout)

    def test_js_typecheck_requires_tsc_by_default_and_checks_ci_pinned_version(self) -> None:
        """Static JS type check fails without tsc by default, honors --allow-missing-tsc, and checks CI pin."""
        (self.repo_dir / "jsconfig.json").write_text("{}\n", encoding="utf-8", newline="\n")
        ci_workflow = self.repo_dir / ".github" / "workflows" / "ci.yml"
        ci_workflow.parent.mkdir(parents=True, exist_ok=True)
        ci_workflow.write_text(
            "jobs:\n  verify:\n    steps:\n      - run: npm install -g typescript@7.1.2\n",
            encoding="utf-8",
            newline="\n",
        )
        (self.repo_dir / "ui" / "main.js").write_text(
            "export const ok = true;\nexport const extra = 2;\n",
            encoding="utf-8",
            newline="\n",
        )

        path_entries = os.environ.get("PATH", "").split(os.pathsep)
        path_without_tsc = os.pathsep.join(
            entry
            for entry in path_entries
            if entry
            and not (pathlib.Path(entry) / "tsc").is_file()
            and not (pathlib.Path(entry) / "tsc.cmd").is_file()
        )
        local_no_tsc_env = {"CI": "", "PATH": path_without_tsc}

        missing_res = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed"],
            cwd=self.repo_dir,
            env=local_no_tsc_env,
            check=False,
        )
        self.assertEqual(missing_res.returncode, 1)
        self.assertIn("npm install -g typescript@7.1.2", missing_res.stderr)
        self.assertIn("--allow-missing-tsc", missing_res.stderr)

        allowed_res = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed", "--allow-missing-tsc"],
            cwd=self.repo_dir,
            env=local_no_tsc_env,
        )
        self.assertIn("WARNING: Skipping static JS type check", f"{allowed_res.stdout}\n{allowed_res.stderr}")

        rejected_full = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--full", "--allow-missing-tsc"],
            cwd=self.repo_dir,
            env=local_no_tsc_env,
            check=False,
        )
        self.assertEqual(rejected_full.returncode, 2)

        rejected_ci = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed", "--allow-missing-tsc"],
            cwd=self.repo_dir,
            env={"CI": "true", "PATH": path_without_tsc},
            check=False,
        )
        self.assertEqual(rejected_ci.returncode, 2)

        stub_bin = self._make_stub_bin(
            {
                "tsc": (
                    "#!/usr/bin/env bash\n"
                    'if [[ "${1:-}" == "--version" ]]; then\n'
                    '    echo "Version ${STUB_TSC_VERSION:-7.1.2}"\n'
                    "    exit 0\n"
                    "fi\n"
                    'echo "STUB_TSC_ARGS:$*"\n'
                ),
            }
        )
        stub_path = f"{stub_bin}{os.pathsep}{path_without_tsc}"

        matched_res = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed", "--verbose"],
            cwd=self.repo_dir,
            env={"CI": "", "PATH": stub_path, "STUB_TSC_VERSION": "7.1.2"},
        )
        self.assertIn("STUB_TSC_ARGS:--noEmit -p jsconfig.json", matched_res.stdout)
        self.assertNotIn("differs from pinned", matched_res.stderr)

        mismatch_local = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed"],
            cwd=self.repo_dir,
            env={"CI": "", "PATH": stub_path, "STUB_TSC_VERSION": "6.9.0"},
        )
        self.assertIn(
            "WARNING: Active tsc (6.9.0) differs from pinned .github/workflows/ci.yml (7.1.2)",
            f"{mismatch_local.stdout}\n{mismatch_local.stderr}",
        )

        mismatch_ci = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed"],
            cwd=self.repo_dir,
            env={"CI": "true", "PATH": stub_path, "STUB_TSC_VERSION": "6.9.0"},
            check=False,
        )
        self.assertEqual(mismatch_ci.returncode, 1)
        self.assertIn(
            "Active tsc (6.9.0) does not match pinned .github/workflows/ci.yml (7.1.2)",
            f"{mismatch_ci.stdout}\n{mismatch_ci.stderr}",
        )

    def test_parallel_script_test_runner_avoids_pycache_and_propagates_failures(self) -> None:
        """run_python_script_tests shards across workers, writes zero __pycache__, and surfaces failures."""
        second_test = self.repo_dir / "tests" / "scripts" / "test_second.py"
        second_test.write_text(
            "import unittest\n"
            "class SecondStubTest(unittest.TestCase):\n"
            "    def test_one(self): self.assertEqual(2 + 2, 4)\n"
            "    def test_two(self): self.assertEqual(3 + 3, 6)\n",
            encoding="utf-8",
            newline="\n",
        )
        passed = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed"],
            cwd=self.repo_dir,
            env={"STRATOMICON_SCRIPT_TEST_WORKERS": "2"},
        )
        self.assertIn("Ran 2 script test(s) across 2 worker(s)", passed.stdout)
        self.assertEqual(list((self.repo_dir / "tests" / "scripts").rglob("__pycache__")), [])
        self.assertEqual(list((self.repo_dir / "tests" / "scripts").rglob("*.pyc")), [])

        serial = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed", "--serial"],
            cwd=self.repo_dir,
        )
        self.assertIn("Ran 2 script test(s) across 1 worker(s)", serial.stdout)

        second_test.write_text(
            "import unittest\n"
            "class SecondStubTest(unittest.TestCase):\n"
            '    def test_fails(self): self.fail("SCRIPT_TEST_FAIL_MARKER")\n',
            encoding="utf-8",
            newline="\n",
        )
        failed = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed"],
            cwd=self.repo_dir,
            env={"STRATOMICON_SCRIPT_TEST_WORKERS": "2"},
            check=False,
        )
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn("SCRIPT_TEST_FAIL_MARKER", failed.stderr)
        second_test.unlink()

    def test_workspace_stamp_stays_stable_across_commit_and_enforces_toctou_and_capabilities(self) -> None:
        """build/.verify-stamp survives git commit, enforces full/tsc bits, and blocks mid-run TOCTOU."""
        (self.repo_dir / ".gitignore").write_text("/build\n/dist\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", ".gitignore"], cwd=self.repo_dir)
        run_cmd(["git", "commit", "-m", "Ignore build"], cwd=self.repo_dir)

        stub_bin = self._make_stub_bin(
            {
                "tsc": (
                    "#!/usr/bin/env bash\n"
                    'if [[ "${1:-}" == "--version" ]]; then echo "Version 7.1.2"; exit 0; fi\n'
                    "exit 0\n"
                ),
            }
        )
        stub_path = f"{stub_bin}{os.pathsep}{os.environ.get('PATH', '')}"

        # Edit docs/note.md, run verify before commit, then commit -> --push skips cleanly.
        note = self.repo_dir / "docs" / "note.md"
        note.write_text("# Verified before commit\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "docs/note.md"], cwd=self.repo_dir)
        run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--serial"],
            cwd=self.repo_dir,
            env={"CI": "", "PATH": stub_path},
        )
        self.assertTrue((self.repo_dir / "build" / ".verify-stamp").is_file())

        run_cmd(["git", "commit", "-m", "Commit verified note"], cwd=self.repo_dir)
        reused = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--push"],
            cwd=self.repo_dir,
            env={"CI": "", "PATH": stub_path},
        )
        self.assertIn("Skipping full verify", reused.stdout)

        # Local non-full stamp must NOT satisfy --full --if-dirty.
        full_not_skipped = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--full", "--if-dirty", "--serial"],
            cwd=self.repo_dir,
            env={"CI": "", "PATH": stub_path},
        )
        self.assertNotIn("Skipping full verify", full_not_skipped.stdout)

        # Mid-run mutation suppresses stamp write (TOCTOU guard).
        stamp_file = self.repo_dir / "build" / ".verify-stamp"
        stamp_file.unlink(missing_ok=True)
        (self.repo_dir / "scripts" / "check-rules.py").write_text(
            "#!/usr/bin/env python3\n"
            "import pathlib\n"
            'pathlib.Path("docs/note.md").write_text("# Mutated mid-run\\n", encoding="utf-8")\n',
            encoding="utf-8",
            newline="\n",
        )
        mid_run = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--serial"],
            cwd=self.repo_dir,
            env={"CI": "", "PATH": stub_path},
        )
        self.assertIn("Working tree changed during verification", f"{mid_run.stdout}\n{mid_run.stderr}")
        self.assertFalse(stamp_file.exists())

    def test_timeout_diagnostics_non_gnu_timeout_guard_and_fast_parallel_mode(self) -> None:
        """run_with_timeout prints diagnostics, skips non-GNU timeout stubs, and --fast passes parallel/serial."""
        timeout_res = run_cmd(
            [
                BASH_EXECUTABLE,
                "-c",
                'TIMEOUT_BIN=timeout; source <(sed -n \'/^run_with_timeout()/,/^}/p\' scripts/verify.sh) '
                "&& run_with_timeout 1 sleep 10",
            ],
            cwd=self.repo_dir,
            check=False,
        )
        self.assertIn(timeout_res.returncode, (124, 137))
        self.assertIn("Command timed out after 1s", timeout_res.stderr)

        stub_bin = self._make_stub_bin(
            {
                "timeout": "#!/usr/bin/env bash\necho 'ERROR: Invalid syntax' >&2\nexit 1\n",
                "tsc": (
                    "#!/usr/bin/env bash\n"
                    'if [[ "${1:-}" == "--version" ]]; then echo "Version 7.1.2"; exit 0; fi\n'
                    "exit 0\n"
                ),
            }
        )
        stub_path = f"{stub_bin}{os.pathsep}{os.environ.get('PATH', '')}"
        (self.repo_dir / "jsconfig.json").write_text("{}\n", encoding="utf-8", newline="\n")

        fast_parallel = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--fast"],
            cwd=self.repo_dir,
            env={"CI": "", "PATH": stub_path},
        )
        self.assertIn("Fast verification passed", fast_parallel.stdout)

        fast_serial = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--fast", "--serial"],
            cwd=self.repo_dir,
            env={"CI": "", "PATH": stub_path},
        )
        self.assertIn("Fast verification passed", fast_serial.stdout)

    @unittest.skipIf(os.name == "nt", "POSIX process tree signal test")
    def test_parallel_verify_terminates_grandchildren_on_sigterm(self) -> None:
        """SIGTERM to parallel verify.sh terminates multi-command subshell grandchildren with zero orphans."""
        pid_file = self.repo_dir / "build" / "grandchild.pid"
        pid_file.parent.mkdir(parents=True, exist_ok=True)
        (self.repo_dir / "scripts" / "check-rules.py").write_text(
            "#!/usr/bin/env python3\n"
            "import os, pathlib, time\n"
            f'pathlib.Path({str(pid_file)!r}).write_text(str(os.getpid()), encoding="utf-8")\n'
            "time.sleep(30)\n",
            encoding="utf-8",
            newline="\n",
        )
        stub_bin = self._make_stub_bin(
            {
                "tsc": "#!/usr/bin/env bash\necho 'Version 7.1.2'\n",
            }
        )
        env = os.environ.copy()
        env["CI"] = ""
        env["PATH"] = f"{stub_bin}{os.pathsep}{env.get('PATH', '')}"

        with subprocess.Popen(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--fast"],
            cwd=str(self.repo_dir),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        ) as proc:
            try:
                deadline = time.monotonic() + 10.0
                while not pid_file.is_file() and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue(pid_file.is_file(), "grandchild python rules process never started")
                grandchild_pid = int(pid_file.read_text(encoding="utf-8").strip())

                proc.terminate()
                proc.wait(timeout=10)
                time.sleep(0.3)

                still_alive = True
                try:
                    os.kill(grandchild_pid, 0)
                except ProcessLookupError:
                    still_alive = False
                if still_alive:
                    os.kill(grandchild_pid, signal.SIGKILL)
                self.assertFalse(
                    still_alive,
                    f"grandchild pid {grandchild_pid} leaked after SIGTERM to parallel verify.sh",
                )
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait(timeout=5)

    def test_node_test_reporter_marks_cancelled_failed_and_emits_diagnostics_on_failure(self) -> None:
        """node-test-reporter.mjs marks cancelled-only runs FAILED and prints diagnostics only on failure."""
        probe = (
            'import reporter from "./scripts/node-test-reporter.mjs";\n'
            "async function collect(events) {\n"
            '  let out = "";\n'
            "  for await (const chunk of reporter((async function* () { for (const e of events) yield e; })())) {\n"
            "    out += chunk;\n"
            "  }\n"
            "  return out;\n"
            "}\n"
            "const cancelledOut = await collect([\n"
            '  { type: "test:diagnostic", data: { message: "WORKER_DIAG_MARKER" } },\n'
            '  { type: "test:fail", data: { file: "tests/a.test.mjs", name: "x", details: { error: { failureType: "cancelledByParent" } } } },\n'
            "]);\n"
            "const passOut = await collect([\n"
            '  { type: "test:diagnostic", data: { message: "QUIET_PASS_DIAG" } },\n'
            '  { type: "test:pass", data: { file: "tests/a.test.mjs", name: "ok", details: {} } },\n'
            "]);\n"
            'console.log(JSON.stringify({ cancelledOut, passOut }));\n'
        )
        res = run_cmd(["node", "--input-type=module", "-e", probe], cwd=self.repo_dir)
        payload = json.loads(res.stdout)
        self.assertIn("Node tests FAILED:", payload["cancelledOut"])
        self.assertIn("WORKER_DIAG_MARKER", payload["cancelledOut"])
        self.assertIn("Node tests PASSED:", payload["passOut"])
        self.assertNotIn("QUIET_PASS_DIAG", payload["passOut"])

    def test_strat_plugin_cli_check_integration_and_fail_closed_override(self) -> None:
        """verify.sh runs strat-plugin check when available, fails closed on bad STRAT_PLUGIN_BIN, and skips on none."""
        (self.repo_dir / "plugin.nom").write_text("NOM 1.0.0\n", encoding="utf-8", newline="\n")
        (self.repo_dir / "docs" / "note.md").write_text("# Trigger static check\n", encoding="utf-8", newline="\n")
        stub_dir = self._make_stub_bin(
            {
                "strat-plugin-ok": (
                    "#!/usr/bin/env bash\n"
                    'echo "Check passed: stub-plugin ($1 $2)"\n'
                ),
                "strat-plugin-fail": (
                    "#!/usr/bin/env bash\n"
                    'echo "Check failed with 1 error(s): [hygiene_unsafe_dom_assert]" >&2\n'
                    "exit 1\n"
                ),
            }
        )

        ok_res = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed"],
            cwd=self.repo_dir,
            env={"STRAT_PLUGIN_BIN": str(stub_dir / "strat-plugin-ok")},
        )
        self.assertIn("Check passed: stub-plugin (check ", ok_res.stdout)

        fail_res = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed"],
            cwd=self.repo_dir,
            env={"STRAT_PLUGIN_BIN": str(stub_dir / "strat-plugin-fail")},
            check=False,
        )
        self.assertNotEqual(fail_res.returncode, 0)
        self.assertIn("hygiene_unsafe_dom_assert", f"{fail_res.stdout}\n{fail_res.stderr}")

        bad_bin_res = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed"],
            cwd=self.repo_dir,
            env={"STRAT_PLUGIN_BIN": str(stub_dir / "missing-strat-plugin")},
            check=False,
        )
        self.assertNotEqual(bad_bin_res.returncode, 0)
        self.assertIn("STRAT_PLUGIN_BIN is not an executable file", f"{bad_bin_res.stdout}\n{bad_bin_res.stderr}")

        skip_res = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed"],
            cwd=self.repo_dir,
            env={"STRAT_PLUGIN_BIN": "none"},
        )
        self.assertNotIn("Check passed: stub-plugin", skip_res.stdout)


class ResolveBashExecutableTests(unittest.TestCase):
    """Verifies Windows Bash lookup skips System32/WindowsApps WSL stubs in favor of Git Bash."""

    def test_windows_lookup_skips_system32_and_windowsapps_wsl_shims(self) -> None:
        existing = {
            r"C:\Windows\System32\bash.exe",
            r"C:\Windows\SysWOW64\bash.exe",
            r"C:\Users\runneradmin\AppData\Local\Microsoft\WindowsApps\bash.exe",
            r"C:\Program Files\Git\bin\bash.exe",
        }
        resolved = resolve_bash_executable(
            os_name="nt",
            env={
                "PATH": (
                    r"C:\Windows\System32;"
                    r"C:\Windows\SysWOW64;"
                    r"C:\Users\runneradmin\AppData\Local\Microsoft\WindowsApps;"
                    r"C:\Program Files\Git\bin"
                ),
            },
            is_file=lambda candidate: candidate in existing,
            which_fn=lambda _: None,
        )
        self.assertEqual(resolved, r"C:\Program Files\Git\bin\bash.exe")

    def test_run_cmd_failure_includes_captured_stderr(self) -> None:
        with self.assertRaises(CommandExecutionError) as raised:
            run_cmd(
                [sys.executable, "-c", "import sys; sys.stderr.write('boom-detail\\n'); sys.exit(3)"],
                cwd=REPO_ROOT,
            )
        self.assertIn("boom-detail", str(raised.exception))


if __name__ == "__main__":
    unittest.main()
