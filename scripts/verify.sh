#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

set -euo pipefail

# Unified verification gate runner for stratomicon-files.
# Usage:
#   scripts/verify.sh          Run full verification gates (rules, .nomp packaging, Node tests, script tests, tsc).
#   scripts/verify.sh --fast   Run fast inner-loop checks (rules, Node tests, script tests, tsc).

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

FAST_MODE=false
for arg in "$@"; do
    case "$arg" in
        --fast)
            FAST_MODE=true
            ;;
        *)
            echo "Unknown argument: $arg" >&2
            echo "Usage: scripts/verify.sh [--fast]" >&2
            exit 2
            ;;
    esac
done

run_script_tests() {
    python3 -B -m unittest discover -s tests/scripts -p "test_*.py"
}

run_js_typecheck() {
    if [[ ! -f jsconfig.json ]]; then
        return 0
    fi
    if command -v tsc >/dev/null 2>&1 && tsc --version >/dev/null 2>&1; then
        echo "[extra] Running static JS type check..."
        tsc --noEmit -p jsconfig.json
    else
        echo "[extra] Skipping static JS type check (active tsc binary not available)."
    fi
}

if [[ "$FAST_MODE" == "true" ]]; then
    echo "[1/4] Checking repository rules and hygiene..."
    python3 -B scripts/check-rules.py
    echo "[2/4] Running Node tests..."
    node --test tests/*.test.mjs
    echo "[3/4] Running Python script tests..."
    run_script_tests
    echo "[4/4] Running static JSDoc/TypeScript check..."
    run_js_typecheck
    echo "Fast verification passed."
    exit 0
fi

echo "[1/5] Checking repository rules and hygiene..."
python3 -B scripts/check-rules.py

echo "[2/5] Building deterministic .nomp package..."
./scripts/pack-plugin.sh

echo "[3/5] Running Node UI, adapter, and package parity tests..."
node --test tests/*.test.mjs

echo "[4/5] Running Python script tests..."
run_script_tests

echo "[5/5] Running static JSDoc/TypeScript check..."
run_js_typecheck

echo "All verification gates passed."
