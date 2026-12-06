#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Automated hygiene, boundary, DAG, and manifest parity checker for stratomicon-files.

Enforces mechanical AGENTS.md, rust-standards, and javascript-standards rules
in a single pass using Python stdlib only.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SKIP_DIRS = {".git", "target", "node_modules", ".cargo", "build", "dist", "__pycache__"}
TEXT_EXTENSIONS = {
    ".rs",
    ".js",
    ".mjs",
    ".css",
    ".html",
    ".md",
    ".nom",
    ".sh",
    ".py",
    ".toml",
    ".json",
    ".ts",
}
SPDX_SLASH_HEADER = "// SPDX-License-Identifier: GPL-3.0-or-later\n// Copyright (C) 2026 Stefan Stark\n"
SPDX_HASH_HEADER = "# SPDX-License-Identifier: GPL-3.0-or-later\n# Copyright (C) 2026 Stefan Stark\n"
SLASH_HEADER_EXTENSIONS = {".rs", ".js", ".mjs", ".ts"}
HASH_HEADER_EXTENSIONS = {".sh", ".py"}
MAX_AGENTS_MD_BYTES = 24_000
ADVISORY_PROD_LINE_LIMIT = 800

RUST_DEBUG_MACRO_RE = re.compile(r"\b(?:println|eprintln|dbg)!")
RUST_ALLOW_ATTR_RE = re.compile(r"#!?\[allow\(")
RUST_CRATE_IMPORT_RE = re.compile(r"\bcrate::([a-z][a-z0-9_]*)(?:::([a-z][a-z0-9_]*))?")
JS_FORBIDDEN_SINKS = (
    (re.compile(r"\.innerHTML\b"), "forbidden DOM sink .innerHTML"),
    (re.compile(r"\.outerHTML\b"), "forbidden DOM sink .outerHTML"),
    (re.compile(r"\.insertAdjacentHTML\s*\("), "forbidden DOM sink .insertAdjacentHTML"),
    (re.compile(r"\bdocument\.write(?:ln)?\s*\("), "forbidden DOM sink document.write"),
    (re.compile(r"\beval\s*\("), "forbidden dynamic code eval()"),
    (re.compile(r"\bnew\s+Function\s*\("), "forbidden dynamic code new Function()"),
    (re.compile(r"^\s*export\s+\*\s+from\b", re.MULTILINE), "forbidden barrel export * from"),
    (re.compile(r"\bconsole\.(?:log|info)\s*\("), "forbidden console.log/console.info"),
)
JS_TRANSPORT_LEAKS = (
    (re.compile(r"__TAURI(?:_INTERNALS)?__"), "direct Tauri global in plugin UI"),
    (re.compile(r"(?<![.\w])fetch\s*\("), "direct fetch() in plugin UI"),
    (re.compile(r"\bEventSource\b"), "direct EventSource in plugin UI"),
)
JS_IMPORT_RE = re.compile(
    r"""(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]"""
)
MANIFEST_ID_RE = re.compile(r"(?m)^\s*id\s+([a-z][a-z0-9-]{0,31})\s*$")
MANIFEST_VERSION_RE = re.compile(
    r"(?m)^\s*version\s+([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\s*$"
)
MANIFEST_COMMANDS_RE = re.compile(r"(?m)^\s*commands\s+([^\n]+?)\s*$")
CARGO_VERSION_RE = re.compile(r'(?m)^version\s*=\s*"([^"]+)"\s*$')
PLUGIN_INFO_JSON_RE = re.compile(
    r'const\s+PLUGIN_INFO_JSON\s*:\s*&str\s*=\s*r#"(\{[^#]+\})"#;'
)


def iter_workspace_files() -> list[pathlib.Path]:
    """Collects sorted regular workspace files while skipping build and VCS trees."""
    collected: list[pathlib.Path] = []
    stack = [ROOT]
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


def split_rust_production_lines(text: str) -> list[str]:
    """Returns lines before the first top-level #[cfg(test)] block."""
    match = re.search(r"(?m)^#\[cfg\(test\)\]", text)
    prod_text = text[: match.start()] if match else text
    return prod_text.splitlines()


def strip_inline_comment(line: str) -> str:
    """Removes single-line comments to reduce false positives on prose comments."""
    idx = line.find("//")
    if idx >= 0 and "://" not in line[max(0, idx - 5) : idx + 3]:
        return line[:idx]
    return line


def check_file_hygiene(files: list[pathlib.Path], errors: list[str]) -> None:
    """Enforces LF line endings, trailing EOF newline, and zero trailing whitespace."""
    for path in files:
        if path.suffix not in TEXT_EXTENSIONS:
            continue
        rel = path.relative_to(ROOT).as_posix()
        raw = path.read_bytes()
        if not raw:
            continue
        if b"\r\n" in raw:
            errors.append(f"{rel}: contains CRLF line endings")
        if not raw.endswith(b"\n"):
            errors.append(f"{rel}: missing trailing EOF newline")
        text = raw.decode("utf-8", errors="replace")
        for line_no, line in enumerate(text.splitlines(), 1):
            if line.endswith((" ", "\t")):
                errors.append(f"{rel}:{line_no}: trailing whitespace")


def check_license_headers(files: list[pathlib.Path], errors: list[str]) -> None:
    """Enforces the 2-line SPDX GPL-3.0-or-later header on source and script files."""
    for path in files:
        suffix = path.suffix
        if suffix not in SLASH_HEADER_EXTENSIONS and suffix not in HASH_HEADER_EXTENSIONS:
            continue
        rel = path.relative_to(ROOT).as_posix()
        text = path.read_text(encoding="utf-8")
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


def check_agents_budget(errors: list[str]) -> None:
    """Verifies AGENTS.md remains strictly below the 24,000-byte rule budget."""
    agents_path = ROOT / "AGENTS.md"
    if not agents_path.exists():
        errors.append("AGENTS.md: missing root agent rules file")
        return
    size = agents_path.stat().st_size
    if size >= MAX_AGENTS_MD_BYTES:
        errors.append(
            f"AGENTS.md: {size} bytes exceeds limit ({MAX_AGENTS_MD_BYTES} bytes)"
        )


def check_rust_rules(files: list[pathlib.Path], errors: list[str], advisories: list[str]) -> None:
    """Checks WASM crate rules: zero debug macros, zero #[allow], unsafe isolation, and DAG."""
    rust_src_files = [
        path
        for path in files
        if path.suffix == ".rs" and path.relative_to(ROOT).as_posix().startswith("wasm/src/")
    ]
    for path in rust_src_files:
        rel = path.relative_to(ROOT).as_posix()
        text = path.read_text(encoding="utf-8")
        if rel != "wasm/src/lib.rs" and "#![forbid(unsafe_code)]" not in text:
            errors.append(f"{rel}: domain module missing #![forbid(unsafe_code)]")
        prod_lines = split_rust_production_lines(text)
        if len(prod_lines) > ADVISORY_PROD_LINE_LIMIT:
            advisories.append(
                f"{rel}: {len(prod_lines)} production lines (> {ADVISORY_PROD_LINE_LIMIT})"
            )
        for idx, line in enumerate(prod_lines, 1):
            stripped = line.lstrip()
            if stripped.startswith("//"):
                continue
            if RUST_DEBUG_MACRO_RE.search(line):
                errors.append(f"{rel}:{idx}: forbidden stdout/stderr debug macro in WASM crate")
            if RUST_ALLOW_ATTR_RE.search(line):
                errors.append(f"{rel}:{idx}: forbidden lint suppression {stripped}")

    check_rust_module_cycles(rust_src_files, errors)


def check_rust_module_cycles(rust_src_files: list[pathlib.Path], errors: list[str]) -> None:
    """Enforces an acyclic internal Rust module DAG (0 circular SCCs) inside wasm/src/."""
    src_root = ROOT / "wasm" / "src"
    module_to_file: dict[tuple[str, ...], pathlib.Path] = {}
    file_to_module: dict[pathlib.Path, tuple[str, ...]] = {}
    for path in rust_src_files:
        rel_parts = path.relative_to(src_root).parts
        if rel_parts == ("lib.rs",):
            continue
        if rel_parts[-1] == "mod.rs":
            mod_key = tuple(rel_parts[:-1])
        else:
            mod_key = tuple(list(rel_parts[:-1]) + [path.stem])
        resolved = path.resolve()
        module_to_file[mod_key] = resolved
        file_to_module[resolved] = mod_key

    graph: dict[pathlib.Path, list[pathlib.Path]] = defaultdict(list)
    for path in rust_src_files:
        resolved = path.resolve()
        if resolved not in file_to_module:
            continue
        prod_lines = split_rust_production_lines(path.read_text(encoding="utf-8"))
        seen_targets: set[pathlib.Path] = set()
        for line in prod_lines:
            stripped = line.lstrip()
            if stripped.startswith("//"):
                continue
            code = strip_inline_comment(line)
            for match in RUST_CRATE_IMPORT_RE.finditer(code):
                first = match.group(1)
                second = match.group(2)
                target: pathlib.Path | None = None
                if second and (first, second) in module_to_file:
                    target = module_to_file[(first, second)]
                elif (first,) in module_to_file:
                    target = module_to_file[(first,)]
                if target is not None and target != resolved and target not in seen_targets:
                    seen_targets.add(target)
                    graph[resolved].append(target)

    find_cycles(graph, errors, "Rust module")


def check_js_rules(files: list[pathlib.Path], errors: list[str], advisories: list[str]) -> None:
    """Checks plugin UI JS security sinks, transport isolation, circular ES imports, and sizes."""
    js_prod_files = [
        path
        for path in files
        if path.suffix in {".js", ".mjs"} and path.relative_to(ROOT).as_posix().startswith("ui/")
    ]
    graph: dict[pathlib.Path, list[pathlib.Path]] = defaultdict(list)

    for path in js_prod_files:
        rel = path.relative_to(ROOT).as_posix()
        text = path.read_text(encoding="utf-8")
        lines = text.splitlines()
        if len(lines) > ADVISORY_PROD_LINE_LIMIT:
            advisories.append(f"{rel}: {len(lines)} lines (> {ADVISORY_PROD_LINE_LIMIT})")
        for idx, line in enumerate(lines, 1):
            stripped = line.lstrip()
            if stripped.startswith(("*", "//", "/*")):
                continue
            code = strip_inline_comment(line)
            for pattern, reason in JS_FORBIDDEN_SINKS:
                if pattern.search(code):
                    errors.append(f"{rel}:{idx}: {reason}")
            for pattern, reason in JS_TRANSPORT_LEAKS:
                if pattern.search(code):
                    errors.append(f"{rel}:{idx}: {reason}")
        for match in JS_IMPORT_RE.finditer(text):
            target = (path.parent / match.group(1)).resolve()
            if target.exists():
                graph[path.resolve()].append(target)

    find_cycles(graph, errors, "JS ES-module")


def check_manifest_wasm_parity(errors: list[str]) -> None:
    """Verifies plugin.nom, wasm/Cargo.toml, and PLUGIN_INFO_JSON stay aligned."""
    manifest_path = ROOT / "plugin.nom"
    cargo_path = ROOT / "wasm" / "Cargo.toml"
    lib_path = ROOT / "wasm" / "src" / "lib.rs"
    if not manifest_path.exists() or not cargo_path.exists() or not lib_path.exists():
        return

    manifest_text = manifest_path.read_text(encoding="utf-8")
    cargo_text = cargo_path.read_text(encoding="utf-8")
    lib_text = lib_path.read_text(encoding="utf-8")

    id_match = MANIFEST_ID_RE.search(manifest_text)
    version_match = MANIFEST_VERSION_RE.search(manifest_text)
    commands_match = MANIFEST_COMMANDS_RE.search(manifest_text)
    cargo_version_match = CARGO_VERSION_RE.search(cargo_text)
    info_match = PLUGIN_INFO_JSON_RE.search(lib_text)

    if not id_match or not version_match:
        errors.append("plugin.nom: missing id or version field")
        return
    manifest_id = id_match.group(1)
    manifest_version = version_match.group(1)
    manifest_commands = commands_match.group(1).split() if commands_match else []

    if not cargo_version_match or cargo_version_match.group(1) != manifest_version:
        errors.append("parity: wasm/Cargo.toml version does not match plugin.nom version")

    if not info_match:
        errors.append("parity: wasm/src/lib.rs missing PLUGIN_INFO_JSON literal")
        return
    try:
        guest_info = json.loads(info_match.group(1))
    except json.JSONDecodeError as exc:
        errors.append(f"parity: invalid PLUGIN_INFO_JSON in wasm/src/lib.rs: {exc}")
        return

    if guest_info.get("pluginId") != manifest_id:
        errors.append("parity: PLUGIN_INFO_JSON pluginId does not match plugin.nom id")
    if guest_info.get("version") != manifest_version:
        errors.append("parity: PLUGIN_INFO_JSON version does not match plugin.nom version")
    if guest_info.get("commands") != manifest_commands:
        errors.append("parity: PLUGIN_INFO_JSON commands do not match plugin.nom wasm.commands")


def find_cycles(
    graph: dict[pathlib.Path, list[pathlib.Path]], errors: list[str], label: str
) -> None:
    """Detects circular dependencies via iterative three-color DFS."""
    state: dict[pathlib.Path, int] = {}
    reported: set[tuple[str, ...]] = set()
    for start in sorted(graph.keys()):
        if state.get(start, 0) != 0:
            continue
        path_stack: list[pathlib.Path] = [start]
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
                    cycle = tuple(
                        p.relative_to(ROOT).as_posix()
                        for p in path_stack[cycle_start:] + [nxt]
                    )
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


def main() -> int:
    """Runs all automated hygiene and boundary checks and reports findings."""
    parser = argparse.ArgumentParser(description="Check stratomicon-files engineering rules.")
    parser.add_argument(
        "--show-advisories",
        action="store_true",
        help="Print informational file-size advisories.",
    )
    args = parser.parse_args()

    files = iter_workspace_files()
    errors: list[str] = []
    advisories: list[str] = []

    check_agents_budget(errors)
    check_file_hygiene(files, errors)
    check_license_headers(files, errors)
    check_rust_rules(files, errors, advisories)
    check_js_rules(files, errors, advisories)
    check_manifest_wasm_parity(errors)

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
        f"Rule check passed ({len(files)} files scanned, {len(advisories)} size advisories)."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
