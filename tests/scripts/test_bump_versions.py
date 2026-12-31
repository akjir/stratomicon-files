#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Unit and integration tests for scripts/bump-versions.py commit-time version bumping."""

from __future__ import annotations

import json
import os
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
BUMP_SCRIPT = REPO_ROOT / "scripts" / "bump-versions.py"

ISOLATED_ENV = {
    "ANTIGRAVITY_LS_ADDRESS": "",
    "ANTIGRAVITY_CSRF_TOKEN": "",
    "ANTIGRAVITY_CONVERSATION_ID": "",
}


def build_mock_repo(root: pathlib.Path, version: str = "0.1.0") -> None:
    """Creates a realistic stratomicon-files fixture including mirrors, ruleset, and historical ADR."""
    escaped_ver = version.replace(".", r"\.")
    files = {
        "plugin.nom": (
            "NOM 1.0.0\n\n"
            "# Top-level header comment mentioning version 9.9.9\n"
            "plugin 5fIlEbRw01 2026-12-06T00:00:00Z {\n"
            "    plugin_spec 0.5.0\n"
            "    id stratomicon-files\n"
            '    name "Files"\n'
            f'    description "Handles # hash and }} brace"\n'
            "    # Commented out version 8.8.8 with unmatched } brace\n"
            f"    version {version} # plugin version\n"
            "    origin external\n\n"
            "    ui_slot slot-window 2026-12-06T00:00:00Z {\n"
            "        id files-browser\n"
            f"        version {version}\n"
            "    }\n"
            "}\n"
        ),
        "rulesets/config.nom": (
            "NOM 1.0.0\n\n"
            "ruleset 5fIlRsCf01 2026-12-06T00:00:00Z {\n"
            "    ruleset_spec 0.5.0\n"
            "    version 0.1.0\n"
            "    namespace stratomicon-files\n"
            "}\n"
        ),
        "ui/stratomicon-files.js": "export function activate() {}\n",
        "assets/sample.txt": "asset\n",
        "README.md": (
            "# Stratomicon Files\n\n"
            f"Stratomicon Files (`{version}`) is an external desktop explorer plugin.\n"
            f'cp dist/plugins/stratomicon-files-{version}.nomp "<vault>/.stratomicon/plugins/"\n'
        ),
        "docs/architecture.md": (
            "# Stratomicon Files Architecture\n\n"
            f"This document describes `stratomicon-files` (`{version}`) with `STRAT-UIKIT 0.1.0-draft`.\n"
            f"Builds `dist/plugins/stratomicon-files-{version}.nomp`.\n"
        ),
        "docs/codebase-map.md": (
            "# Stratomicon Files Codebase Map\n\n"
            f"- `docs/specs/plugin-contract.md`: Normative `{version}` contract.\n"
            f'- `plugin.nom`: (`id stratomicon-files`, `name "Files"`, `version {version}`, `origin external`).\n'
            "- `STRAT-UIKIT 0.1.0-draft`.\n"
        ),
        "docs/guides/development.md": (
            "# Development Guide\n\n"
            f"Manual verification of `stratomicon-files` (`{version}`).\n"
            f"Build `dist/plugins/stratomicon-files-{version}.nomp`:\n"
            f"./scripts/pack-plugin.sh /tmp/stratomicon-files-{version}.nomp\n"
            f'cp dist/plugins/stratomicon-files-{version}.nomp "<vault>/.stratomicon/plugins/"\n'
        ),
        "docs/specs/plugin-contract.md": (
            f"# Stratomicon Files Plugin Contract (v{version})\n\n"
            f"This specification defines the `{version}` manifest and `STRAT-UI 0.1.0-draft`.\n"
            f'- Identity and provenance: `id stratomicon-files`, `name "Files"`, `version {version}`, `origin external`.\n'
        ),
        "docs/specs/stratomicon-host-api-extensions.md": (
            "# Host API\n\n"
            f"> `stratomicon-files` (`{version}`) declares `plugin_spec 0.5.0`.\n"
        ),
        "docs/decisions/0001-desktop-explorer-and-host-boundaries.md": (
            "# ADR 0001\n\n"
            f"Historical ADR for `stratomicon-files` (`{version}`) and `stratomicon-files-{version}.nomp`.\n"
        ),
        "tests/package_parity.test.mjs": (
            f'const EXPECTED_PLUGIN_VERSION = "{version}";\n'
            f'const DEFAULT_NOMP = "stratomicon-files-{version}.nomp";\n'
            f"const RE = /\\bversion\\s+{escaped_ver}\\b/;\n"
        ),
        "AGENTS.md": "# Rules\n",
        "CHANGELOG.md": "# Changelog\n",
        "types/stratomicon-plugin-sdk.d.ts": "interface Sample {}\n",
        "scripts/helper.py": "print('ok')\n",
    }
    for rel, content in files.items():
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8", newline="\n")


class BumpVersionsScriptTests(unittest.TestCase):
    """Verifies scripts/bump-versions.py detection, NOM parsing, mirrors, and validation."""

    def setUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory(prefix="stratomicon-files-bump-test-")
        self.root = pathlib.Path(self._temp_dir.name).resolve()
        build_mock_repo(self.root, version="0.1.0")
        run_cmd(["git", "init", "-b", "main"], cwd=self.root, env=ISOLATED_ENV)
        run_cmd(["git", "config", "user.name", "Test User"], cwd=self.root, env=ISOLATED_ENV)
        run_cmd(["git", "config", "user.email", "test@example.com"], cwd=self.root, env=ISOLATED_ENV)
        run_cmd(["git", "add", "-A"], cwd=self.root, env=ISOLATED_ENV)
        run_cmd(["git", "commit", "-m", "Initial fixture"], cwd=self.root, env=ISOLATED_ENV)

    def tearDown(self) -> None:
        self._temp_dir.cleanup()

    def run_bump(self, *args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
        return run_cmd(
            [sys.executable, "-B", str(BUMP_SCRIPT), "--root", str(self.root), *args],
            cwd=self.root,
            env=ISOLATED_ENV,
            check=check,
        )

    def test_dry_run_and_apply_with_staged_production_change_and_mirror_parity(self) -> None:
        """Staged ui/ edit previews without modifying files, then --apply syncs plugin.nom and mirrors."""
        (self.root / "ui/stratomicon-files.js").write_text(
            "export function activate() { return true; }\n",
            encoding="utf-8",
            newline="\n",
        )
        run_cmd(["git", "add", "ui/stratomicon-files.js"], cwd=self.root, env=ISOLATED_ENV)

        dry = self.run_bump("--staged")
        self.assertIn("Production changes (1): ui/stratomicon-files.js", dry.stdout)
        self.assertIn("Current version: stratomicon-files 0.1.0", dry.stdout)
        self.assertIn("Dry-run version: stratomicon-files (0.1.0 -> 0.2.0)", dry.stdout)
        self.assertIn("Would modify (8):", dry.stdout)
        self.assertIn("Versions: stratomicon-files 0.2.0", dry.stdout)
        # Dry-run must leave files untouched.
        self.assertIn("    version 0.1.0 # plugin version\n", (self.root / "plugin.nom").read_text(encoding="utf-8"))

        applied = self.run_bump("--staged", "--apply")
        self.assertIn("Applied version: stratomicon-files (0.1.0 -> 0.2.0)", applied.stdout)
        self.assertIn("Modified files (8):", applied.stdout)
        self.assertIn("Versions: stratomicon-files 0.2.0", applied.stdout)

        # Depth-1 plugin.nom updated (comment preserved); nested ui_slot version and comment lines untouched.
        plugin_nom = (self.root / "plugin.nom").read_text(encoding="utf-8")
        self.assertIn("    version 0.2.0 # plugin version\n", plugin_nom)
        self.assertIn("        version 0.1.0\n", plugin_nom)
        self.assertIn("# Commented out version 8.8.8 with unmatched } brace\n", plugin_nom)

        # Ruleset schema version stays pinned at 0.1.0.
        ruleset_nom = (self.root / "rulesets/config.nom").read_text(encoding="utf-8")
        self.assertIn("    version 0.1.0\n", ruleset_nom)

        # Historical ADRs must never be touched.
        adr = (self.root / "docs/decisions/0001-desktop-explorer-and-host-boundaries.md").read_text(
            encoding="utf-8"
        )
        self.assertIn("`stratomicon-files` (`0.1.0`)", adr)
        self.assertIn("stratomicon-files-0.1.0.nomp", adr)

        # All mirrors updated while spec drafts stay untouched.
        readme = (self.root / "README.md").read_text(encoding="utf-8")
        self.assertIn("Stratomicon Files (`0.2.0`)", readme)
        self.assertIn("stratomicon-files-0.2.0.nomp", readme)

        arch = (self.root / "docs/architecture.md").read_text(encoding="utf-8")
        self.assertIn("`stratomicon-files` (`0.2.0`)", arch)
        self.assertIn("stratomicon-files-0.2.0.nomp", arch)
        self.assertIn("`STRAT-UIKIT 0.1.0-draft`", arch)

        codebase_map = (self.root / "docs/codebase-map.md").read_text(encoding="utf-8")
        self.assertIn("Normative `0.2.0` contract", codebase_map)
        self.assertIn("`version 0.2.0`", codebase_map)
        self.assertIn("`STRAT-UIKIT 0.1.0-draft`", codebase_map)

        dev_guide = (self.root / "docs/guides/development.md").read_text(encoding="utf-8")
        self.assertIn("`stratomicon-files` (`0.2.0`)", dev_guide)
        self.assertEqual(dev_guide.count("stratomicon-files-0.2.0.nomp"), 3)
        self.assertNotIn("stratomicon-files-0.1.0.nomp", dev_guide)

        contract = (self.root / "docs/specs/plugin-contract.md").read_text(encoding="utf-8")
        self.assertIn("# Stratomicon Files Plugin Contract (v0.2.0)", contract)
        self.assertIn("This specification defines the `0.2.0` manifest", contract)
        self.assertIn("`version 0.2.0`", contract)
        self.assertIn("`STRAT-UI 0.1.0-draft`", contract)

        host_ext = (self.root / "docs/specs/stratomicon-host-api-extensions.md").read_text(
            encoding="utf-8"
        )
        self.assertIn("`stratomicon-files` (`0.2.0`)", host_ext)

        parity = (self.root / "tests/package_parity.test.mjs").read_text(encoding="utf-8")
        self.assertIn('EXPECTED_PLUGIN_VERSION = "0.2.0"', parity)
        self.assertIn("stratomicon-files-0.2.0.nomp", parity)
        self.assertIn(r"/\bversion\s+0\.2\.0\b/", parity)

    def test_doc_test_script_type_only_changes_are_noop(self) -> None:
        """Non-production changes never trigger a minor bump unless --force is passed."""
        non_prod_paths = [
            "README.md",
            "AGENTS.md",
            "CHANGELOG.md",
            "docs/architecture.md",
            "docs/specs/plugin-contract.md",
            "tests/package_parity.test.mjs",
            "scripts/helper.py",
            "types/stratomicon-plugin-sdk.d.ts",
            ".agents/skills/commit/SKILL.md",
            "./.github/workflows/ci.yml",
            "jsconfig.json",
            "stratomicon-files.code-workspace",
            "ui/README.md",
        ]
        result = self.run_bump("--paths", *non_prod_paths)
        self.assertIn("No stratomicon-files version bump required.", result.stdout)
        self.assertNotIn("Versions:", result.stdout)

        forced = self.run_bump("--paths", *non_prod_paths, "--force")
        self.assertIn("Trigger: --force", forced.stdout)
        self.assertIn("Versions: stratomicon-files 0.2.0", forced.stdout)

    def test_production_path_triggers_and_since_ref(self) -> None:
        """plugin.nom, rulesets/**, ui/**, assets/** trigger bumps including via --since <ref>."""
        for prod_path in ("plugin.nom", "rulesets/config.nom", "ui/foo.js", "assets/icon.svg"):
            res = self.run_bump("--paths", prod_path)
            self.assertIn(f"Production changes (1): {prod_path}", res.stdout)
            self.assertIn("Versions: stratomicon-files 0.2.0", res.stdout)

        run_cmd(["git", "checkout", "-b", "feature-a"], cwd=self.root, env=ISOLATED_ENV)
        (self.root / "assets/sample.txt").write_text("updated\n", encoding="utf-8", newline="\n")
        run_cmd(["git", "add", "assets/sample.txt"], cwd=self.root, env=ISOLATED_ENV)
        run_cmd(["git", "commit", "-m", "Update asset"], cwd=self.root, env=ISOLATED_ENV)

        since_res = self.run_bump("--since", "main")
        self.assertIn("Production changes (1): assets/sample.txt", since_res.stdout)
        self.assertIn("Versions: stratomicon-files 0.2.0", since_res.stdout)

    def test_explicit_set_version_and_invalid_semver_rejection(self) -> None:
        """--set jumps directly to explicit SemVer and rejects malformed SemVer values."""
        applied = self.run_bump("--set", "0.10.0", "--apply")
        self.assertIn("Trigger: --set 0.10.0", applied.stdout)
        self.assertIn("Versions: stratomicon-files 0.10.0", applied.stdout)
        self.assertIn(
            "    version 0.10.0 # plugin version\n",
            (self.root / "plugin.nom").read_text(encoding="utf-8"),
        )
        self.assertIn(
            "stratomicon-files-0.10.0.nomp",
            (self.root / "README.md").read_text(encoding="utf-8"),
        )
        self.assertIn(
            "    version 0.1.0\n",
            (self.root / "rulesets/config.nom").read_text(encoding="utf-8"),
        )

        # Follow-up auto-bump increments 0.10.0 -> 0.11.0.
        next_dry = self.run_bump("--paths", "ui/stratomicon-files.js")
        self.assertIn("Versions: stratomicon-files 0.11.0", next_dry.stdout)

        for bad_version in ("v0.10.0", "0.10", "01.0.0", "0.10.0-rc.1", "1.2.3\n", "abc", ""):
            rejected = self.run_bump("--set", bad_version, check=False)
            self.assertEqual(rejected.returncode, 2, f"Expected exit 2 for {bad_version!r}")
            self.assertIn("Invalid SemVer", rejected.stderr)

    def test_nom_hash_comment_and_nested_block_depth_handling(self) -> None:
        """Depth-1 NOM parser ignores # comments and nested blocks even when version appears after them."""
        (self.root / "plugin.nom").write_text(
            "NOM 1.0.0\n\n"
            "plugin 5fIlEbRw01 2026-12-06T00:00:00Z {\n"
            "    plugin_spec 0.5.0\n"
            "    id stratomicon-files\n"
            "    # version 9.9.9 }\n"
            "    ui_slot slot-window 2026-12-06T00:00:00Z {\n"
            "        id files-browser\n"
            "        version 7.7.7\n"
            "    }\n"
            "    version 0.4.2 # trailing comment with }\n"
            "}\n",
            encoding="utf-8",
            newline="\n",
        )
        applied = self.run_bump("--paths", "ui/stratomicon-files.js", "--apply")
        self.assertIn("Applied version: stratomicon-files (0.4.2 -> 0.5.0)", applied.stdout)
        updated = (self.root / "plugin.nom").read_text(encoding="utf-8")
        self.assertIn("    # version 9.9.9 }\n", updated)
        self.assertIn("        version 7.7.7\n", updated)
        self.assertIn("    version 0.5.0 # trailing comment with }\n", updated)

    def test_minimal_repo_without_mirrors_and_real_repo_dry_run(self) -> None:
        """Missing optional mirror files are skipped cleanly, and real repo dry-run works."""
        minimal_dir = self.root / "minimal"
        minimal_dir.mkdir()
        (minimal_dir / "plugin.nom").write_text(
            "NOM 1.0.0\n\nplugin 5fIlEbRw01 2026-12-06T00:00:00Z {\n"
            "    plugin_spec 0.5.0\n"
            "    id stratomicon-files\n"
            "    version 0.1.0\n"
            "}\n",
            encoding="utf-8",
            newline="\n",
        )
        res = run_cmd(
            [
                sys.executable,
                "-B",
                str(BUMP_SCRIPT),
                "--root",
                str(minimal_dir),
                "--set",
                "0.3.0",
                "--apply",
            ],
            cwd=minimal_dir,
            env=ISOLATED_ENV,
        )
        self.assertIn("Modified files (1): plugin.nom", res.stdout)
        self.assertIn("version 0.3.0", (minimal_dir / "plugin.nom").read_text(encoding="utf-8"))

        # Dry-run against the real repository with --set must not modify files and must detect mirrors.
        real_dry = run_cmd(
            [
                sys.executable,
                "-B",
                str(BUMP_SCRIPT),
                "--root",
                str(REPO_ROOT),
                "--set",
                "0.99.0",
            ],
            cwd=REPO_ROOT,
            env=ISOLATED_ENV,
        )
        self.assertIn("Versions: stratomicon-files 0.99.0", real_dry.stdout)
        for mirror in (
            "plugin.nom",
            "README.md",
            "docs/architecture.md",
            "docs/codebase-map.md",
            "docs/guides/development.md",
            "docs/specs/plugin-contract.md",
            "docs/specs/stratomicon-host-api-extensions.md",
            "tests/package_parity.test.mjs",
        ):
            self.assertIn(mirror, real_dry.stdout)
        self.assertNotIn("rulesets/config.nom", real_dry.stdout)
        self.assertNotIn("docs/decisions/", real_dry.stdout)

    def test_check_json_flag_injection_and_removed_plain_version_regex(self) -> None:
        """--check detects mirror drift without writing, --json emits valid JSON, and -since refs fail closed."""
        # Aligned repo passes --check --json cleanly.
        aligned = self.run_bump("--check", "--json")
        aligned_payload = json.loads(aligned.stdout)
        self.assertTrue(aligned_payload["ok"])
        self.assertEqual(aligned_payload["drifts"], [])
        self.assertEqual(aligned_payload["current_version"], "0.1.0")

        # Introduce mirror drift in README.md and verify --check exits 1 without modifying files.
        readme_path = self.root / "README.md"
        drifted_text = readme_path.read_text(encoding="utf-8").replace("0.1.0", "0.0.9")
        readme_path.write_text(drifted_text, encoding="utf-8", newline="\n")
        drift_res = self.run_bump("--check", "--json", check=False)
        self.assertEqual(drift_res.returncode, 1)
        drift_payload = json.loads(drift_res.stdout)
        self.assertFalse(drift_payload["ok"])
        self.assertTrue(any("README.md" in item for item in drift_payload["drifts"]))
        self.assertEqual(readme_path.read_text(encoding="utf-8"), drifted_text)

        # --check cannot be combined with --apply.
        bad_combo = self.run_bump("--check", "--apply", check=False)
        self.assertEqual(bad_combo.returncode, 2)

        # Option-like --since ref fails closed with exit 2.
        bad_since = self.run_bump("--since", "--output=/tmp/pwn", check=False)
        self.assertEqual(bad_since.returncode, 2)

        # Unrelated plain `version 0.1.0` prose inside package_parity.test.mjs is NOT rewritten
        # now that PARITY_PLAIN_VERSION_RE has been removed.
        parity_path = self.root / "tests/package_parity.test.mjs"
        parity_path.write_text(
            parity_path.read_text(encoding="utf-8") + '// schema version 0.1.0 must stay untouched\n',
            encoding="utf-8",
            newline="\n",
        )
        applied_json = self.run_bump("--set", "0.2.0", "--apply", "--json")
        applied_payload = json.loads(applied_json.stdout)
        self.assertTrue(applied_payload["applied"])
        self.assertEqual(applied_payload["target_version"], "0.2.0")
        self.assertIn("plugin.nom", applied_payload["modified_files"])
        updated_parity = parity_path.read_text(encoding="utf-8")
        self.assertIn('EXPECTED_PLUGIN_VERSION = "0.2.0"', updated_parity)
        self.assertIn("// schema version 0.1.0 must stay untouched\n", updated_parity)
        if os.name != "nt":
            self.assertEqual((self.root / "plugin.nom").stat().st_mode & 0o777, 0o644)

        # No-op --json reports bump_required=False.
        noop_json = self.run_bump("--paths", "README.md", "--json")
        noop_payload = json.loads(noop_json.stdout)
        self.assertFalse(noop_payload["bump_required"])
        self.assertEqual(noop_payload["trigger"], "none")


if __name__ == "__main__":
    unittest.main()
