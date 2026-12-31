#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Unit and integration tests for scripts/impact-scope.py automated change-impact resolution."""

from __future__ import annotations

import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True

SCRIPT_TESTS_DIR = str(pathlib.Path(__file__).resolve().parent)
if SCRIPT_TESTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_TESTS_DIR)

from shell_helpers import run_cmd

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
IMPACT_SCRIPT = REPO_ROOT / "scripts" / "impact-scope.py"


def run_impact(root: pathlib.Path, *args: str) -> dict[str, object]:
    """Runs scripts/impact-scope.py in JSON mode against `root` and parses output."""
    completed = subprocess.run(
        [sys.executable, "-B", str(IMPACT_SCRIPT), "--root", str(root), "--format", "json", *args],
        cwd=str(root),
        text=True,
        encoding="utf-8",
        capture_output=True,
        timeout=30,
        check=False,
    )
    if completed.returncode != 0:
        raise AssertionError(
            f"impact-scope.py exited {completed.returncode}\n"
            f"stdout:\n{completed.stdout}\nstderr:\n{completed.stderr}"
        )
    return json.loads(completed.stdout)


class ImpactScopeLiveRepoTests(unittest.TestCase):
    """Validates automated dependency graph resolution against the live stratomicon-files repo."""

    def test_verify_coverage_reaches_every_node_test_without_stale_bindings(self) -> None:
        completed = subprocess.run(
            [
                sys.executable,
                "-B",
                str(IMPACT_SCRIPT),
                "--root",
                str(REPO_ROOT),
                "--verify-coverage",
            ],
            cwd=str(REPO_ROOT),
            text=True,
            encoding="utf-8",
            capture_output=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(
            completed.returncode,
            0,
            f"coverage verification failed:\n{completed.stdout}\n{completed.stderr}",
        )

    def test_js_reverse_import_graph_is_sound_and_precise(self) -> None:
        # Leaf module in task mode runs only tests importing it (transitively) plus tsc, without packing.
        leaf = run_impact(
            REPO_ROOT,
            "--mode",
            "task",
            "--paths",
            "ui/domain/file_browser_virtualizer.js",
        )
        js_tests = leaf["js_tests"]
        self.assertIsInstance(js_tests, list)
        self.assertIn("tests/file_browser_virtualizer.test.mjs", js_tests)
        self.assertIn("tests/shell_lifecycle.test.mjs", js_tests)
        self.assertNotIn("tests/fs_adapter.test.mjs", js_tests)
        self.assertTrue(leaf["run_tsc"])
        self.assertFalse(leaf["pack_plugin"])

        # Same UI edit in merge mode also packs the .nomp archive and runs package_parity.
        merge_leaf = run_impact(
            REPO_ROOT,
            "--mode",
            "merge",
            "--paths",
            "ui/domain/file_browser_virtualizer.js",
        )
        self.assertTrue(merge_leaf["pack_plugin"])
        self.assertIn("tests/package_parity.test.mjs", merge_leaf["js_tests"])

    def test_manifest_ruleset_css_docs_and_scripts_fan_out_deterministically(self) -> None:
        css_task = run_impact(REPO_ROOT, "--mode", "task", "--paths", "ui/stratomicon-files.css")
        self.assertEqual(css_task["js_tests"], ["tests/package_parity.test.mjs"])
        self.assertFalse(css_task["pack_plugin"])
        self.assertFalse(css_task["run_tsc"])

        css_merge = run_impact(REPO_ROOT, "--mode", "merge", "--paths", "ui/stratomicon-files.css")
        self.assertTrue(css_merge["pack_plugin"])

        ruleset = run_impact(REPO_ROOT, "--mode", "task", "--paths", "rulesets/config.nom")
        self.assertTrue(ruleset["check_full_rules"])
        self.assertTrue(ruleset["pack_plugin"])
        self.assertIn("tests/package_parity.test.mjs", ruleset["js_tests"])
        self.assertIn("tests/shell_lifecycle.test.mjs", ruleset["js_tests"])

        docs_only = run_impact(REPO_ROOT, "--mode", "merge", "--paths", "docs/architecture.md")
        self.assertTrue(docs_only["check_full_rules"])
        self.assertEqual(docs_only["js_tests"], [])
        self.assertFalse(docs_only["run_tsc"])
        self.assertFalse(docs_only["pack_plugin"])

        wt_only = run_impact(REPO_ROOT, "--mode", "task", "--paths", "scripts/wt.sh")
        self.assertEqual(wt_only["js_tests"], [])
        self.assertEqual(wt_only["script_tests"], ["tests/scripts/test_wt.py"])
        self.assertEqual(wt_only["shell_check_files"], ["scripts/wt.sh"])

        ci_only = run_impact(REPO_ROOT, "--mode", "task", "--paths", "./.github/workflows/ci.yml")
        self.assertEqual(ci_only["changed_paths"], [".github/workflows/ci.yml"])
        self.assertTrue(ci_only["check_full_rules"])
        self.assertIn("tests/scripts/test_verify.py", ci_only["script_tests"])
        self.assertIn("tests/scripts/test_check_rules.py", ci_only["script_tests"])

        dot_skill = run_impact(
            REPO_ROOT,
            "--mode",
            "task",
            "--paths",
            "./.agents/skills/commit/SKILL.md",
        )
        self.assertEqual(dot_skill["changed_paths"], [".agents/skills/commit/SKILL.md"])
        self.assertEqual(dot_skill["rule_paths"], [".agents/skills/commit/SKILL.md"])

        shared_sh = run_impact(REPO_ROOT, "--mode", "task", "--paths", "scripts/_common.sh")
        self.assertTrue(shared_sh["check_full_rules"])
        self.assertTrue(shared_sh["pack_plugin"])
        self.assertIn("tests/scripts/test_wt.py", shared_sh["script_tests"])
        self.assertIn("tests/scripts/test_verify.py", shared_sh["script_tests"])
        self.assertIn("scripts/verify.sh", shared_sh["shell_check_files"])
        self.assertIn("scripts/pack-plugin.sh", shared_sh["shell_check_files"])
        self.assertIn("scripts/wt.sh", shared_sh["shell_check_files"])

        verify_edit = run_impact(REPO_ROOT, "--mode", "task", "--paths", "scripts/verify.sh")
        self.assertTrue(verify_edit["check_full_rules"])

    def test_reverse_deps_and_since_option_injection_guard(self) -> None:
        rev = run_impact(REPO_ROOT, "--reverse-deps", "ui/domain/file_browser_virtualizer.js")
        self.assertEqual(rev["target"], "ui/domain/file_browser_virtualizer.js")
        self.assertIn("tests/file_browser_virtualizer.test.mjs", rev["impacted_tests"])
        self.assertIn("tests/shell_lifecycle.test.mjs", rev["impacted_tests"])
        self.assertTrue(len(rev["impacted_modules"]) > 0)

        # --json alias works with --reverse-deps too.
        alias_res = subprocess.run(
            [
                sys.executable,
                "-B",
                str(IMPACT_SCRIPT),
                "--root",
                str(REPO_ROOT),
                "--reverse-deps",
                "ui/domain/file_browser_virtualizer.js",
                "--json",
            ],
            cwd=str(REPO_ROOT),
            text=True,
            encoding="utf-8",
            capture_output=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(alias_res.returncode, 0, alias_res.stderr)
        self.assertEqual(json.loads(alias_res.stdout), rev)

        # Option-like --since ref fails closed with exit 2.
        bad_since = subprocess.run(
            [
                sys.executable,
                "-B",
                str(IMPACT_SCRIPT),
                "--root",
                str(REPO_ROOT),
                "--since",
                "--output=/tmp/evil",
            ],
            cwd=str(REPO_ROOT),
            text=True,
            encoding="utf-8",
            capture_output=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(bad_since.returncode, 2)


class ImpactScopeGitDiffTests(unittest.TestCase):
    """Verifies git diff detection for version-only plugin.nom bumps and added runtime files."""

    def setUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory(prefix="stratomicon-files-impact-git-")
        self.repo_dir = pathlib.Path(self._temp_dir.name).resolve()
        run_cmd(["git", "init", "-b", "main"], cwd=self.repo_dir)
        run_cmd(["git", "config", "user.name", "Test User"], cwd=self.repo_dir)
        run_cmd(["git", "config", "user.email", "test@example.com"], cwd=self.repo_dir)
        run_cmd(["git", "config", "diff.mnemonicPrefix", "true"], cwd=self.repo_dir)

        (self.repo_dir / "plugin.nom").write_text(
            "NOM 1.0.0\n\nplugin 5fIlEbRw01 2026-12-06T00:00:00Z {\n"
            "    id stratomicon-files\n"
            "    version 0.10.0\n"
            "}\n",
            encoding="utf-8",
            newline="\n",
        )
        (self.repo_dir / "ui").mkdir(parents=True, exist_ok=True)
        (self.repo_dir / "ui" / "main.js").write_text("export const v = 1;\n", encoding="utf-8", newline="\n")
        (self.repo_dir / "tests").mkdir(parents=True, exist_ok=True)
        (self.repo_dir / "tests" / "package_parity.test.mjs").write_text(
            "// parity\n", encoding="utf-8", newline="\n"
        )
        (self.repo_dir / "tests" / "shell_lifecycle.test.mjs").write_text(
            'import { v } from "../ui/main.js";\nexport { v };\n',
            encoding="utf-8",
            newline="\n",
        )
        (self.repo_dir / "tests" / "file_browser_workspace_state.test.mjs").write_text(
            'import { v } from "../ui/main.js";\nexport { v };\n',
            encoding="utf-8",
            newline="\n",
        )
        run_cmd(["git", "add", "-A"], cwd=self.repo_dir)
        run_cmd(["git", "commit", "-m", "Initial"], cwd=self.repo_dir)

    def tearDown(self) -> None:
        self._temp_dir.cleanup()

    def test_version_only_plugin_nom_bump_narrows_to_rules_pack_and_parity(self) -> None:
        (self.repo_dir / "plugin.nom").write_text(
            "NOM 1.0.0\n\nplugin 5fIlEbRw01 2026-12-06T00:00:00Z {\n"
            "    id stratomicon-files\n"
            "    version 0.11.0\n"
            "}\n",
            encoding="utf-8",
            newline="\n",
        )
        plan = run_impact(self.repo_dir, "--mode", "task", "--changed")
        self.assertTrue(plan["check_full_rules"])
        self.assertTrue(plan["pack_plugin"])
        self.assertEqual(plan["js_tests"], ["tests/package_parity.test.mjs"])
        self.assertFalse(plan["run_tsc"])

        # Structural edit in plugin.nom expands to lifecycle tests and tsc.
        (self.repo_dir / "plugin.nom").write_text(
            "NOM 1.0.0\n\nplugin 5fIlEbRw01 2026-12-06T00:00:00Z {\n"
            "    id stratomicon-files\n"
            "    version 0.11.0\n"
            '    name "Files"\n'
            "}\n",
            encoding="utf-8",
            newline="\n",
        )
        structural = run_impact(self.repo_dir, "--mode", "task", "--changed")
        self.assertIn("tests/shell_lifecycle.test.mjs", structural["js_tests"])
        self.assertIn("tests/file_browser_workspace_state.test.mjs", structural["js_tests"])
        self.assertTrue(structural["run_tsc"])

    def test_newly_added_ui_file_triggers_pack_and_package_parity_in_task_mode(self) -> None:
        new_ui = self.repo_dir / "ui" / "extra_helper.js"
        new_ui.write_text("export const extra = true;\n", encoding="utf-8", newline="\n")
        plan = run_impact(self.repo_dir, "--mode", "task", "--changed")
        self.assertTrue(plan["pack_plugin"])
        self.assertIn("tests/package_parity.test.mjs", plan["js_tests"])
        self.assertTrue(plan["run_tsc"])

    def test_verify_coverage_flags_unreachable_test_even_with_non_empty_imports(self) -> None:
        (self.repo_dir / "tests" / "unmapped_helper.mjs").write_text(
            "export const h = 1;\n", encoding="utf-8", newline="\n"
        )
        (self.repo_dir / "tests" / "unreachable.test.mjs").write_text(
            'import { h } from "./unmapped_helper.mjs";\nexport { h };\n',
            encoding="utf-8",
            newline="\n",
        )
        res = subprocess.run(
            [sys.executable, "-B", str(IMPACT_SCRIPT), "--root", str(self.repo_dir), "--verify-coverage"],
            cwd=str(self.repo_dir),
            text=True,
            encoding="utf-8",
            capture_output=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(res.returncode, 1)
        self.assertIn("tests/unreachable.test.mjs", res.stderr)

    def test_git_status_z_handles_arrow_and_leading_space_filenames(self) -> None:
        special = self.repo_dir / "docs" / "a -> b.md"
        special.parent.mkdir(parents=True, exist_ok=True)
        special.write_text("# Arrow\n", encoding="utf-8", newline="\n")
        plan = run_impact(self.repo_dir, "--mode", "task", "--changed")
        self.assertIn("docs/a -> b.md", plan["changed_paths"])
        self.assertTrue(plan["check_full_rules"])

    def test_spaced_and_commented_dynamic_imports_expand_reverse_deps(self) -> None:
        (self.repo_dir / "tests" / "dynamic_spaced.test.mjs").write_text(
            'export async function load() { return import ("../ui/main.js"); }\n',
            encoding="utf-8",
            newline="\n",
        )
        (self.repo_dir / "tests" / "dynamic_commented.test.mjs").write_text(
            'export async function load() { return import /* lazy */ ("../ui/main.js"); }\n',
            encoding="utf-8",
            newline="\n",
        )
        plan = run_impact(self.repo_dir, "--mode", "task", "--paths", "ui/main.js")
        self.assertIn("tests/dynamic_spaced.test.mjs", plan["js_tests"])
        self.assertIn("tests/dynamic_commented.test.mjs", plan["js_tests"])
        rev = run_impact(self.repo_dir, "--reverse-deps", "ui/main.js")
        self.assertIn("tests/dynamic_spaced.test.mjs", rev["impacted_tests"])
        self.assertIn("tests/dynamic_commented.test.mjs", rev["impacted_tests"])


if __name__ == "__main__":
    unittest.main()
