#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

set -euo pipefail

# Unified verification gate runner for stratomicon-files.
# Usage:
#   scripts/verify.sh [options]
#   --fast                Run fast inner-loop checks (rules, shell syntax, Node tests, script tests, tsc).
#   --require-tsc         Fail when an active tsc binary is unavailable (default).
#   --allow-missing-tsc   Allow skipping static JS type check when tsc is unavailable (non-CI local runs only).
#   -h, --help            Show usage help and exit.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

FAST_MODE=false
REQUIRE_TSC=true
ALLOW_MISSING_TSC=false

print_usage() {
    cat <<'EOF'
Usage: scripts/verify.sh [options]

Modes:
  (default)             Run full verification gates (rules, shell syntax, .nomp pack, Node tests, script tests, tsc).
  --fast                Run fast inner-loop checks (rules, shell syntax, Node tests, script tests, tsc).

Modifiers:
  --require-tsc         Fail when an active tsc binary is unavailable (default).
  --allow-missing-tsc   Allow skipping static JS type check when tsc is unavailable (non-CI local runs only).
  -h, --help            Show this help text and exit.

Environment:
  CI=true|1                           Enforce strict tsc check (cannot combine with --allow-missing-tsc).
  STRATOMICON_NODE_TEST_TIMEOUT_MS    Per-test Node timeout in ms (default: 60000).
EOF
}

while (($# > 0)); do
    case "$1" in
        --fast)
            FAST_MODE=true
            ;;
        --require-tsc)
            REQUIRE_TSC=true
            ALLOW_MISSING_TSC=false
            ;;
        --allow-missing-tsc)
            ALLOW_MISSING_TSC=true
            REQUIRE_TSC=false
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

if [[ "$ALLOW_MISSING_TSC" == "true" && ( "${CI:-}" == "true" || "${CI:-}" == "1" ) ]]; then
    echo "Cannot combine --allow-missing-tsc with CI." >&2
    exit 2
fi

PYTHON_CMD=()
resolve_python_cmd() {
    if ((${#PYTHON_CMD[@]} > 0)); then
        return 0
    fi
    local probe='import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)'
    case "$(uname -s)" in
        MINGW*|MSYS*|CYGWIN*)
            if command -v python >/dev/null 2>&1 && python -c "$probe" >/dev/null 2>&1; then
                PYTHON_CMD=(python)
                return 0
            fi
            ;;
    esac
    if command -v python3 >/dev/null 2>&1 && python3 -c "$probe" >/dev/null 2>&1; then
        PYTHON_CMD=(python3)
    elif command -v python >/dev/null 2>&1 && python -c "$probe" >/dev/null 2>&1; then
        PYTHON_CMD=(python)
    elif command -v py >/dev/null 2>&1 && py -3 -c "$probe" >/dev/null 2>&1; then
        PYTHON_CMD=(py -3)
    else
        echo "Python 3.9+ is required to run verification scripts." >&2
        return 1
    fi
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

run_rules_and_shell_checks() {
    resolve_python_cmd
    "${PYTHON_CMD[@]}" -B scripts/check-rules.py
    shopt -s nullglob
    local shell_scripts=(scripts/*.sh)
    shopt -u nullglob
    if ((${#shell_scripts[@]} == 0)); then
        echo "No shell scripts found under scripts/." >&2
        return 1
    fi
    local script_path
    for script_path in "${shell_scripts[@]}"; do
        "${BASH:-bash}" -n "$script_path"
    done
}

run_node_tests() {
    if ! command -v node >/dev/null 2>&1 || ! node --version >/dev/null 2>&1; then
        echo "Node.js is required to run plugin tests." >&2
        return 1
    fi
    local timeout_ms="${STRATOMICON_NODE_TEST_TIMEOUT_MS:-60000}"
    if [[ ! "$timeout_ms" =~ ^[1-9][0-9]*$ ]]; then
        echo "STRATOMICON_NODE_TEST_TIMEOUT_MS must be a positive integer, got: ${timeout_ms}" >&2
        return 2
    fi
    local bash_for_tests=""
    bash_for_tests="$(resolve_bash_for_child_env)"
    if [[ -n "$bash_for_tests" ]]; then
        STRATOMICON_BASH="$bash_for_tests" node --test --test-force-exit --test-timeout="$timeout_ms" tests/*.test.mjs
    else
        node --test --test-force-exit --test-timeout="$timeout_ms" tests/*.test.mjs
    fi
}

run_script_tests() {
    resolve_python_cmd
    local bash_for_tests=""
    bash_for_tests="$(resolve_bash_for_child_env)"
    if [[ -n "$bash_for_tests" ]]; then
        STRATOMICON_BASH="$bash_for_tests" "${PYTHON_CMD[@]}" -B -m unittest discover -s tests/scripts -p "test_*.py"
    else
        "${PYTHON_CMD[@]}" -B -m unittest discover -s tests/scripts -p "test_*.py"
    fi
}

run_js_typecheck() {
    if [[ ! -f jsconfig.json ]]; then
        echo "Skipping static JS type check (jsconfig.json not found)."
        return 0
    fi
    local tsc_bin=""
    if command -v tsc >/dev/null 2>&1 && tsc --version >/dev/null 2>&1; then
        tsc_bin="tsc"
    elif command -v tsc.cmd >/dev/null 2>&1 && tsc.cmd --version >/dev/null 2>&1; then
        tsc_bin="tsc.cmd"
    fi
    if [[ -z "$tsc_bin" ]]; then
        if [[ "$REQUIRE_TSC" == "true" ]]; then
            echo "Static JS type check requires an active tsc binary. Install TypeScript globally via npm (or pass --allow-missing-tsc for non-CI local runs)." >&2
            return 1
        fi
        echo "WARNING: Skipping static JS type check (active tsc binary not available)." >&2
        return 0
    fi
    "$tsc_bin" --noEmit -p jsconfig.json
}

if [[ "$FAST_MODE" == "true" ]]; then
    echo "[1/4] Checking repository rules, hygiene, and shell syntax..."
    run_rules_and_shell_checks
    echo "[2/4] Running Node tests..."
    run_node_tests
    echo "[3/4] Running Python script tests..."
    run_script_tests
    echo "[4/4] Running static JSDoc/TypeScript check..."
    run_js_typecheck
    echo "Fast verification passed."
    exit 0
fi

echo "[1/5] Checking repository rules, hygiene, and shell syntax..."
run_rules_and_shell_checks

echo "[2/5] Building deterministic .nomp package..."
"${BASH:-bash}" scripts/pack-plugin.sh

echo "[3/5] Running Node UI, adapter, and package parity tests..."
run_node_tests

echo "[4/5] Running Python script tests..."
run_script_tests

echo "[5/5] Running static JSDoc/TypeScript check..."
run_js_typecheck

echo "All verification gates passed."
