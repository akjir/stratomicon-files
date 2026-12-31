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
import posixpath
import re
import sys

sys.dont_write_bytecode = True

_SCRIPTS_DIR = str(pathlib.Path(__file__).resolve().parent)
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

from _common import (  # noqa: E402
    DEFAULT_ROOT,
    normalize_rel_path,
    parse_git_status_z,
    run_git,
    strip_js_comments,
    verify_git_commit_ref,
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


def _resolve_lexical_import(rel_source: str, spec: str) -> str | None:
    """Lexically resolves a relative JS import specifier without filesystem syscalls."""
    base_dir = posixpath.dirname(rel_source)
    joined = posixpath.join(base_dir, spec) if base_dir else spec
    target_rel = posixpath.normpath(joined)
    if (
        not target_rel
        or target_rel == "."
        or target_rel == ".."
        or target_rel.startswith("../")
        or target_rel.startswith("/")
    ):
        return None
    return target_rel


def _extract_js_imports(rel_source: str, stripped_text: str) -> set[str]:
    """Extracts lexically normalized relative static and dynamic JS import targets."""
    targets: set[str] = set()
    for match in JS_IMPORT_RE.finditer(stripped_text):
        target_rel = _resolve_lexical_import(rel_source, match.group(1))
        if target_rel is not None:
            targets.add(target_rel)
    if "import" in stripped_text and "(" in stripped_text:
        for match in JS_DYNAMIC_IMPORT_RE.finditer(stripped_text):
            target_rel = _resolve_lexical_import(rel_source, match.group(1))
            if target_rel is not None:
                targets.add(target_rel)
    return targets


def build_js_import_graph(
    root: pathlib.Path,
    precomputed_ui_edges: dict[str, set[str]] | None = None,
    file_cache: object | None = None,
    test_mjs_files: list[pathlib.Path] | None = None,
) -> tuple[dict[str, set[str]], dict[str, set[str]], set[str]]:
    """Builds static forward/reverse ES-module import maps for `ui/` and `tests/`."""
    rev_deps: dict[str, set[str]] = defaultdict(set)
    fwd_deps: dict[str, set[str]] = defaultdict(set)
    all_node_tests: set[str] = set()

    if precomputed_ui_edges is not None:
        for rel, targets in precomputed_ui_edges.items():
            if targets:
                fwd_deps[rel].update(targets)
                for target_rel in targets:
                    rev_deps[target_rel].add(rel)

    read_text_fn = getattr(file_cache, "get_text", None)

    candidates: list[pathlib.Path] = []
    if precomputed_ui_edges is not None and test_mjs_files is not None:
        candidates = list(test_mjs_files)
    else:
        scan_specs: tuple[tuple[str, str], ...] = (
            (("tests", "*.mjs"),)
            if precomputed_ui_edges is not None
            else (("ui", "*.js"), ("tests", "*.mjs"))
        )
        for base_rel, pattern in scan_specs:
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
        raw_text = (
            read_text_fn(file_path)
            if callable(read_text_fn)
            else file_path.read_text(encoding="utf-8", errors="replace")
        )
        stripped = strip_js_comments(raw_text)
        targets = _extract_js_imports(rel, stripped)
        if targets:
            fwd_deps[rel].update(targets)
            for target_rel in targets:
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


def compute_reverse_deps(root: pathlib.Path, raw_target: str) -> dict[str, object]:
    """Computes direct importers, impacted non-test modules, and impacted Node tests for one file."""
    target = normalize_rel_path(raw_target)
    rev_deps, _fwd_deps, all_node_tests = build_js_import_graph(root)
    direct_importers = sorted(rev_deps.get(target, ()))

    visited: set[str] = {target}
    queue: deque[str] = deque([target])
    impacted_modules: set[str] = set()
    impacted_tests: set[str] = set()
    while queue:
        current = queue.popleft()
        for importer in rev_deps.get(current, ()):
            if importer in visited:
                continue
            visited.add(importer)
            queue.append(importer)
            if importer in all_node_tests:
                impacted_tests.add(importer)
            else:
                impacted_modules.add(importer)

    if target in all_node_tests:
        impacted_tests.add(target)

    return {
        "direct_importers": direct_importers,
        "impacted_modules": sorted(impacted_modules),
        "impacted_tests": sorted(impacted_tests),
        "target": target,
    }


def list_head_ui_files(root: pathlib.Path) -> set[str] | None:
    """Returns the set of `ui/` paths in `HEAD` using one `git ls-tree` call, or None outside Git."""
    ls_res = run_git(root, "ls-tree", "-r", "--name-only", "-z", "HEAD", "--", "ui/")
    if ls_res.returncode == 0:
        return {
            normalize_rel_path(item)
            for item in ls_res.stdout.split("\0")
            if item and normalize_rel_path(item)
        }
    inside = run_git(root, "rev-parse", "--is-inside-work-tree")
    if inside.returncode != 0:
        return None
    head_check = run_git(root, "rev-parse", "--verify", "HEAD")
    if head_check.returncode != 0:
        return set()
    return set()


def file_exists_in_head(root: pathlib.Path, rel_path: str) -> bool:
    """Returns True when `rel_path` exists in `HEAD` (or when `root` has no Git worktree)."""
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
        verify_git_commit_ref(root, since_ref, "--since")
        diff_res = run_git(
            root, "diff", "--name-only", "--end-of-options", f"{since_ref}...HEAD"
        )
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

    status_res = run_git(root, "status", "--porcelain=v1", "-z", "-uall")
    if status_res.returncode != 0:
        raise RuntimeError(f"git status failed: {status_res.stderr.strip()}")
    paths.update(parse_git_status_z(status_res.stdout))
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
        verify_git_commit_ref(root, since_ref, "--since")
        res = run_git(
            root,
            "diff",
            "--no-ext-diff",
            "--no-color",
            "-U0",
            "--end-of-options",
            f"{since_ref}...HEAD",
            "--",
            rel_path,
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


def _list_all_script_tests(root: pathlib.Path) -> list[str]:
    """Lists all `tests/scripts/test_*.py` files on demand."""
    scripts_test_dir = root / "tests" / "scripts"
    if not scripts_test_dir.is_dir():
        return []
    return sorted(
        path.relative_to(root).as_posix()
        for path in scripts_test_dir.glob("test_*.py")
        if path.is_file()
    )


def _list_all_shell_scripts(root: pathlib.Path) -> list[str]:
    """Lists all `scripts/*.sh` files on demand."""
    scripts_dir = root / "scripts"
    if not scripts_dir.is_dir():
        return []
    return sorted(
        path.relative_to(root).as_posix()
        for path in scripts_dir.glob("*.sh")
        if path.is_file()
    )


def resolve_script_impact_for_path(
    root: pathlib.Path,
    rel_path: str,
) -> tuple[set[str], set[str], bool, set[str], bool]:
    """Maps a changed script or script test to script tests, shell checks, pack flag, JS tests, and full-rules flag."""
    script_tests: set[str] = set()
    shell_checks: set[str] = set()
    extra_js_tests: set[str] = set()
    pack_plugin = False
    check_full_rules = False

    if rel_path.startswith("scripts/") and rel_path.endswith(".sh"):
        shell_checks.add(rel_path)

    if rel_path.startswith("scripts/_"):
        check_full_rules = True
        script_tests.update(_list_all_script_tests(root))
        shell_checks.update(_list_all_shell_scripts(root))
        if rel_path == "scripts/_common.sh":
            pack_plugin = True
            extra_js_tests.add(PACKAGE_PARITY_TEST)
        elif rel_path == "scripts/_common.py":
            extra_js_tests.add(PACKAGE_PARITY_TEST)
    elif rel_path in {"scripts/wt.sh", "scripts/wt-title.py"}:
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
    elif rel_path in {"scripts/verify.sh", "scripts/impact-scope.py"}:
        check_full_rules = True
        script_tests.update(
            {
                "tests/scripts/test_verify.py",
                "tests/scripts/test_impact_scope.py",
                "tests/scripts/test_check_rules.py",
            }
        )
    elif rel_path == "scripts/node-test-reporter.mjs":
        script_tests.update(
            {
                "tests/scripts/test_verify.py",
                "tests/scripts/test_impact_scope.py",
                "tests/scripts/test_check_rules.py",
            }
        )
    elif rel_path == "tests/scripts/shell_helpers.py":
        script_tests.update(_list_all_script_tests(root))
    elif rel_path.startswith("tests/scripts/test_") and rel_path.endswith(".py"):
        script_tests.add(rel_path)

    existing_tests = {test_rel for test_rel in script_tests if (root / test_rel).is_file()}
    existing_shells = {shell_rel for shell_rel in shell_checks if (root / shell_rel).is_file()}
    return existing_tests, existing_shells, pack_plugin, extra_js_tests, check_full_rules


def verify_node_test_coverage(
    root: pathlib.Path,
    precomputed_ui_edges: dict[str, set[str]] | None = None,
    file_cache: object | None = None,
    prod_sources: set[str] | None = None,
    test_mjs_files: list[pathlib.Path] | None = None,
) -> list[str]:
    """Verifies every `tests/**/*.test.mjs` file is reachable via static imports or explicit bindings."""
    rev_deps, _fwd_deps, all_node_tests = build_js_import_graph(
        root,
        precomputed_ui_edges=precomputed_ui_edges,
        file_cache=file_cache,
        test_mjs_files=test_mjs_files,
    )
    errors: list[str] = []

    explicit_tests = set(EXPLICIT_NODE_TESTS)
    for explicit_test in sorted(explicit_tests):
        if explicit_test not in all_node_tests:
            errors.append(
                f"scripts/impact-scope.py: explicit test binding '{explicit_test}' does not exist on disk"
            )

    if prod_sources is None:
        prod_sources = set()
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
    js_source_seeds: set[str] = set()
    extra_js_tests: set[str] = set()
    run_tsc = False
    pack_plugin = False

    script_tests: set[str] = set()
    shell_check_files: set[str] = set()
    check_full_rules = False
    rule_paths: set[str] = set()
    reasons: list[str] = []

    head_ui_files_loaded = False
    head_ui_files: set[str] | None = None

    def ui_file_exists_in_head(rel_path: str) -> bool:
        nonlocal head_ui_files_loaded, head_ui_files
        if not head_ui_files_loaded:
            head_ui_files = list_head_ui_files(root)
            head_ui_files_loaded = True
        if head_ui_files is None:
            return True
        return rel_path in head_ui_files

    def add_existing_js_tests(names: tuple[str, ...] | list[str] | set[str]) -> None:
        for name in names:
            if (root / name).is_file():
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
                from_git and not ui_file_exists_in_head(rel_path)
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

    if js_source_seeds:
        rev_js_deps, _fwd_js_deps, all_node_tests = build_js_import_graph(root)
        resolved_js_tests = sorted(
            js_tests_reaching(js_source_seeds, rev_js_deps, all_node_tests) | extra_js_tests
        )
    else:
        resolved_js_tests = sorted(extra_js_tests)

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


def emit_reverse_deps(payload: dict[str, object], output_format: str) -> None:
    """Emits reverse-dependency lookup results in summary, json, or shell format."""
    if output_format == "json":
        print(json.dumps(payload, indent=2, sort_keys=True))
        return
    if output_format == "shell":
        print(f"TARGET\t{payload['target']}")
        for item in payload["direct_importers"]:  # type: ignore[attr-defined]
            print(f"DIRECT_IMPORTER\t{item}")
        for item in payload["impacted_modules"]:  # type: ignore[attr-defined]
            print(f"IMPACTED_MODULE\t{item}")
        for item in payload["impacted_tests"]:  # type: ignore[attr-defined]
            print(f"IMPACTED_TEST\t{item}")
        return
    direct = payload["direct_importers"]
    modules = payload["impacted_modules"]
    tests = payload["impacted_tests"]
    print(f"Reverse dependencies for {payload['target']}:")
    print(f"  direct-importers ({len(direct)}): {', '.join(direct) if direct else '(none)'}")  # type: ignore[arg-type]
    print(f"  impacted-modules ({len(modules)}): {', '.join(modules) if modules else '(none)'}")  # type: ignore[arg-type]
    print(f"  impacted-tests   ({len(tests)}): {', '.join(tests) if tests else '(none)'}")  # type: ignore[arg-type]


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
        "--reverse-deps",
        default=None,
        help="Print impacted JS modules and Node test suites importing <path> (transitively).",
    )
    parser.add_argument(
        "--format",
        choices=("summary", "json", "shell"),
        default="summary",
        help="Output format.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="json_flag",
        help="Shorthand alias for --format json.",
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
    output_format = "json" if args.json_flag else args.format
    root = pathlib.Path(args.root).resolve()

    if args.verify_coverage:
        errors = verify_node_test_coverage(root)
        if errors:
            for item in errors:
                print(f"[error] {item}", file=sys.stderr)
            return 1
        print("Impact scope coverage verified: all Node tests are reachable.")
        return 0

    if args.reverse_deps is not None:
        target = normalize_rel_path(args.reverse_deps)
        if not target:
            print("Error: --reverse-deps requires a non-empty relative path.", file=sys.stderr)
            return 2
        payload = compute_reverse_deps(root, target)
        emit_reverse_deps(payload, output_format)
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

    if output_format == "json":
        print(json.dumps(plan, indent=2, sort_keys=True))
    elif output_format == "shell":
        emit_shell_records(plan)
    else:
        emit_human_summary(plan)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
