#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

set -euo pipefail

# Unified verification gate runner for stratomicon-files.
# Uses scripts/impact-scope.py for deterministic automated scoped verification (--changed,
# --since, --staged, --paths, --mode task|merge) and supports full pre-push (--push) and CI (--full)
# gates with quiet failure-only output by default and cross-commit stamp reuse.
# Run `scripts/verify.sh --help` for all options.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/_common.sh
source "${SCRIPT_DIR}/_common.sh"

ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "$ROOT_DIR"

FAST_MODE=false
FULL_MODE=false
PUSH_MODE=false
REQUIRE_TSC=true
ALLOW_MISSING_TSC=false
CHANGED_MODE=false
STAGED_MODE=false
SINCE_REF=""
EXPLICIT_PATHS=()
SCOPE_MODE="task"
EXPLAIN_SCOPE=false
QUIET_MODE=true
SERIAL_MODE=false
IF_DIRTY_MODE=false
TIMING_MODE=false
PACK_PLUGIN_RAN=false

IS_WINDOWS_HOST=false
if is_windows_host; then
    IS_WINDOWS_HOST=true
fi
IS_CI_ENV=false
if [[ "${CI:-}" == "true" || "${CI:-}" == "1" ]]; then
    IS_CI_ENV=true
fi

DEFAULT_RULES_TIMEOUT_SECS=60
DEFAULT_PACK_TIMEOUT_SECS=60
DEFAULT_SCRIPT_TESTS_TIMEOUT_SECS=120
DEFAULT_NODE_SUITE_TIMEOUT_SECS=120
if [[ "$IS_WINDOWS_HOST" == "true" ]]; then
    DEFAULT_RULES_TIMEOUT_SECS=120
    DEFAULT_PACK_TIMEOUT_SECS=120
    DEFAULT_SCRIPT_TESTS_TIMEOUT_SECS=420
    DEFAULT_NODE_SUITE_TIMEOUT_SECS=240
fi
if [[ "$IS_CI_ENV" == "true" ]]; then
    REQUIRE_TSC=true
    DEFAULT_RULES_TIMEOUT_SECS=120
    DEFAULT_PACK_TIMEOUT_SECS=120
    DEFAULT_SCRIPT_TESTS_TIMEOUT_SECS=420
    DEFAULT_NODE_SUITE_TIMEOUT_SECS=240
fi
RULES_TIMEOUT_SECS="${STRATOMICON_RULES_TIMEOUT_SECS:-$DEFAULT_RULES_TIMEOUT_SECS}"
PACK_TIMEOUT_SECS="${STRATOMICON_PACK_TIMEOUT_SECS:-$DEFAULT_PACK_TIMEOUT_SECS}"
SCRIPT_TESTS_TIMEOUT_SECS="${STRATOMICON_SCRIPT_TESTS_TIMEOUT_SECS:-$DEFAULT_SCRIPT_TESTS_TIMEOUT_SECS}"
NODE_SUITE_TIMEOUT_SECS="${STRATOMICON_NODE_SUITE_TIMEOUT_SECS:-$DEFAULT_NODE_SUITE_TIMEOUT_SECS}"
VERIFY_STAMP_FILE="build/.verify-stamp"
PRE_VERIFY_STAMP_HASH=""

# Script-level cleanup registry (avoids Bash local-variable trap leakage on EXIT/INT/TERM).
_VERIFY_ACTIVE_PIDS=()
_VERIFY_LOG_DIR=""
_VERIFY_TMP_FILES=()

now_ms() {
    local raw="${EPOCHREALTIME:-}"
    if [[ -n "$raw" ]]; then
        local normalized="${raw/,/.}"
        local secs="${normalized%%.*}"
        local frac="${normalized#*.}"
        frac="${frac:0:3}"
        while ((${#frac} < 3)); do
            frac="${frac}0"
        done
        printf '%s\n' "$((10#${secs} * 1000 + 10#${frac}))"
        return 0
    fi
    printf '%s\n' "$((SECONDS * 1000))"
}

format_ms() {
    local ms="${1:-0}"
    if ((ms < 0)); then
        ms=0
    fi
    printf '%d.%02ds' "$((ms / 1000))" "$(((ms % 1000) / 10))"
}

print_usage() {
    cat <<'EOF'
Usage: scripts/verify.sh [options]

Full & Inner-Loop Modes:
  (default)             Run complete verification gates (rules, shell syntax, .nomp pack,
                        Node tests, Python script tests, tsc; parallel tracks by default).
  --push                Run complete pre-push verification (reuses build/.verify-stamp if clean).
  --fast                Run fast inner-loop checks (rules, shell syntax, Node tests, script tests,
                        tsc; skips .nomp packaging).
  --full                Run all gates plus strict CI-pinned tsc version enforcement.
  --changed             Auto-detect modified files via scripts/impact-scope.py and verify only
                        the exact impacted JS ES-module import graph, rules, pack, and script cluster.
  --since <ref>         Include committed branch changes (<ref>...HEAD) with --changed (implies --changed).
  --staged              Inspect only staged Git changes (implies --changed).
  --paths <file...>     Verify an explicit list of repository-relative paths via scripts/impact-scope.py
                        without inspecting Git status or diffs.
  --mode <task|merge>   Scoped verification depth (task=inner loop, merge=pre-commit merge cluster;
                        implies --changed unless --paths is provided).
  --explain-scope       Print the resolved scripts/impact-scope.py cluster and exit without running tests.

Modifiers:
  --verbose             Show full passing test output instead of quiet failure-only summaries.
  --timing              Print concise per-track timing breakdown on completion.
  --require-tsc         Fail when an active tsc binary is unavailable (default).
  --allow-missing-tsc   Allow skipping static JS type check when tsc is unavailable (non-CI/non-full only).
  --serial              Run verification tracks sequentially instead of in parallel.
  --if-dirty            Skip full verification when working tree matches build/.verify-stamp.
  -h, --help            Show this help text and exit.

Environment:
  CI=true|1                                   Enforce strict CI-pinned tsc check.
  STRATOMICON_NODE_TEST_CONCURRENCY=N         Max parallel Node test workers (default: auto 4..8; 2 on Windows).
  STRATOMICON_NODE_TEST_TIMEOUT_MS=MS         Per-test Node timeout in ms (default: 60000).
  STRATOMICON_SCRIPT_TEST_WORKERS=N           Max parallel Python script test workers (default: auto 2..4).
  STRATOMICON_NODE_SUITE_TIMEOUT_SECS=S       Node test suite timeout in seconds (default: 120; 240 on Windows/CI).
  STRATOMICON_RULES_TIMEOUT_SECS=S            Rule/tsc check timeout in seconds (default: 60; 120 on Windows/CI).
  STRATOMICON_PACK_TIMEOUT_SECS=S             Plugin .nomp pack timeout in seconds (default: 60; 120 on Windows/CI).
  STRATOMICON_SCRIPT_TESTS_TIMEOUT_SECS=S     Python script test suite timeout in seconds (default: 120; 420 on Windows/CI).
  STRAT_PLUGIN_BIN=PATH|none                  Explicit strat-plugin CLI path (auto-discovered if unset; "none" disables CLI check/pack).
  STRATOMICON_DISABLE_TIMEOUT=1               Disable OS timeout wrapper around verification steps.
EOF
}

validate_positive_int() {
    local name="$1"
    local value="$2"
    if [[ ! "$value" =~ ^[1-9][0-9]*$ ]]; then
        echo "${name} must be a positive integer, got: ${value}" >&2
        exit 2
    fi
}

MODE_EXPLICIT=false
while (($# > 0)); do
    case "$1" in
        --fast)
            FAST_MODE=true
            ;;
        --full)
            FULL_MODE=true
            REQUIRE_TSC=true
            ;;
        --push)
            PUSH_MODE=true
            IF_DIRTY_MODE=true
            ;;
        --require-tsc)
            REQUIRE_TSC=true
            ALLOW_MISSING_TSC=false
            ;;
        --allow-missing-tsc)
            ALLOW_MISSING_TSC=true
            REQUIRE_TSC=false
            ;;
        --changed)
            CHANGED_MODE=true
            ;;
        --staged)
            CHANGED_MODE=true
            STAGED_MODE=true
            ;;
        --since)
            shift
            if (($# == 0)) || [[ -z "$1" ]]; then
                echo "Missing value for --since." >&2
                exit 2
            fi
            CHANGED_MODE=true
            SINCE_REF="$1"
            ;;
        --paths)
            shift
            local_paths_added=0
            while (($# > 0)) && [[ "$1" != -* ]]; do
                if [[ -n "$1" ]]; then
                    EXPLICIT_PATHS+=("$1")
                    local_paths_added=$((local_paths_added + 1))
                fi
                shift
            done
            if ((local_paths_added == 0)); then
                echo "Missing path value(s) for --paths." >&2
                exit 2
            fi
            continue
            ;;
        --mode)
            shift
            if (($# == 0)) || [[ -z "$1" ]]; then
                echo "Missing value for --mode." >&2
                exit 2
            fi
            case "$1" in
                task|merge)
                    SCOPE_MODE="$1"
                    MODE_EXPLICIT=true
                    ;;
                *)
                    echo "Invalid --mode value: $1 (expected task or merge)." >&2
                    exit 2
                    ;;
            esac
            ;;
        --explain-scope)
            EXPLAIN_SCOPE=true
            ;;
        --verbose)
            QUIET_MODE=false
            ;;
        --timing)
            TIMING_MODE=true
            ;;
        --serial)
            SERIAL_MODE=true
            ;;
        --if-dirty)
            IF_DIRTY_MODE=true
            ;;
        -h|--help)
            print_usage
            exit 0
            ;;
        *)
            echo "Unknown argument: $1" >&2
            print_usage >&2
            exit 2
            ;;
    esac
    shift
done

validate_positive_int "STRATOMICON_RULES_TIMEOUT_SECS" "$RULES_TIMEOUT_SECS"
validate_positive_int "STRATOMICON_PACK_TIMEOUT_SECS" "$PACK_TIMEOUT_SECS"
validate_positive_int "STRATOMICON_SCRIPT_TESTS_TIMEOUT_SECS" "$SCRIPT_TESTS_TIMEOUT_SECS"
validate_positive_int "STRATOMICON_NODE_SUITE_TIMEOUT_SECS" "$NODE_SUITE_TIMEOUT_SECS"
if [[ -n "${STRATOMICON_SCRIPT_TEST_WORKERS:-}" ]]; then
    validate_positive_int "STRATOMICON_SCRIPT_TEST_WORKERS" "$STRATOMICON_SCRIPT_TEST_WORKERS"
fi
if [[ -n "${STRATOMICON_NODE_TEST_CONCURRENCY:-}" ]]; then
    validate_positive_int "STRATOMICON_NODE_TEST_CONCURRENCY" "$STRATOMICON_NODE_TEST_CONCURRENCY"
fi
if [[ -n "${STRATOMICON_NODE_TEST_TIMEOUT_MS:-}" ]]; then
    validate_positive_int "STRATOMICON_NODE_TEST_TIMEOUT_MS" "$STRATOMICON_NODE_TEST_TIMEOUT_MS"
fi

if ((${#EXPLICIT_PATHS[@]} > 0)) && [[ "$CHANGED_MODE" == "true" || "$STAGED_MODE" == "true" || -n "$SINCE_REF" ]]; then
    echo "Cannot combine --paths with --changed, --since, or --staged." >&2
    exit 2
fi

if [[ ( "$MODE_EXPLICIT" == "true" || "$EXPLAIN_SCOPE" == "true" ) && ${#EXPLICIT_PATHS[@]} -eq 0 ]]; then
    CHANGED_MODE=true
fi

HAS_SCOPED_TARGETS=false
if [[ "$CHANGED_MODE" == "true" ]] || ((${#EXPLICIT_PATHS[@]} > 0)); then
    HAS_SCOPED_TARGETS=true
fi

if [[ "$FAST_MODE" == "true" && ( "$FULL_MODE" == "true" || "$PUSH_MODE" == "true" || "$IF_DIRTY_MODE" == "true" || "$HAS_SCOPED_TARGETS" == "true" ) ]]; then
    echo "Cannot combine --fast with --full, --push, --if-dirty, or scoped flags." >&2
    exit 2
fi

if [[ "$HAS_SCOPED_TARGETS" == "true" && ( "$FULL_MODE" == "true" || "$PUSH_MODE" == "true" || "$IF_DIRTY_MODE" == "true" ) ]]; then
    echo "Cannot combine scoped flags (--changed/--since/--staged/--paths/--mode/--explain-scope) with --full, --push, or --if-dirty." >&2
    exit 2
fi

if [[ "$ALLOW_MISSING_TSC" == "true" && ( "$FULL_MODE" == "true" || "$IS_CI_ENV" == "true" ) ]]; then
    echo "Cannot combine --allow-missing-tsc with --full or CI." >&2
    exit 2
fi

TIMEOUT_BIN=""
resolve_timeout_bin() {
    if [[ "${STRATOMICON_DISABLE_TIMEOUT:-0}" == "1" ]]; then
        TIMEOUT_BIN=""
        return 0
    fi
    local candidates=()
    if [[ "$IS_WINDOWS_HOST" == "true" && -x /usr/bin/timeout ]]; then
        candidates+=(/usr/bin/timeout)
    fi
    local found=""
    if found="$(command -v timeout 2>/dev/null)"; then
        candidates+=("$found")
    fi
    if found="$(command -v gtimeout 2>/dev/null)"; then
        candidates+=("$found")
    fi
    local candidate
    for candidate in "${candidates[@]}"; do
        if "$candidate" --kill-after=1s 1 true >/dev/null 2>&1; then
            TIMEOUT_BIN="$candidate"
            return 0
        fi
    done
    TIMEOUT_BIN=""
}
resolve_timeout_bin

run_with_timeout() {
    local seconds="$1"
    shift
    if [[ "${STRATOMICON_DISABLE_TIMEOUT:-0}" == "1" || -z "$TIMEOUT_BIN" ]]; then
        "$@"
        return $?
    fi
    local rc=0
    "$TIMEOUT_BIN" --kill-after=10s "$seconds" "$@" || rc=$?
    if ((rc == 124 || rc == 137)); then
        echo "ERROR: Command timed out after ${seconds}s (exit ${rc}): $*" >&2
    fi
    return "$rc"
}

collect_descendant_pids() {
    local parent_pid="$1"
    local depth="${2:-0}"
    if ((depth >= 16)); then
        return 0
    fi
    local child_pid=""
    while IFS= read -r child_pid; do
        child_pid="${child_pid//[[:space:]]/}"
        [[ -z "$child_pid" || "$child_pid" == "$parent_pid" ]] && continue
        collect_descendant_pids "$child_pid" $((depth + 1))
        printf '%s\n' "$child_pid"
    done < <(list_child_pids "$parent_pid")
}

kill_process_tree() {
    local root_pid="${1:-}"
    if [[ -z "$root_pid" ]] || ! kill -0 "$root_pid" 2>/dev/null; then
        return 0
    fi
    local pids=()
    local pid=""
    while IFS= read -r pid; do
        [[ -n "$pid" ]] && pids+=("$pid")
    done < <(collect_descendant_pids "$root_pid")
    pids+=("$root_pid")

    # Signal bottom-up so child commands terminate before their parent subshell exits.
    for pid in "${pids[@]}"; do
        kill -TERM "$pid" 2>/dev/null || true
    done

    local attempt alive
    for attempt in 1 2 3 4 5; do
        alive=false
        for pid in "${pids[@]}"; do
            if kill -0 "$pid" 2>/dev/null; then
                alive=true
                break
            fi
        done
        if [[ "$alive" != "true" ]]; then
            break
        fi
        sleep 0.05
    done

    for pid in "${pids[@]}"; do
        if kill -0 "$pid" 2>/dev/null; then
            kill -KILL "$pid" 2>/dev/null || true
        fi
    done
    wait "$root_pid" 2>/dev/null || true
}

_verify_remove_active_pid() {
    local target_pid="$1"
    local remaining=()
    local pid
    for pid in "${_VERIFY_ACTIVE_PIDS[@]+"${_VERIFY_ACTIVE_PIDS[@]}"}"; do
        if [[ "$pid" != "$target_pid" ]]; then
            remaining+=("$pid")
        fi
    done
    if ((${#remaining[@]} > 0)); then
        _VERIFY_ACTIVE_PIDS=("${remaining[@]}")
    else
        _VERIFY_ACTIVE_PIDS=()
    fi
}

_verify_cleanup() {
    local pid tmp_file
    for pid in "${_VERIFY_ACTIVE_PIDS[@]+"${_VERIFY_ACTIVE_PIDS[@]}"}"; do
        kill_process_tree "$pid"
    done
    _VERIFY_ACTIVE_PIDS=()
    if [[ -n "$_VERIFY_LOG_DIR" && -d "$_VERIFY_LOG_DIR" ]]; then
        rm -rf "$_VERIFY_LOG_DIR"
    fi
    _VERIFY_LOG_DIR=""
    for tmp_file in "${_VERIFY_TMP_FILES[@]}"; do
        if [[ -n "$tmp_file" && -e "$tmp_file" ]]; then
            rm -f "$tmp_file"
        fi
    done
    _VERIFY_TMP_FILES=()
}

_verify_on_signal() {
    local exit_code="$1"
    trap - EXIT INT TERM
    _verify_cleanup
    exit "$exit_code"
}

trap _verify_cleanup EXIT
trap '_verify_on_signal 130' INT
trap '_verify_on_signal 143' TERM

require_python_cmd() {
    if ! resolve_python_cmd; then
        echo "Python 3.9+ is required to run verification scripts." >&2
        return 1
    fi
}

RESOLVED_NODE_VERSION=""
require_node() {
    if [[ -n "$RESOLVED_NODE_VERSION" ]]; then
        return 0
    fi
    if ! command -v node >/dev/null 2>&1; then
        echo "Node.js is required to run plugin tests." >&2
        return 1
    fi
    if ! RESOLVED_NODE_VERSION="$(node --version 2>/dev/null | tr -d '\r')" || [[ -z "$RESOLVED_NODE_VERSION" ]]; then
        echo "Node.js is required to run plugin tests." >&2
        return 1
    fi
}

detect_cpu_cores() {
    local cores=4
    if command -v nproc >/dev/null 2>&1; then
        cores="$(nproc 2>/dev/null | tr -d '\r' || echo 4)"
    elif [[ -n "${NUMBER_OF_PROCESSORS:-}" ]]; then
        cores="$(printf '%s' "$NUMBER_OF_PROCESSORS" | tr -d '\r')"
    fi
    if [[ ! "$cores" =~ ^[1-9][0-9]*$ ]]; then
        cores=4
    fi
    echo "$cores"
}

default_node_concurrency() {
    if [[ "$IS_WINDOWS_HOST" == "true" ]]; then
        echo "2"
        return 0
    fi
    local cores
    cores="$(detect_cpu_cores)"
    local target=$((cores / 2))
    if ((target < 4)); then
        target=4
    elif ((target > 8)); then
        target=8
    fi
    echo "$target"
}

default_script_test_workers() {
    local cores
    cores="$(detect_cpu_cores)"
    local target=$((cores / 2))
    if ((target < 2)); then
        target=2
    elif ((target > 4)); then
        target=4
    fi
    echo "$target"
}

resolve_bash_for_child_env() {
    local candidate="${BASH:-}"
    if [[ -z "$candidate" ]]; then
        candidate="$(command -v bash 2>/dev/null || true)"
    fi
    if [[ -z "$candidate" ]]; then
        return 0
    fi
    if [[ "$IS_WINDOWS_HOST" == "true" ]] && command -v cygpath >/dev/null 2>&1; then
        local win_path
        win_path="$(cygpath -w "$candidate" | tr -d '\r')"
        if [[ "$win_path" != *.exe && "$win_path" != *.EXE && -f "${win_path}.exe" ]]; then
            win_path="${win_path}.exe"
        fi
        printf '%s\n' "$win_path"
        return 0
    fi
    printf '%s\n' "$candidate"
}

run_strat_plugin_check() {
    if [[ "${STRAT_PLUGIN_BIN:-}" == "none" ]]; then
        return 0
    fi
    if [[ -n "${STRAT_PLUGIN_BIN:-}" ]]; then
        if [[ ! -x "${STRAT_PLUGIN_BIN}" || -d "${STRAT_PLUGIN_BIN}" ]]; then
            echo "STRAT_PLUGIN_BIN is not an executable file: ${STRAT_PLUGIN_BIN}" >&2
            return 1
        fi
    fi
    if [[ ! -f "${ROOT_DIR}/plugin.nom" || -L "${ROOT_DIR}/plugin.nom" ]]; then
        return 0
    fi
    local strat_bin=""
    if ! strat_bin="$(resolve_strat_plugin_bin "${ROOT_DIR}")"; then
        return 0
    fi
    local target_dir
    target_dir="$(to_host_path "${ROOT_DIR}")"
    run_with_timeout "$RULES_TIMEOUT_SECS" "${strat_bin}" check "${target_dir}"
}

run_python_rules_check() {
    require_python_cmd
    run_with_timeout "$RULES_TIMEOUT_SECS" "${PYTHON_CMD[@]}" scripts/check-rules.py "$@"
}

run_shell_syntax_check() {
    local shell_scripts=("$@")
    if ((${#shell_scripts[@]} == 0)); then
        shopt -s nullglob
        shell_scripts=(scripts/*.sh)
        shopt -u nullglob
    fi
    if ((${#shell_scripts[@]} == 0)); then
        echo "No shell scripts found under scripts/." >&2
        return 1
    fi
    local bash_bin="${BASH:-bash}"
    run_with_timeout "$RULES_TIMEOUT_SECS" "$bash_bin" -c '
        shell_bin="$1"
        shift
        rc=0
        for script_path in "$@"; do
            "$shell_bin" -n "$script_path" || rc=$?
        done
        exit "$rc"
    ' _ "$bash_bin" "${shell_scripts[@]}"
}

run_pack_plugin() {
    run_with_timeout "$PACK_TIMEOUT_SECS" "${BASH:-bash}" scripts/pack-plugin.sh
    PACK_PLUGIN_RAN=true
}

run_node_tests() {
    require_node
    local test_files=()
    if (($# > 0)); then
        test_files=("$@")
    else
        shopt -s nullglob
        test_files=(tests/*.test.mjs)
        shopt -u nullglob
    fi
    if ((${#test_files[@]} == 0)); then
        echo "No Node test files found under tests/." >&2
        return 1
    fi
    local concurrency="${STRATOMICON_NODE_TEST_CONCURRENCY:-$(default_node_concurrency)}"
    local timeout_ms="${STRATOMICON_NODE_TEST_TIMEOUT_MS:-60000}"
    if [[ ! "$concurrency" =~ ^[1-9][0-9]*$ ]]; then
        echo "STRATOMICON_NODE_TEST_CONCURRENCY must be a positive integer, got: ${concurrency}" >&2
        return 2
    fi
    if [[ ! "$timeout_ms" =~ ^[1-9][0-9]*$ ]]; then
        echo "STRATOMICON_NODE_TEST_TIMEOUT_MS must be a positive integer, got: ${timeout_ms}" >&2
        return 2
    fi
    local reporter_args=()
    if [[ "$QUIET_MODE" == "true" && -f scripts/node-test-reporter.mjs ]]; then
        reporter_args=(--test-reporter=./scripts/node-test-reporter.mjs)
    fi
    local verify_dist_nomp="0"
    if [[ "$PACK_PLUGIN_RAN" == "true" ]]; then
        verify_dist_nomp="1"
    fi
    local bash_for_tests=""
    bash_for_tests="$(resolve_bash_for_child_env)"
    if [[ -n "$bash_for_tests" ]]; then
        STRATOMICON_VERIFY_DIST_NOMP="$verify_dist_nomp" STRATOMICON_BASH="$bash_for_tests" run_with_timeout "$NODE_SUITE_TIMEOUT_SECS" node --test --test-force-exit --test-concurrency="$concurrency" --test-timeout="$timeout_ms" "${reporter_args[@]}" "${test_files[@]}"
    else
        STRATOMICON_VERIFY_DIST_NOMP="$verify_dist_nomp" run_with_timeout "$NODE_SUITE_TIMEOUT_SECS" node --test --test-force-exit --test-concurrency="$concurrency" --test-timeout="$timeout_ms" "${reporter_args[@]}" "${test_files[@]}"
    fi
}

run_python_script_tests() {
    require_python_cmd
    local workers="${STRATOMICON_SCRIPT_TEST_WORKERS:-$(default_script_test_workers)}"
    if [[ ! "$workers" =~ ^[1-9][0-9]*$ ]]; then
        echo "STRATOMICON_SCRIPT_TEST_WORKERS must be a positive integer, got: ${workers}" >&2
        return 2
    fi
    if [[ "$SERIAL_MODE" == "true" ]]; then
        workers=1
    fi
    local runner_args=(scripts/_run-script-tests.py --workers "$workers")
    if [[ "$QUIET_MODE" != "true" ]]; then
        runner_args+=(--verbose)
    fi
    if (($# > 0)); then
        runner_args+=("$@")
    fi
    local bash_for_tests=""
    bash_for_tests="$(resolve_bash_for_child_env)"
    if [[ -n "$bash_for_tests" ]]; then
        PYTHONDONTWRITEBYTECODE=1 STRATOMICON_BASH="$bash_for_tests" run_with_timeout "$SCRIPT_TESTS_TIMEOUT_SECS" "${PYTHON_CMD[@]}" "${runner_args[@]}"
    else
        PYTHONDONTWRITEBYTECODE=1 run_with_timeout "$SCRIPT_TESTS_TIMEOUT_SECS" "${PYTHON_CMD[@]}" "${runner_args[@]}"
    fi
}

read_pinned_typescript_version() {
    if [[ ! -f .github/workflows/ci.yml ]]; then
        return 0
    fi
    sed -n 's/.*npm[[:space:]]\{1,\}install[[:space:]]\{1,\}-g[[:space:]]\{1,\}typescript@\([0-9][0-9A-Za-z._-]*\).*/\1/p' .github/workflows/ci.yml | head -n 1 | tr -d '\r'
}

RESOLVED_TSC_CHECKED=false
RESOLVED_TSC_BIN=""
RESOLVED_TSC_VERSION=""
ensure_tsc_resolved() {
    if [[ "$RESOLVED_TSC_CHECKED" == "true" ]]; then
        [[ -n "$RESOLVED_TSC_BIN" ]]
        return $?
    fi
    RESOLVED_TSC_CHECKED=true
    RESOLVED_TSC_BIN=""
    RESOLVED_TSC_VERSION=""
    local candidate version_output
    for candidate in tsc tsc.cmd; do
        if command -v "$candidate" >/dev/null 2>&1; then
            if version_output="$("$candidate" --version 2>/dev/null | tr -d '\r')"; then
                RESOLVED_TSC_BIN="$candidate"
                RESOLVED_TSC_VERSION="$(printf '%s\n' "$version_output" | awk 'NF { v=$NF } END { print v }')"
                return 0
            fi
        fi
    done
    return 1
}

resolve_tsc_binary() {
    if ensure_tsc_resolved; then
        printf '%s\n' "$RESOLVED_TSC_BIN"
        return 0
    fi
    return 1
}

check_pinned_typescript_version() {
    local tsc_bin="$1"
    local expected_version
    expected_version="$(read_pinned_typescript_version)"
    if [[ -z "$expected_version" ]]; then
        return 0
    fi
    local actual_version=""
    if [[ "$RESOLVED_TSC_CHECKED" == "true" && "$RESOLVED_TSC_BIN" == "$tsc_bin" && -n "$RESOLVED_TSC_VERSION" ]]; then
        actual_version="$RESOLVED_TSC_VERSION"
    else
        actual_version="$("$tsc_bin" --version | tr -d '\r' | awk 'NF { v=$NF } END { print v }')"
    fi
    if [[ -z "$actual_version" ]]; then
        echo "Failed to parse TypeScript version from ${tsc_bin} --version." >&2
        return 1
    fi
    if [[ "$actual_version" != "$expected_version" ]]; then
        if [[ "$FULL_MODE" == "true" || "$IS_CI_ENV" == "true" ]]; then
            echo "Active tsc (${actual_version}) does not match pinned .github/workflows/ci.yml (${expected_version})." >&2
            return 1
        fi
        echo "WARNING: Active tsc (${actual_version}) differs from pinned .github/workflows/ci.yml (${expected_version}). Install with: npm install -g typescript@${expected_version}" >&2
    fi
}

run_js_typecheck() {
    if [[ ! -f jsconfig.json ]]; then
        echo "Skipping static JS type check (jsconfig.json not found)."
        return 0
    fi
    if ! ensure_tsc_resolved; then
        local pinned_version install_hint
        pinned_version="$(read_pinned_typescript_version)"
        if [[ -n "$pinned_version" ]]; then
            install_hint="Install with: npm install -g typescript@${pinned_version}"
        else
            install_hint="Install TypeScript globally via npm."
        fi
        if [[ "$REQUIRE_TSC" == "true" ]]; then
            echo "Static JS type check requires an active tsc binary. ${install_hint} (or pass --allow-missing-tsc for non-CI local runs)." >&2
            return 1
        fi
        echo "WARNING: Skipping static JS type check (active tsc binary not available). ${install_hint}" >&2
        return 0
    fi
    local tsc_bin="$RESOLVED_TSC_BIN"
    check_pinned_typescript_version "$tsc_bin"
    run_with_timeout "$RULES_TIMEOUT_SECS" "$tsc_bin" --noEmit -p jsconfig.json
}

compute_workspace_stamp() {
    require_python_cmd
    local node_ver="${RESOLVED_NODE_VERSION:-}"
    if [[ -z "$node_ver" ]] && command -v node >/dev/null 2>&1; then
        node_ver="$(node --version 2>/dev/null | tr -d '\r' || true)"
    fi
    local tsc_ver="${RESOLVED_TSC_VERSION:-none}"
    local strat_state="absent"
    local strat_bin_host=""
    if [[ "${STRAT_PLUGIN_BIN:-}" == "none" ]]; then
        strat_state="disabled"
    else
        local strat_bin=""
        if strat_bin="$(resolve_strat_plugin_bin "${ROOT_DIR}" 2>/dev/null || true)" && [[ -n "$strat_bin" ]]; then
            strat_state="bin"
            strat_bin_host="$(to_host_path "$strat_bin")"
        fi
    fi

    "${PYTHON_CMD[@]}" - "$node_ver" "$tsc_ver" "$strat_state" "$strat_bin_host" <<'PY'
import hashlib, os, pathlib, re, stat, subprocess, sys

node_ver, tsc_ver, strat_state, strat_bin_path = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
root = pathlib.Path.cwd().resolve()

try:
    proc = subprocess.run(
        ["git", "-c", "core.quotepath=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=30,
        check=False,
    )
except (OSError, subprocess.TimeoutExpired) as error:
    sys.stderr.write(f"compute_workspace_stamp: git ls-files failed: {error}\n")
    raise SystemExit(1)

if proc.returncode != 0:
    err_text = proc.stderr.decode("utf-8", errors="replace").strip()
    sys.stderr.write(f"compute_workspace_stamp: git ls-files exited {proc.returncode}: {err_text}\n")
    raise SystemExit(1)

raw_entries = proc.stdout.split(b"\0")
rel_paths = sorted(
    {
        item.decode("utf-8", errors="surrogateescape")
        for item in raw_entries
        if item and not item.startswith(b"build/.verify-stamp")
    }
)

def fingerprint_file(path: pathlib.Path) -> str:
    try:
        st = path.stat()
    except OSError:
        return "missing"
    return f"{path.resolve().as_posix()}:{st.st_size}:{st.st_mtime_ns}"

def primary_root_from_worktree(repo_root: pathlib.Path) -> pathlib.Path | None:
    dot_git = repo_root / ".git"
    if not dot_git.is_file() or dot_git.is_symlink():
        return None
    raw = dot_git.read_text(encoding="utf-8", errors="replace")
    m = re.search(r"^gitdir:\s*(.+)$", raw, re.IGNORECASE | re.MULTILINE)
    if m is None:
        return None
    git_dir = (repo_root / m.group(1).strip()).resolve()
    common_file = git_dir / "commondir"
    if not common_file.is_file() or common_file.is_symlink():
        return None
    common_raw = common_file.read_text(encoding="utf-8", errors="replace").strip()
    if not common_raw:
        return None
    return (git_dir / common_raw).resolve().parent

def first_existing(candidates: list[pathlib.Path]) -> str:
    for candidate in candidates:
        if candidate.is_file() and not candidate.is_symlink():
            return fingerprint_file(candidate)
    return "absent"

search_parents = [root.parent]
prim = primary_root_from_worktree(root)
if prim is not None:
    search_parents.append(prim.parent)
search_parents.append(root.parent.parent)

sdk_env = os.environ.get("STRATOMICON_SDK_DIR", "").strip()
ui_env = os.environ.get("STRATOMICON_UI_PATH", "").strip()

ui_candidates: list[pathlib.Path] = []
if ui_env:
    p = pathlib.Path(ui_env)
    ui_candidates.append(p / "index.js" if p.is_dir() else p)
if sdk_env:
    ui_candidates.extend([
        pathlib.Path(sdk_env) / "stratomicon-ui" / "index.js",
        pathlib.Path(sdk_env).parent / "frontend" / "stratomicon-ui" / "index.js",
    ])
for parent in search_parents:
    ui_candidates.append(parent / "stratomicon" / "frontend" / "stratomicon-ui" / "index.js")

sdk_types_candidates: list[pathlib.Path] = []
sdk_host_candidates: list[pathlib.Path] = []
if sdk_env:
    sdk_types_candidates.append(pathlib.Path(sdk_env) / "types" / "stratomicon-plugin-sdk.d.ts")
    sdk_host_candidates.extend([
        pathlib.Path(sdk_env) / "test-host" / "index.mjs",
        pathlib.Path(sdk_env) / "plugin-test-host" / "index.mjs",
    ])
for parent in search_parents:
    sdk_types_candidates.append(parent / "stratomicon" / "sdk" / "types" / "stratomicon-plugin-sdk.d.ts")
    sdk_host_candidates.append(parent / "stratomicon" / "sdk" / "plugin-test-host" / "index.mjs")

strat_fp = strat_state
if strat_state == "bin" and strat_bin_path:
    strat_fp = f"bin:{fingerprint_file(pathlib.Path(strat_bin_path))}"

h = hashlib.sha256()
h.update(b"tree-v3\n")
for label, value in (
    ("node", node_ver),
    ("tsc", tsc_ver),
    ("strat_plugin", strat_fp),
    ("sibling_ui", first_existing(ui_candidates)),
    ("sibling_sdk_types", first_existing(sdk_types_candidates)),
    ("sibling_sdk_host", first_existing(sdk_host_candidates)),
):
    h.update(f"{label}={value}\n".encode("utf-8", errors="surrogateescape"))

for rel in rel_paths:
    path = pathlib.Path(rel)
    try:
        st = path.lstat()
    except OSError:
        continue
    h.update(rel.encode("utf-8", errors="surrogateescape"))
    h.update(b"\0")
    if stat.S_ISLNK(st.st_mode):
        h.update(b"L\0")
        h.update(os.readlink(path).encode("utf-8", errors="surrogateescape"))
        h.update(b"\0")
    elif stat.S_ISREG(st.st_mode):
        mode_tag = b"X\0" if (st.st_mode & 0o111) else b"F\0"
        h.update(mode_tag)
        with path.open("rb") as handle:
            while True:
                chunk = handle.read(65536)
                if not chunk:
                    break
                h.update(chunk)
        h.update(b"\0")
print(h.hexdigest())
PY
}

check_verify_stamp() {
    if [[ "$IF_DIRTY_MODE" != "true" || ! -f "$VERIFY_STAMP_FILE" ]]; then
        return 1
    fi
    if ! command -v git >/dev/null 2>&1 || ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        return 1
    fi
    local saved_line=""
    saved_line="$(tr -d '\r' < "$VERIFY_STAMP_FILE" | head -n 1)"
    if [[ ! "$saved_line" =~ ^v3:full=([01]):tsc=([01]):([0-9a-f]{64})$ ]]; then
        return 1
    fi
    local saved_full="${BASH_REMATCH[1]}"
    local saved_tsc="${BASH_REMATCH[2]}"
    local saved_hash="${BASH_REMATCH[3]}"

    if [[ "$FULL_MODE" == "true" && "$saved_full" != "1" ]]; then
        return 1
    fi
    if [[ "$REQUIRE_TSC" == "true" && "$saved_tsc" != "1" ]]; then
        return 1
    fi

    local current_hash=""
    current_hash="$(compute_workspace_stamp 2>/dev/null || true)"
    if [[ -z "$current_hash" ]]; then
        return 1
    fi
    PRE_VERIFY_STAMP_HASH="$current_hash"
    if [[ "$saved_hash" == "$current_hash" ]]; then
        echo "Skipping full verify: working tree matches last verified stamp (full=${saved_full} tsc=${saved_tsc} ${current_hash:0:12})."
        return 0
    fi
    return 1
}

write_verify_stamp() {
    if [[ "$IS_CI_ENV" == "true" && "$IF_DIRTY_MODE" != "true" ]]; then
        return 0
    fi
    if ! command -v git >/dev/null 2>&1 || ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        return 0
    fi
    if [[ -z "$PRE_VERIFY_STAMP_HASH" ]]; then
        return 0
    fi
    local post_hash=""
    post_hash="$(compute_workspace_stamp 2>/dev/null || true)"
    if [[ -z "$post_hash" ]]; then
        return 0
    fi
    if [[ "$post_hash" != "$PRE_VERIFY_STAMP_HASH" ]]; then
        echo "NOTE: Working tree changed during verification; skipping ${VERIFY_STAMP_FILE} write." >&2
        rm -f "$VERIFY_STAMP_FILE"
        return 0
    fi

    local full_bit="0"
    local tsc_bit="0"
    [[ "$FULL_MODE" == "true" ]] && full_bit="1"
    if [[ "$REQUIRE_TSC" == "true" ]] || ensure_tsc_resolved; then
        tsc_bit="1"
    fi

    local stamp_dir tmp_stamp
    stamp_dir="$(dirname "$VERIFY_STAMP_FILE")"
    mkdir -p "$stamp_dir"
    tmp_stamp="$(mktemp "${stamp_dir}/.verify-stamp-XXXXXX")"
    _VERIFY_TMP_FILES+=("$tmp_stamp")
    if ! printf 'v3:full=%s:tsc=%s:%s\n' "$full_bit" "$tsc_bit" "$post_hash" > "$tmp_stamp" \
        || ! chmod 0644 "$tmp_stamp" \
        || ! mv -f "$tmp_stamp" "$VERIFY_STAMP_FILE"; then
        rm -f "$tmp_stamp"
        _VERIFY_TMP_FILES=()
        return 1
    fi
    _VERIFY_TMP_FILES=()
}

print_track_summary() {
    local title="$1"
    local rc="$2"
    local log_file="$3"
    local repro_cmd="${4:-}"
    if ((rc != 0)); then
        echo "=== FAILED TRACK: ${title} (exit ${rc}) ===" >&2
        if [[ -f "$log_file" ]]; then
            cat "$log_file" >&2
        else
            echo "(track log unavailable: ${log_file})" >&2
        fi
        if [[ -n "$repro_cmd" ]]; then
            echo "REPRO: ${repro_cmd}" >&2
        fi
        return 0
    fi
    if [[ ! -f "$log_file" ]]; then
        return 0
    fi
    if [[ "$QUIET_MODE" != "true" ]]; then
        cat "$log_file"
        return 0
    fi
    grep -E '^(\[(Fast|Full|scope)|  -> OK|Rule check |Check passed:|Packed |Node tests |Ran [0-9]+ script test|WARNING:|NOTE:|Skipping static JS type check)' "$log_file" || true
}

read_track_ms() {
    local time_file="$1"
    if [[ -f "$time_file" ]]; then
        tr -d '\r\n' < "$time_file"
    else
        echo "0"
    fi
}

has_runtime_path_changes() {
    local p
    for p in "$@"; do
        case "$p" in
            plugin.nom|rulesets/*|ui/*|assets/*)
                return 0
                ;;
        esac
    done
    return 1
}

run_scoped_verification() {
    local start_ms
    start_ms="$(now_ms)"
    local pack_ms=0 static_ms=0 dynamic_ms=0
    require_python_cmd
    if [[ ! -f scripts/impact-scope.py ]]; then
        echo "Missing scripts/impact-scope.py required for scoped verification." >&2
        return 1
    fi

    local scope_args=(--mode "$SCOPE_MODE")
    if ((${#EXPLICIT_PATHS[@]} > 0)); then
        scope_args+=(--paths "${EXPLICIT_PATHS[@]}")
    else
        if [[ "$CHANGED_MODE" == "true" ]]; then
            scope_args+=(--changed)
        fi
        if [[ -n "$SINCE_REF" ]]; then
            scope_args+=(--since "$SINCE_REF")
        fi
        if [[ "$STAGED_MODE" == "true" ]]; then
            scope_args+=(--staged)
        fi
    fi

    if [[ "$EXPLAIN_SCOPE" == "true" ]]; then
        run_with_timeout "$RULES_TIMEOUT_SECS" "${PYTHON_CMD[@]}" scripts/impact-scope.py "${scope_args[@]}" --format summary
        return $?
    fi

    local scope_records=""
    scope_records="$(run_with_timeout "$RULES_TIMEOUT_SECS" "${PYTHON_CMD[@]}" scripts/impact-scope.py "${scope_args[@]}" --format shell)"

    local check_full_rules=false
    local run_tsc=false
    local pack_plugin=false
    local changed_paths=()
    local js_tests=()
    local script_tests=()
    local shell_checks=()
    local rule_paths=()
    local reasons=()

    local key val
    while IFS=$'\t' read -r key val; do
        val="${val%$'\r'}"
        case "$key" in
            CHECK_FULL_RULES)    check_full_rules="$val" ;;
            RUN_TSC)             run_tsc="$val" ;;
            PACK_PLUGIN)         pack_plugin="$val" ;;
            CHANGED_PATH)        changed_paths+=("$val") ;;
            JS_TEST)             js_tests+=("$val") ;;
            SCRIPT_TEST)         script_tests+=("$val") ;;
            SHELL_CHECK)         shell_checks+=("$val") ;;
            RULE_PATH)           rule_paths+=("$val") ;;
            REASON)              reasons+=("$val") ;;
        esac
    done <<<"$scope_records"

    if ((${#changed_paths[@]} == 0)); then
        if ((${#EXPLICIT_PATHS[@]} > 0)); then
            echo "No valid paths supplied to --paths."
        elif [[ "$STAGED_MODE" == "true" && -n "$SINCE_REF" ]]; then
            echo "No modified files detected since '${SINCE_REF}' or in staged index (--staged --since)."
        elif [[ "$STAGED_MODE" == "true" ]]; then
            echo "No staged changes detected (--staged)."
        elif [[ -n "$SINCE_REF" ]]; then
            echo "No modified files detected since '${SINCE_REF}' or in working tree (--changed --since)."
        else
            echo "No modified or untracked workspace files detected (--changed)."
        fi
        return 0
    fi

    echo "Scoped verification (mode=${SCOPE_MODE}, changed=${#changed_paths[@]} path(s)):"
    [[ "$pack_plugin" == "true" ]] && echo "  pack-plugin:  enabled"
    [[ "$run_tsc" == "true" ]] && echo "  tsc:          enabled"
    ((${#js_tests[@]} > 0)) && echo "  node-tests:   ${#js_tests[@]} file(s)"
    ((${#script_tests[@]} > 0)) && echo "  script-tests: ${script_tests[*]}"
    [[ "$check_full_rules" == "true" ]] && echo "  rules:        full"
    local item
    for item in "${reasons[@]}"; do
        echo "  reason:       ${item}"
    done

    local run_strat_check=false
    if [[ "$pack_plugin" == "true" ]] || has_runtime_path_changes "${changed_paths[@]}"; then
        run_strat_check=true
    fi

    if [[ "$run_tsc" == "true" ]]; then
        ensure_tsc_resolved || true
    fi

    if [[ "$pack_plugin" == "true" ]]; then
        echo "[scope] Building deterministic .nomp package..."
        local t_pack
        t_pack="$(now_ms)"
        if ! run_pack_plugin; then
            echo "REPRO: bash scripts/pack-plugin.sh" >&2
            return 1
        fi
        pack_ms=$(( $(now_ms) - t_pack ))
    fi

    local static_repro="python3 -B scripts/check-rules.py"
    if [[ "$check_full_rules" != "true" && ${#rule_paths[@]} -gt 0 ]]; then
        static_repro="python3 -B scripts/check-rules.py --paths ${rule_paths[*]}"
    fi
    if [[ "$run_tsc" == "true" ]]; then
        static_repro="${static_repro} && tsc --noEmit -p jsconfig.json"
    fi

    local dynamic_repro=""
    if ((${#script_tests[@]} > 0)); then
        dynamic_repro="python3 -B scripts/_run-script-tests.py ${script_tests[*]}"
    fi
    if ((${#js_tests[@]} > 0)); then
        local node_repro="node --test --test-force-exit --test-timeout=${STRATOMICON_NODE_TEST_TIMEOUT_MS:-60000} ${js_tests[*]}"
        if [[ -n "$dynamic_repro" ]]; then
            dynamic_repro="${dynamic_repro} && ${node_repro}"
        else
            dynamic_repro="$node_repro"
        fi
    fi

    run_scoped_static_checks() {
        if [[ "$check_full_rules" == "true" ]]; then
            echo "[scope] Running full repository rules check..."
            run_python_rules_check
        elif ((${#rule_paths[@]} > 0)); then
            echo "[scope] Checking rules for ${#rule_paths[@]} path(s)..."
            run_python_rules_check --paths "${rule_paths[@]}"
        fi
        if [[ "$run_strat_check" == "true" ]]; then
            run_strat_plugin_check
        fi
        if ((${#shell_checks[@]} > 0)); then
            echo "[scope] Checking shell syntax (${#shell_checks[@]} script(s))..."
            run_shell_syntax_check "${shell_checks[@]}"
        fi
        if [[ "$run_tsc" == "true" ]]; then
            echo "[scope] Running static JS type check..."
            run_js_typecheck
        fi
    }

    run_scoped_dynamic_tests() {
        if ((${#script_tests[@]} > 0)); then
            echo "[scope] Running ${#script_tests[@]} Python script test suite(s)..."
            run_python_script_tests "${script_tests[@]}"
        fi
        if ((${#js_tests[@]} > 0)); then
            echo "[scope] Running ${#js_tests[@]} targeted Node test suite(s)..."
            run_node_tests "${js_tests[@]}"
        fi
    }

    local has_static=false
    if [[ "$check_full_rules" == "true" || "$run_tsc" == "true" || "$run_strat_check" == "true" ]] || ((${#rule_paths[@]} > 0 || ${#shell_checks[@]} > 0)); then
        has_static=true
    fi
    local has_dynamic=false
    if ((${#script_tests[@]} > 0 || ${#js_tests[@]} > 0)); then
        has_dynamic=true
    fi

    if [[ "$has_static" == "true" && "$has_dynamic" == "true" && "$SERIAL_MODE" != "true" && "$IS_WINDOWS_HOST" != "true" ]]; then
        _VERIFY_LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/stratomicon-files-scope-XXXXXX")"
        local static_log="${_VERIFY_LOG_DIR}/static.log"
        local dynamic_log="${_VERIFY_LOG_DIR}/dynamic.log"
        local static_time="${_VERIFY_LOG_DIR}/static.ms"
        local dynamic_time="${_VERIFY_LOG_DIR}/dynamic.ms"
        local static_pid="" dynamic_pid=""
        _VERIFY_ACTIVE_PIDS=()

        (
            set -euo pipefail
            t0="$(now_ms)"
            run_scoped_static_checks
            echo "$(( $(now_ms) - t0 ))" > "$static_time"
        ) >"$static_log" 2>&1 &
        static_pid=$!
        _VERIFY_ACTIVE_PIDS+=("$static_pid")
        (
            set -euo pipefail
            t0="$(now_ms)"
            run_scoped_dynamic_tests
            echo "$(( $(now_ms) - t0 ))" > "$dynamic_time"
        ) >"$dynamic_log" 2>&1 &
        dynamic_pid=$!
        _VERIFY_ACTIVE_PIDS+=("$dynamic_pid")

        local static_rc=0 dynamic_rc=0
        wait "$static_pid" || static_rc=$?
        _verify_remove_active_pid "$static_pid"
        wait "$dynamic_pid" || dynamic_rc=$?
        _verify_remove_active_pid "$dynamic_pid"

        static_ms="$(read_track_ms "$static_time")"
        dynamic_ms="$(read_track_ms "$dynamic_time")"

        print_track_summary "Static" "$static_rc" "$static_log" "$static_repro"
        print_track_summary "Tests" "$dynamic_rc" "$dynamic_log" "$dynamic_repro"
        rm -rf "$_VERIFY_LOG_DIR"
        _VERIFY_LOG_DIR=""
        if ((static_rc != 0 || dynamic_rc != 0)); then
            local total_ms=$(( $(now_ms) - start_ms ))
            if [[ "$TIMING_MODE" == "true" ]]; then
                echo "Timing: pack=$(format_ms "$pack_ms") static=$(format_ms "$static_ms") tests=$(format_ms "$dynamic_ms") total=$(format_ms "$total_ms")"
            fi
            echo "Scoped verification failed in $((total_ms / 1000))s (Static exit=${static_rc}, Tests exit=${dynamic_rc})." >&2
            return 1
        fi
    else
        if [[ "$has_static" == "true" ]]; then
            local t_static
            t_static="$(now_ms)"
            if ! run_scoped_static_checks; then
                echo "REPRO: ${static_repro}" >&2
                return 1
            fi
            static_ms=$(( $(now_ms) - t_static ))
        fi
        if [[ "$has_dynamic" == "true" ]]; then
            local t_dyn
            t_dyn="$(now_ms)"
            if ! run_scoped_dynamic_tests; then
                echo "REPRO: ${dynamic_repro}" >&2
                return 1
            fi
            dynamic_ms=$(( $(now_ms) - t_dyn ))
        fi
    fi

    local total_ms=$(( $(now_ms) - start_ms ))
    if [[ "$TIMING_MODE" == "true" ]]; then
        echo "Timing: pack=$(format_ms "$pack_ms") static=$(format_ms "$static_ms") tests=$(format_ms "$dynamic_ms") total=$(format_ms "$total_ms")"
    fi
    echo "Scoped verification passed in $((total_ms / 1000))s."
}

CURRENT_STEP=0
TOTAL_STEPS=0
TOTAL_START_MS="$(now_ms)"
SERIAL_TIMING_PARTS=()

run_step() {
    local label="$1"
    local repro_cmd="$2"
    local timing_key="$3"
    shift 3
    CURRENT_STEP=$((CURRENT_STEP + 1))
    echo "[${CURRENT_STEP}/${TOTAL_STEPS}] ${label}..."
    local step_start_ms
    step_start_ms="$(now_ms)"
    if ! "$@"; then
        echo "REPRO: ${repro_cmd}" >&2
        return 1
    fi
    local elapsed_ms=$(( $(now_ms) - step_start_ms ))
    SERIAL_TIMING_PARTS+=("${timing_key}=$(format_ms "$elapsed_ms")")
    echo "  -> OK ($((elapsed_ms / 1000))s)"
}

run_parallel_suite() {
    local mode_label="$1"
    local mode_lower="$2"
    local include_pack="$3"

    local pack_ms=0 static_ms=0 script_ms=0 node_ms=0
    require_python_cmd
    ensure_tsc_resolved || true

    if [[ "$include_pack" == "true" ]]; then
        echo "[${mode_label}] Building deterministic .nomp package..."
        local pack_start_ms
        pack_start_ms="$(now_ms)"
        if ! run_pack_plugin; then
            echo "REPRO: bash scripts/pack-plugin.sh" >&2
            return 1
        fi
        pack_ms=$(( $(now_ms) - pack_start_ms ))
        echo "  -> OK ($((pack_ms / 1000))s)"
    fi

    _VERIFY_LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/stratomicon-files-verify-XXXXXX")"
    local static_log="${_VERIFY_LOG_DIR}/static.log"
    local script_log="${_VERIFY_LOG_DIR}/scripts.log"
    local node_log="${_VERIFY_LOG_DIR}/node.log"
    local static_time="${_VERIFY_LOG_DIR}/static.ms"
    local script_time="${_VERIFY_LOG_DIR}/scripts.ms"
    local node_time="${_VERIFY_LOG_DIR}/node.ms"
    local static_pid="" script_pid="" node_pid=""

    local static_repro="python3 -B scripts/check-rules.py && bash -n scripts/*.sh && tsc --noEmit -p jsconfig.json"
    local script_repro="python3 -B scripts/_run-script-tests.py"
    local node_repro="node --test --test-force-exit --test-timeout=${STRATOMICON_NODE_TEST_TIMEOUT_MS:-60000} tests/*.test.mjs"

    if [[ "$IS_WINDOWS_HOST" == "true" ]]; then
        echo "Running ${mode_lower} verification (parallel tracks: Static/Scripts + Node)..."
        _VERIFY_ACTIVE_PIDS=()
        (
            set -euo pipefail
            t0="$(now_ms)"
            echo "[${mode_label} 1/2] Repository rules, shell syntax, tsc, and Python script tests..."
            run_python_rules_check
            run_strat_plugin_check
            run_shell_syntax_check
            run_js_typecheck
            run_python_script_tests
            elapsed_ms=$(( $(now_ms) - t0 ))
            echo "$elapsed_ms" > "$static_time"
            echo "  -> OK ($((elapsed_ms / 1000))s)"
        ) >"$static_log" 2>&1 &
        static_pid=$!
        _VERIFY_ACTIVE_PIDS+=("$static_pid")
        (
            set -euo pipefail
            t0="$(now_ms)"
            echo "[${mode_label} 2/2] Node UI, adapter, and package parity tests..."
            run_node_tests
            elapsed_ms=$(( $(now_ms) - t0 ))
            echo "$elapsed_ms" > "$node_time"
            echo "  -> OK ($((elapsed_ms / 1000))s)"
        ) >"$node_log" 2>&1 &
        node_pid=$!
        _VERIFY_ACTIVE_PIDS+=("$node_pid")

        local static_rc=0 node_rc=0
        wait "$static_pid" || static_rc=$?
        _verify_remove_active_pid "$static_pid"
        wait "$node_pid" || node_rc=$?
        _verify_remove_active_pid "$node_pid"

        static_ms="$(read_track_ms "$static_time")"
        node_ms="$(read_track_ms "$node_time")"

        print_track_summary "Static/Scripts" "$static_rc" "$static_log" "${static_repro} && ${script_repro}"
        print_track_summary "Node" "$node_rc" "$node_log" "$node_repro"
        rm -rf "$_VERIFY_LOG_DIR"
        _VERIFY_LOG_DIR=""
        local total_ms=$(( $(now_ms) - TOTAL_START_MS ))
        if [[ "$TIMING_MODE" == "true" ]]; then
            echo "Timing: pack=$(format_ms "$pack_ms") static_scripts=$(format_ms "$static_ms") node=$(format_ms "$node_ms") total=$(format_ms "$total_ms")"
        fi
        if ((static_rc != 0 || node_rc != 0)); then
            echo "${mode_label} verification failed in $((total_ms / 1000))s (Static/Scripts exit=${static_rc}, Node exit=${node_rc})." >&2
            return 1
        fi
    else
        echo "Running ${mode_lower} verification (parallel tracks: Static + Scripts + Node)..."
        _VERIFY_ACTIVE_PIDS=()
        (
            set -euo pipefail
            t0="$(now_ms)"
            echo "[${mode_label} 1/3] Repository rules, shell syntax, and static JS type check..."
            run_python_rules_check
            run_strat_plugin_check
            run_shell_syntax_check
            run_js_typecheck
            elapsed_ms=$(( $(now_ms) - t0 ))
            echo "$elapsed_ms" > "$static_time"
            echo "  -> OK ($((elapsed_ms / 1000))s)"
        ) >"$static_log" 2>&1 &
        static_pid=$!
        _VERIFY_ACTIVE_PIDS+=("$static_pid")
        (
            set -euo pipefail
            t0="$(now_ms)"
            echo "[${mode_label} 2/3] Python script tests..."
            run_python_script_tests
            elapsed_ms=$(( $(now_ms) - t0 ))
            echo "$elapsed_ms" > "$script_time"
            echo "  -> OK ($((elapsed_ms / 1000))s)"
        ) >"$script_log" 2>&1 &
        script_pid=$!
        _VERIFY_ACTIVE_PIDS+=("$script_pid")
        (
            set -euo pipefail
            t0="$(now_ms)"
            echo "[${mode_label} 3/3] Node UI, adapter, and package parity tests..."
            run_node_tests
            elapsed_ms=$(( $(now_ms) - t0 ))
            echo "$elapsed_ms" > "$node_time"
            echo "  -> OK ($((elapsed_ms / 1000))s)"
        ) >"$node_log" 2>&1 &
        node_pid=$!
        _VERIFY_ACTIVE_PIDS+=("$node_pid")

        local static_rc=0 script_rc=0 node_rc=0
        wait "$static_pid" || static_rc=$?
        _verify_remove_active_pid "$static_pid"
        wait "$script_pid" || script_rc=$?
        _verify_remove_active_pid "$script_pid"
        wait "$node_pid" || node_rc=$?
        _verify_remove_active_pid "$node_pid"

        static_ms="$(read_track_ms "$static_time")"
        script_ms="$(read_track_ms "$script_time")"
        node_ms="$(read_track_ms "$node_time")"

        print_track_summary "Static" "$static_rc" "$static_log" "$static_repro"
        print_track_summary "Scripts" "$script_rc" "$script_log" "$script_repro"
        print_track_summary "Node" "$node_rc" "$node_log" "$node_repro"
        rm -rf "$_VERIFY_LOG_DIR"
        _VERIFY_LOG_DIR=""
        local total_ms=$(( $(now_ms) - TOTAL_START_MS ))
        if [[ "$TIMING_MODE" == "true" ]]; then
            echo "Timing: pack=$(format_ms "$pack_ms") static=$(format_ms "$static_ms") scripts=$(format_ms "$script_ms") node=$(format_ms "$node_ms") total=$(format_ms "$total_ms")"
        fi
        if ((static_rc != 0 || script_rc != 0 || node_rc != 0)); then
            echo "${mode_label} verification failed in $((total_ms / 1000))s (Static exit=${static_rc}, Scripts exit=${script_rc}, Node exit=${node_rc})." >&2
            return 1
        fi
    fi
}

if [[ "$HAS_SCOPED_TARGETS" == "true" ]]; then
    run_scoped_verification
    exit 0
fi

if [[ "$FAST_MODE" == "true" ]]; then
    if [[ "$SERIAL_MODE" == "true" ]]; then
        TOTAL_STEPS=6
        run_step "Checking repository rules and hygiene" "python3 -B scripts/check-rules.py" "rules" run_python_rules_check
        run_step "Checking plugin via strat-plugin CLI (if available)" "strat-plugin check ." "strat_check" run_strat_plugin_check
        run_step "Checking shell syntax" "bash -n scripts/*.sh" "shell" run_shell_syntax_check
        run_step "Running Node tests" "node --test --test-force-exit --test-timeout=${STRATOMICON_NODE_TEST_TIMEOUT_MS:-60000} tests/*.test.mjs" "node" run_node_tests
        run_step "Running Python script tests" "python3 -B scripts/_run-script-tests.py" "scripts" run_python_script_tests
        run_step "Running static JSDoc/TypeScript check" "tsc --noEmit -p jsconfig.json" "tsc" run_js_typecheck
        total_ms=$(( $(now_ms) - TOTAL_START_MS ))
        if [[ "$TIMING_MODE" == "true" ]]; then
            echo "Timing: ${SERIAL_TIMING_PARTS[*]} total=$(format_ms "$total_ms")"
        fi
        echo "Fast verification passed in $((total_ms / 1000))s."
    else
        run_parallel_suite "Fast" "fast" "false"
        total_ms=$(( $(now_ms) - TOTAL_START_MS ))
        echo "Fast verification passed in $((total_ms / 1000))s."
    fi
    exit 0
fi

# Pre-warm cached probes before evaluating stamps or spawning parallel tracks.
require_python_cmd
ensure_tsc_resolved || true

if check_verify_stamp; then
    exit 0
fi

if [[ -z "$PRE_VERIFY_STAMP_HASH" && ( "$IS_CI_ENV" != "true" || "$IF_DIRTY_MODE" == "true" ) ]] && command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    PRE_VERIFY_STAMP_HASH="$(compute_workspace_stamp 2>/dev/null || true)"
fi

if [[ "$SERIAL_MODE" == "true" ]]; then
    TOTAL_STEPS=7
    run_step "Checking repository rules and hygiene" "python3 -B scripts/check-rules.py" "rules" run_python_rules_check
    run_step "Checking plugin via strat-plugin CLI (if available)" "strat-plugin check ." "strat_check" run_strat_plugin_check
    run_step "Checking shell syntax" "bash -n scripts/*.sh" "shell" run_shell_syntax_check
    run_step "Building deterministic .nomp package" "bash scripts/pack-plugin.sh" "pack" run_pack_plugin
    run_step "Running Node UI, adapter, and package parity tests" "node --test --test-force-exit --test-timeout=${STRATOMICON_NODE_TEST_TIMEOUT_MS:-60000} tests/*.test.mjs" "node" run_node_tests
    run_step "Running Python script tests" "python3 -B scripts/_run-script-tests.py" "scripts" run_python_script_tests
    run_step "Running static JSDoc/TypeScript check" "tsc --noEmit -p jsconfig.json" "tsc" run_js_typecheck
    write_verify_stamp
    total_ms=$(( $(now_ms) - TOTAL_START_MS ))
    if [[ "$TIMING_MODE" == "true" ]]; then
        echo "Timing: ${SERIAL_TIMING_PARTS[*]} total=$(format_ms "$total_ms")"
    fi
    echo "All verification gates passed in $((total_ms / 1000))s."
    exit 0
fi

run_parallel_suite "Full" "full" "true"
write_verify_stamp
total_ms=$(( $(now_ms) - TOTAL_START_MS ))
echo "All verification gates passed in $((total_ms / 1000))s."
