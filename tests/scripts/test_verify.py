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
COMMON_SH_SCRIPT = REPO_ROOT / "scripts" / "_common.sh"
COMMON_PY_SCRIPT = REPO_ROOT / "scripts" / "_common.py"
SCRIPT_RUNNER = REPO_ROOT / "scripts" / "_run-script-tests.py"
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
        shutil.copy2(COMMON_SH_SCRIPT, scripts_dir / "_common.sh")
        shutil.copy2(COMMON_PY_SCRIPT, scripts_dir / "_common.py")
        shutil.copy2(SCRIPT_RUNNER, scripts_dir / "_run-script-tests.py")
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
        self.assertIn("FAIL tests/fail_demo.test.mjs:3 :: intentional red check", combined)
        self.assertIn("expected mismatch marker", combined)
        self.assertIn("Node tests FAILED: 0 passed, 1 failed", combined)
        self.assertIn("REPRO: ", combined)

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
            (["--paths", "-h"], {}),
            (["--paths", "ui/stratomicon-files.js", "-x"], {}),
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

    def test_workspace_stamp_invalidates_when_strat_plugin_bin_changes(self) -> None:
        """Mutating stub STRAT_PLUGIN_BIN content/mtime invalidates build/.verify-stamp (v3)."""
        (self.repo_dir / ".gitignore").write_text("/build\n/dist\n", encoding="utf-8", newline="\n")
        (self.repo_dir / "plugin.nom").write_text("NOM 1.0.0\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", ".gitignore", "plugin.nom"], cwd=self.repo_dir)
        run_cmd(["git", "commit", "-m", "Add gitignore and stub plugin.nom"], cwd=self.repo_dir)

        stub_bin = self._make_stub_bin(
            {
                "tsc": (
                    "#!/usr/bin/env bash\n"
                    'if [[ "${1:-}" == "--version" ]]; then echo "Version 7.1.2"; exit 0; fi\n'
                    "exit 0\n"
                ),
                "strat-plugin": (
                    "#!/usr/bin/env bash\n"
                    'echo "Check passed: stub-v1"\n'
                ),
            }
        )
        strat_bin = stub_bin / "strat-plugin"
        stub_path = f"{stub_bin}{os.pathsep}{os.environ.get('PATH', '')}"
        env = {"CI": "", "PATH": stub_path, "STRAT_PLUGIN_BIN": str(strat_bin)}

        run_cmd([BASH_EXECUTABLE, "scripts/verify.sh", "--serial"], cwd=self.repo_dir, env=env)
        stamp_file = self.repo_dir / "build" / ".verify-stamp"
        self.assertTrue(stamp_file.is_file())
        stamp_v1 = stamp_file.read_text(encoding="utf-8").strip()
        self.assertTrue(stamp_v1.startswith("v3:"), f"expected v3 stamp, got {stamp_v1!r}")

        # Unchanged binary reuses v3 stamp on --push.
        reused = run_cmd([BASH_EXECUTABLE, "scripts/verify.sh", "--push"], cwd=self.repo_dir, env=env)
        self.assertIn("Skipping full verify", reused.stdout)

        # Mutate stub STRAT_PLUGIN_BIN content and mtime -> v3 stamp must invalidate.
        strat_bin.write_text(
            "#!/usr/bin/env bash\n"
            "# mutated binary content\n"
            'echo "Check passed: stub-v2"\n',
            encoding="utf-8",
            newline="\n",
        )
        strat_bin.chmod(strat_bin.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        st = strat_bin.stat()
        os.utime(strat_bin, (st.st_atime + 10, st.st_mtime + 10))

        invalidated = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--push", "--serial"],
            cwd=self.repo_dir,
            env=env,
        )
        self.assertNotIn("Skipping full verify", invalidated.stdout)
        stamp_v2 = stamp_file.read_text(encoding="utf-8").strip()
        self.assertTrue(stamp_v2.startswith("v3:"), f"expected v3 stamp, got {stamp_v2!r}")
        self.assertNotEqual(stamp_v1, stamp_v2)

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

        # Commit plugin.nom and edit ONLY docs/note.md -> scoped mode skips strat-plugin check.
        run_cmd(["git", "add", "plugin.nom"], cwd=self.repo_dir)
        run_cmd(["git", "commit", "-m", "Commit plugin.nom"], cwd=self.repo_dir)
        (self.repo_dir / "docs" / "note.md").write_text("# Doc-only change\n", encoding="utf-8", newline="\n")
        doc_only_res = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--changed"],
            cwd=self.repo_dir,
            env={"STRAT_PLUGIN_BIN": str(stub_dir / "strat-plugin-ok")},
        )
        self.assertNotIn("Check passed: stub-plugin", doc_only_res.stdout)

    def test_explicit_paths_timing_repro_dist_nomp_gating_and_ci_stamp_skip(self) -> None:
        """--paths, --timing, STRATOMICON_VERIFY_DIST_NOMP gating, and CI stamp skip work cleanly."""
        # Record STRATOMICON_VERIFY_DIST_NOMP observed by package_parity.test.mjs.
        (self.repo_dir / "tests" / "package_parity.test.mjs").write_text(
            'import fs from "node:fs";\n'
            'import test from "node:test";\n'
            'test("record dist nomp env", () => {\n'
            '  fs.writeFileSync("build/dist_nomp_flag.txt", process.env.STRATOMICON_VERIFY_DIST_NOMP ?? "unset");\n'
            "});\n",
            encoding="utf-8",
            newline="\n",
        )
        (self.repo_dir / "build").mkdir(parents=True, exist_ok=True)
        run_cmd(["git", "add", "tests/package_parity.test.mjs"], cwd=self.repo_dir)
        run_cmd(["git", "commit", "-m", "Record env flag"], cwd=self.repo_dir)

        # --paths works on a clean repo without Git diffs, and --timing emits Timing: breakdown.
        paths_res = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--paths", "tests/package_parity.test.mjs", "--timing"],
            cwd=self.repo_dir,
        )
        self.assertIn("Scoped verification passed", paths_res.stdout)
        self.assertIn("Timing:", paths_res.stdout)
        self.assertEqual((self.repo_dir / "build" / "dist_nomp_flag.txt").read_text(encoding="utf-8"), "0")

        # Cannot combine --paths with --changed.
        bad_paths = run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--paths", "docs/note.md", "--changed"],
            cwd=self.repo_dir,
            check=False,
        )
        self.assertEqual(bad_paths.returncode, 2)

        # Full verify runs pack-plugin and sets STRATOMICON_VERIFY_DIST_NOMP=1.
        stub_bin = self._make_stub_bin(
            {"tsc": '#!/usr/bin/env bash\nif [[ "${1:-}" == "--version" ]]; then echo "Version 7.1.2"; fi\n'}
        )
        stub_path = f"{stub_bin}{os.pathsep}{os.environ.get('PATH', '')}"
        run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--serial", "--timing"],
            cwd=self.repo_dir,
            env={"CI": "", "PATH": stub_path},
        )
        self.assertEqual((self.repo_dir / "build" / "dist_nomp_flag.txt").read_text(encoding="utf-8"), "1")

        # CI without --if-dirty skips writing build/.verify-stamp.
        stamp_file = self.repo_dir / "build" / ".verify-stamp"
        stamp_file.unlink(missing_ok=True)
        run_cmd(
            [BASH_EXECUTABLE, "scripts/verify.sh", "--serial"],
            cwd=self.repo_dir,
            env={"CI": "true", "PATH": stub_path},
        )
        self.assertFalse(stamp_file.exists())

    def test_reporter_primitive_causes_internal_frame_stripping_truncation_and_cancelled_list(self) -> None:
        """node-test-reporter.mjs preserves non-object causes, strips node:internal, caps output, and lists cancelled."""
        probe = (
            'import reporter from "./scripts/node-test-reporter.mjs";\n'
            "async function collect(events) {\n"
            '  let out = "";\n'
            "  for await (const chunk of reporter((async function* () { for (const e of events) yield e; })())) {\n"
            "    out += chunk;\n"
            "  }\n"
            "  return out;\n"
            "}\n"
            "const longLines = Array.from({ length: 80 }, (_, i) => `    at frame_${i} (tests/big.test.mjs:${i + 1}:1)`).join('\\n');\n"
            "const out = await collect([\n"
            '  { type: "test:fail", data: { file: "tests/a.test.mjs", line: 12, name: "string throw", details: { error: { failureType: "testCodeFailure", cause: "raw-string-boom" } } } },\n'
            '  { type: "test:fail", data: { file: "tests/big.test.mjs", line: 44, name: "noisy stack", details: { error: { failureType: "testCodeFailure", cause: { stack: `Error: boom\\n    at node:internal/test_runner/test:10:5\\n    at userFn (tests/big.test.mjs:45:3)\\n${longLines}` } } } } },\n'
            '  { type: "test:fail", data: { file: "tests/a.test.mjs", line: 99, name: "cancelled child", details: { error: { failureType: "cancelledByParent" } } } },\n'
            "]);\n"
            'console.log(JSON.stringify({ out }));\n'
        )
        res = run_cmd(["node", "--input-type=module", "-e", probe], cwd=self.repo_dir)
        out = json.loads(res.stdout)["out"]
        self.assertIn("FAIL tests/a.test.mjs:12 :: string throw", out)
        self.assertIn("raw-string-boom", out)
        self.assertNotIn("[object Object]", out)
        self.assertIn("FAIL tests/big.test.mjs:44 :: noisy stack", out)
        self.assertNotIn("node:internal/", out)
        self.assertIn("truncated to 60 lines / 4096 bytes", out)
        self.assertIn("CANCELLED (1):", out)
        self.assertIn("tests/a.test.mjs:99 :: cancelled child", out)

    def test_reporter_handles_null_prototype_causes_without_crashing(self) -> None:
        """node-test-reporter.mjs safely formats thrown Object.create(null) plain and cyclic causes."""
        probe = (
            'import reporter from "./scripts/node-test-reporter.mjs";\n'
            "async function collect(events) {\n"
            '  let out = "";\n'
            "  for await (const chunk of reporter((async function* () { for (const e of events) yield e; })())) {\n"
            "    out += chunk;\n"
            "  }\n"
            "  return out;\n"
            "}\n"
            'const plainNullProto = Object.assign(Object.create(null), { code: "NULL_PROTO_MARKER" });\n'
            "const cyclicNullProto = Object.create(null);\n"
            "cyclicNullProto.self = cyclicNullProto;\n"
            "const out = await collect([\n"
            '  { type: "test:fail", data: { file: "tests/null.test.mjs", line: 5, name: "plain null-proto", details: { error: { failureType: "testCodeFailure", cause: plainNullProto } } } },\n'
            '  { type: "test:fail", data: { file: "tests/null.test.mjs", line: 9, name: "cyclic null-proto", details: { error: { failureType: "testCodeFailure", cause: cyclicNullProto } } } },\n'
            '  { type: "test:fail", data: { file: "tests/null.test.mjs", line: 12, name: "direct null-proto", details: { error: Object.create(null) } } },\n'
            "]);\n"
            'console.log(JSON.stringify({ out }));\n'
        )
        res = run_cmd(["node", "--input-type=module", "-e", probe], cwd=self.repo_dir)
        out = json.loads(res.stdout)["out"]
        self.assertIn("Node tests FAILED: 0 passed, 3 failed", out)
        self.assertIn("NULL_PROTO_MARKER", out)
        self.assertIn("[object null-prototype]", out)

    @unittest.skipIf(os.name == "nt", "POSIX signal termination test")
    def test_run_script_tests_terminates_worker_subprocesses_on_sigterm(self) -> None:
        """SIGTERM to _run-script-tests.py terminates active worker subprocesses without leaks."""
        sig_tests_dir = self.repo_dir / "build" / "sig_tests"
        sig_tests_dir.mkdir(parents=True, exist_ok=True)
        pid_a = sig_tests_dir / "worker_a.pid"
        pid_b = sig_tests_dir / "worker_b.pid"
        for name, pid_file in (("test_sig_a.py", pid_a), ("test_sig_b.py", pid_b)):
            (sig_tests_dir / name).write_text(
                "import os, pathlib, time, unittest\n"
                "class SlowWorkerTest(unittest.TestCase):\n"
                "    def test_block(self):\n"
                f"        pathlib.Path({str(pid_file)!r}).write_text(str(os.getpid()), encoding='utf-8', newline='\\n')\n"
                "        time.sleep(30)\n",
                encoding="utf-8",
                newline="\n",
            )

        with subprocess.Popen(
            [
                sys.executable,
                "-B",
                str(SCRIPT_RUNNER),
                "--workers",
                "2",
                "--start-dir",
                str(sig_tests_dir),
            ],
            cwd=str(self.repo_dir),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        ) as proc:
            worker_pids: list[int] = []
            try:
                deadline = time.monotonic() + 10.0
                while (not pid_a.is_file() or not pid_b.is_file()) and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue(pid_a.is_file() and pid_b.is_file(), "shard workers never started")
                worker_pids = [
                    int(pid_a.read_text(encoding="utf-8").strip()),
                    int(pid_b.read_text(encoding="utf-8").strip()),
                ]

                proc.terminate()
                proc.wait(timeout=10)
                self.assertEqual(proc.returncode, 128 + signal.SIGTERM)
                time.sleep(0.3)

                for wpid in worker_pids:
                    still_alive = True
                    try:
                        os.kill(wpid, 0)
                    except ProcessLookupError:
                        still_alive = False
                    self.assertFalse(still_alive, f"worker pid {wpid} leaked after SIGTERM")
            finally:
                for wpid in worker_pids:
                    try:
                        os.kill(wpid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                if proc.poll() is None:
                    proc.kill()
                    proc.wait(timeout=5)

    def test_common_sh_resolves_relative_and_absolute_commondir(self) -> None:
        """scripts/_common.sh resolve_primary_repo_root handles both relative and absolute commondir."""
        with tempfile.TemporaryDirectory(prefix="stratomicon-common-sh-") as tmp:
            base = pathlib.Path(tmp).resolve()
            primary = base / "stratomicon-files"
            wt_gitdir = primary / ".git" / "worktrees" / "demo"
            wt_gitdir.mkdir(parents=True, exist_ok=True)
            wt_root = base / "stratomicon-files-wt" / "demo"
            wt_root.mkdir(parents=True, exist_ok=True)
            (wt_root / ".git").write_text(f"gitdir: {wt_gitdir.as_posix()}\n", encoding="utf-8", newline="\n")

            # Relative commondir
            (wt_gitdir / "commondir").write_text("../..\n", encoding="utf-8", newline="\n")
            rel_out = run_cmd(
                [BASH_EXECUTABLE, "-c", f'source scripts/_common.sh && resolve_primary_repo_root "{wt_root.as_posix()}"'],
                cwd=self.repo_dir,
            )
            self.assertEqual(pathlib.Path(rel_out.stdout.strip()).resolve(), primary)

            # Absolute commondir
            (wt_gitdir / "commondir").write_text(f"{(primary / '.git').as_posix()}\n", encoding="utf-8", newline="\n")
            abs_out = run_cmd(
                [BASH_EXECUTABLE, "-c", f'source scripts/_common.sh && resolve_primary_repo_root "{wt_root.as_posix()}"'],
                cwd=self.repo_dir,
            )
            self.assertEqual(pathlib.Path(abs_out.stdout.strip()).resolve(), primary)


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
