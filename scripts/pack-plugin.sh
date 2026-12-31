#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

set -euo pipefail

if [[ $# -gt 1 ]]; then
    echo "Usage: $0 [output.nomp]" >&2
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/_common.sh
source "${SCRIPT_DIR}/_common.sh"

REPOSITORY_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
MANIFEST_PATH="${REPOSITORY_ROOT}/plugin.nom"

if [[ -L "${MANIFEST_PATH}" || ! -f "${MANIFEST_PATH}" ]]; then
    echo "Missing or symlinked plugin.nom at package root: ${MANIFEST_PATH}" >&2
    exit 1
fi

OUTPUT_PATH="${1:-}"

check_zero_wasm_guard() {
    if [[ -n "$(find "${REPOSITORY_ROOT}" -maxdepth 1 -type f -iname '*.wasm' -print -quit)" ]]; then
        echo "Zero-WASM invariant violated: stray .wasm file at package root" >&2
        exit 1
    fi
    local dir_name
    for dir_name in assets rulesets ui; do
        if [[ -L "${REPOSITORY_ROOT}/${dir_name}" ]]; then
            echo "Symlink disallowed at runtime directory: ${dir_name}" >&2
            exit 1
        fi
        if [[ -d "${REPOSITORY_ROOT}/${dir_name}" ]]; then
            if [[ -n "$(find "${REPOSITORY_ROOT}/${dir_name}" -type f -iname '*.wasm' -print -quit)" ]]; then
                echo "Zero-WASM invariant violated: .wasm file inside ${dir_name}/" >&2
                exit 1
            fi
        fi
    done
    if grep -Eq '^[[:space:]]*wasm([[:space:]]|\{|$)' "${MANIFEST_PATH}"; then
        echo "Zero-WASM invariant violated: wasm block declared in plugin.nom" >&2
        exit 1
    fi
}

if [[ -n "${STRAT_PLUGIN_BIN:-}" && "${STRAT_PLUGIN_BIN}" != "none" ]]; then
    if [[ ! -x "${STRAT_PLUGIN_BIN}" || -d "${STRAT_PLUGIN_BIN}" ]]; then
        echo "STRAT_PLUGIN_BIN is not an executable file: ${STRAT_PLUGIN_BIN}" >&2
        exit 1
    fi
fi

if STRAT_PLUGIN_RESOLVED="$(resolve_strat_plugin_bin "${REPOSITORY_ROOT}")"; then
    check_zero_wasm_guard
    HOST_REPOSITORY_ROOT="$(to_host_path "${REPOSITORY_ROOT}")"
    PACK_ARGS=(pack "${HOST_REPOSITORY_ROOT}")
    if [[ -n "${OUTPUT_PATH}" ]]; then
        HOST_OUTPUT_PATH="$(to_host_path "${OUTPUT_PATH}")"
        PACK_ARGS+=(--out "${HOST_OUTPUT_PATH}")
    else
        HOST_OUT_DIR="$(to_host_path "${REPOSITORY_ROOT}/dist/plugins")"
        PACK_ARGS+=(--out-dir "${HOST_OUT_DIR}")
    fi
    exec "${STRAT_PLUGIN_RESOLVED}" "${PACK_ARGS[@]}"
fi

if ! resolve_python_cmd; then
    echo "Python 3.9+ or strat-plugin CLI is required to run scripts/pack-plugin.sh." >&2
    exit 1
fi

HOST_REPOSITORY_ROOT="$(to_host_path "${REPOSITORY_ROOT}")"
HOST_OUTPUT_PATH="$(to_host_path "${OUTPUT_PATH}")"

"${PYTHON_CMD[@]}" - "${HOST_REPOSITORY_ROOT}" "${HOST_OUTPUT_PATH}" <<'PY'
import hashlib
import os
import re
import struct
import sys
import tempfile
import zipfile

MAX_ARCHIVE_ENTRIES = 512
MAX_ARCHIVE_FILE_BYTES = 32 * 1024 * 1024
MAX_ARCHIVE_UNCOMPRESSED_BYTES = 64 * 1024 * 1024
MAX_MANIFEST_BYTES = 256 * 1024
MAX_PLUGIN_ASSET_BYTES = 4 * 1024 * 1024
HASH_DOMAIN = b"stratomicon-plugin-sha256-v1\n"
RUNTIME_DIRS = ("assets", "rulesets", "ui")

repo_root = sys.argv[1]
explicit_output = sys.argv[2]
manifest_path = os.path.join(repo_root, "plugin.nom")

if os.path.islink(manifest_path) or not os.path.isfile(manifest_path):
    sys.stderr.write(f"Missing or symlinked plugin.nom at package root: {manifest_path}\n")
    sys.exit(1)

with open(manifest_path, "rb") as handle:
    manifest_bytes = handle.read()

if len(manifest_bytes) > MAX_MANIFEST_BYTES:
    sys.stderr.write("plugin.nom exceeds 256 KiB limit\n")
    sys.exit(1)

manifest_text = manifest_bytes.decode("utf-8")


def strip_nom_comment(line: str) -> str:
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
            return line[:index]
    return line


def count_nom_braces(code: str) -> tuple[int, int]:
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


plugin_open_pattern = re.compile(r"^plugin\s+[0-9A-Za-z]{10}\s+\S+\s*\{$")
spec_pattern = re.compile(r"^plugin_spec\s+0\.5\.0$")
id_pattern = re.compile(r"^id\s+([a-z][a-z0-9-]{0,31})$")
version_pattern = re.compile(
    r"^version\s+([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$"
)
runtime_path_pattern = re.compile(r'^(?:entry|styles|path)\s+"([^"]+)"$')
wasm_block_pattern = re.compile(r"^wasm(?:\s|\{|$)")

saw_nom_header = False
in_plugin = False
depth = 0
has_spec = False
plugin_id = None
plugin_version = None
required_paths: list[str] = []

for raw_line in manifest_text.splitlines():
    code = strip_nom_comment(raw_line).strip()
    if not code:
        continue
    if not saw_nom_header:
        if code != "NOM 1.0.0":
            break
        saw_nom_header = True
        continue
    open_count, close_count = count_nom_braces(code)
    if not in_plugin:
        if plugin_open_pattern.match(code):
            in_plugin = True
            depth = open_count - close_count
            continue
        break
    if depth == 1:
        if spec_pattern.match(code):
            if has_spec:
                sys.stderr.write("Duplicate plugin_spec field in plugin.nom\n")
                sys.exit(1)
            has_spec = True
        else:
            id_match = id_pattern.match(code)
            if id_match:
                if plugin_id is not None:
                    sys.stderr.write("Duplicate id field in plugin.nom\n")
                    sys.exit(1)
                plugin_id = id_match.group(1)
            else:
                version_match = version_pattern.match(code)
                if version_match:
                    if plugin_version is not None:
                        sys.stderr.write("Duplicate version field in plugin.nom\n")
                        sys.exit(1)
                    plugin_version = version_match.group(1)
                elif wasm_block_pattern.match(code):
                    sys.stderr.write("Zero-WASM invariant violated: wasm block declared in plugin.nom\n")
                    sys.exit(1)
    decl_match = runtime_path_pattern.match(code)
    if decl_match:
        required_paths.append(decl_match.group(1))
    depth += open_count - close_count
    if depth <= 0:
        break

if not saw_nom_header or not in_plugin or not has_spec or plugin_id is None or plugin_version is None:
    sys.stderr.write(
        "Could not extract STRAT-PLUGIN 0.5.0 plugin_spec, id, and version from plugin.nom\n"
    )
    sys.exit(1)

if plugin_id == "core":
    sys.stderr.write("Plugin id must not be reserved namespace 'core'\n")
    sys.exit(1)

for filename in sorted(os.listdir(repo_root)):
    if filename.lower().endswith(".wasm"):
        sys.stderr.write(
            f"Zero-WASM invariant violated: stray WASM file at package root: {filename}\n"
        )
        sys.exit(1)

output_path = explicit_output or os.path.join(
    repo_root,
    "dist",
    "plugins",
    f"{plugin_id}-{plugin_version}.nomp",
)

files_to_pack: list[tuple[str, str]] = [(manifest_path, "plugin.nom")]

for dirname in RUNTIME_DIRS:
    dir_path = os.path.join(repo_root, dirname)
    if os.path.islink(dir_path):
        sys.stderr.write(f"Symlink disallowed at runtime directory: {dirname}\n")
        sys.exit(1)
    if not os.path.isdir(dir_path):
        continue
    for root, dirnames, filenames in os.walk(dir_path, followlinks=False):
        for name in sorted(dirnames):
            candidate = os.path.join(root, name)
            if os.path.islink(candidate):
                rel_link = os.path.relpath(candidate, repo_root).replace(os.sep, "/")
                sys.stderr.write(f"Symlink disallowed inside runtime tree: {rel_link}\n")
                sys.exit(1)
        dirnames[:] = sorted(name for name in dirnames if not name.startswith("."))
        for filename in sorted(filenames):
            full_path = os.path.join(root, filename)
            rel_path = os.path.relpath(full_path, repo_root).replace(os.sep, "/")
            if os.path.islink(full_path):
                sys.stderr.write(f"Symlink disallowed inside runtime tree: {rel_path}\n")
                sys.exit(1)
            if filename.startswith(".") or filename.lower().endswith(".nomp"):
                continue
            if not os.path.isfile(full_path):
                continue
            if rel_path.lower().endswith(".wasm"):
                sys.stderr.write(
                    f"Zero-WASM invariant violated: WASM file inside runtime tree: {rel_path}\n"
                )
                sys.exit(1)
            files_to_pack.append((full_path, rel_path))

files_to_pack.sort(key=lambda pair: pair[1])

if len(files_to_pack) > MAX_ARCHIVE_ENTRIES:
    sys.stderr.write(f"Archive entry count exceeds limit ({MAX_ARCHIVE_ENTRIES})\n")
    sys.exit(1)

seen_lower: set[str] = set()
packed_set: set[str] = set()
planned_uncompressed_bytes = 0
for full_path, rel_path in files_to_pack:
    folded = rel_path.lower()
    if folded in seen_lower:
        sys.stderr.write(f"Case-folded duplicate entry detected: {rel_path}\n")
        sys.exit(1)
    seen_lower.add(folded)
    packed_set.add(rel_path)

    file_size = os.path.getsize(full_path)
    if file_size > MAX_ARCHIVE_FILE_BYTES:
        sys.stderr.write(f"Archive file exceeds 32 MiB limit: {rel_path}\n")
        sys.exit(1)
    planned_uncompressed_bytes += file_size
    if planned_uncompressed_bytes > MAX_ARCHIVE_UNCOMPRESSED_BYTES:
        sys.stderr.write("Uncompressed archive contents exceed 64 MiB limit\n")
        sys.exit(1)
    if rel_path.startswith(("ui/", "assets/")) and file_size > MAX_PLUGIN_ASSET_BYTES:
        sys.stderr.write(f"UI or asset file exceeds 4 MiB limit: {rel_path}\n")
        sys.exit(1)

for declared in required_paths:
    if declared not in packed_set:
        sys.stderr.write(
            f"Manifest-declared runtime file missing from package: {declared}\n"
        )
        sys.exit(1)

output_dir = os.path.dirname(os.path.abspath(output_path))
os.makedirs(output_dir, exist_ok=True)
fd, tmp_output_path = tempfile.mkstemp(prefix=".pack-plugin-", suffix=".nomp.tmp", dir=output_dir)
os.close(fd)

hasher = hashlib.sha256()
hasher.update(HASH_DOMAIN)
actual_uncompressed_bytes = 0

try:
    with zipfile.ZipFile(tmp_output_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for full_path, rel_path in files_to_pack:
            info = zipfile.ZipInfo(rel_path)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.date_time = (2026, 1, 1, 0, 0, 0)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            with open(full_path, "rb") as source:
                payload = source.read()
            actual_uncompressed_bytes += len(payload)
            if actual_uncompressed_bytes > MAX_ARCHIVE_UNCOMPRESSED_BYTES:
                raise ValueError("Uncompressed archive contents exceed 64 MiB limit")
            hasher.update(rel_path.encode("utf-8"))
            hasher.update(b"\x00")
            hasher.update(struct.pack(">Q", len(payload)))
            hasher.update(payload)
            archive.writestr(info, payload)

    archive_size = os.path.getsize(tmp_output_path)
    if archive_size > MAX_ARCHIVE_FILE_BYTES:
        raise ValueError("Packed .nomp archive exceeds 32 MiB limit")
    try:
        os.chmod(tmp_output_path, 0o644)
    except OSError:
        pass
    os.replace(tmp_output_path, output_path)
except Exception as error:
    if os.path.exists(tmp_output_path):
        os.remove(tmp_output_path)
    sys.stderr.write(f"{error}\n")
    sys.exit(1)

digest = hasher.hexdigest()
print(
    f"Packed {output_path} ({archive_size} bytes, {len(files_to_pack)} files, sha256={digest})"
)
PY
