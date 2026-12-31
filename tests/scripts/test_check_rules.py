#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Unit and integration tests for scripts/check-rules.py."""

from __future__ import annotations

import importlib.util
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
CHECK_RULES_PATH = REPO_ROOT / "scripts" / "check-rules.py"


def load_check_rules_module():
    spec = importlib.util.spec_from_file_location("stratomicon_files_check_rules", CHECK_RULES_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


CHECK_RULES = load_check_rules_module()


class CheckRulesPathScopingTests(unittest.TestCase):
    """Verifies dotfile-safe --paths filtering in scripts/check-rules.py."""

    def test_filter_workspace_files_matches_files_dirs_and_preserves_leading_dot_paths(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-filter-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            targets = [
                root / ".agents" / "skills" / "commit" / "SKILL.md",
                root / ".github" / "workflows" / "ci.yml",
                root / "ui" / "demo.js",
                root / "docs" / "architecture.md",
            ]
            for target in targets:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text("x\n", encoding="utf-8", newline="\n")

            files = CHECK_RULES.iter_workspace_files(root)
            matched_dotfiles = CHECK_RULES.filter_workspace_files(
                files,
                [
                    "./.agents/skills/commit/SKILL.md",
                    ".github/workflows/",
                ],
                root=root,
            )
            matched_rels = [path.relative_to(root).as_posix() for path in matched_dotfiles]
            self.assertEqual(
                matched_rels,
                [
                    ".agents/skills/commit/SKILL.md",
                    ".github/workflows/ci.yml",
                ],
            )

            matched_dir = CHECK_RULES.filter_workspace_files(files, ["ui"], root=root)
            self.assertEqual(
                [path.relative_to(root).as_posix() for path in matched_dir],
                ["ui/demo.js"],
            )


class CheckRulesCiAndVerifyParityTests(unittest.TestCase):
    """Verifies CI workflow pinning and verify.sh / impact-scope parity rules."""

    def test_ci_workflow_pinning_rejects_unpinned_tsc_old_actions_missing_timeout_and_missing_full(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-ci-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            ci_path = root / ".github" / "workflows" / "ci.yml"
            ci_path.parent.mkdir(parents=True, exist_ok=True)
            ci_path.write_text(
                "jobs:\n"
                "  verify:\n"
                "    steps:\n"
                "      - uses: actions/checkout@v4\n"
                "      - uses: actions/setup-python@v5\n"
                "      - uses: actions/setup-node@v4\n"
                "      - run: npm install -g typescript\n"
                "      - run: ./scripts/verify.sh\n",
                encoding="utf-8",
                newline="\n",
            )
            errors: list[str] = []
            CHECK_RULES.check_ci_workflow_pinning(root, errors)
            joined = "\n".join(errors)
            self.assertIn("unpinned 'npm install -g typescript'", joined)
            self.assertIn("deprecated Node 20 GitHub Action", joined)
            self.assertIn("timeout-minutes", joined)
            self.assertIn("./scripts/verify.sh --full", joined)

    def test_verify_script_parity_rejects_missing_node_flags_and_orphan_tests(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-verify-parity-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            scripts_dir = root / "scripts"
            scripts_dir.mkdir(parents=True, exist_ok=True)
            (scripts_dir / "verify.sh").write_text(
                "run_node_tests() {\n"
                '    node --test tests/*.test.mjs\n'
                "}\n"
                "run_scoped_verification() {\n"
                "    python3 scripts/impact-scope.py --format shell\n"
                "}\n",
                encoding="utf-8",
                newline="\n",
            )
            impact_src = REPO_ROOT / "scripts" / "impact-scope.py"
            common_src = REPO_ROOT / "scripts" / "_common.py"
            (scripts_dir / "impact-scope.py").write_text(
                impact_src.read_text(encoding="utf-8"),
                encoding="utf-8",
                newline="\n",
            )
            (scripts_dir / "_common.py").write_text(
                common_src.read_text(encoding="utf-8"),
                encoding="utf-8",
                newline="\n",
            )
            (root / "ui").mkdir(parents=True, exist_ok=True)
            (root / "ui" / "demo.js").write_text("export const x = 1;\n", encoding="utf-8", newline="\n")
            tests_dir = root / "tests"
            tests_dir.mkdir(parents=True, exist_ok=True)
            (tests_dir / "mapped.test.mjs").write_text(
                'import { x } from "../ui/demo.js";\nexport { x };\n',
                encoding="utf-8",
                newline="\n",
            )
            (tests_dir / "orphan.test.mjs").write_text(
                "// orphan test without imports or explicit binding\n",
                encoding="utf-8",
                newline="\n",
            )

            errors: list[str] = []
            CHECK_RULES.check_verify_script_parity(root, errors)
            joined = "\n".join(errors)
            self.assertIn("--test-force-exit", joined)
            self.assertIn("--test-timeout=", joined)
            self.assertIn("tests/orphan.test.mjs", joined)
            self.assertIn("explicit test binding", joined)

    def test_real_repo_passes_ci_and_verify_script_parity(self) -> None:
        errors: list[str] = []
        CHECK_RULES.check_ci_workflow_pinning(REPO_ROOT, errors)
        CHECK_RULES.check_verify_script_parity(REPO_ROOT, errors)
        self.assertEqual(errors, [], f"unexpected live parity errors: {errors}")

    def test_sdk_types_parity_rejects_truncated_union_and_detects_healthy_sibling_drift(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-sdk-parity-") as temp_dir:
            base = pathlib.Path(temp_dir).resolve()
            plugin_root = base / "stratomicon-files"
            sibling_sdk = base / "stratomicon" / "sdk" / "types" / "stratomicon-plugin-sdk.d.ts"
            local_sdk = plugin_root / "types" / "stratomicon-plugin-sdk.d.ts"
            sibling_sdk.parent.mkdir(parents=True, exist_ok=True)
            local_sdk.parent.mkdir(parents=True, exist_ok=True)

            healthy_dts = "type Demo = { a: 1 } | { b: 2 };\n"
            truncated_dts = "type Demo =\n    | { a: 1 }\n\ninterface After {}\n"

            local_sdk.write_text(truncated_dts, encoding="utf-8", newline="\n")
            sibling_sdk.write_text(healthy_dts, encoding="utf-8", newline="\n")
            errors: list[str] = []
            advisories: list[str] = []
            CHECK_RULES.check_sdk_types_parity(errors, advisories, root=plugin_root)
            self.assertTrue(any("truncated multiline union" in err for err in errors), errors)

            local_sdk.write_text("type Demo = { a: 99 };\n", encoding="utf-8", newline="\n")
            errors.clear()
            advisories.clear()
            CHECK_RULES.check_sdk_types_parity(errors, advisories, root=plugin_root)
            self.assertTrue(any("drifted from Stratomicon SDK" in err for err in errors), errors)

            local_sdk.write_text(healthy_dts, encoding="utf-8", newline="\n")
            sibling_sdk.write_text(truncated_dts, encoding="utf-8", newline="\n")
            errors.clear()
            advisories.clear()
            CHECK_RULES.check_sdk_types_parity(errors, advisories, root=plugin_root)
            self.assertEqual(errors, [])
            self.assertTrue(any("truncated unions" in adv for adv in advisories), advisories)


class CheckRulesAuditDiffTests(unittest.TestCase):
    """Verifies check-rules.py --audit-diff security, perf, disposal, and OOM test cues."""

    def test_audit_diff_flags_ui_js_and_node_test_antipatterns(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-audit-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            js_file = root / "ui" / "demo.js"
            js_file.parent.mkdir(parents=True, exist_ok=True)
            js_file.write_text(
                "export function demo(el, items, win, obj) {\n"
                "    win.postMessage({ ok: true }, '*');\n"
                "    for (const key in obj) { void key; }\n"
                "    const token = Math.random();\n"
                "    setInterval(() => {}, 100);\n"
                "    for (const item of items) {\n"
                "        const rect = el.getBoundingClientRect();\n"
                "        if (items.includes(item) && rect.width > 0 && token > 0) {}\n"
                "    }\n"
                "}\n",
                encoding="utf-8",
                newline="\n",
            )
            test_file = root / "tests" / "demo.test.mjs"
            test_file.parent.mkdir(parents=True, exist_ok=True)
            test_file.write_text(
                "assert.equal(document.getElementById('root'), null);\n",
                encoding="utf-8",
                newline="\n",
            )
            added = {
                "ui/demo.js": [
                    (2, "    win.postMessage({ ok: true }, '*');"),
                    (3, "    for (const key in obj) { void key; }"),
                    (4, "    const token = Math.random();"),
                    (5, "    setInterval(() => {}, 100);"),
                    (7, "        const rect = el.getBoundingClientRect();"),
                    (8, "        if (items.includes(item) && rect.width > 0 && token > 0) {}"),
                ],
                "tests/demo.test.mjs": [
                    (1, "assert.equal(document.getElementById('root'), null);"),
                ],
            }
            findings = CHECK_RULES.audit_diff_lines(root, added)
            joined = "\n".join(findings)
            self.assertIn("P-TRANSPORT-SECURITY", joined)
            self.assertIn("P-PROTO-SAFE", joined)
            self.assertIn("P-SECRET-HYGIENE", joined)
            self.assertIn("P-DISPOSE-RESOURCES", joined)
            self.assertIn("P-BATCH-DOM", joined)
            self.assertIn("P-NO-QUADRATIC", joined)
            self.assertIn("OOM-GUARDRAIL", joined)

    def test_collect_diff_added_lines_handles_mnemonic_prefix_on_working_tree_diff(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-audit-git-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            run_cmd(["git", "init", "-b", "main"], cwd=root)
            run_cmd(["git", "config", "user.email", "test@example.com"], cwd=root)
            run_cmd(["git", "config", "user.name", "Test"], cwd=root)
            run_cmd(["git", "config", "diff.mnemonicPrefix", "true"], cwd=root)

            target = root / "ui" / "demo.js"
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("export const a = 1;\n", encoding="utf-8", newline="\n")
            run_cmd(["git", "add", "."], cwd=root)
            run_cmd(["git", "commit", "-m", "init"], cwd=root)

            target.write_text(
                "export const a = 1;\nexport const b = Math.random();\n",
                encoding="utf-8",
                newline="\n",
            )
            added = CHECK_RULES._collect_diff_added_lines(root, "HEAD")
            self.assertIn("ui/demo.js", added)
            findings = CHECK_RULES.audit_diff_lines(root, added)
            self.assertTrue(any("P-SECRET-HYGIENE" in item for item in findings), findings)

    def test_cli_audit_diff_fail_on_audit_flag(self) -> None:
        completed = subprocess.run(
            [sys.executable, "-B", str(CHECK_RULES_PATH), "--audit-diff", "HEAD..HEAD"],
            cwd=str(REPO_ROOT),
            text=True,
            encoding="utf-8",
            capture_output=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("Audit diff clean", completed.stdout)


class CheckRulesCssAndRemovedHostTokensTests(unittest.TestCase):
    """Verifies single-scale CSS density, reduced-motion, and retired host token checks."""

    def test_css_rules_reject_removed_host_density_selectors_without_false_positives(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-css-density-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            css_path = root / "ui" / "stratomicon-files.css"
            css_path.parent.mkdir(parents=True, exist_ok=True)

            allowed_css = (
                '/* html[data-density="compact"] --header-height --surface-2 .skit-card-compact in comments */\n'
                'html[data-theme="light"] .sf-card {\n'
                "    background: var(--surface);\n"
                "}\n"
                'html[data-motion="reduce"] .sf-card {\n'
                "    transition: none;\n"
                "}\n"
                "@media (prefers-reduced-motion: reduce) {\n"
                "    .sf-card {\n"
                "        transition: none;\n"
                "    }\n"
                "}\n"
                'html[data-theme="light"] .sf-chart[data-density="high"] {\n'
                "    gap: 4px;\n"
                "}\n"
                'html:has(.sf-chart[data-density="high"]) .sf-panel,\n'
                'html:not(.sf-chart[data-density="high"]) .sf-panel {\n'
                "    gap: 4px;\n"
                "}\n"
                ".sf-card::after {\n"
                '    content: "html[data-density=\'compact\'] --header-height --surface-2 .btn-subtle";\n'
                "}\n"
            )
            css_path.write_text(allowed_css, encoding="utf-8", newline="\n")
            errors: list[str] = []
            CHECK_RULES.check_css_rules(errors, root=root)
            self.assertEqual(errors, [], f"unexpected errors on allowed CSS: {errors}")

            forbidden_css = (
                'html[data-motion="reduce"] .sf-row { transition: none; }\n'
                "@media (prefers-reduced-motion: reduce) { .sf-row { transition: none; } }\n"
                'html[data-density="compact"] .sf-row { gap: 4px; }\n'
                ":root[data-density] .sf-toolbar { padding: 4px; }\n"
                'html[data-theme="light"][data-density="compact"] .sf-panel { gap: 2px; }\n'
                'html:not([data-density="comfortable"]) .sf-item { padding: 2px; }\n'
                "@media (min-width: 600px) {\n"
                "    .sf-other:hover,\n"
                '    HTML[DATA-DENSITY="compact"] .sf-nested { gap: 2px; }\n'
                '    :root[data-density="compact"] .sf-nested-root { gap: 2px; }\n'
                "}\n"
            )
            css_path.write_text(forbidden_css, encoding="utf-8", newline="\n")
            errors.clear()
            CHECK_RULES.check_css_rules(errors, root=root)
            density_errors = [err for err in errors if "css_removed_host_density" in err]
            self.assertEqual(
                len(density_errors),
                6,
                f"expected 6 css_removed_host_density errors, got {density_errors}",
            )
            self.assertEqual(
                [int(err.split(":", 2)[1]) for err in density_errors],
                [3, 4, 5, 6, 9, 10],
            )

    def test_css_rules_reject_retired_tokens_and_missing_html_reduced_motion(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-css-tokens-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            css_path = root / "ui" / "stratomicon-files.css"
            css_path.parent.mkdir(parents=True, exist_ok=True)
            css_path.write_text(
                "@media (prefers-reduced-motion: reduce) { .sf-row { transition: none; } }\n"
                ".sf-top { height: var(--header-height); background: var(--surface-2); }\n"
                ".skit-card-compact { padding: 4px; }\n"
                ".field-stack-compact { gap: 4px; }\n"
                ".btn-subtle { opacity: 0.8; }\n",
                encoding="utf-8",
                newline="\n",
            )
            errors: list[str] = []
            CHECK_RULES.check_css_rules(errors, root=root)
            joined = "\n".join(errors)
            self.assertIn("--header-height", joined)
            self.assertIn("--surface-2", joined)
            self.assertIn(".skit-card-compact", joined)
            self.assertIn(".field-stack-compact", joined)
            self.assertIn(".btn-subtle", joined)
            self.assertIn('html[data-motion="reduce"]', joined)

    def test_js_rules_reject_removed_host_density_and_css_tokens_but_ignore_comments(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-js-tokens-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            ui_dir = root / "ui"
            ui_dir.mkdir(parents=True, exist_ok=True)

            clean_js = ui_dir / "clean.js"
            clean_js.write_text(
                '// Stratomicon removed data-density, uiDensity, skit-card-compact, --header-height\n'
                '/* Also removed: dataset.density, ui_density, field-stack-compact, btn-subtle, --surface-2 */\n'
                'export const okClass = "skit-card-sm";\n',
                encoding="utf-8",
                newline="\n",
            )
            errors: list[str] = []
            advisories: list[str] = []
            CHECK_RULES.check_js_rules([clean_js], errors, advisories, root=root)
            self.assertEqual(errors, [], f"comments should not trigger errors: {errors}")

            bad_js = ui_dir / "bad.js"
            bad_js.write_text(
                'export function bad(el, cfg, context) {\n'
                '    const a = el.getAttribute("data-density");\n'
                '    const b = el.dataset.density;\n'
                '    const c = cfg.uiDensity ?? cfg.ui_density;\n'
                '    el.className = "skit-card-compact field-stack-compact btn-subtle";\n'
                '    el.style.setProperty("--header-height", "var(--surface-2)");\n'
                '    const legacy = context.config.setOption("k", "v");\n'
                '    const removed = cfg.removeOption("k");\n'
                '    const topic = "core:config:changed";\n'
                '    return [a, b, c, legacy, removed, topic];\n'
                "}\n",
                encoding="utf-8",
                newline="\n",
            )
            errors.clear()
            CHECK_RULES.check_js_rules([bad_js], errors, advisories, root=root)
            joined = "\n".join(errors)
            self.assertIn("data-density", joined)
            self.assertIn(".dataset.density", joined)
            self.assertIn("uiDensity", joined)
            self.assertIn("ui_density", joined)
            self.assertIn("skit-card-compact", joined)
            self.assertIn("field-stack-compact", joined)
            self.assertIn("btn-subtle", joined)
            self.assertIn("--header-height", joined)
            self.assertIn("--surface-2", joined)
            self.assertIn("context.config", joined)
            self.assertIn("core:config:changed", joined)
            self.assertIn("legacy config API method", joined)

    def test_manifest_rules_reject_removed_config_permissions_and_tier_policy(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-manifest-tokens-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            (root / "plugin.nom").write_text(
                "NOM 1.0.0\n\n"
                "plugin 5fIlEbRw01 2026-12-06T00:00:00Z {\n"
                "    plugin_spec 0.5.0\n"
                "    id stratomicon-files\n"
                '    name "Files"\n'
                "    version 0.20.0\n"
                "    origin external\n"
                "    permissions config:read config:write\n"
                "    config_section cfg-default 2026-12-06T00:00:00Z {\n"
                "        section config\n"
                "        tier_policy portable\n"
                "    }\n"
                "}\n",
                encoding="utf-8",
                newline="\n",
            )
            (root / "rulesets").mkdir(parents=True, exist_ok=True)
            (root / "rulesets" / "config.nom").write_text(
                "NOM 1.0.0\n\n"
                "ruleset 5fIlRsCf01 2026-12-06T00:00:00Z {\n"
                "    ruleset_spec 0.5.0\n"
                "    version 0.1.0\n"
                "    namespace stratomicon-files\n"
                "}\n",
                encoding="utf-8",
                newline="\n",
            )
            errors: list[str] = []
            CHECK_RULES.check_manifest_and_ruleset_parity(errors, root=root)
            joined = "\n".join(errors)
            self.assertIn("config:read", joined)
            self.assertIn("config:write", joined)
            self.assertIn("tier_policy", joined)

    def test_live_repo_passes_css_rules(self) -> None:
        errors: list[str] = []
        CHECK_RULES.check_css_rules(errors, root=REPO_ROOT)
        self.assertEqual(errors, [], f"unexpected live CSS rule errors: {errors}")


class CheckRulesOverhaulRegressionTests(unittest.TestCase):
    """Covers security bypasses, full-DAG scoped runs, layer boundaries, shell/loop bugs, and --json."""

    def test_js_sinks_catch_comment_prefix_and_url_string_bypasses_and_scoped_cycles(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-js-sec-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            ui_dir = root / "ui"
            ui_dir.mkdir(parents=True, exist_ok=True)
            bypass_js = ui_dir / "bypass.js"
            bypass_js.write_text(
                'export function bad(el, x) {\n'
                '    /** @type {any} */ (el).innerHTML = x;\n'
                '    const u = "//"; eval(x);\n'
                '    /* .outerHTML = x; */ return u;\n'
                "}\n",
                encoding="utf-8",
                newline="\n",
            )
            # Circular import across a.js <-> b.js must still be detected when checking only [a.js]!
            a_js = ui_dir / "a.js"
            b_js = ui_dir / "b.js"
            a_js.write_text('import { b } from "./b.js"; export const a = b;\n', encoding="utf-8", newline="\n")
            b_js.write_text('import { a } from "./a.js"; export const b = a;\n', encoding="utf-8", newline="\n")

            errors: list[str] = []
            advisories: list[str] = []
            CHECK_RULES.check_js_rules([bypass_js, a_js], errors, advisories, root=root)
            joined = "\n".join(errors)
            self.assertIn("bypass.js:2: forbidden DOM sink .innerHTML", joined)
            self.assertIn("bypass.js:3: forbidden dynamic code eval()", joined)
            self.assertNotIn("outerHTML", joined)
            self.assertIn("ui/a.js -> ui/b.js -> ui/a.js", joined)

    def test_ui_domain_purity_and_settings_entry_isolation(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-layers-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            for rel, content in {
                "ui/domain/pure_bad.js": 'import { fs } from "../adapters/fs_adapter.js"; export const x = fs;\n',
                "ui/adapters/fs_adapter.js": "export const fs = {};\n",
                "ui/entries/files_settings_entry.js": 'import { boot } from "../shell/file_browser_window_runtime.js"; export { boot };\n',
                "ui/shell/file_browser_window_runtime.js": "export function boot() {}\n",
            }.items():
                target = root / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(content, encoding="utf-8", newline="\n")

            errors: list[str] = []
            advisories: list[str] = []
            all_files = CHECK_RULES.iter_workspace_files(root)
            CHECK_RULES.check_js_rules(all_files, errors, advisories, root=root)
            joined = "\n".join(errors)
            self.assertIn("ui/domain/ purity violation", joined)
            self.assertIn("settings-entry isolation violation", joined)

    def test_shell_bare_python3_loop_flags_brace_extractor_and_workspace_node_flags(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-bugs-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            scripts_dir = root / "scripts"
            scripts_dir.mkdir(parents=True, exist_ok=True)
            sh_path = scripts_dir / "bad.sh"
            sh_path.write_text(
                "#!/usr/bin/env bash\n"
                "# python3 in comment is fine\n"
                'echo "python3 in double quotes is fine"\n'
                "echo 'python3 in single quotes is fine'\n"
                'val="$(python3 -c "print(1)")"\n'
                "if python3 scripts/demo.py; then\n"
                "    run_with_timeout 30 python3 scripts/demo.py\n"
                "fi\n"
                "if command -v python3 >/dev/null 2>&1 && python3 -B -c 'pass'; then\n"
                "    PYTHON_CMD=(python3 -B)\n"
                "fi\n",
                encoding="utf-8",
                newline="\n",
            )
            errors: list[str] = []
            CHECK_RULES.check_script_cross_os_hygiene([sh_path], errors, root=root)
            flagged_lines = [int(err.split(":", 2)[1]) for err in errors]
            self.assertEqual(flagged_lines, [5, 6, 7], f"unexpected bare python3 flags: {errors}")

        # Braceless loop + brace inside string/comment must NOT leak loop flag into following `if` block.
        lines = [
            'const s = "{"; // }',
            "for (let i = 0; i < 3; i++) work();",
            "if (ready) {",
            "    const r = el.getBoundingClientRect();",
            "}",
        ]
        flags = CHECK_RULES._compute_line_in_loop_flags(lines, CHECK_RULES.AUDIT_JS_LOOP_HEADER_RE)
        self.assertFalse(flags[2], f"if line should not be inside loop: {flags}")
        self.assertFalse(flags[3], f"body of if after braceless loop should not be inside loop: {flags}")

        # extract_brace_block must ignore braces inside quotes and comments.
        shell_src = (
            "run_node_tests() {\n"
            '    local x="}"\n'
            "    # comment with }\n"
            "    awk '{ print $1 }' <<< 'a'\n"
            "    node --test --test-force-exit --test-timeout=60000 tests/*.test.mjs\n"
            "}\n"
        )
        extracted = CHECK_RULES.extract_brace_block(shell_src, "run_node_tests()")
        self.assertIn("--test-force-exit", extracted)

        # check_workspace_tasks rejects missing anti-hang flags on "Run active test file".
        ws_errors: list[str] = []
        CHECK_RULES.check_workspace_tasks(
            {
                "tasks": [
                    {
                        "label": "Run active test file",
                        "type": "shell",
                        "command": "node",
                        "args": ["--test", "${file}"],
                    }
                ]
            },
            REPO_ROOT,
            ws_errors,
        )
        joined_ws = "\n".join(ws_errors)
        self.assertIn("--test-force-exit", joined_ws)
        self.assertIn("--test-timeout=", joined_ws)

    def test_audit_diff_comment_stripping_option_rejection_and_json_modes(self) -> None:
        # Reject option-like --audit-diff ref with exit code 2.
        rejected = subprocess.run(
            [sys.executable, "-B", str(CHECK_RULES_PATH), "--audit-diff", "--output=/tmp/x"],
            cwd=str(REPO_ROOT),
            text=True,
            encoding="utf-8",
            capture_output=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(rejected.returncode, 2)

        # --audit-diff --json returns valid JSON.
        audit_json = subprocess.run(
            [sys.executable, "-B", str(CHECK_RULES_PATH), "--audit-diff", "HEAD..HEAD", "--json"],
            cwd=str(REPO_ROOT),
            text=True,
            encoding="utf-8",
            capture_output=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(audit_json.returncode, 0, audit_json.stderr)
        audit_payload = json.loads(audit_json.stdout)
        self.assertTrue(audit_payload["ok"])
        self.assertEqual(audit_payload["findings"], [])

        # Normal run --json returns valid JSON.
        rules_json = subprocess.run(
            [sys.executable, "-B", str(CHECK_RULES_PATH), "--json"],
            cwd=str(REPO_ROOT),
            text=True,
            encoding="utf-8",
            capture_output=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(rules_json.returncode, 0, rules_json.stderr)
        rules_payload = json.loads(rules_json.stdout)
        self.assertTrue(rules_payload["ok"])
        self.assertEqual(rules_payload["errors"], [])

        # Commented-out findings in audit_diff_lines are ignored, while inline-comment prefixed code is caught.
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-audit-strip-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            js_file = root / "ui" / "demo.js"
            js_file.parent.mkdir(parents=True, exist_ok=True)
            js_file.write_text(
                "/*\n"
                " * Math.random()\n"
                " * clearInterval(timer)\n"
                " */\n"
                "export function run() {\n"
                "    /* inline */ const id = Math.random();\n"
                "    setInterval(() => {}, 100);\n"
                "    return id;\n"
                "}\n",
                encoding="utf-8",
                newline="\n",
            )
            added = {
                "ui/demo.js": [
                    (2, " * Math.random()"),
                    (6, "    /* inline */ const id = Math.random();"),
                    (7, "    setInterval(() => {}, 100);"),
                ]
            }
            findings = CHECK_RULES.audit_diff_lines(root, added)
            joined = "\n".join(findings)
            self.assertNotIn("ui/demo.js:2", joined)
            self.assertIn("ui/demo.js:6", joined)
            self.assertIn("P-DISPOSE-RESOURCES", joined)

    def test_spaced_and_commented_dynamic_imports_enforce_dag_and_layer_purity(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-dyn-import-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            for rel, content in {
                "ui/domain/pure_dyn.js": (
                    'export async function load() { return import ("../adapters/fs_adapter.js"); }\n'
                ),
                "ui/adapters/fs_adapter.js": "export const fs = {};\n",
                "ui/cycle_a.js": (
                    'export async function loadB() { return import /* c */ ("./cycle_b.js"); }\n'
                ),
                "ui/cycle_b.js": (
                    'export async function loadA() { return import ("./cycle_a.js"); }\n'
                ),
            }.items():
                target = root / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(content, encoding="utf-8", newline="\n")

            errors: list[str] = []
            advisories: list[str] = []
            all_files = CHECK_RULES.iter_workspace_files(root)
            CHECK_RULES.check_js_rules(all_files, errors, advisories, root=root)
            joined = "\n".join(errors)
            self.assertIn("ui/domain/ purity violation", joined)
            self.assertIn("ui/cycle_a.js -> ui/cycle_b.js -> ui/cycle_a.js", joined)

    def test_strip_js_comments_preserves_regex_literals_without_repo_false_positives(self) -> None:
        with tempfile.TemporaryDirectory(prefix="stratomicon-files-js-regex-") as temp_dir:
            root = pathlib.Path(temp_dir).resolve()
            ui_dir = root / "ui"
            ui_dir.mkdir(parents=True, exist_ok=True)

            line_comment_bypass = ui_dir / "regex_line.js"
            line_comment_bypass.write_text(
                "export function f(x) {\n"
                "    /[//]/; eval(x);\n"
                "}\n",
                encoding="utf-8",
                newline="\n",
            )
            block_comment_bypass = ui_dir / "regex_block.js"
            block_comment_bypass.write_text(
                "export function g(x) {\n"
                "    /[/*]/\n"
                "    eval(x);\n"
                "    /[*/]/\n"
                "}\n",
                encoding="utf-8",
                newline="\n",
            )
            clean_division = ui_dir / "clean_div.js"
            clean_division.write_text(
                "export function ratio(a, b) {\n"
                "    const q = a / b; // eval(a) in trailing comment is ignored\n"
                "    const r = (a + b) / 2; /* eval(b) in block comment is ignored */\n"
                "    return q + r;\n"
                "}\n",
                encoding="utf-8",
                newline="\n",
            )

            errors: list[str] = []
            advisories: list[str] = []
            CHECK_RULES.check_js_rules(
                [line_comment_bypass, block_comment_bypass, clean_division],
                errors,
                advisories,
                root=root,
            )
            joined = "\n".join(errors)
            self.assertIn("regex_line.js:2: forbidden dynamic code eval()", joined)
            self.assertIn("regex_block.js:3: forbidden dynamic code eval()", joined)
            self.assertNotIn("clean_div.js", joined)

        # Full live repository must have zero JS rule errors / false positives.
        live_errors: list[str] = []
        live_advisories: list[str] = []
        live_files = CHECK_RULES.iter_workspace_files(REPO_ROOT)
        CHECK_RULES.check_js_rules(live_files, live_errors, live_advisories, root=REPO_ROOT)
        self.assertEqual(live_errors, [], f"unexpected live JS rule errors: {live_errors}")

    def test_semver_rejects_trailing_newline_and_nom_rejects_inline_and_multiline_wasm(self) -> None:
        self.assertIsNone(CHECK_RULES.SEMVER_RE.match("1.2.3\n"))

        for label, wasm_snippet in (
            ("inline_wasm", '    wasm "x.wasm"\n'),
            ("multiline_wasm", '    wasm\n    {\n        path "x.wasm"\n    }\n'),
        ):
            with tempfile.TemporaryDirectory(prefix=f"stratomicon-files-{label}-") as temp_dir:
                root = pathlib.Path(temp_dir).resolve()
                (root / "plugin.nom").write_text(
                    "NOM 1.0.0\n\n"
                    "plugin 5fIlEbRw01 2026-12-06T00:00:00Z {\n"
                    "    plugin_spec 0.5.0\n"
                    "    id stratomicon-files\n"
                    '    name "Files"\n'
                    "    version 0.20.0\n"
                    "    origin external\n"
                    f"{wasm_snippet}"
                    "}\n",
                    encoding="utf-8",
                    newline="\n",
                )
                (root / "rulesets").mkdir(parents=True, exist_ok=True)
                (root / "rulesets" / "config.nom").write_text(
                    "NOM 1.0.0\n\n"
                    "ruleset 5fIlRsCf01 2026-12-06T00:00:00Z {\n"
                    "    ruleset_spec 0.5.0\n"
                    "    version 0.1.0\n"
                    "    namespace stratomicon-files\n"
                    "}\n",
                    encoding="utf-8",
                    newline="\n",
                )
                errors: list[str] = []
                CHECK_RULES.check_manifest_and_ruleset_parity(errors, root=root)
                self.assertTrue(
                    any("zero-WASM invariant violated" in err for err in errors),
                    f"expected zero-WASM rejection for {label}, got: {errors}",
                )


if __name__ == "__main__":
    unittest.main()
