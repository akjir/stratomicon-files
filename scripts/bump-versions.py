#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Deterministically applies commit-time minor version bumps and mirror syncs for stratomicon-files."""

from __future__ import annotations

import argparse
import json
import pathlib
import sys

sys.dont_write_bytecode = True

_SCRIPTS_DIR = str(pathlib.Path(__file__).resolve().parent)
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

from _common import (  # noqa: E402
    DEFAULT_ROOT,
    PLUGIN_NOM_FIELD_RE,
    SEMVER_RE,
    VERSION_MIRRORS,
    VersionMirrorRule,
    atomic_write_text,
    count_nom_braces,
    normalize_rel_path,
    parse_git_status_z,
    parse_plugin_manifest_header,
    run_git,
    strip_nom_comment_parts,
    validate_semver,
    verify_git_commit_ref,
)

PRODUCTION_PREFIXES = ("rulesets/", "ui/", "assets/")
IGNORED_TOP_PREFIXES = (
    "tests/",
    "scripts/",
    "docs/",
    "types/",
    ".agents/",
    ".github/",
    "dist/",
)
IGNORED_ROOT_FILES = frozenset(
    {
        "AGENTS.md",
        "CHANGELOG.md",
        "README.md",
        "jsconfig.json",
        "stratomicon-files.code-workspace",
    }
)


def bump_minor_semver(version: str) -> str:
    """Increments the minor version component (`X.Y.Z` -> `X.(Y+1).0`)."""
    match = SEMVER_RE.match(version)
    if match is None:
        raise ValueError(f"Invalid SemVer value: {version!r} (expected X.Y.Z)")
    major, minor, _patch = match.groups()
    return f"{major}.{int(minor) + 1}.0"


def update_plugin_nom_version(content: str, new_version: str) -> str:
    """Replaces only the depth-1 `version` directive inside `plugin ... { ... }`."""
    validate_semver(new_version)
    lines = content.splitlines(keepends=True)
    depth = 0
    in_plugin = False
    replaced = False
    updated_lines: list[str] = []

    for line in lines:
        raw_no_nl = line.rstrip("\r\n")
        line_ending = "\n" if line.endswith("\n") else ""
        code, comment = strip_nom_comment_parts(raw_no_nl)
        stripped = code.strip()
        open_count, close_count = count_nom_braces(code)

        if not in_plugin:
            if stripped.startswith("plugin ") and open_count > 0:
                in_plugin = True
                depth = open_count - close_count
            updated_lines.append(line)
            continue

        if depth == 1 and not replaced:
            field_match = PLUGIN_NOM_FIELD_RE.match(code)
            if field_match is not None and field_match.group(2) == "version":
                updated_lines.append(
                    f"{field_match.group(1)}version {new_version}"
                    f"{field_match.group(4)}{comment}{line_ending}"
                )
                replaced = True
                depth += open_count - close_count
                continue

        updated_lines.append(line)
        depth += open_count - close_count
        if depth <= 0:
            in_plugin = False

    if not replaced:
        raise ValueError("Could not locate depth-1 plugin version directive in plugin.nom")
    return "".join(updated_lines)


def is_production_path(rel_path: str) -> bool:
    """Returns True for runtime package files that trigger a plugin minor version bump."""
    normalized = normalize_rel_path(rel_path)
    if not normalized:
        return False
    if normalized in IGNORED_ROOT_FILES or normalized.startswith(IGNORED_TOP_PREFIXES):
        return False
    if normalized.lower().endswith(".md"):
        return False
    if normalized == "plugin.nom":
        return True
    if normalized.startswith(PRODUCTION_PREFIXES):
        parts = normalized.split("/")
        if any(part.startswith(".") for part in parts):
            return False
        return True
    return False


def collect_changed_paths(root: pathlib.Path, args: argparse.Namespace) -> list[str]:
    """Collects normalized relative paths from explicit flags or Git status/diff."""
    if args.paths is not None:
        return sorted({normalize_rel_path(path) for path in args.paths if normalize_rel_path(path)})

    paths: set[str] = set()
    used_explicit_git_source = False

    if args.since:
        used_explicit_git_source = True
        verify_git_commit_ref(root, args.since, "--since")
        diff_res = run_git(
            root, "diff", "--name-only", "--end-of-options", f"{args.since}...HEAD"
        )
        if diff_res.returncode != 0:
            raise RuntimeError(f"git diff --name-only failed: {diff_res.stderr.strip()}")
        for line in diff_res.stdout.splitlines():
            cleaned = normalize_rel_path(line)
            if cleaned:
                paths.add(cleaned)

    if args.staged:
        used_explicit_git_source = True
        staged_res = run_git(root, "diff", "--cached", "--name-only")
        if staged_res.returncode != 0:
            raise RuntimeError(f"git diff --cached failed: {staged_res.stderr.strip()}")
        for line in staged_res.stdout.splitlines():
            cleaned = normalize_rel_path(line)
            if cleaned:
                paths.add(cleaned)

    if used_explicit_git_source:
        return sorted(paths)

    status_res = run_git(root, "status", "--porcelain=v1", "-z", "-uall")
    if status_res.returncode != 0:
        raise RuntimeError(f"git status failed: {status_res.stderr.strip()}")
    return parse_git_status_z(status_res.stdout)


def update_mirror_content(
    content: str,
    rules: tuple[VersionMirrorRule, ...],
    target_version: str,
) -> str:
    """Replaces all version occurrences for a mirror file's canonical regex rules."""
    escaped_version = target_version.replace(".", r"\.")
    updated = content
    for rule in rules:
        replacement_version = escaped_version if rule.escaped_dots else target_version
        updated = rule.pattern.sub(
            lambda match, ver=replacement_version: f"{match.group(1)}{ver}{match.group(3)}",
            updated,
        )
    return updated


def compute_planned_edits(root: pathlib.Path, target_version: str) -> dict[str, str]:
    """Computes exact updated contents for `plugin.nom` and all present version mirror files."""
    validate_semver(target_version)
    changed_files: dict[str, str] = {}

    manifest_rel = "plugin.nom"
    manifest_original = (root / manifest_rel).read_text(encoding="utf-8")
    manifest_updated = update_plugin_nom_version(manifest_original, target_version)
    if manifest_updated != manifest_original:
        changed_files[manifest_rel] = manifest_updated

    for rel_path, rules in VERSION_MIRRORS:
        target_path = root / rel_path
        if target_path.is_symlink() or not target_path.is_file():
            continue
        original = target_path.read_text(encoding="utf-8")
        updated = update_mirror_content(original, rules, target_version)
        if updated != original:
            changed_files[rel_path] = updated

    return changed_files


def check_mirror_alignment(root: pathlib.Path, expected_version: str) -> tuple[list[str], list[str]]:
    """Checks all present mirror files against `expected_version` without modifying files."""
    checked_files: list[str] = []
    drifts: list[str] = []
    for rel_path, rules in VERSION_MIRRORS:
        target_path = root / rel_path
        if target_path.is_symlink() or not target_path.is_file():
            continue
        checked_files.append(rel_path)
        text = target_path.read_text(encoding="utf-8")
        for rule in rules:
            matches = list(rule.pattern.finditer(text))
            if rule.required and not matches:
                drifts.append(f"{rel_path}: missing {rule.label} (expected {expected_version})")
                continue
            for match in matches:
                found = match.group(2).replace(r"\.", ".") if rule.escaped_dots else match.group(2)
                if found != expected_version:
                    line_no = text.count("\n", 0, match.start()) + 1
                    drifts.append(
                        f"{rel_path}:{line_no}: {rule.label} drift: found {found}, expected {expected_version}"
                    )
    return checked_files, drifts


def build_arg_parser() -> argparse.ArgumentParser:
    """Builds the CLI parser for scripts/bump-versions.py."""
    parser = argparse.ArgumentParser(
        description=(
            "Compute, check, or apply commit-time minor version bumps and mirror syncs for "
            "stratomicon-files (keeps rulesets/config.nom schema version untouched)."
        )
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Atomically write updated plugin manifest and mirrors (default is dry-run).",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify all present version mirrors match plugin.nom without modifying files (exit 1 on drift).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="json_output",
        help="Emit structured JSON output.",
    )
    parser.add_argument(
        "--staged",
        action="store_true",
        help="Inspect staged Git paths (`git diff --cached --name-only`).",
    )
    parser.add_argument(
        "--since",
        default=None,
        help="Inspect committed branch diff (`git diff --name-only <ref>...HEAD`).",
    )
    parser.add_argument(
        "--paths",
        nargs="*",
        default=None,
        help="Explicit relative changed paths instead of querying Git.",
    )
    parser.add_argument(
        "--set",
        dest="set_version",
        default=None,
        help="Set an explicit SemVer target `X.Y.Z` (bypasses auto-increment).",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Force a minor version bump even when no production paths changed.",
    )
    parser.add_argument(
        "--root",
        default=str(DEFAULT_ROOT),
        help="Repository root directory (defaults to parent of scripts/).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    """Entry point for scripts/bump-versions.py."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8", errors="replace")

    parser = build_arg_parser()
    args = parser.parse_args(argv)
    if args.check and args.apply:
        print("Error: Cannot combine --check with --apply.", file=sys.stderr)
        return 2

    root = pathlib.Path(args.root).resolve()

    try:
        plugin_id, current_version = parse_plugin_manifest_header(root / "plugin.nom")
    except (OSError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    if args.check:
        expected_version = current_version
        if args.set_version is not None:
            try:
                expected_version = validate_semver(args.set_version)
            except ValueError as exc:
                print(f"Error: {exc}", file=sys.stderr)
                return 2
        checked_files, drifts = check_mirror_alignment(root, expected_version)
        if expected_version != current_version:
            drifts.insert(
                0,
                f"plugin.nom: version drift: found {current_version}, expected {expected_version}",
            )
        ok = len(drifts) == 0
        if args.json_output:
            print(
                json.dumps(
                    {
                        "checked_files": checked_files,
                        "current_version": current_version,
                        "drifts": drifts,
                        "expected_version": expected_version,
                        "ok": ok,
                        "plugin_id": plugin_id,
                    },
                    indent=2,
                    sort_keys=True,
                )
            )
        elif ok:
            print(
                f"Version mirrors aligned: {plugin_id} {expected_version} "
                f"({len(checked_files)} mirror file(s) checked)."
            )
        else:
            print(
                f"Version mirror drift detected for {plugin_id} (expected {expected_version}):",
                file=sys.stderr,
            )
            for item in drifts:
                print(f"  {item}", file=sys.stderr)
        return 0 if ok else 1

    trigger = "production_changes"
    if args.set_version is not None:
        trigger = "set"
        try:
            target_version = validate_semver(args.set_version)
        except ValueError as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 2
        production_paths: list[str] = []
        if args.paths is not None or args.staged or args.since:
            try:
                changed_paths = collect_changed_paths(root, args)
            except (RuntimeError, ValueError) as exc:
                print(f"Error: {exc}", file=sys.stderr)
                return 2
            production_paths = [path for path in changed_paths if is_production_path(path)]
    else:
        production_paths = []
        if not args.force or args.paths is not None or args.staged or args.since:
            try:
                changed_paths = collect_changed_paths(root, args)
            except (RuntimeError, ValueError) as exc:
                print(f"Error: {exc}", file=sys.stderr)
                return 2
            production_paths = [path for path in changed_paths if is_production_path(path)]

        if not production_paths and not args.force:
            if args.json_output:
                print(
                    json.dumps(
                        {
                            "applied": False,
                            "bump_required": False,
                            "current_version": current_version,
                            "modified_files": [],
                            "plugin_id": plugin_id,
                            "production_changes": [],
                            "target_version": current_version,
                            "trigger": "none",
                        },
                        indent=2,
                        sort_keys=True,
                    )
                )
            else:
                print(f"Current version: {plugin_id} {current_version}")
                print(f"No {plugin_id} version bump required.")
            return 0
        if not production_paths and args.force:
            trigger = "force"
        target_version = bump_minor_semver(current_version)

    try:
        changed_files = compute_planned_edits(root, target_version)
    except (OSError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    sorted_modified = sorted(changed_files)
    if args.apply:
        try:
            for rel_path in sorted_modified:
                atomic_write_text(root / rel_path, changed_files[rel_path])
        except OSError as exc:
            print(f"Error: failed writing {rel_path}: {exc}", file=sys.stderr)
            return 2

    if args.json_output:
        print(
            json.dumps(
                {
                    "applied": bool(args.apply),
                    "bump_required": True,
                    "current_version": current_version,
                    "modified_files": sorted_modified,
                    "plugin_id": plugin_id,
                    "production_changes": production_paths,
                    "target_version": target_version,
                    "trigger": trigger,
                },
                indent=2,
                sort_keys=True,
            )
        )
        return 0

    mode = "Applied" if args.apply else "Dry-run"
    if production_paths:
        print(f"Production changes ({len(production_paths)}): {', '.join(production_paths)}")
    elif args.set_version is not None:
        print(f"Trigger: --set {target_version}")
    elif args.force:
        print("Trigger: --force")

    print(f"Current version: {plugin_id} {current_version}")
    print(f"{mode} version: {plugin_id} ({current_version} -> {target_version})")

    label = "Modified files" if args.apply else "Would modify"
    file_list = ", ".join(sorted_modified) if sorted_modified else "(none)"
    print(f"{label} ({len(sorted_modified)}): {file_list}")
    print(f"Versions: {plugin_id} {target_version}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
