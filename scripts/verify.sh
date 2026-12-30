#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

set -euo pipefail

# Unified verification gate runner for stratomicon-files.
# Uses scripts/impact-scope.py for deterministic automated scoped verification (--changed,
# --since, --staged, --mode task|merge) and supports full pre-push (--push) and CI (--full)
# gates with quiet failure-only output by default and cross-commit stamp reuse.
# Run `scripts/verify.sh --help` for all options.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

FAST_MODE=false
FULL_MODE=false
PUSH_MODE=false
REQUIRE_TSC=true
ALLOW_MISSING_TSC=false
CHANGED_MODE=false
STAGED_MODE=false
SINCE_REF=""
SCOPE_MODE="task"
EXPLAIN_SCOPE=false
QUIET_MODE=true
SERIAL_MODE=false
IF_DIRTY_MODE=false

IS_WINDOWS_HOST=false
DEFAULT_RULES_TIMEOUT_SECS=60
DEFAULT_PACK_TIMEOUT_SECS=60
DEFAULT_SCRIPT_TESTS_TIMEOUT_SECS=120
DEFAULT_NODE_SUITE_TIMEOUT_SECS=120
case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
        IS_WINDOWS_HOST=true
        DEFAULT_RULES_TIMEOUT_SECS=120
        DEFAULT_PACK_TIMEOUT_SECS=120
        DEFAULT_SCRIPT_TESTS_TIMEOUT_SECS=420
        DEFAULT_NODE_SUITE_TIMEOUT_SECS=240
        ;;
esac
if [[ "${CI:-}" == "true" || "${CI:-}" == "1" ]]; then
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
  --mode <task|merge>   Scoped verification depth (task=inner loop, merge=pre-commit merge cluster;
                        implies --changed).
  --explain-scope       Print the resolved scripts/impact-scope.py cluster and exit without running tests.

Modifiers:
  --verbose             Show full passing test output instead of quiet failure-only summaries.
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

if [[ "$MODE_EXPLICIT" == "true" || "$EXPLAIN_SCOPE" == "true" ]]; then
    CHANGED_MODE=true
fi

HAS_SCOPED_TARGETS=false
if [[ "$CHANGED_MODE" == "true" ]]; then
    HAS_SCOPED_TARGETS=true
fi

if [[ "$FAST_MODE" == "true" && ( "$FULL_MODE" == "true" || "$PUSH_MODE" == "true" || "$IF_DIRTY_MODE" == "true" || "$HAS_SCOPED_TARGETS" == "true" ) ]]; then
    echo "Cannot combine --fast with --full, --push, --if-dirty, or scoped flags." >&2
    exit 2
fi

if [[ "$HAS_SCOPED_TARGETS" == "true" && ( "$FULL_MODE" == "true" || "$PUSH_MODE" == "true" || "$IF_DIRTY_MODE" == "true" ) ]]; then
    echo "Cannot combine scoped flags (--changed/--since/--staged/--mode/--explain-scope) with --full, --push, or --if-dirty." >&2
    exit 2
fi

if [[ "$ALLOW_MISSING_TSC" == "true" && ( "$FULL_MODE" == "true" || "${CI:-}" == "true" || "${CI:-}" == "1" ) ]]; then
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

list_child_pids() {
    local parent_pid="$1"
    if command -v pgrep >/dev/null 2>&1; then
        pgrep -P "$parent_pid" 2>/dev/null || true
        return 0
    fi
    if command -v ps >/dev/null 2>&1; then
        ps -o pid=,ppid= 2>/dev/null | awk -v parent="$parent_pid" '$2 == parent { print $1 }' || true
    fi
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

PYTHON_CMD=()
resolve_python_cmd() {
    if ((${#PYTHON_CMD[@]} > 0)); then
        return 0
    fi
    local probe='import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)'
    case "$(uname -s)" in
        MINGW*|MSYS*|CYGWIN*)
            if command -v python >/dev/null 2>&1 && python -B -c "$probe" >/dev/null 2>&1; then
                PYTHON_CMD=(python -B)
                return 0
            fi
            ;;
    esac
    if command -v python3 >/dev/null 2>&1 && python3 -B -c "$probe" >/dev/null 2>&1; then
        PYTHON_CMD=(python3 -B)
    elif command -v python >/dev/null 2>&1 && python -B -c "$probe" >/dev/null 2>&1; then
        PYTHON_CMD=(python -B)
    elif command -v py >/dev/null 2>&1 && py -3 -B -c "$probe" >/dev/null 2>&1; then
        PYTHON_CMD=(py -3 -B)
    else
        echo "Python 3.9+ is required to run verification scripts." >&2
        return 1
    fi
}

require_node() {
    if ! command -v node >/dev/null 2>&1 || ! node --version >/dev/null 2>&1; then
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
    case "$(uname -s)" in
        MINGW*|MSYS*|CYGWIN*)
            echo "2"
            return 0
            ;;
    esac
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
    case "$(uname -s)" in
        MINGW*|MSYS*|CYGWIN*)
            if command -v cygpath >/dev/null 2>&1; then
                local win_path
                win_path="$(cygpath -w "$candidate" | tr -d '\r')"
                if [[ "$win_path" != *.exe && "$win_path" != *.EXE && -f "${win_path}.exe" ]]; then
                    win_path="${win_path}.exe"
                fi
                printf '%s\n' "$win_path"
                return 0
            fi
            ;;
    esac
    printf '%s\n' "$candidate"
}

resolve_primary_repo_root() {
    local dot_git="${ROOT_DIR}/.git"
    if [[ -f "${dot_git}" && ! -L "${dot_git}" ]]; then
        local git_dir_line
        git_dir_line="$(sed -n 's/^[Gg][Ii][Tt][Dd][Ii][Rr]:[[:space:]]*//p' "${dot_git}" | head -n 1 | tr -d '\r')"
        if [[ -n "${git_dir_line}" ]]; then
            local resolved_git_dir
            if [[ "${git_dir_line}" == /* || "${git_dir_line}" =~ ^[A-Za-z]:[\\/] ]]; then
                resolved_git_dir="${git_dir_line}"
            else
                resolved_git_dir="${ROOT_DIR}/${git_dir_line}"
            fi
            if [[ -f "${resolved_git_dir}/commondir" ]]; then
                local common_rel
                common_rel="$(head -n 1 "${resolved_git_dir}/commondir" | tr -d '\r')"
                if [[ -n "${common_rel}" && -d "${resolved_git_dir}/${common_rel}" ]]; then
                    local common_dir
                    common_dir="$(cd "${resolved_git_dir}/${common_rel}" && pwd)"
                    dirname "${common_dir}"
                    return 0
                fi
            fi
        fi
    fi
    return 1
}

resolve_strat_plugin_bin() {
    if [[ "${STRAT_PLUGIN_BIN:-}" == "none" ]]; then
        return 1
    fi
    if [[ -n "${STRAT_PLUGIN_BIN:-}" ]]; then
        printf '%s\n' "${STRAT_PLUGIN_BIN}"
        return 0
    fi
    local bin_ext=""
    if [[ "$IS_WINDOWS_HOST" == "true" ]]; then
        bin_ext=".exe"
    fi
    local candidates=()
    local from_path=""
    if from_path="$(command -v "strat-plugin${bin_ext}" 2>/dev/null || true)" && [[ -n "${from_path}" ]]; then
        candidates+=("${from_path}")
    fi
    local search_roots=("$(dirname "${ROOT_DIR}")")
    local primary_root=""
    if primary_root="$(resolve_primary_repo_root 2>/dev/null || true)" && [[ -n "${primary_root}" ]]; then
        search_roots+=("$(dirname "${primary_root}")")
    fi
    search_roots+=("$(dirname "$(dirname "${ROOT_DIR}")")")
    local parent_dir
    for parent_dir in "${search_roots[@]}"; do
        local stratomicon_root="${parent_dir}/stratomicon"
        if [[ -d "${stratomicon_root}" ]]; then
            candidates+=(
                "${stratomicon_root}/build/cargo/release/strat-plugin${bin_ext}"
                "${stratomicon_root}/build/cargo/debug/strat-plugin${bin_ext}"
                "${stratomicon_root}/target/release/strat-plugin${bin_ext}"
                "${stratomicon_root}/target/debug/strat-plugin${bin_ext}"
            )
        fi
    done
    local candidate
    for candidate in "${candidates[@]}"; do
        if [[ -x "${candidate}" && ! -d "${candidate}" ]]; then
            printf '%s\n' "${candidate}"
            return 0
        fi
    done
    return 1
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
    if ! strat_bin="$(resolve_strat_plugin_bin)"; then
        return 0
    fi
    local target_dir="${ROOT_DIR}"
    if [[ "$IS_WINDOWS_HOST" == "true" ]] && command -v cygpath >/dev/null 2>&1; then
        target_dir="$(cygpath -w "${ROOT_DIR}" | tr -d '\r')"
    fi
    run_with_timeout "$RULES_TIMEOUT_SECS" "${strat_bin}" check "${target_dir}"
}

run_python_rules_check() {
    resolve_python_cmd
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
    local script_path
    for script_path in "${shell_scripts[@]}"; do
        run_with_timeout "$RULES_TIMEOUT_SECS" "${BASH:-bash}" -n "$script_path"
    done
}

run_pack_plugin() {
    run_with_timeout "$PACK_TIMEOUT_SECS" "${BASH:-bash}" scripts/pack-plugin.sh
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
    local bash_for_tests=""
    bash_for_tests="$(resolve_bash_for_child_env)"
    if [[ -n "$bash_for_tests" ]]; then
        STRATOMICON_BASH="$bash_for_tests" run_with_timeout "$NODE_SUITE_TIMEOUT_SECS" node --test --test-force-exit --test-concurrency="$concurrency" --test-timeout="$timeout_ms" "${reporter_args[@]}" "${test_files[@]}"
    else
        run_with_timeout "$NODE_SUITE_TIMEOUT_SECS" node --test --test-force-exit --test-concurrency="$concurrency" --test-timeout="$timeout_ms" "${reporter_args[@]}" "${test_files[@]}"
    fi
}

run_python_script_tests() {
    resolve_python_cmd
    local workers="${STRATOMICON_SCRIPT_TEST_WORKERS:-$(default_script_test_workers)}"
    if [[ ! "$workers" =~ ^[1-9][0-9]*$ ]]; then
        echo "STRATOMICON_SCRIPT_TEST_WORKERS must be a positive integer, got: ${workers}" >&2
        return 2
    fi
    if [[ "$SERIAL_MODE" == "true" ]]; then
        workers=1
    fi
    local quiet_flag="1"
    if [[ "$QUIET_MODE" != "true" ]]; then
        quiet_flag="0"
    fi
    local bash_for_tests=""
    bash_for_tests="$(resolve_bash_for_child_env)"
    local test_targets=("$@")
    local runner_code
    runner_code='
import concurrent.futures, io, os, pathlib, signal, subprocess, sys, threading, time, unittest

sys.dont_write_bytecode = True
workers = max(1, int(sys.argv[1]))
quiet = sys.argv[2] == "1"
target_args = list(dict.fromkeys(sys.argv[3:]))
start_dir = pathlib.Path("tests/scripts")
if target_args:
    suite = unittest.TestSuite()
    for raw_target in target_args:
        target_path = pathlib.Path(raw_target)
        if not target_path.is_file():
            sys.stderr.write(f"Script test target not found: {raw_target}\n")
            raise SystemExit(1)
        loader = unittest.TestLoader()
        suite.addTests(loader.discover(str(target_path.parent), pattern=target_path.name, top_level_dir=str(start_dir)))
else:
    suite = unittest.defaultTestLoader.discover(str(start_dir), pattern="test_*.py")

test_ids = []
has_load_error = False

def collect_ids(node):
    global has_load_error
    if isinstance(node, unittest.TestSuite):
        for child in node:
            collect_ids(child)
        return
    if type(node).__name__ == "_FailedTest":
        has_load_error = True
    test_ids.append(node.id())

collect_ids(suite)
if not test_ids:
    sys.stderr.write("No script tests found under tests/scripts.\n")
    raise SystemExit(1)

started = time.monotonic()
if has_load_error or workers == 1 or len(test_ids) <= 1:
    buf = io.StringIO()
    result = unittest.TextTestRunner(stream=buf, verbosity=1 if quiet else 2).run(suite)
    elapsed = time.monotonic() - started
    if not result.wasSuccessful():
        sys.stderr.write(buf.getvalue())
        raise SystemExit(1)
    if not quiet:
        sys.stdout.write(buf.getvalue())
    print(f"Ran {len(test_ids)} script test(s) across 1 worker(s) in {elapsed:.2f}s.")
    raise SystemExit(0)

shard_count = min(workers, len(test_ids))
shards = [[] for _ in range(shard_count)]
for index, test_id in enumerate(test_ids):
    shards[index % shard_count].append(test_id)

active_lock = threading.Lock()
active_procs = set()

def signal_proc(proc, sig):
    if os.name == "posix":
        try:
            os.killpg(proc.pid, sig)
            return
        except OSError:
            pass
    try:
        if sig == signal.SIGTERM:
            proc.terminate()
        else:
            proc.kill()
    except OSError:
        pass

def terminate_active():
    with active_lock:
        snapshot = list(active_procs)
    for proc in snapshot:
        signal_proc(proc, signal.SIGTERM)
    deadline = time.monotonic() + 0.5
    for proc in snapshot:
        remaining = max(0.0, deadline - time.monotonic())
        try:
            proc.wait(timeout=remaining)
        except subprocess.TimeoutExpired:
            kill_sig = getattr(signal, "SIGKILL", signal.SIGTERM)
            signal_proc(proc, kill_sig)
            try:
                proc.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                pass
        except OSError:
            pass

def on_signal(signum, _frame):
    terminate_active()
    raise SystemExit(128 + signum)

for sig_name in ("SIGINT", "SIGTERM"):
    sig = getattr(signal, sig_name, None)
    if sig is not None:
        signal.signal(sig, on_signal)

def run_shard(shard_ids):
    env = os.environ.copy()
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    existing_pythonpath = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = (
        f"{start_dir.resolve()}{os.pathsep}{existing_pythonpath}"
        if existing_pythonpath
        else str(start_dir.resolve())
    )
    cmd = [sys.executable, "-B", "-m", "unittest"]
    if not quiet:
        cmd.append("-v")
    cmd.extend(shard_ids)
    popen_kwargs = {}
    if os.name == "posix":
        popen_kwargs["start_new_session"] = True
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        **popen_kwargs,
    )
    with active_lock:
        active_procs.add(proc)
    try:
        output, _ = proc.communicate()
        return proc.returncode, output
    finally:
        with active_lock:
            active_procs.discard(proc)

failures = []
outputs = []
try:
    with concurrent.futures.ThreadPoolExecutor(max_workers=shard_count) as pool:
        for returncode, output in pool.map(run_shard, shards):
            if returncode != 0:
                failures.append(output)
            elif not quiet:
                outputs.append(output)
finally:
    terminate_active()

elapsed = time.monotonic() - started
if failures:
    for output in failures:
        sys.stderr.write(output)
    raise SystemExit(1)
if not quiet:
    for output in outputs:
        sys.stdout.write(output)
print(f"Ran {len(test_ids)} script test(s) across {shard_count} worker(s) in {elapsed:.2f}s.")
'
    if [[ -n "$bash_for_tests" ]]; then
        PYTHONDONTWRITEBYTECODE=1 STRATOMICON_BASH="$bash_for_tests" run_with_timeout "$SCRIPT_TESTS_TIMEOUT_SECS" "${PYTHON_CMD[@]}" -c "$runner_code" "$workers" "$quiet_flag" "${test_targets[@]}"
    else
        PYTHONDONTWRITEBYTECODE=1 run_with_timeout "$SCRIPT_TESTS_TIMEOUT_SECS" "${PYTHON_CMD[@]}" -c "$runner_code" "$workers" "$quiet_flag" "${test_targets[@]}"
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
        if [[ "$FULL_MODE" == "true" || "${CI:-}" == "true" || "${CI:-}" == "1" ]]; then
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
    resolve_python_cmd
    "${PYTHON_CMD[@]}" - <<'PY'
import hashlib, os, pathlib, stat, subprocess, sys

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

h = hashlib.sha256()
h.update(b"tree-v2\n")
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
    if [[ ! "$saved_line" =~ ^v2:full=([01]):tsc=([01]):([0-9a-f]{64})$ ]]; then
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
    if ! printf 'v2:full=%s:tsc=%s:%s\n' "$full_bit" "$tsc_bit" "$post_hash" > "$tmp_stamp" \
        || ! mv -f "$tmp_stamp" "$VERIFY_STAMP_FILE"; then
        rm -f "$tmp_stamp"
        return 1
    fi
}

print_track_summary() {
    local title="$1"
    local rc="$2"
    local log_file="$3"
    if ((rc != 0)); then
        echo "=== FAILED TRACK: ${title} (exit ${rc}) ===" >&2
        if [[ -f "$log_file" ]]; then
            cat "$log_file" >&2
        else
            echo "(track log unavailable: ${log_file})" >&2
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

run_scoped_verification() {
    local start_sec=$SECONDS
    resolve_python_cmd
    if [[ ! -f scripts/impact-scope.py ]]; then
        echo "Missing scripts/impact-scope.py required for scoped verification." >&2
        return 1
    fi

    local scope_args=(--mode "$SCOPE_MODE")
    if [[ "$CHANGED_MODE" == "true" ]]; then
        scope_args+=(--changed)
    fi
    if [[ -n "$SINCE_REF" ]]; then
        scope_args+=(--since "$SINCE_REF")
    fi
    if [[ "$STAGED_MODE" == "true" ]]; then
        scope_args+=(--staged)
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
        if [[ "$STAGED_MODE" == "true" && -n "$SINCE_REF" ]]; then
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

    if [[ "$run_tsc" == "true" ]]; then
        ensure_tsc_resolved || true
    fi

    # Build fresh deterministic .nomp archive before launching parallel Node tests so package_parity sees it.
    if [[ "$pack_plugin" == "true" ]]; then
        echo "[scope] Building deterministic .nomp package..."
        run_pack_plugin
    fi

    run_scoped_static_checks() {
        if [[ "$check_full_rules" == "true" ]]; then
            echo "[scope] Running full repository rules check..."
            run_python_rules_check
        elif ((${#rule_paths[@]} > 0)); then
            echo "[scope] Checking rules for ${#rule_paths[@]} path(s)..."
            run_python_rules_check --paths "${rule_paths[@]}"
        fi
        run_strat_plugin_check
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
    if [[ "$check_full_rules" == "true" || "$run_tsc" == "true" ]] || ((${#rule_paths[@]} > 0 || ${#shell_checks[@]} > 0)); then
        has_static=true
    fi
    local has_dynamic=false
    if ((${#script_tests[@]} > 0 || ${#js_tests[@]} > 0)); then
        has_dynamic=true
    fi

    if [[ "$has_static" == "true" && "$has_dynamic" == "true" && "$SERIAL_MODE" != "true" && "$IS_WINDOWS_HOST" != "true" ]]; then
        local scope_log_dir
        scope_log_dir="$(mktemp -d "${TMPDIR:-/tmp}/stratomicon-files-scope-XXXXXX")"
        local static_log="${scope_log_dir}/static.log"
        local dynamic_log="${scope_log_dir}/dynamic.log"
        local static_pid="" dynamic_pid=""
        cleanup_scoped_parallel() {
            kill_process_tree "${static_pid:-}"
            kill_process_tree "${dynamic_pid:-}"
            if [[ -n "${scope_log_dir:-}" && -d "$scope_log_dir" ]]; then
                rm -rf "$scope_log_dir"
            fi
        }
        on_scoped_parallel_signal() {
            local exit_code="$1"
            trap - EXIT INT TERM
            cleanup_scoped_parallel
            exit "$exit_code"
        }
        trap cleanup_scoped_parallel EXIT
        trap 'on_scoped_parallel_signal 130' INT
        trap 'on_scoped_parallel_signal 143' TERM

        (
            set -euo pipefail
            run_scoped_static_checks
        ) >"$static_log" 2>&1 &
        static_pid=$!
        (
            set -euo pipefail
            run_scoped_dynamic_tests
        ) >"$dynamic_log" 2>&1 &
        dynamic_pid=$!

        local static_rc=0 dynamic_rc=0
        wait "$static_pid" || static_rc=$?
        static_pid=""
        wait "$dynamic_pid" || dynamic_rc=$?
        dynamic_pid=""

        print_track_summary "Static" "$static_rc" "$static_log"
        print_track_summary "Tests" "$dynamic_rc" "$dynamic_log"
        trap - EXIT INT TERM
        rm -rf "$scope_log_dir"
        if ((static_rc != 0 || dynamic_rc != 0)); then
            echo "Scoped verification failed in $((SECONDS - start_sec))s (Static exit=${static_rc}, Tests exit=${dynamic_rc})." >&2
            return 1
        fi
    else
        if [[ "$has_static" == "true" ]]; then
            run_scoped_static_checks
        fi
        if [[ "$has_dynamic" == "true" ]]; then
            run_scoped_dynamic_tests
        fi
    fi

    echo "Scoped verification passed in $((SECONDS - start_sec))s."
}

CURRENT_STEP=0
TOTAL_STEPS=0
TOTAL_START=$SECONDS

run_step() {
    local label="$1"
    shift
    CURRENT_STEP=$((CURRENT_STEP + 1))
    echo "[${CURRENT_STEP}/${TOTAL_STEPS}] ${label}..."
    local step_start=$SECONDS
    "$@"
    local elapsed=$((SECONDS - step_start))
    echo "  -> OK (${elapsed}s)"
}

run_parallel_suite() {
    local mode_label="$1"
    local mode_lower="$2"
    local include_pack="$3"

    resolve_python_cmd
    ensure_tsc_resolved || true

    if [[ "$include_pack" == "true" ]]; then
        echo "[${mode_label}] Building deterministic .nomp package..."
        local pack_start=$SECONDS
        run_pack_plugin
        echo "  -> OK ($((SECONDS - pack_start))s)"
    fi

    local log_dir
    log_dir="$(mktemp -d "${TMPDIR:-/tmp}/stratomicon-files-verify-XXXXXX")"
    local static_log="${log_dir}/static.log"
    local script_log="${log_dir}/scripts.log"
    local node_log="${log_dir}/node.log"
    local static_pid="" script_pid="" node_pid=""

    cleanup_parallel_verify() {
        kill_process_tree "${static_pid:-}"
        kill_process_tree "${script_pid:-}"
        kill_process_tree "${node_pid:-}"
        if [[ -n "${log_dir:-}" && -d "$log_dir" ]]; then
            rm -rf "$log_dir"
        fi
    }
    on_parallel_verify_signal() {
        local exit_code="$1"
        trap - EXIT INT TERM
        cleanup_parallel_verify
        exit "$exit_code"
    }
    trap cleanup_parallel_verify EXIT
    trap 'on_parallel_verify_signal 130' INT
    trap 'on_parallel_verify_signal 143' TERM

    if [[ "$IS_WINDOWS_HOST" == "true" ]]; then
        echo "Running ${mode_lower} verification (parallel tracks: Static/Scripts + Node)..."
        (
            set -euo pipefail
            t0=$SECONDS
            echo "[${mode_label} 1/2] Repository rules, shell syntax, tsc, and Python script tests..."
            run_python_rules_check
            run_strat_plugin_check
            run_shell_syntax_check
            run_js_typecheck
            run_python_script_tests
            echo "  -> OK ($((SECONDS - t0))s)"
        ) >"$static_log" 2>&1 &
        static_pid=$!
        (
            set -euo pipefail
            t0=$SECONDS
            echo "[${mode_label} 2/2] Node UI, adapter, and package parity tests..."
            run_node_tests
            echo "  -> OK ($((SECONDS - t0))s)"
        ) >"$node_log" 2>&1 &
        node_pid=$!

        local static_rc=0 node_rc=0
        wait "$static_pid" || static_rc=$?
        static_pid=""
        wait "$node_pid" || node_rc=$?
        node_pid=""

        print_track_summary "Static/Scripts" "$static_rc" "$static_log"
        print_track_summary "Node" "$node_rc" "$node_log"
        trap - EXIT INT TERM
        rm -rf "$log_dir"
        if ((static_rc != 0 || node_rc != 0)); then
            echo "${mode_label} verification failed in $((SECONDS - TOTAL_START))s (Static/Scripts exit=${static_rc}, Node exit=${node_rc})." >&2
            return 1
        fi
    else
        echo "Running ${mode_lower} verification (parallel tracks: Static + Scripts + Node)..."
        (
            set -euo pipefail
            t0=$SECONDS
            echo "[${mode_label} 1/3] Repository rules, shell syntax, and static JS type check..."
            run_python_rules_check
            run_strat_plugin_check
            run_shell_syntax_check
            run_js_typecheck
            echo "  -> OK ($((SECONDS - t0))s)"
        ) >"$static_log" 2>&1 &
        static_pid=$!
        (
            set -euo pipefail
            t0=$SECONDS
            echo "[${mode_label} 2/3] Python script tests..."
            run_python_script_tests
            echo "  -> OK ($((SECONDS - t0))s)"
        ) >"$script_log" 2>&1 &
        script_pid=$!
        (
            set -euo pipefail
            t0=$SECONDS
            echo "[${mode_label} 3/3] Node UI, adapter, and package parity tests..."
            run_node_tests
            echo "  -> OK ($((SECONDS - t0))s)"
        ) >"$node_log" 2>&1 &
        node_pid=$!

        local static_rc=0 script_rc=0 node_rc=0
        wait "$static_pid" || static_rc=$?
        static_pid=""
        wait "$script_pid" || script_rc=$?
        script_pid=""
        wait "$node_pid" || node_rc=$?
        node_pid=""

        print_track_summary "Static" "$static_rc" "$static_log"
        print_track_summary "Scripts" "$script_rc" "$script_log"
        print_track_summary "Node" "$node_rc" "$node_log"
        trap - EXIT INT TERM
        rm -rf "$log_dir"
        if ((static_rc != 0 || script_rc != 0 || node_rc != 0)); then
            echo "${mode_label} verification failed in $((SECONDS - TOTAL_START))s (Static exit=${static_rc}, Scripts exit=${script_rc}, Node exit=${node_rc})." >&2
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
        run_step "Checking repository rules and hygiene" run_python_rules_check
        run_step "Checking plugin via strat-plugin CLI (if available)" run_strat_plugin_check
        run_step "Checking shell syntax" run_shell_syntax_check
        run_step "Running Node tests" run_node_tests
        run_step "Running Python script tests" run_python_script_tests
        run_step "Running static JSDoc/TypeScript check" run_js_typecheck
        echo "Fast verification passed in $((SECONDS - TOTAL_START))s."
    else
        run_parallel_suite "Fast" "fast" "false"
        echo "Fast verification passed in $((SECONDS - TOTAL_START))s."
    fi
    exit 0
fi

# Pre-warm cached probes before evaluating stamps or spawning parallel tracks.
resolve_python_cmd
ensure_tsc_resolved || true

if check_verify_stamp; then
    exit 0
fi

if [[ -z "$PRE_VERIFY_STAMP_HASH" ]] && command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    PRE_VERIFY_STAMP_HASH="$(compute_workspace_stamp 2>/dev/null || true)"
fi

if [[ "$SERIAL_MODE" == "true" ]]; then
    TOTAL_STEPS=7
    run_step "Checking repository rules and hygiene" run_python_rules_check
    run_step "Checking plugin via strat-plugin CLI (if available)" run_strat_plugin_check
    run_step "Checking shell syntax" run_shell_syntax_check
    run_step "Building deterministic .nomp package" run_pack_plugin
    run_step "Running Node UI, adapter, and package parity tests" run_node_tests
    run_step "Running Python script tests" run_python_script_tests
    run_step "Running static JSDoc/TypeScript check" run_js_typecheck
    write_verify_stamp
    echo "All verification gates passed in $((SECONDS - TOTAL_START))s."
    exit 0
fi

run_parallel_suite "Full" "full" "true"
write_verify_stamp
echo "All verification gates passed in $((SECONDS - TOTAL_START))s."
