#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Deterministic change-impact and test-cluster resolver for stratomicon-files.

Computes minimal, sound verification clusters from Git changes or explicit paths
using the static JS ES-module reverse-import graph, manifest/ruleset/packaging
boundaries, and script/doc rules.
"""

from __future__ import annotations

import argparse
from collections import defaultdict, deque
import json
import pathlib
import re
import subprocess
import sys

sys.dont_write_bytecode = True

DEFAULT_ROOT = pathlib.Path(__file__).resolve().parents[1]

JS_COMMENT_OR_STRING_RE = re.compile(
    r"""'(?:\\.|[^'\\\n])*'?|"(?:\\.|[^"\\\n])*"?|`(?:\\[\s\S]|[^`\\])*`?|//[^\n]*|/\*[\s\S]*?(?:\*/|$)"""
)
JS_IMPORT_RE = re.compile(
    r"""(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]"""
)
JS_DYNAMIC_IMPORT_RE = re.compile(
    r"""\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)"""
)
PLUGIN_VERSION_LINE_RE = re.compile(r"^\s*version\s+\d+\.\d+\.\d+(?:\s*#.*)?\s*$")

PACKAGE_PARITY_TEST = "tests/package_parity.test.mjs"
MANIFEST_LIFECYCLE_TESTS = (
    "tests/shell_lifecycle.test.mjs",
    "tests/file_browser_workspace_state.test.mjs",
)
EXPLICIT_NODE_TESTS = (
    PACKAGE_PARITY_TEST,
    *MANIFEST_LIFECYCLE_TESTS,
)
FULL_RULES_FILES = frozenset(
    {
        "AGENTS.md",
        "README.md",
        "CHANGELOG.md",
        "stratomicon-files.code-workspace",
        ".gitignore",
        ".github/workflows/ci.yml",
    }
)


def run_git(root: pathlib.Path, *args: str) -> subprocess.CompletedProcess[str]:
    """Executes git inside `root` with config-immune flags and UTF-8 output capture."""
    return subprocess.run(
        [
            "git",
            "-c",
            "core.quotepath=false",
            "-c",
            "diff.mnemonicPrefix=false",
            "-c",
            "diff.noprefix=false",
            *args,
        ],
        cwd=str(root),
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        timeout=30,
        check=False,
    )


def normalize_rel_path(raw_path: str) -> str:
    """Normalizes a relative path without stripping leading dots from dotfiles."""
    cleaned = raw_path.strip().strip('"').replace("\\", "/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned.lstrip("/").rstrip("/")


def strip_js_comments(text: str) -> str:
    """Blanks JS comments while preserving string literals and newlines."""

    def replace_token(match: re.Match[str]) -> str:
        token = match.group(0)
        if token.startswith("//"):
            return ""
        if token.startswith("/*"):
            return "\n" * token.count("\n")
        return token

    return JS_COMMENT_OR_STRING_RE.sub(replace_token, text)


def build_js_import_graph(
    root: pathlib.Path,
) -> tuple[dict[str, set[str]], dict[str, set[str]], set[str]]:
    """Builds static forward/reverse ES-module import maps for `ui/` and `tests/`."""
    resolved_root = root.resolve()
    rev_deps: dict[str, set[str]] = defaultdict(set)
    fwd_deps: dict[str, set[str]] = defaultdict(set)
    all_node_tests: set[str] = set()

    candidates: list[pathlib.Path] = []
    for base_rel, pattern in (
        ("ui", "*.js"),
        ("tests", "*.mjs"),
    ):
        base_dir = root / base_rel
        if not base_dir.is_dir():
            continue
        for file_path in base_dir.rglob(pattern):
            if not file_path.is_file() or file_path.is_symlink():
                continue
            rel_parts = file_path.relative_to(root).parts
            if "node_modules" in rel_parts or "dist" in rel_parts or "build" in rel_parts:
                continue
            candidates.append(file_path)

    for file_path in sorted(candidates):
        rel = file_path.relative_to(root).as_posix()
        if rel.startswith("tests/") and rel.endswith(".test.mjs"):
            all_node_tests.add(rel)
        stripped = strip_js_comments(file_path.read_text(encoding="utf-8", errors="replace"))
        for pattern in (JS_IMPORT_RE, JS_DYNAMIC_IMPORT_RE):
            for match in pattern.finditer(stripped):
                spec = match.group(1)
                target = (file_path.parent / spec).resolve()
                try:
                    target_rel = target.relative_to(resolved_root).as_posix()
                except ValueError:
                    continue
                fwd_deps[rel].add(target_rel)
                rev_deps[target_rel].add(rel)

    return rev_deps, fwd_deps, all_node_tests


def js_tests_reaching(
    seeds: set[str],
    rev_deps: dict[str, set[str]],
    all_node_tests: set[str],
) -> set[str]:
    """Returns all `tests/**/*.test.mjs` files transitively importing any file in `seeds`."""
    visited: set[str] = set(seeds)
    queue: deque[str] = deque(seeds)
    matched: set[str] = set()
    while queue:
        current = queue.popleft()
        if current in all_node_tests:
            matched.add(current)
        for importer in rev_deps.get(current, ()):
            if importer not in visited:
                visited.add(importer)
                queue.append(importer)
    return matched


def file_exists_in_head(root: pathlib.Path, rel_path: str) -> bool:
    """Returns True when `rel_path` exists in `HEAD` (or when `root` has no Git HEAD)."""
    inside = run_git(root, "rev-parse", "--is-inside-work-tree")
    if inside.returncode != 0:
        return True
    head_check = run_git(root, "rev-parse", "--verify", "HEAD")
    if head_check.returncode != 0:
        return False
    exists = run_git(root, "cat-file", "-e", f"HEAD:{rel_path}")
    return exists.returncode == 0


def collect_git_changed_paths(
    root: pathlib.Path,
    since_ref: str | None,
    staged_only: bool,
) -> list[str]:
    """Collects changed workspace-relative paths from Git diff and status."""
    inside = run_git(root, "rev-parse", "--is-inside-work-tree")
    if inside.returncode != 0:
        raise RuntimeError("--changed requires a git repository.")

    paths: set[str] = set()
    if since_ref:
        verify_ref = run_git(root, "rev-parse", "--verify", f"{since_ref}^{{commit}}")
        if verify_ref.returncode != 0:
            raise ValueError(f"Invalid --since ref: {since_ref}")
        diff_res = run_git(root, "diff", "--name-only", f"{since_ref}...HEAD")
        if diff_res.returncode != 0:
            raise RuntimeError(f"git diff --name-only failed: {diff_res.stderr.strip()}")
        for line in diff_res.stdout.splitlines():
            cleaned = normalize_rel_path(line)
            if cleaned:
                paths.add(cleaned)

    if staged_only:
        staged_res = run_git(root, "diff", "--cached", "--name-only")
        if staged_res.returncode != 0:
            raise RuntimeError(f"git diff --cached failed: {staged_res.stderr.strip()}")
        for line in staged_res.stdout.splitlines():
            cleaned = normalize_rel_path(line)
            if cleaned:
                paths.add(cleaned)
        return sorted(paths)

    status_res = run_git(root, "status", "--porcelain=v1", "-uall")
    if status_res.returncode != 0:
        raise RuntimeError(f"git status failed: {status_res.stderr.strip()}")
    for line in status_res.stdout.splitlines():
        if len(line) < 4:
            continue
        rel = line[3:].strip()
        if " -> " in rel:
            old_rel, new_rel = rel.split(" -> ", 1)
            for endpoint in (old_rel, new_rel):
                cleaned = normalize_rel_path(endpoint)
                if cleaned:
                    paths.add(cleaned)
            continue
        cleaned = normalize_rel_path(rel)
        if cleaned:
            paths.add(cleaned)
    return sorted(paths)


def git_diff_text_for_file(
    root: pathlib.Path,
    rel_path: str,
    since_ref: str | None,
    staged_only: bool,
) -> str | None:
    """Returns unified diff lines for `rel_path` when inside a Git repository, or None."""
    inside = run_git(root, "rev-parse", "--is-inside-work-tree")
    if inside.returncode != 0:
        return None
    chunks: list[str] = []
    if since_ref:
        res = run_git(
            root, "diff", "--no-ext-diff", "--no-color", "-U0", f"{since_ref}...HEAD", "--", rel_path
        )
        if res.returncode == 0 and res.stdout:
            chunks.append(res.stdout)
    if staged_only:
        res = run_git(root, "diff", "--no-ext-diff", "--no-color", "-U0", "--cached", "--", rel_path)
        if res.returncode == 0 and res.stdout:
            chunks.append(res.stdout)
    else:
        res = run_git(root, "diff", "--no-ext-diff", "--no-color", "-U0", "HEAD", "--", rel_path)
        if res.returncode == 0 and res.stdout:
            chunks.append(res.stdout)
    return "\n".join(chunks) if chunks else None


def is_plugin_manifest_version_only_diff(
    root: pathlib.Path,
    rel_path: str,
    since_ref: str | None,
    staged_only: bool,
    from_git: bool,
) -> bool:
    """Returns True when a tracked `plugin.nom` diff only modifies its `version X.Y.Z` line."""
    if not from_git:
        return False
    diff_text = git_diff_text_for_file(root, rel_path, since_ref, staged_only)
    if not diff_text:
        return False
    changed_content_lines: list[str] = []
    for line in diff_text.splitlines():
        if line.startswith(("+++", "---", "@@")):
            continue
        if line.startswith(("+", "-")):
            changed_content_lines.append(line[1:])
    if not changed_content_lines:
        return False
    return all(PLUGIN_VERSION_LINE_RE.match(content) is not None for content in changed_content_lines)


def resolve_script_impact_for_path(
    root: pathlib.Path,
    rel_path: str,
) -> tuple[set[str], set[str], bool, set[str], bool]:
    """Maps a changed script or script test to script tests, shell checks, pack flag, JS tests, and full-rules flag."""
    all_script_tests = sorted(
        path.relative_to(root).as_posix()
        for path in (root / "tests" / "scripts").glob("test_*.py")
        if path.is_file()
    )
    script_tests: set[str] = set()
    shell_checks: set[str] = set()
    extra_js_tests: set[str] = set()
    pack_plugin = False
    check_full_rules = False

    if rel_path.startswith("scripts/") and rel_path.endswith(".sh"):
        shell_checks.add(rel_path)

    if rel_path in {"scripts/wt.sh", "scripts/wt-title.py"}:
        script_tests.add("tests/scripts/test_wt.py")
    elif rel_path == "scripts/bump-versions.py":
        script_tests.add("tests/scripts/test_bump_versions.py")
    elif rel_path == "scripts/pack-plugin.sh":
        pack_plugin = True
        extra_js_tests.add(PACKAGE_PARITY_TEST)
    elif rel_path == "scripts/check-rules.py":
        check_full_rules = True
        script_tests.add("tests/scripts/test_check_rules.py")
        extra_js_tests.add(PACKAGE_PARITY_TEST)
    elif rel_path in {"scripts/verify.sh", "scripts/impact-scope.py", "scripts/node-test-reporter.mjs"}:
        script_tests.update(
            {
                "tests/scripts/test_verify.py",
                "tests/scripts/test_impact_scope.py",
                "tests/scripts/test_check_rules.py",
            }
        )
    elif rel_path == "tests/scripts/shell_helpers.py":
        script_tests.update(all_script_tests)
    elif rel_path.startswith("tests/scripts/test_") and rel_path.endswith(".py"):
        script_tests.add(rel_path)

    existing_tests = {test_rel for test_rel in script_tests if (root / test_rel).is_file()}
    existing_shells = {shell_rel for shell_rel in shell_checks if (root / shell_rel).is_file()}
    return existing_tests, existing_shells, pack_plugin, extra_js_tests, check_full_rules


def verify_node_test_coverage(root: pathlib.Path) -> list[str]:
    """Verifies every `tests/**/*.test.mjs` file is reachable via static imports or explicit bindings."""
    rev_deps, fwd_deps, all_node_tests = build_js_import_graph(root)
    errors: list[str] = []

    explicit_tests = set(EXPLICIT_NODE_TESTS)
    for explicit_test in sorted(explicit_tests):
        if explicit_test not in all_node_tests:
            errors.append(
                f"scripts/impact-scope.py: explicit test binding '{explicit_test}' does not exist on disk"
            )

    prod_sources: set[str] = set()
    ui_dir = root / "ui"
    if ui_dir.is_dir():
        for file_path in ui_dir.rglob("*.js"):
            if file_path.is_file() and not file_path.is_symlink():
                prod_sources.add(file_path.relative_to(root).as_posix())

    helper_sources: set[str] = set()
    helpers_dir = root / "tests" / "helpers"
    if helpers_dir.is_dir():
        for file_path in helpers_dir.rglob("*.mjs"):
            if file_path.is_file() and not file_path.is_symlink():
                helper_sources.add(file_path.relative_to(root).as_posix())

    reachable = js_tests_reaching(prod_sources | helper_sources, rev_deps, all_node_tests)
    reachable |= explicit_tests & all_node_tests

    for orphan in sorted(all_node_tests - reachable):
        if not fwd_deps.get(orphan):
            errors.append(
                f"scripts/impact-scope.py: Node test '{orphan}' has no reachable JS import or explicit binding"
            )
    return errors


def resolve_impact_plan(
    root: pathlib.Path,
    mode: str,
    changed_paths: list[str],
    since_ref: str | None,
    staged_only: bool,
    from_git: bool,
) -> dict[str, object]:
    """Resolves the complete automated verification plan for the given inputs."""
    rev_js_deps, _fwd_js_deps, all_node_tests = build_js_import_graph(root)

    js_source_seeds: set[str] = set()
    extra_js_tests: set[str] = set()
    run_tsc = False
    pack_plugin = False

    script_tests: set[str] = set()
    shell_check_files: set[str] = set()
    check_full_rules = False
    rule_paths: set[str] = set()
    reasons: list[str] = []

    def add_existing_js_tests(names: tuple[str, ...] | list[str] | set[str]) -> None:
        for name in names:
            if name in all_node_tests or (root / name).is_file():
                extra_js_tests.add(name)

    for rel_path in changed_paths:
        if rel_path == "plugin.nom":
            check_full_rules = True
            pack_plugin = True
            add_existing_js_tests((PACKAGE_PARITY_TEST,))
            rule_paths.add(rel_path)
            if is_plugin_manifest_version_only_diff(
                root, rel_path, since_ref, staged_only, from_git
            ):
                reasons.append("plugin.nom (version-only bump) -> rules + pack + package_parity")
            else:
                run_tsc = True
                add_existing_js_tests(MANIFEST_LIFECYCLE_TESTS)
                reasons.append("plugin.nom -> rules + pack + package_parity + lifecycle tests")
            continue

        if rel_path.startswith("rulesets/"):
            check_full_rules = True
            pack_plugin = True
            add_existing_js_tests((PACKAGE_PARITY_TEST, "tests/shell_lifecycle.test.mjs"))
            rule_paths.add(rel_path)
            reasons.append(f"{rel_path} -> rules + pack + package_parity + shell_lifecycle")
            continue

        if rel_path.startswith("assets/"):
            pack_plugin = True
            add_existing_js_tests((PACKAGE_PARITY_TEST,))
            rule_paths.add(rel_path)
            continue

        if rel_path.startswith("ui/") and rel_path.endswith(".css"):
            add_existing_js_tests((PACKAGE_PARITY_TEST,))
            if mode == "merge":
                pack_plugin = True
            rule_paths.add(rel_path)
            continue

        if rel_path.startswith("ui/") and rel_path.endswith(".js"):
            js_source_seeds.add(rel_path)
            run_tsc = True
            rule_paths.add(rel_path)
            file_added_or_removed = (not (root / rel_path).is_file()) or (
                from_git and not file_exists_in_head(root, rel_path)
            )
            if mode == "merge" or file_added_or_removed:
                pack_plugin = True
                add_existing_js_tests((PACKAGE_PARITY_TEST,))
                if file_added_or_removed:
                    reasons.append(f"{rel_path} (added/removed runtime file) -> pack + package_parity")
            continue

        if rel_path == "jsconfig.json" or rel_path.startswith("types/"):
            run_tsc = True
            rule_paths.add(rel_path)
            continue

        if rel_path.startswith("tests/helpers/"):
            js_source_seeds.add(rel_path)
            rule_paths.add(rel_path)
            continue

        if rel_path.startswith("tests/") and rel_path.endswith(".test.mjs"):
            add_existing_js_tests((rel_path,))
            rule_paths.add(rel_path)
            continue

        if rel_path.startswith(("scripts/", "tests/scripts/")):
            matched_tests, matched_shells, needs_pack, matched_js, full_rules = (
                resolve_script_impact_for_path(root, rel_path)
            )
            script_tests.update(matched_tests)
            shell_check_files.update(matched_shells)
            if needs_pack:
                pack_plugin = True
            add_existing_js_tests(matched_js)
            if full_rules:
                check_full_rules = True
            rule_paths.add(rel_path)
            continue

        if rel_path.startswith("docs/") or rel_path in FULL_RULES_FILES:
            check_full_rules = True
            rule_paths.add(rel_path)
            if rel_path == ".github/workflows/ci.yml":
                for test_rel in ("tests/scripts/test_verify.py", "tests/scripts/test_check_rules.py"):
                    if (root / test_rel).is_file():
                        script_tests.add(test_rel)
            if rel_path == "stratomicon-files.code-workspace":
                add_existing_js_tests((PACKAGE_PARITY_TEST,))
            continue

        if rel_path.startswith(".agents/"):
            rule_paths.add(rel_path)
            continue

        rule_paths.add(rel_path)

    resolved_js_tests = sorted(
        js_tests_reaching(js_source_seeds, rev_js_deps, all_node_tests) | extra_js_tests
    )
    existing_rule_paths = sorted(path for path in rule_paths if (root / path).exists())

    return {
        "changed_paths": changed_paths,
        "check_full_rules": check_full_rules,
        "js_tests": resolved_js_tests,
        "mode": mode,
        "pack_plugin": pack_plugin,
        "reasons": reasons,
        "rule_paths": existing_rule_paths,
        "run_tsc": run_tsc,
        "script_tests": sorted(script_tests),
        "shell_check_files": sorted(shell_check_files),
    }


def emit_shell_records(plan: dict[str, object]) -> None:
    """Emits tab-delimited KEY<TAB>VALUE records safe for `IFS=$'\\t' read` in Bash."""
    print(f"MODE\t{plan['mode']}")
    print(f"CHECK_FULL_RULES\t{'true' if plan['check_full_rules'] else 'false'}")
    print(f"RUN_TSC\t{'true' if plan['run_tsc'] else 'false'}")
    print(f"PACK_PLUGIN\t{'true' if plan['pack_plugin'] else 'false'}")
    list_fields = (
        ("CHANGED_PATH", "changed_paths"),
        ("JS_TEST", "js_tests"),
        ("SCRIPT_TEST", "script_tests"),
        ("SHELL_CHECK", "shell_check_files"),
        ("RULE_PATH", "rule_paths"),
        ("REASON", "reasons"),
    )
    for tag, key in list_fields:
        for item in plan[key]:  # type: ignore[index]
            print(f"{tag}\t{item}")


def emit_human_summary(plan: dict[str, object]) -> None:
    """Prints a concise human-readable scope explanation."""
    print(f"Impact scope (mode={plan['mode']}, changed={len(plan['changed_paths'])} path(s)):")  # type: ignore[arg-type]
    if plan["pack_plugin"]:
        print("  pack-plugin:  enabled")
    if plan["run_tsc"]:
        print("  tsc:          enabled")
    if plan["js_tests"]:
        print(f"  node-tests:   {len(plan['js_tests'])} file(s)")  # type: ignore[arg-type]
    if plan["script_tests"]:
        print(f"  script-tests: {' '.join(plan['script_tests'])}")  # type: ignore[arg-type]
    if plan["shell_check_files"]:
        print(f"  shell-syntax: {' '.join(plan['shell_check_files'])}")  # type: ignore[arg-type]
    if plan["check_full_rules"]:
        print("  rules:        full")
    elif plan["rule_paths"]:
        print(f"  rules:        scoped ({len(plan['rule_paths'])} path(s))")  # type: ignore[arg-type]
    for reason in plan["reasons"]:  # type: ignore[attr-defined]
        print(f"  note:         {reason}")


def build_arg_parser() -> argparse.ArgumentParser:
    """Builds CLI argument parser for scripts/impact-scope.py."""
    parser = argparse.ArgumentParser(
        description="Compute deterministic stratomicon-files verification clusters from changed paths."
    )
    parser.add_argument("--root", default=str(DEFAULT_ROOT), help="Repository root directory.")
    parser.add_argument(
        "--mode",
        choices=("task", "merge"),
        default="task",
        help="Verification depth mode (task=fast inner loop, merge=pre-commit merge cluster).",
    )
    parser.add_argument(
        "--changed",
        action="store_true",
        help="Inspect Git working-tree changes.",
    )
    parser.add_argument(
        "--since",
        default=None,
        help="Include committed changes in <ref>...HEAD alongside working-tree edits.",
    )
    parser.add_argument(
        "--staged",
        action="store_true",
        help="Inspect only staged Git changes (plus --since if provided).",
    )
    parser.add_argument(
        "--paths",
        nargs="*",
        default=None,
        help="Explicit relative paths instead of querying Git.",
    )
    parser.add_argument(
        "--format",
        choices=("summary", "json", "shell"),
        default="summary",
        help="Output format.",
    )
    parser.add_argument(
        "--verify-coverage",
        action="store_true",
        help="Verify every tests/**/*.test.mjs file is reachable with zero stale bindings.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    """Entry point for scripts/impact-scope.py."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8", errors="replace")

    parser = build_arg_parser()
    args = parser.parse_args(argv)
    root = pathlib.Path(args.root).resolve()

    if args.verify_coverage:
        errors = verify_node_test_coverage(root)
        if errors:
            for item in errors:
                print(f"[error] {item}", file=sys.stderr)
            return 1
        print("Impact scope coverage verified: all Node tests are reachable.")
        return 0

    from_git = False
    if args.paths is not None:
        normalized_paths: set[str] = set()
        for item in args.paths:
            cleaned = normalize_rel_path(item)
            if cleaned:
                normalized_paths.add(cleaned)
        changed_paths = sorted(normalized_paths)
    else:
        from_git = True
        try:
            changed_paths = collect_git_changed_paths(root, args.since, args.staged)
        except (ValueError, RuntimeError) as error:
            print(str(error), file=sys.stderr)
            return 2

    plan = resolve_impact_plan(
        root=root,
        mode=args.mode,
        changed_paths=changed_paths,
        since_ref=args.since,
        staged_only=args.staged,
        from_git=from_git,
    )

    if args.format == "json":
        print(json.dumps(plan, indent=2, sort_keys=True))
    elif args.format == "shell":
        emit_shell_records(plan)
    else:
        emit_human_summary(plan)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
