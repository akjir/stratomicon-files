#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Automated hygiene, boundary, DAG, CSS, script, and manifest/version parity checker for stratomicon-files.

Enforces mechanical AGENTS.md and javascript-standards rules in a single pass
using Python stdlib only.
"""

from __future__ import annotations

import argparse
import ast
from collections import defaultdict, deque
import importlib.util
import json
import os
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
    JS_COMMENT_OR_STRING_RE,
    SEMVER_RE,
    VERSION_MIRRORS,
    WASM_BLOCK_RE,
    count_nom_braces,
    normalize_rel_path,
    parse_nom_depth1_fields,
    run_git,
    strip_js_comments,
    strip_nom_comment,
    validate_git_ref,
)

ROOT = DEFAULT_ROOT
SKIP_DIRS = {".git", "node_modules", "build", "dist", "__pycache__"}
TEXT_EXTENSIONS = {
    ".js",
    ".mjs",
    ".css",
    ".html",
    ".md",
    ".nom",
    ".sh",
    ".py",
    ".json",
    ".ts",
    ".code-workspace",
    ".yml",
    ".yaml",
}
WORKSPACE_FILENAME = "stratomicon-files.code-workspace"
REQUIRED_WORKSPACE_SETTINGS: dict[str, object] = {
    "editor.insertSpaces": True,
    "editor.tabSize": 4,
    "files.encoding": "utf8",
    "files.eol": "\n",
    "files.insertFinalNewline": True,
    "files.trimFinalNewlines": True,
    "files.trimTrailingWhitespace": True,
}
WORKSPACE_PATH_PREFIXES = ("scripts/", "tests/", "ui/", "rulesets/", "docs/", "types/")
WORKSPACE_PATH_EXTENSIONS = (".sh", ".py", ".js", ".mjs", ".json", ".nom")
HELPER_SCRIPTS = frozenset({"scripts/wt-title.py", "scripts/impact-scope.py"})
CI_WORKFLOW_REL_PATH = ".github/workflows/ci.yml"
VERIFY_SCRIPT_REL_PATH = "scripts/verify.sh"
IMPACT_SCOPE_SCRIPT_REL_PATH = "scripts/impact-scope.py"
SETTINGS_ENTRY_REL_PATH = "ui/entries/files_settings_entry.js"
SETTINGS_ENTRY_ALLOWED_NON_DOMAIN = frozenset(
    {
        SETTINGS_ENTRY_REL_PATH,
        "ui/shell/file_browser_settings_surface.js",
        "ui/views/file_browser_settings_view.js",
        "ui/adapters/fs_adapter_capabilities.js",
    }
)
CI_UNPINNED_TYPESCRIPT_RE = re.compile(r"\bnpm\s+install\s+-g\s+typescript(?:\s|$)")
CI_DEPRECATED_NODE20_ACTIONS_RE = re.compile(
    r"actions/(?:checkout@v[1-4]|setup-node@v[1-4]|setup-python@v[1-5])\b"
)
VERIFY_TIMEOUT_WRAPPER_RE = re.compile(
    r"^(?:(?:[A-Za-z_][A-Za-z0-9_]*=(?:\"[^\"]*\"|'[^']*'|\S+)\s+)*(?:run_with_timeout\s+\S+\s+|timeout\s+\S+\s+))+"
)
DIFF_HUNK_HEADER_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")
AUDIT_JS_WILDCARD_POSTMESSAGE_RE = re.compile(r"\.postMessage\s*\([^)]*,\s*['\"]\*['\"]\s*\)")
AUDIT_JS_FOR_IN_RE = re.compile(r"\bfor\s*\(\s*(?:const|let|var)\s+\w+\s+in\b")
AUDIT_JS_MATH_RANDOM_RE = re.compile(r"\bMath\.random\s*\(")
AUDIT_JS_LOOP_HEADER_RE = re.compile(r"\b(?:for|while)\s*\(")
AUDIT_JS_LAYOUT_READ_RE = re.compile(
    r"(?:\.getBoundingClientRect\s*\(|\.(?:offsetWidth|offsetHeight|clientWidth|clientHeight|scrollTop|scrollLeft)\b|\bgetComputedStyle\s*\()"
)
AUDIT_JS_LINEAR_SCAN_RE = re.compile(r"\.(?:includes|find|findIndex)\s*\(")
AUDIT_JS_UNSAFE_DOM_ASSERT_RE = re.compile(
    r"\bassert\.(?:strictEqual|equal|deepStrictEqual|deepEqual)\s*\(\s*"
    r"(?![^,]*(?:\.(?:textContent|className|tagName|id|value|length|hidden|disabled|checked|innerText|nodeName)\b"
    r"|\.(?:getAttribute|hasAttribute|matches|contains)\s*\("
    r"|\.dataset\b|===|!==|isEditableTarget\s*\())"
    r"[^,]*(?:querySelector\s*\(|getElementById\s*\(|\bactiveElement\b|\bparentNode\b|\bfirstChild\b|\bchildren\[)"
)
AUDIT_JS_DISPOSAL_PAIRS = (
    (re.compile(r"\bsetInterval\s*\("), "clearInterval", "setInterval without clearInterval in file"),
    (re.compile(r"\bnew\s+ResizeObserver\s*\("), "disconnect", "ResizeObserver without disconnect() in file"),
    (re.compile(r"\bnew\s+MutationObserver\s*\("), "disconnect", "MutationObserver without disconnect() in file"),
    (re.compile(r"\bnew\s+IntersectionObserver\s*\("), "disconnect", "IntersectionObserver without disconnect() in file"),
    (re.compile(r"\bURL\.createObjectURL\s*\("), "revokeObjectURL", "URL.createObjectURL without revokeObjectURL() in file"),
)
GITIGNORE_ROOT_DIR_RE = re.compile(r"^/([A-Za-z0-9._-]+)/?$")
SPDX_SLASH_HEADER = "// SPDX-License-Identifier: GPL-3.0-or-later\n// Copyright (C) 2026 Stefan Stark\n"
SPDX_HASH_HEADER = "# SPDX-License-Identifier: GPL-3.0-or-later\n# Copyright (C) 2026 Stefan Stark\n"
SLASH_HEADER_EXTENSIONS = {".js", ".mjs", ".ts"}
HASH_HEADER_EXTENSIONS = {".sh", ".py"}
MAX_AGENTS_MD_BYTES = 24_000
ADVISORY_PROD_LINE_LIMIT = 800
MAX_PLUGIN_Z_INDEX = 1200
MAX_CSS_SELECTOR_LOOKAHEAD = 256

FORBIDDEN_MANIFEST_TOKENS = (
    (re.compile(r"^required\s+true\b"), "forbidden Core-only field 'required true'"),
    (re.compile(r"\bribbon_bottom\b"), "forbidden Core-only placement 'ribbon_bottom'"),
    (re.compile(r"\blog:read\b"), "forbidden Core-only permission 'log:read'"),
    (re.compile(r"\blog:manage\b"), "forbidden Core-only permission 'log:manage'"),
    (re.compile(r"\bwasm:execute\b"), "forbidden WASM permission 'wasm:execute'"),
    (re.compile(r"\bconfig:read\b"), "removed permission 'config:read' (use 'settings:read')"),
    (re.compile(r"\bconfig:write\b"), "removed permission 'config:write' (use 'settings:write')"),
    (re.compile(r"^tier_policy\b"), "removed config_section field 'tier_policy' (use 'storage_bucket')"),
)

# Prefiltered JS rules: (literal_substrings, compiled_regex, reason, case_insensitive_prefilter)
JS_PREFILTERED_RULES: tuple[tuple[tuple[str, ...], re.Pattern[str], str, bool], ...] = (
    # Security & DOM sinks
    (("innerHTML",), re.compile(r"\.innerHTML\b"), "forbidden DOM sink .innerHTML", False),
    (("outerHTML",), re.compile(r"\.outerHTML\b"), "forbidden DOM sink .outerHTML", False),
    (
        ("insertAdjacentHTML",),
        re.compile(r"\.insertAdjacentHTML\s*\("),
        "forbidden DOM sink .insertAdjacentHTML",
        False,
    ),
    (
        ("document.write",),
        re.compile(r"\bdocument\.write(?:ln)?\s*\("),
        "forbidden DOM sink document.write",
        False,
    ),
    (("eval",), re.compile(r"\beval\s*\("), "forbidden dynamic code eval()", False),
    (("Function",), re.compile(r"\bnew\s+Function\s*\("), "forbidden dynamic code new Function()", False),
    (
        ("export",),
        re.compile(r"^[ \t]*export\s+\*\s+from\b", re.MULTILINE),
        "forbidden barrel export * from",
        False,
    ),
    (
        ("console.",),
        re.compile(r"\bconsole\.(?:log|info)\s*\("),
        "forbidden console.log/console.info",
        False,
    ),
    # Transport isolation
    (("__TAURI",), re.compile(r"__TAURI(?:_INTERNALS)?__"), "direct Tauri global in plugin UI", False),
    (("fetch",), re.compile(r"(?<![.\w])fetch\s*\("), "direct fetch() in plugin UI", False),
    (("EventSource",), re.compile(r"\bEventSource\b"), "direct EventSource in plugin UI", False),
    # Removed Stratomicon host tokens & legacy APIs
    (
        ("data-density",),
        re.compile(r"(?<![A-Za-z0-9_-])data-density(?![A-Za-z0-9_-])", re.IGNORECASE),
        "removed Stratomicon interface density attribute 'data-density'",
        True,
    ),
    (
        (".dataset.density",),
        re.compile(r"\.dataset\.density(?![A-Za-z0-9_$])"),
        "removed Stratomicon interface density property '.dataset.density'",
        False,
    ),
    (
        ("uiDensity",),
        re.compile(r"\buiDensity\b"),
        "removed Stratomicon interface density identifier 'uiDensity'",
        False,
    ),
    (
        ("ui_density",),
        re.compile(r"\bui_density\b"),
        "removed Stratomicon interface density identifier 'ui_density'",
        False,
    ),
    (
        ("--header-height",),
        re.compile(r"(?<![A-Za-z0-9_-])--header-height(?![A-Za-z0-9_-])"),
        "removed Stratomicon CSS token '--header-height' (use '--topbar-height')",
        False,
    ),
    (
        ("--surface-2",),
        re.compile(r"(?<![A-Za-z0-9_-])--surface-2(?![A-Za-z0-9_-])"),
        "non-canonical Stratomicon CSS token '--surface-2' (use '--surface-alt')",
        False,
    ),
    (
        ("skit-card-compact",),
        re.compile(r"(?<![A-Za-z0-9_-])skit-card-compact(?![A-Za-z0-9_-])"),
        "retired Stratomicon UI kit class 'skit-card-compact' (use 'skit-card-sm')",
        False,
    ),
    (
        ("field-stack-compact",),
        re.compile(r"(?<![A-Za-z0-9_-])field-stack-compact(?![A-Za-z0-9_-])"),
        "retired Stratomicon class 'field-stack-compact' (use 'field-stack-sm')",
        False,
    ),
    (
        ("btn-subtle",),
        re.compile(r"(?<![A-Za-z0-9_-])btn-subtle(?![A-Za-z0-9_-])"),
        "removed Stratomicon ghost class 'btn-subtle'",
        False,
    ),
    (
        ("core:config:changed",),
        re.compile(r"\bcore:config:changed\b"),
        "removed Stratomicon event 'core:config:changed' (use 'core:settings:changed' or context.settings.watch)",
        False,
    ),
    (
        ("context.config",),
        re.compile(r"\bcontext\.config\b"),
        "removed Stratomicon namespace 'context.config' (use 'context.settings')",
        False,
    ),
    (
        ("setOption", "removeOption"),
        re.compile(r"\.(?:setOption|removeOption)\s*\("),
        "removed legacy config API method (use context.settings.set / context.settings.remove)",
        False,
    ),
)

# Backwards-compatible exports for external callers/tests.
JS_FORBIDDEN_SINKS = tuple((pattern, reason) for _pre, pattern, reason, _ci in JS_PREFILTERED_RULES[:8])
JS_TRANSPORT_LEAKS = tuple((pattern, reason) for _pre, pattern, reason, _ci in JS_PREFILTERED_RULES[8:11])
JS_REMOVED_HOST_TOKENS = tuple((pattern, reason) for _pre, pattern, reason, _ci in JS_PREFILTERED_RULES[11:])

JS_IMPORT_RE = re.compile(
    r"""(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]"""
)
JS_DYNAMIC_IMPORT_RE = re.compile(
    r"""\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)"""
)
JS_URL_PATHNAME_RE = re.compile(r"\bnew\s+URL\s*\([^)]*import\.meta\.url[^)]*\)\.pathname\b")
SH_BARE_PYTHON3_RE = re.compile(
    r"(?:^|[;|&`]|\$\(|(?<![A-Za-z0-9_=])\()\s*"
    r"(?:(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*"
    r"(?:(?:if|elif|then|else|do|while|until|!|exec|env|time|nohup)\s+|"
    r"(?:run_with_timeout|timeout)\s+\S+\s+)*)"
    r"python3(?:\s|$|[;|&)])"
)

CSS_BLOCK_COMMENT_RE = re.compile(r"/\*[\s\S]*?\*/")
CSS_COMMENT_OR_STRING_RE = re.compile(
    r"""/\*[\s\S]*?(?:\*/|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?"""
)
CSS_HEX_COLOR_RE = re.compile(r"#[0-9a-fA-F]{3,8}\b")
CSS_COLOR_FN_RE = re.compile(r"\b(?:rgb|rgba|hsl|hsla|oklch)\s*\(", re.IGNORECASE)
CSS_ROOT_RE = re.compile(r":root\b")
CSS_IMPORTANT_RE = re.compile(r"!important\b", re.IGNORECASE)
CSS_REDUCED_MOTION_RE = re.compile(r"@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)")
CSS_HTML_REDUCED_MOTION_RE = re.compile(
    r"""\bhtml\s*\[\s*data-motion\s*=\s*(?:"reduce"|'reduce'|reduce)\s*\]""",
    re.IGNORECASE,
)
CSS_Z_INDEX_RE = re.compile(r"z-index\s*:\s*(-?\d+)", re.IGNORECASE)
CSS_RETIRED_HOST_TOKENS = (
    (
        re.compile(r"(?<![A-Za-z0-9_-])--header-height(?![A-Za-z0-9_-])"),
        "removed Stratomicon CSS token --header-height (use --topbar-height)",
    ),
    (
        re.compile(r"(?<![A-Za-z0-9_-])--surface-2(?![A-Za-z0-9_-])"),
        "non-canonical Stratomicon CSS token --surface-2 (use --surface-alt)",
    ),
    (
        re.compile(r"\.skit-card-compact(?![A-Za-z0-9_-])"),
        "retired Stratomicon UI kit class .skit-card-compact (use .skit-card-sm)",
    ),
    (
        re.compile(r"\.field-stack-compact(?![A-Za-z0-9_-])"),
        "retired Stratomicon class .field-stack-compact (use .field-stack-sm)",
    ),
    (
        re.compile(r"\.btn-subtle(?![A-Za-z0-9_-])"),
        "removed Stratomicon ghost class .btn-subtle",
    ),
)

VERSION_MIRROR_SPECS = VERSION_MIRRORS


class FileCache:
    """Run-scoped cache of raw file bytes and decoded UTF-8 text to eliminate duplicate disk reads."""

    def __init__(self) -> None:
        self._bytes: dict[pathlib.Path, bytes] = {}
        self._text: dict[pathlib.Path, str] = {}

    def get_bytes(self, path: pathlib.Path) -> bytes:
        cached = self._bytes.get(path)
        if cached is None:
            cached = path.read_bytes()
            self._bytes[path] = cached
        return cached

    def get_text(self, path: pathlib.Path) -> str:
        cached = self._text.get(path)
        if cached is None:
            cached = self.get_bytes(path).decode("utf-8", errors="replace")
            self._text[path] = cached
        return cached


def _read_bytes(path: pathlib.Path, file_cache: FileCache | None) -> bytes:
    if file_cache is not None:
        return file_cache.get_bytes(path)
    return path.read_bytes()


def _read_text(path: pathlib.Path, file_cache: FileCache | None) -> str:
    if file_cache is not None:
        return file_cache.get_text(path)
    return path.read_text(encoding="utf-8", errors="replace")


def filter_workspace_files(
    files: list[pathlib.Path],
    raw_paths: list[str],
    root: pathlib.Path = ROOT,
) -> list[pathlib.Path]:
    """Filters workspace files to those matching any relative file or directory prefix in `raw_paths`."""
    prefixes: list[str] = []
    for raw in raw_paths:
        normalized = normalize_rel_path(raw)
        if normalized:
            prefixes.append(normalized)
    if not prefixes:
        return files
    matched: list[pathlib.Path] = []
    for path in files:
        rel = path.relative_to(root).as_posix()
        if any(rel == prefix or rel.startswith(f"{prefix}/") for prefix in prefixes):
            matched.append(path)
    return matched


def iter_workspace_files(root: pathlib.Path = ROOT) -> list[pathlib.Path]:
    """Collects sorted regular workspace files while skipping build and VCS trees."""
    collected: list[pathlib.Path] = []
    stack = [root]
    while stack:
        current = stack.pop()
        for entry in sorted(current.iterdir()):
            if entry.is_symlink():
                continue
            if entry.is_dir():
                if entry.name not in SKIP_DIRS:
                    stack.append(entry)
            elif entry.is_file():
                collected.append(entry)
    collected.sort()
    return collected


def _mask_js_comments_and_strings(text: str) -> str:
    """Blanks JS comments and quoted string/template interiors while preserving newlines."""

    def replace_token(match: re.Match[str]) -> str:
        token = match.group(0)
        newlines = token.count("\n")
        if token.startswith("//"):
            return ""
        if token.startswith("/*"):
            return "\n" * newlines if newlines > 0 else " "
        quote = token[0]
        if newlines > 0:
            return f"{quote}" + ("\n" * newlines) + f"{quote}"
        return f"{quote} {quote}"

    return JS_COMMENT_OR_STRING_RE.sub(replace_token, text)


def _extract_shell_command_code(line: str) -> str:
    """Strips comments and quoted literal text from a shell line while preserving command substitutions."""
    out: list[str] = []
    stack: list[str] = ["unquoted"]
    length = len(line)
    index = 0
    while index < length:
        state = stack[-1]
        ch = line[index]
        if state == "single":
            if ch == "'":
                stack.pop()
            out.append(" ")
            index += 1
            continue
        if state == "double":
            if ch == "\\" and index + 1 < length:
                out.append("  ")
                index += 2
                continue
            if ch == "$" and index + 1 < length and line[index + 1] == "(":
                stack.append("subshell")
                out.append("$(")
                index += 2
                continue
            if ch == "`":
                stack.append("backtick")
                out.append("`")
                index += 1
                continue
            if ch == '"':
                stack.pop()
            out.append(" ")
            index += 1
            continue
        # unquoted, subshell, or backtick
        if ch == "\\" and index + 1 < length:
            out.append("  ")
            index += 2
            continue
        if ch == "#" and (index == 0 or line[index - 1] in " \t;|&(`"):
            break
        if ch == "'":
            stack.append("single")
            out.append(" ")
            index += 1
            continue
        if ch == '"':
            stack.append("double")
            out.append(" ")
            index += 1
            continue
        if ch == "$" and index + 1 < length and line[index + 1] == "(":
            stack.append("subshell")
            out.append("$(")
            index += 2
            continue
        if ch == ")" and state == "subshell":
            stack.pop()
            out.append(")")
            index += 1
            continue
        if ch == "`":
            if state == "backtick":
                stack.pop()
            else:
                stack.append("backtick")
            out.append("`")
            index += 1
            continue
        out.append(ch)
        index += 1
    return "".join(out)


def check_file_hygiene(
    files: list[pathlib.Path],
    errors: list[str],
    root: pathlib.Path = ROOT,
    file_cache: FileCache | None = None,
) -> None:
    """Enforces LF line endings, trailing EOF newline, and zero trailing whitespace."""
    for path in files:
        if path.suffix not in TEXT_EXTENSIONS:
            continue
        rel = path.relative_to(root).as_posix()
        raw = _read_bytes(path, file_cache)
        if not raw:
            continue
        if b"\r\n" in raw:
            errors.append(f"{rel}: contains CRLF line endings")
        if not raw.endswith(b"\n"):
            errors.append(f"{rel}: missing trailing EOF newline")
        if b" \n" in raw or b"\t\n" in raw or b" \r" in raw or b"\t\r" in raw or raw.endswith((b" ", b"\t")):
            text = _read_text(path, file_cache)
            for line_no, line in enumerate(text.splitlines(), 1):
                if line.endswith((" ", "\t")):
                    errors.append(f"{rel}:{line_no}: trailing whitespace")


def check_license_headers(
    files: list[pathlib.Path],
    errors: list[str],
    root: pathlib.Path = ROOT,
    file_cache: FileCache | None = None,
) -> None:
    """Enforces the 2-line SPDX GPL-3.0-or-later header on source and script files."""
    for path in files:
        suffix = path.suffix
        if suffix not in SLASH_HEADER_EXTENSIONS and suffix not in HASH_HEADER_EXTENSIONS:
            continue
        rel = path.relative_to(root).as_posix()
        text = _read_text(path, file_cache)
        if suffix in SLASH_HEADER_EXTENSIONS:
            valid = text.startswith(SPDX_SLASH_HEADER + "\n")
        elif text.startswith("#!"):
            first_newline = text.find("\n")
            remainder = text[first_newline + 1 :] if first_newline >= 0 else ""
            valid = remainder.startswith(SPDX_HASH_HEADER + "\n")
        else:
            valid = text.startswith(SPDX_HASH_HEADER + "\n")
        if not valid:
            errors.append(
                f"{rel}: missing or invalid SPDX GPL-3.0-or-later license header (P-LICENSE-HEADER)"
            )


def check_agents_budget(errors: list[str], root: pathlib.Path = ROOT) -> None:
    """Verifies AGENTS.md remains strictly below the 24,000-byte rule budget."""
    agents_path = root / "AGENTS.md"
    if not agents_path.exists():
        errors.append("AGENTS.md: missing root agent rules file")
        return
    size = agents_path.stat().st_size
    if size >= MAX_AGENTS_MD_BYTES:
        errors.append(
            f"AGENTS.md: {size} bytes exceeds limit ({MAX_AGENTS_MD_BYTES} bytes)"
        )


def check_manifest_and_ruleset_parity(
    errors: list[str],
    root: pathlib.Path = ROOT,
    all_files: list[pathlib.Path] | None = None,
    file_cache: FileCache | None = None,
    manifest_fields_out: dict[str, str] | None = None,
) -> str | None:
    """Validates plugin.nom and rulesets/config.nom via comment-aware depth-1 NOM parsing."""
    manifest_path = root / "plugin.nom"
    manifest_text = (
        _read_text(manifest_path, file_cache)
        if manifest_path.is_file() and not manifest_path.is_symlink()
        else None
    )
    manifest_fields, manifest_lines = parse_nom_depth1_fields(
        manifest_path, "plugin", errors, "plugin.nom", text=manifest_text
    )
    if manifest_fields_out is not None:
        manifest_fields_out.update(manifest_fields)
    if manifest_fields:
        if manifest_fields.get("plugin_spec") != "0.5.0":
            errors.append(
                f"plugin.nom: expected depth-1 'plugin_spec 0.5.0' (found {manifest_fields.get('plugin_spec')!r})"
            )
        if manifest_fields.get("id") != "stratomicon-files":
            errors.append(
                f"plugin.nom: expected depth-1 'id stratomicon-files' (found {manifest_fields.get('id')!r})"
            )
        if manifest_fields.get("origin") != "external":
            errors.append(
                f"plugin.nom: expected depth-1 'origin external' (found {manifest_fields.get('origin')!r})"
            )
        plugin_version = manifest_fields.get("version")
        if not plugin_version or SEMVER_RE.match(plugin_version) is None:
            errors.append(
                f"plugin.nom: expected strict SemVer depth-1 'version X.Y.Z' (found {plugin_version!r})"
            )
            plugin_version = None
    else:
        plugin_version = None

    for line_no, code in manifest_lines:
        for pattern, reason in FORBIDDEN_MANIFEST_TOKENS:
            if pattern.search(code):
                errors.append(f"plugin.nom:{line_no}: {reason}")

    scan_files = all_files if all_files is not None else iter_workspace_files(root)
    for path in scan_files:
        if path.suffix.lower() == ".wasm":
            rel = path.relative_to(root).as_posix()
            errors.append(f"{rel}: zero-WASM invariant violated (unexpected .wasm binary)")

    ruleset_path = root / "rulesets" / "config.nom"
    ruleset_text = (
        _read_text(ruleset_path, file_cache)
        if ruleset_path.is_file() and not ruleset_path.is_symlink()
        else None
    )
    ruleset_fields, _ruleset_lines = parse_nom_depth1_fields(
        ruleset_path, "ruleset", errors, "rulesets/config.nom", text=ruleset_text
    )
    if ruleset_fields:
        if ruleset_fields.get("ruleset_spec") != "0.5.0":
            errors.append(
                "rulesets/config.nom: expected depth-1 'ruleset_spec 0.5.0' "
                f"(found {ruleset_fields.get('ruleset_spec')!r})"
            )
        if ruleset_fields.get("namespace") != "stratomicon-files":
            errors.append(
                "rulesets/config.nom: expected depth-1 'namespace stratomicon-files' "
                f"(found {ruleset_fields.get('namespace')!r})"
            )
        schema_version = ruleset_fields.get("version")
        if not schema_version or SEMVER_RE.match(schema_version) is None:
            errors.append(
                "rulesets/config.nom: expected strict SemVer depth-1 'version X.Y.Z' "
                f"(found {schema_version!r})"
            )

    return plugin_version


def check_version_mirrors(
    plugin_version: str,
    errors: list[str],
    root: pathlib.Path = ROOT,
    file_cache: FileCache | None = None,
) -> None:
    """Enforces 1:1 version alignment between plugin.nom and all documentation/test mirrors."""
    for rel_path, rules in VERSION_MIRRORS:
        target = root / rel_path
        if target.is_symlink() or not target.is_file():
            errors.append(f"{rel_path}: missing version mirror file")
            continue
        text = _read_text(target, file_cache)
        for rule in rules:
            matches = list(rule.pattern.finditer(text))
            if rule.required and not matches:
                errors.append(f"{rel_path}: missing {rule.label} (expected {plugin_version})")
                continue
            for match in matches:
                found = match.group(2).replace(r"\.", ".") if rule.escaped_dots else match.group(2)
                if found != plugin_version:
                    line_no = text.count("\n", 0, match.start()) + 1
                    errors.append(
                        f"{rel_path}:{line_no}: {rule.label} drift: found {found}, "
                        f"expected {plugin_version} (sync via scripts/bump-versions.py)"
                    )


def _resolve_primary_root_from_worktree(root: pathlib.Path) -> pathlib.Path | None:
    """Resolves the primary repository root when `root` is a linked Git worktree."""
    dot_git = root / ".git"
    if not dot_git.is_file() or dot_git.is_symlink():
        return None
    raw = dot_git.read_text(encoding="utf-8", errors="replace")
    match = re.search(r"^gitdir:\s*(.+)$", raw, re.IGNORECASE | re.MULTILINE)
    if match is None:
        return None
    git_dir = (root / match.group(1).strip()).resolve()
    common_file = git_dir / "commondir"
    if not common_file.is_file() or common_file.is_symlink():
        return None
    common_rel = common_file.read_text(encoding="utf-8", errors="replace").strip()
    if not common_rel:
        return None
    return (git_dir / common_rel).resolve().parent


def resolve_sibling_sdk_types_path(root: pathlib.Path = ROOT) -> pathlib.Path | None:
    """Resolves Stratomicon's canonical `stratomicon-plugin-sdk.d.ts` when available."""
    sdk_dir = os.environ.get("STRATOMICON_SDK_DIR", "").strip()
    if sdk_dir:
        candidate = pathlib.Path(sdk_dir) / "types" / "stratomicon-plugin-sdk.d.ts"
        if candidate.is_file() and not candidate.is_symlink():
            return candidate
    candidates = [root.parent / "stratomicon" / "sdk" / "types" / "stratomicon-plugin-sdk.d.ts"]
    primary_root = _resolve_primary_root_from_worktree(root)
    if primary_root is not None:
        candidates.append(
            primary_root.parent / "stratomicon" / "sdk" / "types" / "stratomicon-plugin-sdk.d.ts"
        )
    candidates.append(root.parent.parent / "stratomicon" / "sdk" / "types" / "stratomicon-plugin-sdk.d.ts")
    for candidate in candidates:
        if candidate.is_file() and not candidate.is_symlink():
            return candidate
    return None


def _has_truncated_dts_union(text: str) -> list[str]:
    """Returns names of multiline `type X =` declarations missing a terminating semicolon."""
    truncated: list[str] = []
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if line.startswith("type ") and line.rstrip().endswith("="):
            end = index + 1
            while end < len(lines) and lines[end].strip() != "":
                end += 1
            block = "\n".join(lines[index:end]).rstrip()
            if not block.endswith(";"):
                name = line.split()[1].rstrip("=")
                truncated.append(name)
    return truncated


def check_sdk_types_parity(
    errors: list[str],
    advisories: list[str] | None = None,
    root: pathlib.Path = ROOT,
    file_cache: FileCache | None = None,
) -> None:
    """Verifies `types/stratomicon-plugin-sdk.d.ts` has complete unions and matches healthy sibling SDK."""
    local_sdk = root / "types" / "stratomicon-plugin-sdk.d.ts"
    if local_sdk.is_symlink() or not local_sdk.is_file():
        errors.append("types/stratomicon-plugin-sdk.d.ts: missing synced Stratomicon Dev SDK declarations")
        return
    local_bytes = _read_bytes(local_sdk, file_cache)
    local_text = _read_text(local_sdk, file_cache)
    local_truncated = _has_truncated_dts_union(local_text)
    if local_truncated:
        errors.append(
            "types/stratomicon-plugin-sdk.d.ts: truncated multiline union type(s): "
            + ", ".join(local_truncated)
        )
        return
    upstream_sdk = resolve_sibling_sdk_types_path(root)
    if upstream_sdk is None:
        return
    upstream_bytes = upstream_sdk.read_bytes()
    upstream_truncated = _has_truncated_dts_union(upstream_bytes.decode("utf-8", errors="replace"))
    if upstream_truncated:
        if advisories is not None:
            advisories.append(
                "types/stratomicon-plugin-sdk.d.ts: sibling Stratomicon SDK has truncated unions "
                f"({len(upstream_truncated)}); skipping byte parity until upstream sync-plugin-api.py is fixed"
            )
        return
    if local_bytes != upstream_bytes:
        errors.append(
            "types/stratomicon-plugin-sdk.d.ts: drifted from Stratomicon SDK "
            f"({upstream_sdk}); re-copy sdk/types/stratomicon-plugin-sdk.d.ts"
        )


def _resolve_ui_import_rel(src_rel: str, spec: str) -> str | None:
    """Lexically resolves a relative JS import specifier to a repo-relative POSIX path."""
    base_dir = posixpath.dirname(src_rel)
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


def _check_ui_layer_boundaries(
    ui_edges: dict[str, set[str]],
    existing_ui_rels: set[str],
    errors: list[str],
) -> None:
    """Enforces ui/domain/ purity and ui/entries/files_settings_entry.js isolation on the UI import graph."""
    for src_rel in sorted(ui_edges):
        if not src_rel.startswith("ui/domain/"):
            continue
        for target_rel in sorted(ui_edges[src_rel]):
            if not target_rel.startswith("ui/domain/"):
                errors.append(
                    f"{src_rel}: ui/domain/ purity violation: forbidden upward import '{target_rel}'"
                )

    if SETTINGS_ENTRY_REL_PATH in existing_ui_rels:
        visited: set[str] = {SETTINGS_ENTRY_REL_PATH}
        queue: deque[str] = deque([SETTINGS_ENTRY_REL_PATH])
        while queue:
            current = queue.popleft()
            for target_rel in sorted(ui_edges.get(current, ())):
                if target_rel not in visited:
                    visited.add(target_rel)
                    queue.append(target_rel)
        for mod_rel in sorted(visited):
            if not mod_rel.startswith("ui/domain/") and mod_rel not in SETTINGS_ENTRY_ALLOWED_NON_DOMAIN:
                errors.append(
                    f"{SETTINGS_ENTRY_REL_PATH}: settings-entry isolation violation: "
                    f"transitively imports forbidden explorer module '{mod_rel}'"
                )


def check_js_rules(
    files: list[pathlib.Path],
    errors: list[str],
    advisories: list[str],
    root: pathlib.Path = ROOT,
    all_ui_files: list[pathlib.Path] | None = None,
    file_cache: FileCache | None = None,
) -> dict[str, set[str]]:
    """Checks plugin UI JS security sinks, transport isolation, layer boundaries, full ES DAG, and sizes."""
    scoped_js_files = [
        path
        for path in files
        if path.suffix in {".js", ".mjs"} and path.relative_to(root).as_posix().startswith("ui/")
    ]
    scoped_rels = {path.relative_to(root).as_posix() for path in scoped_js_files}

    if all_ui_files is not None:
        dag_ui_files = all_ui_files
    else:
        ui_dir = root / "ui"
        discovered: dict[str, pathlib.Path] = {
            path.relative_to(root).as_posix(): path for path in scoped_js_files
        }
        if ui_dir.is_dir():
            for entry in ui_dir.rglob("*"):
                if entry.is_symlink() or not entry.is_file():
                    continue
                if entry.suffix not in {".js", ".mjs"}:
                    continue
                rel_entry = entry.relative_to(root).as_posix()
                discovered.setdefault(rel_entry, entry)
        dag_ui_files = [discovered[key] for key in sorted(discovered)]

    existing_ui_rels = {path.relative_to(root).as_posix() for path in dag_ui_files}
    ui_edges: dict[str, set[str]] = defaultdict(set)
    graph: dict[str, list[str]] = defaultdict(list)

    for path in dag_ui_files:
        rel = path.relative_to(root).as_posix()
        text = _read_text(path, file_cache)
        stripped_text = strip_js_comments(text)

        if rel in scoped_rels:
            line_count = text.count("\n") + (0 if not text or text.endswith("\n") else 1)
            if line_count > ADVISORY_PROD_LINE_LIMIT:
                advisories.append(f"{rel}: {line_count} lines (> {ADVISORY_PROD_LINE_LIMIT})")
            stripped_lower: str | None = None
            for prefilters, pattern, reason, case_insensitive in JS_PREFILTERED_RULES:
                if case_insensitive:
                    if stripped_lower is None:
                        stripped_lower = stripped_text.lower()
                    haystack = stripped_lower
                else:
                    haystack = stripped_text
                if not any(token in haystack for token in prefilters):
                    continue
                if prefilters == ("export",) and ("*" not in haystack or "from" not in haystack):
                    continue
                reported_lines: set[int] = set()
                for match in pattern.finditer(stripped_text):
                    line_no = stripped_text.count("\n", 0, match.start()) + 1
                    if line_no not in reported_lines:
                        reported_lines.add(line_no)
                        errors.append(f"{rel}:{line_no}: {reason}")

        seen_targets: set[str] = set()
        for match in JS_IMPORT_RE.finditer(stripped_text):
            target_rel = _resolve_ui_import_rel(rel, match.group(1))
            if target_rel is not None and target_rel in existing_ui_rels and target_rel not in seen_targets:
                seen_targets.add(target_rel)
                graph[rel].append(target_rel)
                ui_edges[rel].add(target_rel)
        if "import" in stripped_text and "(" in stripped_text:
            for match in JS_DYNAMIC_IMPORT_RE.finditer(stripped_text):
                target_rel = _resolve_ui_import_rel(rel, match.group(1))
                if target_rel is not None and target_rel in existing_ui_rels and target_rel not in seen_targets:
                    seen_targets.add(target_rel)
                    graph[rel].append(target_rel)
                    ui_edges[rel].add(target_rel)

    find_cycles_rel(graph, errors, "JS ES-module")
    _check_ui_layer_boundaries(ui_edges, existing_ui_rels, errors)
    return ui_edges


def mask_css_comments_and_strings(text: str) -> str:
    """Blanks CSS block comments and quoted string interiors while preserving newlines."""

    def replace_token(match: re.Match[str]) -> str:
        token = match.group(0)
        newlines = "\n" * token.count("\n")
        if token.startswith("/*"):
            return newlines
        quote = token[0]
        return f"{quote}{newlines}{quote}"

    return CSS_COMMENT_OR_STRING_RE.sub(replace_token, text)


def _skip_css_block_comment(text: str, index: int, limit: int) -> tuple[int, int]:
    """Advances past a CSS `/* ... */` block comment within `text[:limit]` and returns `(next_index, newlines)`."""
    end = text.find("*/", index, limit)
    if end == -1:
        return limit, text.count("\n", index, limit)
    next_index = end + 2
    return next_index, text.count("\n", index, next_index)


def _skip_css_quoted_string(text: str, index: int, quote: str, limit: int) -> tuple[int, int]:
    """Advances past a CSS quoted string literal within `text[:limit]` and returns `(next_index, newlines)`."""
    cursor = index + 1
    newlines = 0
    while cursor < limit:
        ch = text[cursor]
        if ch == "\\":
            if cursor + 1 < limit and text[cursor + 1] == "\n":
                newlines += 1
            cursor += 2
            continue
        if ch == "\n":
            newlines += 1
        if ch == quote:
            return cursor + 1, newlines
        cursor += 1
    return limit, newlines


def _is_ascii_alnum(ch: str) -> bool:
    """Returns True for ASCII letters and digits."""
    return ("a" <= ch <= "z") or ("A" <= ch <= "Z") or ("0" <= ch <= "9")


def _match_root_selector_prefix(text: str, offset: int) -> int | None:
    """Returns `4` (`html`) or `5` (`:root`) when `text[offset:]` starts a root selector on clean boundaries."""
    if offset > 0:
        prev = text[offset - 1]
        if _is_ascii_alnum(prev) or prev in "-_.#:":
            return None
    for candidate in ("html", ":root"):
        end = offset + len(candidate)
        if text[offset:end].lower() != candidate:
            continue
        if end < len(text) and (_is_ascii_alnum(text[end]) or text[end] in "-_"):
            continue
        return len(candidate)
    return None


def _matches_data_density_attr_start(text: str, offset: int, limit: int) -> bool:
    """Returns True when `text[offset:limit]` starts a `data-density` attribute name inside `[...]`."""
    cursor = offset
    while cursor < limit and text[cursor] in " \t\r\n\f":
        cursor += 1
    attr_end = cursor + 12
    if attr_end > limit or text[cursor:attr_end].lower() != "data-density":
        return False
    cursor = attr_end
    while cursor < limit and text[cursor] in " \t\r\n\f":
        cursor += 1
    return cursor < limit and text[cursor] in "]=~|^$*"


def _matches_removed_host_density_selector(text: str, offset: int) -> int | None:
    """Returns root prefix length when `text[offset:]` starts a compound `html`/`:root` selector matching `data-density`."""
    prefix_len = _match_root_selector_prefix(text, offset)
    if prefix_len is None:
        return None
    start = offset + prefix_len
    limit = min(len(text), start + MAX_CSS_SELECTOR_LOOKAHEAD)
    cursor = start
    bracket_depth = 0
    paren_depth = 0
    in_has_paren = False
    paren_targets_non_root = False

    while cursor < limit:
        ch = text[cursor]
        if ch == "/" and cursor + 1 < limit and text[cursor + 1] == "*":
            cursor, _ = _skip_css_block_comment(text, cursor + 2, limit)
            continue
        if ch in ('"', "'"):
            cursor, _ = _skip_css_quoted_string(text, cursor, ch, limit)
            continue
        if bracket_depth == 0 and paren_depth == 0 and (ch in "{};,>+~" or ch in " \t\r\n\f"):
            return None
        if ch == "[":
            if (
                bracket_depth == 0
                and (paren_depth == 0 or (not in_has_paren and not paren_targets_non_root))
                and _matches_data_density_attr_start(text, cursor + 1, limit)
            ):
                return prefix_len
            bracket_depth += 1
        elif ch == "]":
            bracket_depth = max(0, bracket_depth - 1)
        elif ch == "(":
            if paren_depth == 0:
                in_has_paren = cursor >= 4 and text[cursor - 4 : cursor].lower() == ":has"
                paren_targets_non_root = in_has_paren
            paren_depth += 1
        elif ch == ")":
            paren_depth = max(0, paren_depth - 1)
            if paren_depth == 0:
                in_has_paren = False
                paren_targets_non_root = False
        elif paren_depth > 0 and bracket_depth == 0:
            if ch == ",":
                paren_targets_non_root = in_has_paren
            elif ch in ".#>+~" or _is_ascii_alnum(ch):
                paren_targets_non_root = True
        cursor += 1
    return None


def find_removed_host_density_selectors(source: str) -> list[int]:
    """Returns 1-based line numbers for retired `html[data-density]` / `:root[data-density]` selectors."""
    lines: list[int] = []
    length = len(source)
    index = 0
    line_no = 1
    while index < length:
        ch = source[index]
        if ch == "/" and index + 1 < length and source[index + 1] == "*":
            index, newlines = _skip_css_block_comment(source, index + 2, length)
            line_no += newlines
            continue
        if ch in ('"', "'"):
            index, newlines = _skip_css_quoted_string(source, index, ch, length)
            line_no += newlines
            continue
        if ch in ("h", "H", ":"):
            prefix_len = _matches_removed_host_density_selector(source, index)
            if prefix_len is not None:
                lines.append(line_no)
                index += prefix_len
                continue
        if ch == "\n":
            line_no += 1
        index += 1
    return lines


def check_css_rules(
    errors: list[str],
    root: pathlib.Path = ROOT,
    file_cache: FileCache | None = None,
) -> None:
    """Enforces STRAT-UIKIT token, scoping, layering, single-scale, and reduced-motion rules on ui/stratomicon-files.css."""
    css_path = root / "ui" / "stratomicon-files.css"
    if css_path.is_symlink() or not css_path.is_file():
        errors.append("ui/stratomicon-files.css: missing plugin stylesheet")
        return

    raw = _read_text(css_path, file_cache)
    stripped = CSS_BLOCK_COMMENT_RE.sub(lambda m: "\n" * m.group(0).count("\n"), raw)
    masked = mask_css_comments_and_strings(raw)

    for match in CSS_HEX_COLOR_RE.finditer(stripped):
        line_no = stripped.count("\n", 0, match.start()) + 1
        errors.append(
            f"ui/stratomicon-files.css:{line_no}: forbidden literal hex color {match.group(0)}"
        )
    for match in CSS_COLOR_FN_RE.finditer(stripped):
        line_no = stripped.count("\n", 0, match.start()) + 1
        errors.append(
            f"ui/stratomicon-files.css:{line_no}: forbidden literal color function {match.group(0).strip()}"
        )
    for match in CSS_ROOT_RE.finditer(masked):
        line_no = masked.count("\n", 0, match.start()) + 1
        errors.append(f"ui/stratomicon-files.css:{line_no}: plugin CSS must not override :root")
    for match in CSS_IMPORTANT_RE.finditer(masked):
        line_no = masked.count("\n", 0, match.start()) + 1
        errors.append(f"ui/stratomicon-files.css:{line_no}: plugin CSS must not use !important")
    for match in CSS_Z_INDEX_RE.finditer(masked):
        value = int(match.group(1))
        if value > MAX_PLUGIN_Z_INDEX:
            line_no = masked.count("\n", 0, match.start()) + 1
            errors.append(
                f"ui/stratomicon-files.css:{line_no}: z-index {value} exceeds ceiling {MAX_PLUGIN_Z_INDEX}"
            )
    if "data-density" in raw.lower():
        for line_no in find_removed_host_density_selectors(raw):
            errors.append(
                f"ui/stratomicon-files.css:{line_no}: css_removed_host_density: "
                "Stratomicon uses a single fixed interface scale; removed host selector "
                "html[data-density] / :root[data-density] is never emitted"
            )
    for pattern, reason in CSS_RETIRED_HOST_TOKENS:
        for match in pattern.finditer(masked):
            line_no = masked.count("\n", 0, match.start()) + 1
            errors.append(f"ui/stratomicon-files.css:{line_no}: {reason}")
    if CSS_REDUCED_MOTION_RE.search(stripped) is None:
        errors.append(
            "ui/stratomicon-files.css: missing @media (prefers-reduced-motion: reduce) block"
        )
    if CSS_HTML_REDUCED_MOTION_RE.search(stripped) is None:
        errors.append(
            'ui/stratomicon-files.css: missing html[data-motion="reduce"] reduced-motion rules'
        )


def _module_sets_dont_write_bytecode(tree: ast.Module) -> bool:
    """Returns True when a Python module sets `sys.dont_write_bytecode = True` at top level."""
    for statement in tree.body:
        if not isinstance(statement, ast.Assign):
            continue
        if not (isinstance(statement.value, ast.Constant) and statement.value.value is True):
            continue
        for target in statement.targets:
            if (
                isinstance(target, ast.Attribute)
                and isinstance(target.value, ast.Name)
                and target.value.id == "sys"
                and target.attr == "dont_write_bytecode"
            ):
                return True
    return False


def check_script_cross_os_hygiene(
    files: list[pathlib.Path],
    errors: list[str],
    root: pathlib.Path = ROOT,
    file_cache: FileCache | None = None,
) -> None:
    """Enforces cross-OS LF writes, explicit UTF-8 encoding, bytecode suppression, and portable shell idioms."""
    for path in files:
        rel = path.relative_to(root).as_posix()
        if path.suffix == ".py" and rel.startswith(("scripts/", "tests/scripts/")):
            text = _read_text(path, file_cache)
            try:
                tree = ast.parse(text, filename=rel)
            except SyntaxError as error:
                errors.append(f"{rel}:{error.lineno or 1}: invalid Python syntax ({error.msg})")
                continue
            if not _module_sets_dont_write_bytecode(tree):
                errors.append(
                    f"{rel}:1: Python script must set sys.dont_write_bytecode = True "
                    "(CROSS-OS-SCRIPT-HYGIENE)"
                )
            needs_call_walk = (
                "read_text" in text
                or "write_text" in text
                or "bash" in text
                or '"sh"' in text
                or "'sh'" in text
            )
            if not needs_call_walk:
                continue
            for node in ast.walk(tree):
                if not isinstance(node, ast.Call):
                    continue
                if isinstance(node.func, ast.Attribute) and node.func.attr in {"write_text", "read_text"}:
                    method = node.func.attr
                    keywords = {kw.arg: kw.value for kw in node.keywords if kw.arg is not None}
                    line_no = node.lineno
                    if "encoding" not in keywords:
                        errors.append(
                            f"{rel}:{line_no}: Path.{method}() must specify encoding=\"utf-8\" "
                            "(CROSS-OS-SCRIPT-HYGIENE)"
                        )
                    if method == "write_text":
                        newline_val = keywords.get("newline")
                        is_lf = (
                            isinstance(newline_val, ast.Constant) and newline_val.value == "\n"
                        )
                        if not is_lf:
                            errors.append(
                                f"{rel}:{line_no}: Path.write_text() must specify newline=\"\\n\" so "
                                "Windows does not emit CRLF (CROSS-OS-SCRIPT-HYGIENE)"
                            )
                    continue
                is_subprocess_runner = (
                    isinstance(node.func, ast.Attribute)
                    and node.func.attr in {"run", "Popen", "call", "check_call", "check_output"}
                ) or (
                    isinstance(node.func, ast.Name) and node.func.id == "run_cmd"
                )
                if not is_subprocess_runner:
                    continue
                cmd_arg = node.args[0] if node.args else None
                if cmd_arg is None:
                    for kw in node.keywords:
                        if kw.arg == "args":
                            cmd_arg = kw.value
                            break
                if (
                    isinstance(cmd_arg, (ast.List, ast.Tuple))
                    and cmd_arg.elts
                    and isinstance(cmd_arg.elts[0], ast.Constant)
                    and cmd_arg.elts[0].value in {"bash", "sh"}
                ):
                    shell_name = cmd_arg.elts[0].value
                    errors.append(
                        f"{rel}:{node.lineno}: bare '{shell_name}' subprocess call resolves to "
                        "Windows System32 WSL stub; use resolve_bash_executable() instead "
                        "(CROSS-OS-SCRIPT-HYGIENE)"
                    )
        elif path.suffix == ".mjs" and rel.startswith("tests/"):
            text = _read_text(path, file_cache)
            if "import.meta.url" not in text:
                continue
            for match in JS_URL_PATHNAME_RE.finditer(text):
                line_no = text.count("\n", 0, match.start()) + 1
                errors.append(
                    f"{rel}:{line_no}: new URL(..., import.meta.url).pathname breaks on Windows "
                    "drive paths (produces /C:/...); use fileURLToPath(...) instead "
                    "(CROSS-OS-JS-PATH)"
                )
        elif path.suffix == ".sh" and rel.startswith("scripts/"):
            text = _read_text(path, file_cache)
            if "python3" not in text:
                continue
            lines = text.splitlines()
            for line_no, line in enumerate(lines, 1):
                if "python3" not in line:
                    continue
                code = _extract_shell_command_code(line)
                if "python3" not in code:
                    continue
                if SH_BARE_PYTHON3_RE.search(code):
                    window = "\n".join(lines[max(0, line_no - 5) : line_no])
                    if "command -v python3" not in window:
                        errors.append(
                            f"{rel}:{line_no}: bare 'python3' fails on Windows Git Bash where "
                            "setup-python provides 'python'; resolve Python portably "
                            "(CROSS-OS-SCRIPT-HYGIENE)"
                        )


def is_workspace_repo_path(token: str) -> bool:
    """Returns True when a task or launch token denotes a repository-relative path."""
    if not token or token.startswith("-") or "${" in token:
        return False
    normalized = token[2:] if token.startswith("./") else token
    if normalized.startswith(WORKSPACE_PATH_PREFIXES):
        return True
    return normalized.endswith(WORKSPACE_PATH_EXTENSIONS)


def extract_entry_path_tokens(entry: dict[str, object]) -> list[str]:
    """Collects normalized repository-relative paths referenced by a task or launch entry."""
    raw_tokens: list[object] = [entry.get("command"), entry.get("program")]
    for field in ("args", "runtimeArgs"):
        values = entry.get(field)
        if isinstance(values, list):
            raw_tokens.extend(values)
    windows_config = entry.get("windows")
    if isinstance(windows_config, dict):
        raw_tokens.append(windows_config.get("command"))
        windows_args = windows_config.get("args")
        if isinstance(windows_args, list):
            raw_tokens.extend(windows_args)

    paths: list[str] = []
    for token in raw_tokens:
        if isinstance(token, str) and is_workspace_repo_path(token):
            paths.append(token[2:] if token.startswith("./") else token)
    return paths


def check_workspace_folders(
    folders: object,
    root: pathlib.Path,
    errors: list[str],
    manifest_id: str | None = None,
    file_cache: FileCache | None = None,
) -> None:
    """Validates workspace folders exist and root folder name stays synced with plugin.nom id."""
    if not isinstance(folders, list) or not folders:
        errors.append(f"{WORKSPACE_FILENAME}: folders must be a non-empty list")
        return

    if manifest_id is None:
        manifest_path = root / "plugin.nom"
        if manifest_path.is_file() and not manifest_path.is_symlink():
            probe_errors: list[str] = []
            fields, _ = parse_nom_depth1_fields(
                manifest_path,
                "plugin",
                probe_errors,
                "plugin.nom",
                text=_read_text(manifest_path, file_cache),
            )
            manifest_id = fields.get("id")

    for index, folder in enumerate(folders):
        if not isinstance(folder, dict) or not isinstance(folder.get("path"), str):
            errors.append(f"{WORKSPACE_FILENAME}: folders[{index}] must declare a string path")
            continue
        folder_path = (root / folder["path"]).resolve()
        if not folder_path.is_dir():
            errors.append(f"{WORKSPACE_FILENAME}: folder path does not exist: {folder['path']}")
        if (
            index == 0
            and manifest_id
            and isinstance(folder.get("name"), str)
            and folder["name"] != manifest_id
        ):
            errors.append(
                f"{WORKSPACE_FILENAME}: root folder name '{folder['name']}' "
                f"does not match plugin.nom id '{manifest_id}'"
            )


def check_workspace_gitignore_exclusions(
    settings: dict[str, object],
    root: pathlib.Path,
    errors: list[str],
    file_cache: FileCache | None = None,
) -> None:
    """Ensures rooted build directories in .gitignore stay excluded from search and watchers."""
    gitignore_path = root / ".gitignore"
    if not gitignore_path.exists():
        return

    search_exclude = settings.get("search.exclude")
    watcher_exclude = settings.get("files.watcherExclude")
    search_map = search_exclude if isinstance(search_exclude, dict) else {}
    watcher_map = watcher_exclude if isinstance(watcher_exclude, dict) else {}

    for line in _read_text(gitignore_path, file_cache).splitlines():
        match = GITIGNORE_ROOT_DIR_RE.match(line.strip())
        if not match:
            continue
        directory_name = match.group(1)
        candidates = (f"**/{directory_name}/**", f"{directory_name}/**")
        if not any(search_map.get(pattern) is True for pattern in candidates):
            errors.append(
                f"{WORKSPACE_FILENAME}: search.exclude missing .gitignore directory '{directory_name}'"
            )
        if not any(watcher_map.get(pattern) is True for pattern in candidates):
            errors.append(
                f"{WORKSPACE_FILENAME}: files.watcherExclude missing .gitignore directory '{directory_name}'"
            )


def check_workspace_settings(
    settings: object,
    root: pathlib.Path,
    errors: list[str],
    file_cache: FileCache | None = None,
) -> None:
    """Checks required editor hygiene settings and .gitignore exclusion parity."""
    if not isinstance(settings, dict):
        errors.append(f"{WORKSPACE_FILENAME}: settings must be a JSON object")
        return

    for key, expected in REQUIRED_WORKSPACE_SETTINGS.items():
        if settings.get(key) != expected:
            errors.append(f"{WORKSPACE_FILENAME}: setting '{key}' must be {expected!r}")

    markdown_settings = settings.get("[markdown]")
    if (
        not isinstance(markdown_settings, dict)
        or markdown_settings.get("files.trimTrailingWhitespace") is not True
    ):
        errors.append(
            f"{WORKSPACE_FILENAME}: [markdown] must set files.trimTrailingWhitespace to true"
        )

    check_workspace_gitignore_exclusions(settings, root, errors, file_cache=file_cache)


def check_workspace_problem_matchers(
    matchers: object, label: str, errors: list[str]
) -> None:
    """Validates regular expressions inside custom task problemMatcher entries."""
    if not isinstance(matchers, list):
        return
    for matcher in matchers:
        if not isinstance(matcher, dict):
            continue
        pattern = matcher.get("pattern")
        if not isinstance(pattern, dict) or not isinstance(pattern.get("regexp"), str):
            continue
        try:
            re.compile(pattern["regexp"])
        except re.error as exc:
            errors.append(
                f"{WORKSPACE_FILENAME}: task '{label}' has invalid problemMatcher regexp: {exc}"
            )


def check_workspace_entry_paths(
    tokens: list[str],
    kind: str,
    label: str,
    root: pathlib.Path,
    referenced_scripts: set[str],
    errors: list[str],
) -> None:
    """Verifies referenced repository paths exist and records referenced scripts."""
    for token in tokens:
        if token.startswith("scripts/"):
            referenced_scripts.add(token)
        if not (root / token).exists():
            errors.append(
                f"{WORKSPACE_FILENAME}: {kind} '{label}' references missing path {token}"
            )


def check_workspace_tasks(
    tasks_section: object, root: pathlib.Path, errors: list[str]
) -> set[str]:
    """Checks task path references, anti-hang node --test flags, and problemMatchers."""
    referenced_scripts: set[str] = set()
    if not isinstance(tasks_section, dict) or not isinstance(tasks_section.get("tasks"), list):
        errors.append(f"{WORKSPACE_FILENAME}: tasks.tasks must be a list")
        return referenced_scripts

    for index, task in enumerate(tasks_section["tasks"]):
        if not isinstance(task, dict):
            errors.append(f"{WORKSPACE_FILENAME}: tasks.tasks[{index}] must be an object")
            continue
        label = str(task.get("label") or f"#{index}")
        tokens = extract_entry_path_tokens(task)
        check_workspace_entry_paths(tokens, "task", label, root, referenced_scripts, errors)
        check_workspace_problem_matchers(task.get("problemMatcher"), label, errors)

        raw_args = task.get("args")
        str_args = [item for item in raw_args if isinstance(item, str)] if isinstance(raw_args, list) else []
        is_node_test_task = task.get("command") == "node" and "--test" in str_args
        if is_node_test_task or label == "Run active test file":
            if "--test-force-exit" not in str_args:
                errors.append(
                    f"{WORKSPACE_FILENAME}: task '{label}' missing '--test-force-exit' anti-hang flag"
                )
            if not any(arg.startswith("--test-timeout=") for arg in str_args):
                errors.append(
                    f"{WORKSPACE_FILENAME}: task '{label}' missing '--test-timeout=' anti-hang flag"
                )
    return referenced_scripts


def check_workspace_launch(
    launch_section: object, root: pathlib.Path, errors: list[str]
) -> None:
    """Checks launch configuration repository path references."""
    if launch_section is None:
        return
    if not isinstance(launch_section, dict) or not isinstance(
        launch_section.get("configurations"), list
    ):
        errors.append(f"{WORKSPACE_FILENAME}: launch.configurations must be a list")
        return

    unused_scripts: set[str] = set()
    for index, config in enumerate(launch_section["configurations"]):
        if not isinstance(config, dict):
            errors.append(
                f"{WORKSPACE_FILENAME}: launch.configurations[{index}] must be an object"
            )
            continue
        label = str(config.get("name") or f"#{index}")
        tokens = extract_entry_path_tokens(config)
        check_workspace_entry_paths(tokens, "launch", label, root, unused_scripts, errors)


def check_workspace_script_coverage(
    root: pathlib.Path, referenced_scripts: set[str], errors: list[str]
) -> None:
    """Ensures every top-level user-facing script in scripts/ (excluding HELPER_SCRIPTS) has a task."""
    scripts_dir = root / "scripts"
    if not scripts_dir.is_dir():
        return
    for entry in sorted(scripts_dir.iterdir()):
        if not entry.is_file() or entry.name.startswith((".", "_")):
            continue
        if entry.suffix not in {".sh", ".py"}:
            continue
        relative_path = f"scripts/{entry.name}"
        if relative_path in HELPER_SCRIPTS:
            continue
        if relative_path not in referenced_scripts:
            errors.append(
                f"{WORKSPACE_FILENAME}: script {relative_path} is not referenced by any task"
            )


def check_workspace_config(
    errors: list[str],
    root: pathlib.Path = ROOT,
    manifest_id: str | None = None,
    file_cache: FileCache | None = None,
) -> None:
    """Keeps stratomicon-files.code-workspace aligned with scripts, tests, .gitignore, and hygiene."""
    workspace_path = root / WORKSPACE_FILENAME
    if not workspace_path.exists():
        errors.append(f"{WORKSPACE_FILENAME}: missing workspace configuration file")
        return

    try:
        data = json.loads(_read_text(workspace_path, file_cache))
    except json.JSONDecodeError as exc:
        errors.append(f"{WORKSPACE_FILENAME}: invalid JSON: {exc}")
        return

    if not isinstance(data, dict):
        errors.append(f"{WORKSPACE_FILENAME}: root JSON value must be an object")
        return

    check_workspace_folders(
        data.get("folders"), root, errors, manifest_id=manifest_id, file_cache=file_cache
    )
    check_workspace_settings(data.get("settings"), root, errors, file_cache=file_cache)
    referenced_scripts = check_workspace_tasks(data.get("tasks"), root, errors)
    check_workspace_launch(data.get("launch"), root, errors)
    check_workspace_script_coverage(root, referenced_scripts, errors)


def find_cycles_rel(
    graph: dict[str, list[str]],
    errors: list[str],
    label: str,
) -> None:
    """Detects circular dependencies via iterative three-color DFS over repo-relative paths."""
    state: dict[str, int] = {}
    reported: set[tuple[str, ...]] = set()
    for start in sorted(graph.keys()):
        if state.get(start, 0) != 0:
            continue
        path_stack: list[str] = [start]
        iter_stack: list[int] = [0]
        state[start] = 1
        while path_stack:
            node = path_stack[-1]
            neighbors = graph.get(node, [])
            index = iter_stack[-1]
            if index < len(neighbors):
                iter_stack[-1] = index + 1
                nxt = neighbors[index]
                nxt_state = state.get(nxt, 0)
                if nxt_state == 1:
                    cycle_start = path_stack.index(nxt)
                    cycle = tuple(path_stack[cycle_start:] + [nxt])
                    if cycle not in reported:
                        reported.add(cycle)
                        errors.append(f"{label} circular import: {' -> '.join(cycle)}")
                elif nxt_state == 0:
                    state[nxt] = 1
                    path_stack.append(nxt)
                    iter_stack.append(0)
            else:
                state[node] = 2
                path_stack.pop()
                iter_stack.pop()


def find_cycles(
    graph: dict[pathlib.Path, list[pathlib.Path]],
    errors: list[str],
    label: str,
    root: pathlib.Path = ROOT,
) -> None:
    """Backwards-compatible Path-keyed cycle detector."""
    rel_graph: dict[str, list[str]] = {
        node.relative_to(root).as_posix(): [nxt.relative_to(root).as_posix() for nxt in neighbors]
        for node, neighbors in graph.items()
    }
    find_cycles_rel(rel_graph, errors, label)


def extract_brace_block(text: str, signature: str) -> str:
    """Extracts the body inside `{ ... }` following a shell function signature, ignoring quotes and comments."""
    start = text.find(signature)
    if start < 0:
        return ""
    open_brace = text.find("{", start)
    if open_brace < 0:
        return ""
    depth = 0
    in_single = False
    in_double = False
    in_comment = False
    index = open_brace
    length = len(text)
    while index < length:
        ch = text[index]
        if in_comment:
            if ch == "\n":
                in_comment = False
            index += 1
            continue
        if in_single:
            if ch == "'":
                in_single = False
            index += 1
            continue
        if in_double:
            if ch == "\\" and index + 1 < length:
                index += 2
                continue
            if ch == '"':
                in_double = False
            index += 1
            continue
        if ch == "\\" and index + 1 < length:
            index += 2
            continue
        if ch == "#" and (index == 0 or text[index - 1] in " \t\n;|&("):
            in_comment = True
            index += 1
            continue
        if ch == "'":
            in_single = True
            index += 1
            continue
        if ch == '"':
            in_double = True
            index += 1
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return text[open_brace + 1 : index]
        index += 1
    return ""


def _extract_shell_commands(function_body: str, command_prefix: str) -> list[str]:
    """Joins backslash-continued lines in a shell function and returns commands matching prefix."""
    logical_lines: list[str] = []
    buffer = ""
    for raw_line in function_body.splitlines():
        stripped = raw_line.strip()
        if not buffer and (not stripped or stripped.startswith("#")):
            continue
        if stripped.endswith("\\"):
            buffer = f"{buffer} {stripped[:-1].strip()}".strip()
        else:
            combined = f"{buffer} {stripped}".strip()
            buffer = ""
            if combined:
                logical_lines.append(combined)
    if buffer:
        logical_lines.append(buffer)
    matched: list[str] = []
    for line in logical_lines:
        unwrapped = VERIFY_TIMEOUT_WRAPPER_RE.sub("", line, count=1)
        if unwrapped.startswith(command_prefix):
            matched.append(unwrapped)
    return matched


def check_ci_workflow_pinning(
    root: pathlib.Path,
    errors: list[str],
    file_cache: FileCache | None = None,
) -> None:
    """Verifies .github/workflows/ci.yml pins TypeScript, uses Node 24 actions, sets timeouts, and runs --full."""
    ci_path = root / CI_WORKFLOW_REL_PATH
    if not ci_path.is_file():
        return
    text = _read_text(ci_path, file_cache)
    if CI_UNPINNED_TYPESCRIPT_RE.search(text):
        errors.append(
            f"{CI_WORKFLOW_REL_PATH}: unpinned 'npm install -g typescript' is forbidden; "
            "pin an exact version (typescript@X.Y.Z)"
        )
    if CI_DEPRECATED_NODE20_ACTIONS_RE.search(text):
        errors.append(
            f"{CI_WORKFLOW_REL_PATH}: deprecated Node 20 GitHub Action major version detected; "
            "use Node 24 releases (v7+)"
        )
    if "timeout-minutes:" not in text:
        errors.append(f"{CI_WORKFLOW_REL_PATH}: CI jobs must set explicit timeout-minutes")
    if "./scripts/verify.sh --full" not in text:
        errors.append(f"{CI_WORKFLOW_REL_PATH}: must execute './scripts/verify.sh --full'")


def check_verify_script_parity(
    root: pathlib.Path,
    errors: list[str],
    precomputed_ui_edges: dict[str, set[str]] | None = None,
    prod_sources: set[str] | None = None,
    test_mjs_files: list[pathlib.Path] | None = None,
    file_cache: FileCache | None = None,
) -> None:
    """Verifies scripts/verify.sh anti-hang Node flags and scripts/impact-scope.py test coverage."""
    verify_path = root / VERIFY_SCRIPT_REL_PATH
    if not verify_path.is_file():
        errors.append(f"{VERIFY_SCRIPT_REL_PATH}: missing verification gate runner")
        return
    text = _read_text(verify_path, file_cache)

    node_body = extract_brace_block(text, "run_node_tests()")
    if not node_body:
        errors.append(f"{VERIFY_SCRIPT_REL_PATH}: missing run_node_tests() function")
    else:
        node_commands = _extract_shell_commands(node_body, "node --test")
        if not node_commands:
            errors.append(
                f"{VERIFY_SCRIPT_REL_PATH}: run_node_tests() contains no node --test call"
            )
        for command in node_commands:
            if "--test-force-exit" not in command:
                errors.append(
                    f"{VERIFY_SCRIPT_REL_PATH}: run_node_tests() node --test command missing "
                    f"'--test-force-exit' (leaked timers/handles hang forever): {command}"
                )
            if "--test-timeout=" not in command:
                errors.append(
                    f"{VERIFY_SCRIPT_REL_PATH}: run_node_tests() node --test command missing "
                    f"'--test-timeout=': {command}"
                )

    tests_dir = root / "tests"
    if tests_dir.is_dir():
        impact_path = root / IMPACT_SCOPE_SCRIPT_REL_PATH
        if not impact_path.is_file():
            errors.append(
                f"{IMPACT_SCOPE_SCRIPT_REL_PATH}: missing automated change-impact resolver required by {VERIFY_SCRIPT_REL_PATH}"
            )
        else:
            if "scripts/impact-scope.py" not in text:
                errors.append(
                    f"{VERIFY_SCRIPT_REL_PATH}: must delegate scoped verification to scripts/impact-scope.py"
                )
            spec = importlib.util.spec_from_file_location("stratomicon_files_impact_scope", impact_path)
            if spec is None or spec.loader is None:
                errors.append(
                    f"{IMPACT_SCOPE_SCRIPT_REL_PATH}: failed to load module for coverage check"
                )
            else:
                impact_mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(impact_mod)
                coverage_errors = impact_mod.verify_node_test_coverage(
                    root,
                    precomputed_ui_edges=precomputed_ui_edges,
                    file_cache=file_cache,
                    prod_sources=prod_sources,
                    test_mjs_files=test_mjs_files,
                )
                errors.extend(coverage_errors)


def _collect_diff_added_lines(
    root: pathlib.Path,
    diff_range: str,
) -> dict[str, list[tuple[int, str]]]:
    """Parses added/modified lines with 1-based line numbers from `git diff -U0 <diff_range>`."""
    validate_git_ref(diff_range, "--audit-diff")
    proc = run_git(
        root,
        "diff",
        "--no-ext-diff",
        "--no-color",
        "-U0",
        "--end-of-options",
        diff_range,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"git diff {diff_range} failed: {proc.stderr.strip()}")

    added: dict[str, list[tuple[int, str]]] = defaultdict(list)
    current_rel: str | None = None
    current_line = 0
    for raw_line in proc.stdout.splitlines():
        if raw_line.startswith("+++ b/"):
            current_rel = raw_line[6:].strip().replace("\\", "/")
            continue
        if raw_line.startswith("+++ "):
            current_rel = None
            continue
        hunk = DIFF_HUNK_HEADER_RE.match(raw_line)
        if hunk is not None:
            current_line = int(hunk.group(1))
            continue
        if current_rel is None:
            continue
        if raw_line.startswith("+") and not raw_line.startswith("+++"):
            added[current_rel].append((current_line, raw_line[1:]))
            current_line += 1
        elif raw_line.startswith(" "):
            current_line += 1

    if diff_range == "HEAD":
        status_proc = run_git(root, "ls-files", "--others", "--exclude-standard")
        if status_proc.returncode == 0:
            for rel_line in status_proc.stdout.splitlines():
                rel = rel_line.strip().replace("\\", "/")
                target = root / rel
                if not rel or not target.is_file():
                    continue
                if target.suffix not in {".js", ".mjs", ".py", ".sh"}:
                    continue
                for line_no, content in enumerate(
                    target.read_text(encoding="utf-8", errors="replace").splitlines(), 1
                ):
                    added[rel].append((line_no, content))
    return added


def _compute_line_in_loop_flags(lines: list[str], loop_header_re: re.Pattern[str]) -> list[bool]:
    """Marks 0-based line indices inside brace-delimited or single-statement `for`/`while` loops (comment/string-aware)."""
    masked_lines = _mask_js_comments_and_strings("\n".join(lines)).splitlines()
    if len(masked_lines) < len(lines):
        masked_lines.extend([""] * (len(lines) - len(masked_lines)))

    in_loop: list[bool] = [False] * len(lines)
    brace_depth = 0
    loop_depths: list[int] = []
    pending_loop = False
    header_paren_depth = 0
    header_complete = False

    for idx, line in enumerate(masked_lines):
        header_match = loop_header_re.search(line)
        scan_start = 0
        if header_match is not None and not pending_loop:
            pending_loop = True
            header_paren_depth = 0
            header_complete = False
            scan_start = header_match.end() - 1  # position of '('

        line_inside = bool(loop_depths)
        if pending_loop and header_complete and line.strip():
            line_inside = True

        for pos, ch in enumerate(line):
            if pending_loop and pos >= scan_start and not header_complete:
                if ch == "(":
                    header_paren_depth += 1
                elif ch == ")":
                    header_paren_depth = max(0, header_paren_depth - 1)
                    if header_paren_depth == 0:
                        header_complete = True
                continue

            if ch == "{":
                if pending_loop and header_complete:
                    loop_depths.append(brace_depth + 1)
                    pending_loop = False
                    header_complete = False
                    line_inside = True
                brace_depth += 1
            elif ch == "}":
                brace_depth = max(0, brace_depth - 1)
                while loop_depths and brace_depth < loop_depths[-1]:
                    loop_depths.pop()
            elif ch == ";" and pending_loop and header_complete:
                line_inside = True
                pending_loop = False
                header_complete = False

        in_loop[idx] = line_inside or bool(loop_depths)
    return in_loop


def audit_diff_lines(
    root: pathlib.Path,
    added_by_file: dict[str, list[tuple[int, str]]],
) -> list[str]:
    """Scans added diff lines for high-signal security, performance, disposal, and OOM test cues."""
    findings: list[str] = []

    for rel, entries in sorted(added_by_file.items()):
        file_path = root / rel
        if not file_path.is_file():
            continue
        suffix = file_path.suffix
        if suffix not in {".js", ".mjs"}:
            continue

        full_text = file_path.read_text(encoding="utf-8", errors="replace")
        stripped_text = strip_js_comments(full_text)
        full_lines = full_text.splitlines()
        stripped_lines = stripped_text.splitlines()

        def code_for_line(line_no: int, raw_line: str) -> str:
            if 1 <= line_no <= len(stripped_lines):
                return stripped_lines[line_no - 1]
            return strip_js_comments(raw_line)

        if rel.startswith("tests/") and rel.endswith(".test.mjs"):
            for line_no, raw_line in entries:
                code = code_for_line(line_no, raw_line)
                if not code.strip():
                    continue
                if AUDIT_JS_UNSAFE_DOM_ASSERT_RE.search(code):
                    findings.append(
                        f"[Stability] {rel}:{line_no} | OOM-GUARDRAIL | potential raw DOM node passed to assert.equal/deepEqual (project to primitives)"
                    )
            continue

        if not rel.startswith("ui/"):
            continue

        in_loop = _compute_line_in_loop_flags(full_lines, AUDIT_JS_LOOP_HEADER_RE)
        reported_disposals: set[str] = set()
        for line_no, raw_line in entries:
            code = code_for_line(line_no, raw_line)
            if not code.strip():
                continue
            if AUDIT_JS_WILDCARD_POSTMESSAGE_RE.search(code):
                findings.append(
                    f"[Security] {rel}:{line_no} | P-TRANSPORT-SECURITY | postMessage with '*' targetOrigin (verify non-secret handshake or pin origin)"
                )
            if AUDIT_JS_FOR_IN_RE.search(code):
                findings.append(
                    f"[Security] {rel}:{line_no} | P-PROTO-SAFE | for..in iteration (prefer Object.keys/Object.entries or Object.hasOwn)"
                )
            if AUDIT_JS_MATH_RANDOM_RE.search(code):
                findings.append(
                    f"[Security] {rel}:{line_no} | P-SECRET-HYGIENE | Math.random() call (use crypto.getRandomValues/randomUUID for tokens/IDs)"
                )
            if 1 <= line_no <= len(in_loop) and in_loop[line_no - 1]:
                if AUDIT_JS_LAYOUT_READ_RE.search(code):
                    findings.append(
                        f"[Speed] {rel}:{line_no} | P-BATCH-DOM | layout read inside loop (batch reads before DOM/style writes)"
                    )
                if AUDIT_JS_LINEAR_SCAN_RE.search(code):
                    findings.append(
                        f"[Speed] {rel}:{line_no} | P-NO-QUADRATIC | Array.includes/find inside loop (prefer Set/Map lookup if unbounded)"
                    )
            for pattern, teardown_token, message in AUDIT_JS_DISPOSAL_PAIRS:
                if teardown_token not in reported_disposals and pattern.search(code):
                    if teardown_token not in stripped_text:
                        reported_disposals.add(teardown_token)
                        findings.append(
                            f"[Stability] {rel}:{line_no} | P-DISPOSE-RESOURCES | {message}"
                        )

    return findings


def run_audit_diff_command(
    root: pathlib.Path,
    diff_range: str,
    fail_on_audit: bool,
    json_output: bool = False,
) -> int:
    """Runs the zero-token diff-scoped security and performance pre-scan."""
    try:
        added_by_file = _collect_diff_added_lines(root, diff_range)
    except (RuntimeError, ValueError) as error:
        print(f"Audit diff error: {error}", file=sys.stderr)
        return 2
    findings = audit_diff_lines(root, added_by_file)
    total_lines = sum(len(items) for items in added_by_file.values())
    if json_output:
        print(
            json.dumps(
                {
                    "diff_range": diff_range,
                    "files_scanned": len(added_by_file),
                    "findings": findings,
                    "lines_scanned": total_lines,
                    "ok": len(findings) == 0,
                },
                indent=2,
                sort_keys=True,
            )
        )
        return 1 if (fail_on_audit and findings) else 0
    if not findings:
        print(
            f"Audit diff clean ({len(added_by_file)} file(s), {total_lines} added line(s) scanned for {diff_range})."
        )
        return 0
    print(
        f"Audit diff reported {len(findings)} cue(s) across {len(added_by_file)} file(s) ({diff_range}):"
    )
    for item in findings:
        print(f"  {item}")
    return 1 if fail_on_audit else 0


def main(argv: list[str] | None = None) -> int:
    """Runs all automated hygiene, boundary, DAG, CSS, script, CI, and parity checks."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(description="Check stratomicon-files engineering rules.")
    parser.add_argument(
        "--show-advisories",
        action="store_true",
        help="Print informational file-size advisories.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="json_output",
        help="Emit structured JSON output for rules check or --audit-diff.",
    )
    parser.add_argument(
        "--scope",
        choices=("all", "js", "scripts", "docs"),
        default="all",
        help="Restrict checks to one domain for fast inner-loop runs.",
    )
    parser.add_argument(
        "--paths",
        nargs="*",
        default=None,
        help="Optional relative file or directory prefixes to check in scoped mode.",
    )
    parser.add_argument(
        "--audit-diff",
        default=None,
        help="Run high-signal security/performance diff pre-scan on a Git diff range (e.g. main...HEAD or HEAD).",
    )
    parser.add_argument(
        "--fail-on-audit",
        action="store_true",
        help="Exit with code 1 when --audit-diff emits any cue.",
    )
    args = parser.parse_args(argv)

    if args.audit_diff is not None:
        return run_audit_diff_command(
            ROOT, args.audit_diff, args.fail_on_audit, json_output=args.json_output
        )

    file_cache = FileCache()
    all_files = iter_workspace_files()
    all_ui_js_files = [
        path
        for path in all_files
        if path.suffix in {".js", ".mjs"} and path.relative_to(ROOT).as_posix().startswith("ui/")
    ]
    scoped_paths = [item for item in (args.paths or []) if item]
    is_full = args.scope == "all" and not scoped_paths
    files = filter_workspace_files(all_files, scoped_paths) if scoped_paths else all_files
    if args.scope == "js":
        files = [
            path
            for path in files
            if (
                path.relative_to(ROOT).as_posix().startswith(("ui/", "types/", "tests/"))
                and path.suffix in {".js", ".mjs", ".css", ".ts", ".json"}
            )
            or path.name == "jsconfig.json"
        ]
    elif args.scope == "scripts":
        files = [
            path
            for path in files
            if path.relative_to(ROOT).as_posix().startswith(("scripts/", "tests/scripts/"))
        ]
    elif args.scope == "docs":
        files = [
            path
            for path in files
            if path.relative_to(ROOT).as_posix().startswith("docs/")
            or path.name in {"AGENTS.md", "README.md", "CHANGELOG.md"}
        ]

    errors: list[str] = []
    advisories: list[str] = []
    manifest_fields: dict[str, str] = {}
    ui_edges: dict[str, set[str]] | None = None

    check_file_hygiene(files, errors, file_cache=file_cache)
    check_license_headers(files, errors, file_cache=file_cache)

    if is_full or args.scope == "docs" or any(
        path.name == "AGENTS.md" or path.relative_to(ROOT).as_posix().startswith("docs/")
        for path in files
    ):
        check_agents_budget(errors)

    mirror_trigger_files = {rel for rel, _ in VERSION_MIRRORS} | {"plugin.nom", "rulesets/config.nom"}
    if is_full or any(path.relative_to(ROOT).as_posix() in mirror_trigger_files for path in files):
        plugin_version = check_manifest_and_ruleset_parity(
            errors,
            all_files=all_files,
            file_cache=file_cache,
            manifest_fields_out=manifest_fields,
        )
        if plugin_version is not None:
            check_version_mirrors(plugin_version, errors, file_cache=file_cache)

    if is_full or args.scope == "js" or any(
        path.suffix in {".js", ".mjs"} and path.relative_to(ROOT).as_posix().startswith("ui/")
        for path in files
    ):
        ui_edges = check_js_rules(
            all_files if is_full else files,
            errors,
            advisories,
            all_ui_files=all_ui_js_files,
            file_cache=file_cache,
        )

    if is_full or args.scope == "js" or any(
        path.relative_to(ROOT).as_posix() == "ui/stratomicon-files.css" for path in files
    ):
        check_css_rules(errors, file_cache=file_cache)

    if is_full or args.scope in {"scripts", "js"} or any(
        path.suffix in {".py", ".sh", ".mjs"} for path in files
    ):
        check_script_cross_os_hygiene(files, errors, file_cache=file_cache)

    if is_full or args.scope == "js" or any(
        path.relative_to(ROOT).as_posix() == "types/stratomicon-plugin-sdk.d.ts"
        for path in files
    ):
        check_sdk_types_parity(errors, advisories, file_cache=file_cache)

    if is_full:
        check_workspace_config(
            errors,
            manifest_id=manifest_fields.get("id"),
            file_cache=file_cache,
        )
        check_ci_workflow_pinning(ROOT, errors, file_cache=file_cache)
        prod_js_sources = {
            path.relative_to(ROOT).as_posix()
            for path in all_ui_js_files
            if path.suffix == ".js"
        }
        all_test_mjs_files = [
            path
            for path in all_files
            if path.suffix == ".mjs" and path.relative_to(ROOT).as_posix().startswith("tests/")
        ]
        check_verify_script_parity(
            ROOT,
            errors,
            precomputed_ui_edges=ui_edges,
            prod_sources=prod_js_sources,
            test_mjs_files=all_test_mjs_files,
            file_cache=file_cache,
        )

    mode_label = "full" if is_full else f"scoped:{args.scope}"
    if args.json_output:
        print(
            json.dumps(
                {
                    "advisories": advisories,
                    "errors": errors,
                    "files_scanned": len(files),
                    "mode": mode_label,
                    "ok": len(errors) == 0,
                },
                indent=2,
                sort_keys=True,
            )
        )
        return 0 if not errors else 1

    if args.show_advisories and advisories:
        print(f"Advisories ({len(advisories)}):")
        for item in advisories:
            print(f"  [advisory] {item}")

    if errors:
        print(f"Rule check failed with {len(errors)} error(s):", file=sys.stderr)
        for item in errors:
            print(f"  [error] {item}", file=sys.stderr)
        return 1

    print(
        f"Rule check passed ({len(files)} files scanned, {len(advisories)} size advisories, mode={mode_label})."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
