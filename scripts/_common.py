#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Shared Python primitives for stratomicon-files support scripts."""

from __future__ import annotations

import os
import pathlib
import re
import sys
from typing import TYPE_CHECKING, NamedTuple

if TYPE_CHECKING:
    import subprocess

sys.dont_write_bytecode = True

DEFAULT_ROOT = pathlib.Path(__file__).resolve().parents[1]
SEMVER_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\Z")
NOM_FIELD_RE = re.compile(r"^([a-z_]+)\s+(.+)$")
PLUGIN_NOM_FIELD_RE = re.compile(r"^(\s*)(id|version)\s+(\S+)(\s*)$")
WASM_BLOCK_RE = re.compile(r"^wasm(?:\s|\{|$)")

JS_COMMENT_OR_STRING_RE = re.compile(
    r"""'[^'\\\n]*(?:\\.[^'\\\n]*)*'?|"[^"\\\n]*(?:\\.[^"\\\n]*)*"?|`[^`\\]*(?:\\[\s\S][^`\\]*)*`?|//[^\n]*|/\*[\s\S]*?(?:\*/|$)"""
)
JS_STRIP_SCAN_RE = re.compile(
    r"""'[^'\\\n]*(?:\\.[^'\\\n]*)*'?|"[^"\\\n]*(?:\\.[^"\\\n]*)*"?|`|//[^\n]*|/\*[\s\S]*?(?:\*/|$)|/"""
)
JS_STRIP_SCAN_TEMPLATE_EXPR_RE = re.compile(
    r"""'[^'\\\n]*(?:\\.[^'\\\n]*)*'?|"[^"\\\n]*(?:\\.[^"\\\n]*)*"?|`|//[^\n]*|/\*[\s\S]*?(?:\*/|$)|/|[{}]"""
)
JS_TEMPLATE_CHUNK_RE = re.compile(r"""(?:\\[\s\S]|\$(?!\{)|[^`\\$])*(?:\$\{|`|$)""")
JS_REGEX_LITERAL_RE = re.compile(
    r"""/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n\[])+/[A-Za-z]*"""
)
JS_REGEX_PRECEDING_KEYWORDS = frozenset(
    {
        "return",
        "case",
        "throw",
        "delete",
        "void",
        "typeof",
        "yield",
        "await",
        "in",
        "instanceof",
        "new",
        "of",
        "do",
        "else",
        "export",
        "default",
    }
)
JS_REGEX_CONTROL_KEYWORDS = frozenset({"if", "while", "for", "with"})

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


class VersionMirrorRule(NamedTuple):
    """Canonical version-mirror regex specification shared by check-rules and bump-versions."""

    label: str
    pattern: re.Pattern[str]
    required: bool = True
    escaped_dots: bool = False


VERSION_MIRRORS: tuple[tuple[str, tuple[VersionMirrorRule, ...]], ...] = (
    (
        "README.md",
        (
            VersionMirrorRule("README title version", README_TITLE_VER_RE, True, False),
            VersionMirrorRule("README .nomp path", NOMP_ARCHIVE_RE, True, False),
        ),
    ),
    (
        "docs/architecture.md",
        (
            VersionMirrorRule("architecture intro version", BACKTICK_PLUGIN_VER_RE, True, False),
            VersionMirrorRule("architecture .nomp path", NOMP_ARCHIVE_RE, True, False),
        ),
    ),
    (
        "docs/codebase-map.md",
        (
            VersionMirrorRule("codebase-map manifest version", BACKTICK_VERSION_FIELD_RE, True, False),
            VersionMirrorRule("codebase-map contract version", CODEBASE_MAP_CONTRACT_RE, True, False),
        ),
    ),
    (
        "docs/guides/development.md",
        (
            VersionMirrorRule("development guide version", BACKTICK_PLUGIN_VER_RE, True, False),
            VersionMirrorRule("development guide .nomp path", NOMP_ARCHIVE_RE, True, False),
        ),
    ),
    (
        "docs/specs/plugin-contract.md",
        (
            VersionMirrorRule("plugin-contract heading version", CONTRACT_HEADING_RE, True, False),
            VersionMirrorRule("plugin-contract lead version", CONTRACT_LEAD_RE, True, False),
            VersionMirrorRule("plugin-contract manifest version", BACKTICK_VERSION_FIELD_RE, True, False),
        ),
    ),
    (
        "docs/specs/stratomicon-host-api-extensions.md",
        (VersionMirrorRule("host-api-extensions version", BACKTICK_PLUGIN_VER_RE, True, False),),
    ),
    (
        "tests/package_parity.test.mjs",
        (
            VersionMirrorRule("package_parity EXPECTED_PLUGIN_VERSION", PARITY_CONST_RE, True, False),
            VersionMirrorRule("package_parity .nomp path", NOMP_ARCHIVE_RE, False, False),
            VersionMirrorRule("package_parity escaped version regex", PARITY_ESCAPED_REGEX_RE, False, True),
        ),
    ),
)


def validate_semver(version: str) -> str:
    """Validates strict SemVer `X.Y.Z` without leading zeros or suffixes."""
    if SEMVER_RE.match(version) is None:
        raise ValueError(f"Invalid SemVer value: {version!r} (expected X.Y.Z)")
    return version


def validate_git_ref(ref: str, flag_name: str = "ref") -> str:
    """Rejects empty, NUL/newline-containing, or option-like (`-` prefixed) Git refs/ranges."""
    if not ref or ref.startswith("-") or any(ch in ref for ch in ("\x00", "\r", "\n")):
        raise ValueError(f"Invalid {flag_name} ref: {ref!r} (must not be empty or start with '-')")
    return ref


def run_git(root: pathlib.Path, *args: str, timeout: int = 30) -> subprocess.CompletedProcess[str]:
    """Executes git inside `root` with config-immune flags and UTF-8 output capture."""
    import subprocess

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
        timeout=timeout,
        check=False,
    )


def verify_git_commit_ref(root: pathlib.Path, ref: str, flag_name: str = "--since") -> str:
    """Validates a Git ref against option injection and verifies it resolves to a commit."""
    validate_git_ref(ref, flag_name)
    verify_res = run_git(root, "rev-parse", "--verify", "--end-of-options", f"{ref}^{{commit}}")
    if verify_res.returncode != 0:
        raise ValueError(f"Invalid {flag_name} ref: {ref}")
    return ref


def normalize_rel_path(raw_path: str) -> str:
    """Normalizes a relative repository path without stripping leading dots from dotfiles."""
    cleaned = raw_path.strip().strip('"').replace("\\", "/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned.lstrip("/").rstrip("/")


def _normalize_raw_git_path(raw_path: str) -> str:
    """Normalizes a NUL-delimited Git path while preserving leading/trailing filename spaces."""
    cleaned = raw_path.replace("\\", "/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned.lstrip("/").rstrip("/")


def parse_git_status_z(stdout: str) -> list[str]:
    """Parses `git status --porcelain=v1 -z -uall` safely for spaces, quotes, and ` -> ` names."""
    paths: set[str] = set()
    tokens = stdout.split("\0")
    index = 0
    total = len(tokens)
    while index < total:
        entry = tokens[index]
        index += 1
        if len(entry) < 4:
            continue
        status_xy = entry[:2]
        cleaned = _normalize_raw_git_path(entry[3:])
        if cleaned:
            paths.add(cleaned)
        if status_xy[0] in ("R", "C") or status_xy[1] in ("R", "C"):
            if index < total:
                orig_cleaned = _normalize_raw_git_path(tokens[index])
                index += 1
                if orig_cleaned:
                    paths.add(orig_cleaned)
    return sorted(paths)


def strip_nom_comment_parts(line: str) -> tuple[str, str]:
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


def strip_nom_comment(line: str) -> str:
    """Removes an unquoted `#` trailing comment from one NOM line."""
    code, _comment = strip_nom_comment_parts(line)
    return code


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


def parse_nom_depth1_fields(
    nom_path: pathlib.Path,
    block_keyword: str,
    errors: list[str],
    label: str,
    text: str | None = None,
) -> tuple[dict[str, str], list[tuple[int, str]]]:
    """Parses depth-1 key/value fields and body lines inside a top-level NOM block."""
    fields: dict[str, str] = {}
    body_lines: list[tuple[int, str]] = []
    if text is None:
        if nom_path.is_symlink() or not nom_path.is_file():
            errors.append(f"{label}: missing or symlinked NOM file")
            return fields, body_lines
        text = nom_path.read_text(encoding="utf-8")

    saw_header = False
    in_block = False
    depth = 0
    block_prefix = f"{block_keyword} "

    for line_no, raw_line in enumerate(text.splitlines(), 1):
        code = strip_nom_comment(raw_line).strip()
        if not code:
            continue
        if not saw_header:
            if code != "NOM 1.0.0":
                errors.append(f"{label}:{line_no}: expected 'NOM 1.0.0' framing header")
                return fields, body_lines
            saw_header = True
            continue
        open_count, close_count = count_nom_braces(code)
        if not in_block:
            if code.startswith(block_prefix) and open_count > 0:
                in_block = True
                depth = open_count - close_count
                continue
            errors.append(f"{label}:{line_no}: expected top-level '{block_keyword} ... {{' block")
            return fields, body_lines
        body_lines.append((line_no, code))
        if depth == 1:
            if WASM_BLOCK_RE.match(code):
                errors.append(f"{label}:{line_no}: zero-WASM invariant violated (wasm block declared)")
            else:
                match = NOM_FIELD_RE.match(code)
                if match is not None and open_count == 0 and close_count == 0:
                    key, value = match.group(1), match.group(2).strip()
                    if key in fields:
                        errors.append(f"{label}:{line_no}: duplicate depth-1 field '{key}'")
                    else:
                        fields[key] = value
        depth += open_count - close_count
        if depth <= 0:
            break

    if not saw_header or not in_block:
        errors.append(f"{label}: incomplete NOM '{block_keyword}' block")
    return fields, body_lines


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
        code, _comment = strip_nom_comment_parts(line)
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


def _find_prev_non_ws_code_pos(
    chunks: list[str],
    kinds: list[str],
    start_idx: int,
    start_pos: int,
) -> tuple[int, int] | None:
    """Finds the nearest non-whitespace character at or before `(start_idx, start_pos)`, skipping comments."""
    idx = start_idx
    pos = start_pos
    while idx >= 0:
        kind = kinds[idx]
        if kind == "comment":
            idx -= 1
            pos = len(chunks[idx]) - 1 if idx >= 0 else -1
            continue
        if kind != "code":
            return (idx, -1)
        chunk = chunks[idx]
        while pos >= 0 and chunk[pos] in " \t\r\n\f\v":
            pos -= 1
        if pos >= 0:
            return (idx, pos)
        idx -= 1
        pos = len(chunks[idx]) - 1 if idx >= 0 else -1
    return None


def _preceded_by_dot(chunks: list[str], kinds: list[str], idx: int, before_pos: int) -> bool:
    """Returns True when the nearest significant token before `(idx, before_pos)` ends with `.`."""
    prev = _find_prev_non_ws_code_pos(chunks, kinds, idx, before_pos)
    if prev is None:
        return False
    prev_idx, prev_pos = prev
    return prev_pos >= 0 and chunks[prev_idx][prev_pos] == "."


def _closing_paren_starts_regex(chunks: list[str], kinds: list[str], close_idx: int, close_pos: int) -> bool:
    """Returns True when `)` at `(close_idx, close_pos)` closes an `if`/`while`/`for`/`with` condition."""
    depth = 1
    idx = close_idx
    pos = close_pos - 1
    while idx >= 0:
        kind = kinds[idx]
        if kind == "template_open":
            return False
        if kind != "code":
            idx -= 1
            pos = len(chunks[idx]) - 1 if idx >= 0 else -1
            continue
        chunk = chunks[idx]
        while pos >= 0:
            ch = chunk[pos]
            if ch == ")":
                depth += 1
            elif ch == "(":
                depth -= 1
                if depth == 0:
                    prev = _find_prev_non_ws_code_pos(chunks, kinds, idx, pos - 1)
                    if prev is None:
                        return False
                    word_idx, word_end = prev
                    if word_end < 0:
                        return False
                    word_chunk = chunks[word_idx]
                    if not (word_chunk[word_end].isalnum() or word_chunk[word_end] in ("_", "$")):
                        return False
                    word_start = word_end
                    while word_start > 0 and (
                        word_chunk[word_start - 1].isalnum() or word_chunk[word_start - 1] in ("_", "$")
                    ):
                        word_start -= 1
                    word = word_chunk[word_start : word_end + 1]
                    if word not in JS_REGEX_CONTROL_KEYWORDS:
                        return False
                    return not _preceded_by_dot(chunks, kinds, word_idx, word_start - 1)
            pos -= 1
        idx -= 1
        pos = len(chunks[idx]) - 1 if idx >= 0 else -1
    return False


def _can_precede_js_regex(chunks: list[str], kinds: list[str]) -> bool:
    """Returns True when the immediately preceding JS token places `/` in an expression-start regex context."""
    if not chunks:
        return True
    prev = _find_prev_non_ws_code_pos(chunks, kinds, len(chunks) - 1, len(chunks[-1]) - 1)
    if prev is None:
        return True
    idx, pos = prev
    if pos < 0:
        return kinds[idx] == "template_open"

    chunk = chunks[idx]
    ch = chunk[pos]
    if ch in ("]", "."):
        return False
    if ch in ("+", "-"):
        if pos > 0:
            return chunk[pos - 1] != ch
        if idx > 0 and kinds[idx - 1] == "code" and chunks[idx - 1]:
            return chunks[idx - 1][-1] != ch
        return True
    if ch == ")":
        return _closing_paren_starts_regex(chunks, kinds, idx, pos)
    if ch == "}":
        return True
    if ch.isalnum() or ch in ("_", "$"):
        word_start = pos
        while word_start > 0 and (chunk[word_start - 1].isalnum() or chunk[word_start - 1] in ("_", "$")):
            word_start -= 1
        word = chunk[word_start : pos + 1]
        if word not in JS_REGEX_PRECEDING_KEYWORDS:
            return False
        return not _preceded_by_dot(chunks, kinds, idx, word_start - 1)
    return True


def strip_js_comments(text: str) -> str:
    """Blanks JS `//` and `/* ... */` comments outside strings, templates, and regex literals while preserving newlines."""
    if "//" not in text and "/*" not in text:
        return text

    out: list[str] = []
    kinds: list[str] = []
    template_brace_depths: list[int] = []
    cursor = 0
    length = len(text)

    while cursor < length:
        scanner = JS_STRIP_SCAN_TEMPLATE_EXPR_RE if template_brace_depths else JS_STRIP_SCAN_RE
        match = scanner.search(text, cursor)
        if match is None:
            out.append(text[cursor:])
            kinds.append("code")
            break

        start = match.start()
        if start > cursor:
            out.append(text[cursor:start])
            kinds.append("code")

        token = match.group(0)
        end = match.end()

        if token.startswith("//"):
            out.append("")
            kinds.append("comment")
            cursor = end
            continue
        if token.startswith("/*"):
            newlines = token.count("\n")
            out.append("\n" * newlines if newlines > 0 else " ")
            kinds.append("comment")
            cursor = end
            continue
        if token[0] in ("'", '"'):
            out.append(token)
            kinds.append("string")
            cursor = end
            continue
        if token == "`":
            tmpl_match = JS_TEMPLATE_CHUNK_RE.match(text, end)
            if tmpl_match is None:
                out.append(text[start:])
                kinds.append("string")
                break
            segment = text[start : tmpl_match.end()]
            out.append(segment)
            if segment.endswith("${"):
                kinds.append("template_open")
                template_brace_depths.append(0)
            else:
                kinds.append("string")
            cursor = tmpl_match.end()
            continue
        if token == "{":
            template_brace_depths[-1] += 1
            out.append("{")
            kinds.append("code")
            cursor = end
            continue
        if token == "}":
            if template_brace_depths[-1] > 0:
                template_brace_depths[-1] -= 1
                out.append("}")
                kinds.append("code")
                cursor = end
                continue
            template_brace_depths.pop()
            tmpl_match = JS_TEMPLATE_CHUNK_RE.match(text, end)
            if tmpl_match is None:
                out.append(text[start:])
                kinds.append("string")
                break
            segment = text[start : tmpl_match.end()]
            out.append(segment)
            if segment.endswith("${"):
                kinds.append("template_open")
                template_brace_depths.append(0)
            else:
                kinds.append("string")
            cursor = tmpl_match.end()
            continue

        # Single `/` (not `//` or `/*`): preserve JS regex literals in expression-start contexts.
        if _can_precede_js_regex(out, kinds):
            regex_match = JS_REGEX_LITERAL_RE.match(text, start)
            if regex_match is not None:
                out.append(regex_match.group(0))
                kinds.append("regex")
                cursor = regex_match.end()
                continue
        out.append("/")
        kinds.append("code")
        cursor = end

    return "".join(out)


def atomic_write_text(path: pathlib.Path, content: str, mode: int = 0o644) -> None:
    """Atomically writes UTF-8 LF text via a same-directory temp file with explicit permissions."""
    import tempfile

    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{path.name}.",
        suffix=".tmp",
        dir=str(path.parent),
    )
    tmp_path = pathlib.Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(content)
        try:
            os.chmod(tmp_path, mode)
        except OSError:
            pass
        os.replace(tmp_path, path)
    except BaseException:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
