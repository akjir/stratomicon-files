#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Deterministically applies commit-time minor version bumps and mirror syncs for stratomicon-files."""

from __future__ import annotations

import argparse
import pathlib
import re
import subprocess
import sys

sys.dont_write_bytecode = True

DEFAULT_ROOT = pathlib.Path(__file__).resolve().parents[1]
SEMVER_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
PLUGIN_NOM_FIELD_RE = re.compile(r"^(\s*)(id|version)\s+(\S+)(\s*)$")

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

NOMP_ARCHIVE_RE = re.compile(r"(stratomicon-files-)(\d+\.\d+\.\d+)(\.nomp)")
README_TITLE_VER_RE = re.compile(r"(Stratomicon Files \(`)(\d+\.\d+\.\d+)(`\))")
BACKTICK_PLUGIN_VER_RE = re.compile(r"(`stratomicon-files`\s*\(`)(\d+\.\d+\.\d+)(`\))")
BACKTICK_VERSION_FIELD_RE = re.compile(r"(`version\s+)(\d+\.\d+\.\d+)(`)")
CODEBASE_MAP_CONTRACT_RE = re.compile(
    r"(`docs/specs/plugin-contract\.md`:\s+Normative\s+`)(\d+\.\d+\.\d+)(`\s+contract)"
)
CONTRACT_HEADING_RE = re.compile(
    r"(^#\s+Stratomicon Files Plugin Contract\s+\(v)(\d+\.\d+\.\d+)(\))",
    re.MULTILINE,
)
CONTRACT_LEAD_RE = re.compile(r"(This specification defines the\s+`)(\d+\.\d+\.\d+)(`\s+)")
PARITY_CONST_RE = re.compile(r'(EXPECTED_PLUGIN_VERSION\s*=\s*")(\d+\.\d+\.\d+)(")')
PARITY_ESCAPED_REGEX_RE = re.compile(r"(/\\bversion\\s\+)(\d+\\\.\d+\\\.\d+)(\\b/)")
PARITY_PLAIN_VERSION_RE = re.compile(r"(\bversion\s+)(\d+\.\d+\.\d+)(\b)")

MIRROR_PATTERNS: tuple[tuple[str, tuple[tuple[re.Pattern[str], bool], ...]], ...] = (
    (
        "README.md",
        (
            (README_TITLE_VER_RE, False),
            (NOMP_ARCHIVE_RE, False),
        ),
    ),
    (
        "docs/architecture.md",
        (
            (BACKTICK_PLUGIN_VER_RE, False),
            (NOMP_ARCHIVE_RE, False),
        ),
    ),
    (
        "docs/codebase-map.md",
        (
            (BACKTICK_VERSION_FIELD_RE, False),
            (CODEBASE_MAP_CONTRACT_RE, False),
        ),
    ),
    (
        "docs/guides/development.md",
        (
            (BACKTICK_PLUGIN_VER_RE, False),
            (NOMP_ARCHIVE_RE, False),
        ),
    ),
    (
        "docs/specs/plugin-contract.md",
        (
            (CONTRACT_HEADING_RE, False),
            (CONTRACT_LEAD_RE, False),
            (BACKTICK_VERSION_FIELD_RE, False),
        ),
    ),
    (
        "docs/specs/stratomicon-host-api-extensions.md",
        ((BACKTICK_PLUGIN_VER_RE, False),),
    ),
    (
        "tests/package_parity.test.mjs",
        (
            (PARITY_CONST_RE, False),
            (NOMP_ARCHIVE_RE, False),
            (PARITY_ESCAPED_REGEX_RE, True),
            (PARITY_PLAIN_VERSION_RE, False),
        ),
    ),
)


def validate_semver(version: str) -> str:
    """Validates strict SemVer `X.Y.Z` (without leading zeros or suffixes)."""
    if SEMVER_RE.match(version) is None:
        raise ValueError(f"Invalid SemVer value: {version!r} (expected X.Y.Z)")
    return version


def bump_minor_semver(version: str) -> str:
    """Increments the minor version component (`X.Y.Z` -> `X.(Y+1).0`)."""
    match = SEMVER_RE.match(version)
    if match is None:
        raise ValueError(f"Invalid SemVer value: {version!r} (expected X.Y.Z)")
    major, minor, _patch = match.groups()
    return f"{major}.{int(minor) + 1}.0"


def strip_nom_comment(line: str) -> tuple[str, str]:
    """Splits a NOM line into `(code, comment)` at the first unquoted `#` character."""
    in_string = False
    escaped = False
    for index, character in enumerate(line):
        if in_string:
            if escaped:
                escaped = False
            elif character == "\\":
                escaped = True
            elif character == '"':
                in_string = False
        elif character == '"':
            in_string = True
        elif character == "#":
            return line[:index], line[index:]
    return line, ""


def count_nom_braces(code: str) -> tuple[int, int]:
    """Counts unquoted `{` and `}` characters in a comment-stripped NOM line."""
    open_count = 0
    close_count = 0
    in_string = False
    escaped = False
    for character in code:
        if in_string:
            if escaped:
                escaped = False
            elif character == "\\":
                escaped = True
            elif character == '"':
                in_string = False
        elif character == '"':
            in_string = True
        elif character == "{":
            open_count += 1
        elif character == "}":
            close_count += 1
    return open_count, close_count


def parse_plugin_manifest_header(manifest_path: pathlib.Path) -> tuple[str, str]:
    """Extracts depth-1 `id` and `version` inside the top-level `plugin ... { ... }` block."""
    if manifest_path.is_symlink() or not manifest_path.is_file():
        raise FileNotFoundError(f"Missing or symlinked plugin manifest: {manifest_path}")
    lines = manifest_path.read_text(encoding="utf-8").splitlines()
    depth = 0
    in_plugin = False
    plugin_id: str | None = None
    version: str | None = None

    for line in lines:
        code, _comment = strip_nom_comment(line)
        stripped = code.strip()
        if not stripped:
            continue
        open_count, close_count = count_nom_braces(code)
        if not in_plugin:
            if stripped.startswith("plugin ") and open_count > 0:
                in_plugin = True
                depth = open_count - close_count
            continue
        if depth == 1:
            field_match = PLUGIN_NOM_FIELD_RE.match(code)
            if field_match is not None:
                key, value = field_match.group(2), field_match.group(3)
                if key == "id":
                    if plugin_id is not None:
                        raise ValueError(f"{manifest_path}: duplicate depth-1 plugin id")
                    plugin_id = value
                elif key == "version":
                    if version is not None:
                        raise ValueError(f"{manifest_path}: duplicate depth-1 plugin version")
                    version = value
        depth += open_count - close_count
        if depth <= 0:
            break

    if not plugin_id or not version:
        raise ValueError(f"{manifest_path}: unable to parse depth-1 plugin id and version")
    validate_semver(version)
    return plugin_id, version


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
        code, comment = strip_nom_comment(raw_no_nl)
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


def run_git(root: pathlib.Path, *args: str) -> subprocess.CompletedProcess[str]:
    """Runs a git subprocess inside `root` with config-immune flags and UTF-8 output capture."""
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
    """Normalizes a relative repository path without stripping leading dots from dotfiles."""
    cleaned = raw_path.strip().strip('"').replace("\\", "/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned.lstrip("/").rstrip("/")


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
        verify_ref = run_git(root, "rev-parse", "--verify", f"{args.since}^{{commit}}")
        if verify_ref.returncode != 0:
            raise ValueError(f"Invalid --since ref: {args.since}")
        diff_res = run_git(root, "diff", "--name-only", f"{args.since}...HEAD")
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


def update_mirror_content(
    content: str,
    patterns: tuple[tuple[re.Pattern[str], bool], ...],
    target_version: str,
) -> str:
    """Replaces all version occurrences for a mirror file's configured regex patterns."""
    escaped_version = target_version.replace(".", r"\.")
    updated = content
    for pattern, use_escaped_dots in patterns:
        replacement_version = escaped_version if use_escaped_dots else target_version
        updated = pattern.sub(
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

    for rel_path, patterns in MIRROR_PATTERNS:
        target_path = root / rel_path
        if target_path.is_symlink() or not target_path.is_file():
            continue
        original = target_path.read_text(encoding="utf-8")
        updated = update_mirror_content(original, patterns, target_version)
        if updated != original:
            changed_files[rel_path] = updated

    return changed_files


def build_arg_parser() -> argparse.ArgumentParser:
    """Builds the CLI parser for scripts/bump-versions.py."""
    parser = argparse.ArgumentParser(
        description=(
            "Compute or apply commit-time minor version bumps and mirror syncs for "
            "stratomicon-files (keeps rulesets/config.nom schema version untouched)."
        )
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Write updated plugin manifest and mirrors (default is dry-run).",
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
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    root = pathlib.Path(args.root).resolve()

    try:
        plugin_id, current_version = parse_plugin_manifest_header(root / "plugin.nom")
    except (OSError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    if args.set_version is not None:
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
            print(f"Current version: {plugin_id} {current_version}")
            print(f"No {plugin_id} version bump required.")
            return 0
        target_version = bump_minor_semver(current_version)

    try:
        changed_files = compute_planned_edits(root, target_version)
    except (OSError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    if args.apply:
        for rel_path, content in sorted(changed_files.items()):
            (root / rel_path).write_text(content, encoding="utf-8", newline="\n")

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
    file_list = ", ".join(sorted(changed_files)) if changed_files else "(none)"
    print(f"{label} ({len(changed_files)}): {file_list}")
    print(f"Versions: {plugin_id} {target_version}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
