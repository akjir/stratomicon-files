#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

# Shared cross-OS Bash helpers sourced by scripts/verify.sh, scripts/pack-plugin.sh,
# and scripts/wt.sh.

if [[ -n "${_STRATOMICON_COMMON_SH_LOADED:-}" ]]; then
    return 0
fi
_STRATOMICON_COMMON_SH_LOADED=1

_SF_IS_WINDOWS_HOST=false
case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
        _SF_IS_WINDOWS_HOST=true
        ;;
esac

is_windows_host() {
    [[ "$_SF_IS_WINDOWS_HOST" == "true" ]]
}

to_host_path() {
    local raw_path="${1:-}"
    if [[ -n "$raw_path" && "$_SF_IS_WINDOWS_HOST" == "true" ]] && command -v cygpath >/dev/null 2>&1; then
        cygpath -w "$raw_path" | tr -d '\r'
    else
        printf '%s\n' "$raw_path"
    fi
}

to_native_path() {
    to_host_path "$@"
}

PYTHON_CMD=()
resolve_python_cmd() {
    if ((${#PYTHON_CMD[@]} > 0)); then
        return 0
    fi
    local probe='import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)'
    if [[ "$_SF_IS_WINDOWS_HOST" == "true" ]]; then
        if command -v python >/dev/null 2>&1 && python -B -c "$probe" >/dev/null 2>&1; then
            PYTHON_CMD=(python -B)
            return 0
        fi
    fi
    if command -v python3 >/dev/null 2>&1 && python3 -B -c "$probe" >/dev/null 2>&1; then
        PYTHON_CMD=(python3 -B)
        return 0
    fi
    if command -v python >/dev/null 2>&1 && python -B -c "$probe" >/dev/null 2>&1; then
        PYTHON_CMD=(python -B)
        return 0
    fi
    if command -v py >/dev/null 2>&1 && py -3 -B -c "$probe" >/dev/null 2>&1; then
        PYTHON_CMD=(py -3 -B)
        return 0
    fi
    return 1
}

resolve_primary_repo_root() {
    local repo_root="${1:-}"
    if [[ -z "$repo_root" ]]; then
        return 1
    fi
    local dot_git="${repo_root}/.git"
    if [[ ! -f "$dot_git" || -L "$dot_git" ]]; then
        return 1
    fi
    local line="" git_dir_line=""
    while IFS= read -r line || [[ -n "$line" ]]; do
        line="${line%$'\r'}"
        if [[ "$line" =~ ^[Gg][Ii][Tt][Dd][Ii][Rr]:[[:space:]]*(.+)$ ]]; then
            git_dir_line="${BASH_REMATCH[1]}"
            break
        fi
    done < "$dot_git"
    if [[ -z "$git_dir_line" ]]; then
        return 1
    fi
    local resolved_git_dir=""
    if [[ "$git_dir_line" == /* || "$git_dir_line" =~ ^[A-Za-z]:[\\/] ]]; then
        resolved_git_dir="$git_dir_line"
    else
        resolved_git_dir="${repo_root}/${git_dir_line}"
    fi
    local common_file="${resolved_git_dir}/commondir"
    if [[ ! -f "$common_file" || -L "$common_file" ]]; then
        return 1
    fi
    local common_raw=""
    IFS= read -r common_raw < "$common_file" || true
    common_raw="${common_raw%$'\r'}"
    if [[ -z "$common_raw" ]]; then
        return 1
    fi
    local common_candidate=""
    if [[ "$common_raw" == /* || "$common_raw" =~ ^[A-Za-z]:[\\/] ]]; then
        common_candidate="$common_raw"
    else
        common_candidate="${resolved_git_dir}/${common_raw}"
    fi
    if [[ ! -d "$common_candidate" ]]; then
        return 1
    fi
    local common_dir=""
    common_dir="$(cd "$common_candidate" && pwd)"
    dirname "$common_dir"
    return 0
}

resolve_strat_plugin_bin() {
    local repo_root="${1:-}"
    if [[ "${STRAT_PLUGIN_BIN:-}" == "none" ]]; then
        return 1
    fi
    if [[ -n "${STRAT_PLUGIN_BIN:-}" ]]; then
        printf '%s\n' "${STRAT_PLUGIN_BIN}"
        return 0
    fi

    local bin_ext=""
    if [[ "$_SF_IS_WINDOWS_HOST" == "true" ]]; then
        bin_ext=".exe"
    fi

    local candidates=()
    local from_path=""
    if from_path="$(command -v "strat-plugin${bin_ext}" 2>/dev/null || true)" && [[ -n "$from_path" ]]; then
        candidates+=("$from_path")
    fi

    if [[ -n "$repo_root" ]]; then
        local search_roots=("$(dirname "$repo_root")")
        local primary_root=""
        if primary_root="$(resolve_primary_repo_root "$repo_root" 2>/dev/null || true)" && [[ -n "$primary_root" ]]; then
            search_roots+=("$(dirname "$primary_root")")
        fi
        search_roots+=("$(dirname "$(dirname "$repo_root")")")

        local parent_dir stratomicon_root
        for parent_dir in "${search_roots[@]}"; do
            stratomicon_root="${parent_dir}/stratomicon"
            if [[ -d "$stratomicon_root" ]]; then
                candidates+=(
                    "${stratomicon_root}/build/cargo/release/strat-plugin${bin_ext}"
                    "${stratomicon_root}/build/cargo/debug/strat-plugin${bin_ext}"
                    "${stratomicon_root}/target/release/strat-plugin${bin_ext}"
                    "${stratomicon_root}/target/debug/strat-plugin${bin_ext}"
                )
            fi
        done
    fi

    local candidate
    for candidate in "${candidates[@]}"; do
        if [[ -x "$candidate" && ! -d "$candidate" ]]; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    return 1
}

list_child_pids() {
    local parent_pid="$1"
    if command -v pgrep >/dev/null 2>&1; then
        pgrep -P "$parent_pid" 2>/dev/null || true
        return 0
    fi
    if command -v ps >/dev/null 2>&1; then
        ps -eo pid=,ppid= 2>/dev/null | awk -v parent="$parent_pid" '$2 == parent { print $1 }' || true
    fi
}
