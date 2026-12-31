#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Stefan Stark

"""Module-grouped weighted parallel shard runner for tests/scripts/ unittest suites."""

from __future__ import annotations

import argparse
import concurrent.futures
import io
import math
import os
import pathlib
import signal
import subprocess
import sys
import threading
import time
import unittest

sys.dont_write_bytecode = True

DEFAULT_START_DIR = pathlib.Path("tests/scripts")
MODULE_TEST_WEIGHTS: dict[str, float] = {
    "test_wt": 4.5,
    "test_verify": 3.0,
    "test_bump_versions": 1.0,
    "test_check_rules": 0.6,
    "test_impact_scope": 0.6,
}


def default_worker_count() -> int:
    """Computes bounded default worker count (2..4) from host CPU count."""
    cores = os.cpu_count() or 4
    return max(2, min(4, cores // 2))


def discover_script_tests(
    start_dir: pathlib.Path,
    target_args: list[str],
) -> tuple[unittest.TestSuite, list[str], bool]:
    """Discovers unittest IDs from explicit targets or `tests/scripts/test_*.py`."""
    deduped = list(dict.fromkeys(target_args))
    if deduped:
        suite = unittest.TestSuite()
        for raw_target in deduped:
            target_path = pathlib.Path(raw_target)
            if not target_path.is_file():
                raise FileNotFoundError(f"Script test target not found: {raw_target}")
            loader = unittest.TestLoader()
            suite.addTests(
                loader.discover(
                    str(target_path.parent),
                    pattern=target_path.name,
                    top_level_dir=str(start_dir),
                )
            )
    else:
        suite = unittest.defaultTestLoader.discover(str(start_dir), pattern="test_*.py")

    test_ids: list[str] = []
    has_load_error = False

    def collect_ids(node: unittest.TestSuite | unittest.TestCase) -> None:
        nonlocal has_load_error
        if isinstance(node, unittest.TestSuite):
            for child in node:
                collect_ids(child)
            return
        if type(node).__name__ == "_FailedTest":
            has_load_error = True
        test_ids.append(node.id())

    collect_ids(suite)
    return suite, test_ids, has_load_error


def build_weighted_shards(test_ids: list[str], workers: int) -> list[list[str]]:
    """Groups tests by module and packs weighted chunks across workers to minimize re-imports and tail latency."""
    shard_count = min(max(1, workers), len(test_ids))
    if shard_count <= 1:
        return [list(test_ids)]

    by_module: dict[str, list[str]] = {}
    for test_id in test_ids:
        module_name = test_id.split(".", 1)[0]
        by_module.setdefault(module_name, []).append(test_id)

    module_weights = {
        module_name: len(ids) * MODULE_TEST_WEIGHTS.get(module_name, 1.0)
        for module_name, ids in by_module.items()
    }
    total_weight = sum(module_weights.values())
    target_weight = total_weight / shard_count if shard_count > 0 else total_weight

    # Keep lightweight modules intact in a single shard; split only oversized modules
    # (or when fewer modules exist than workers) into contiguous chunks to preserve locality.
    units: list[tuple[float, list[str]]] = []
    for module_name, ids in by_module.items():
        weight = module_weights[module_name]
        per_test_weight = MODULE_TEST_WEIGHTS.get(module_name, 1.0)
        if len(ids) > 1 and (len(by_module) < shard_count or weight > target_weight * 1.15):
            if len(by_module) == 1:
                chunks = shard_count
            else:
                chunks = min(len(ids), max(2, math.ceil(weight / max(target_weight, 0.1))))
            for idx in range(chunks):
                chunk_ids = ids[idx::chunks]
                if not chunk_ids:
                    continue
                units.append((len(chunk_ids) * per_test_weight, chunk_ids))
        else:
            units.append((weight, list(ids)))

    # If packing produced fewer units than requested shards and we can split a multi-test unit, do so.
    while len(units) < shard_count:
        splittable_idx = max(
            range(len(units)),
            key=lambda idx: (len(units[idx][1]) > 1, units[idx][0]),
        )
        unit_weight, unit_ids = units[splittable_idx]
        if len(unit_ids) <= 1:
            break
        mid = len(unit_ids) // 2
        per_item = unit_weight / len(unit_ids)
        left_ids = unit_ids[:mid]
        right_ids = unit_ids[mid:]
        units[splittable_idx] = (len(left_ids) * per_item, left_ids)
        units.append((len(right_ids) * per_item, right_ids))

    # LPT bin packing: assign heaviest units first to the currently lightest shard.
    units.sort(key=lambda item: (-item[0], item[1][0]))
    shard_weights = [0.0] * shard_count
    shards: list[list[str]] = [[] for _ in range(shard_count)]
    for unit_weight, unit_ids in units:
        lightest = min(range(shard_count), key=lambda idx: (shard_weights[idx], len(shards[idx])))
        shards[lightest].extend(unit_ids)
        shard_weights[lightest] += unit_weight

    return [shard for shard in shards if shard]


def build_arg_parser() -> argparse.ArgumentParser:
    """Builds CLI argument parser for scripts/_run-script-tests.py."""
    parser = argparse.ArgumentParser(
        description="Run Python script unittest suites using module-grouped weighted shards."
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=None,
        help="Max parallel worker subprocesses (default: auto 2..4).",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        default=True,
        help="Emit concise summary on pass and full output on failure (default).",
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="Show full unittest output even on pass.",
    )
    parser.add_argument(
        "--start-dir",
        default=str(DEFAULT_START_DIR),
        help="Directory containing test_*.py script suites (default: tests/scripts).",
    )
    parser.add_argument(
        "targets",
        nargs="*",
        help="Optional explicit test file paths to execute.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    """Entry point for scripts/_run-script-tests.py."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8", errors="replace")

    args = build_arg_parser().parse_args(argv)
    workers = args.workers if args.workers is not None else default_worker_count()
    if workers < 1:
        print(f"--workers must be a positive integer, got: {workers}", file=sys.stderr)
        return 2
    quiet = not args.verbose
    start_dir = pathlib.Path(args.start_dir)

    try:
        suite, test_ids, has_load_error = discover_script_tests(start_dir, args.targets)
    except FileNotFoundError as error:
        print(str(error), file=sys.stderr)
        return 1

    if not test_ids:
        print(f"No script tests found under {start_dir}.", file=sys.stderr)
        return 1

    started = time.monotonic()
    if has_load_error or workers == 1 or len(test_ids) <= 1:
        buf = io.StringIO()
        result = unittest.TextTestRunner(stream=buf, verbosity=1 if quiet else 2).run(suite)
        elapsed = time.monotonic() - started
        if not result.wasSuccessful():
            sys.stderr.write(buf.getvalue())
            return 1
        if not quiet:
            sys.stdout.write(buf.getvalue())
        print(f"Ran {len(test_ids)} script test(s) across 1 worker(s) in {elapsed:.2f}s.")
        return 0

    shards = build_weighted_shards(test_ids, workers)
    shard_count = len(shards)

    stop_event = threading.Event()
    active_lock = threading.RLock()
    active_procs: set[subprocess.Popen[str]] = set()

    def signal_proc(proc: subprocess.Popen[str], sig: int) -> None:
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

    def terminate_proc(proc: subprocess.Popen[str]) -> None:
        signal_proc(proc, signal.SIGTERM)
        try:
            proc.wait(timeout=0.5)
        except subprocess.TimeoutExpired:
            kill_sig = getattr(signal, "SIGKILL", signal.SIGTERM)
            signal_proc(proc, kill_sig)
            try:
                proc.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                pass
        except OSError:
            pass

    def terminate_active() -> None:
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

    def on_signal(signum: int, _frame: object) -> None:
        for sig_name in ("SIGINT", "SIGTERM"):
            sig_val = getattr(signal, sig_name, None)
            if sig_val is not None:
                signal.signal(sig_val, signal.SIG_DFL)
        stop_event.set()
        terminate_active()
        raise SystemExit(128 + signum)

    for sig_name in ("SIGINT", "SIGTERM"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            signal.signal(sig, on_signal)

    resolved_start = str(start_dir.resolve())

    def run_shard(shard_ids: list[str]) -> tuple[int, str]:
        if stop_event.is_set():
            return 1, ""
        env = os.environ.copy()
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        existing_pythonpath = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = (
            f"{resolved_start}{os.pathsep}{existing_pythonpath}"
            if existing_pythonpath
            else resolved_start
        )
        cmd = [sys.executable, "-B", "-m", "unittest"]
        if not quiet:
            cmd.append("-v")
        cmd.extend(shard_ids)
        popen_kwargs: dict[str, object] = {}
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
        should_terminate = False
        with active_lock:
            if stop_event.is_set():
                should_terminate = True
            else:
                active_procs.add(proc)
        if should_terminate:
            terminate_proc(proc)
            if proc.stdout is not None:
                try:
                    proc.stdout.close()
                except OSError:
                    pass
            return 1, ""
        try:
            output, _ = proc.communicate()
            return proc.returncode, output
        finally:
            with active_lock:
                active_procs.discard(proc)

    failures: list[str] = []
    outputs: list[str] = []
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=shard_count) as pool:
            for returncode, output in pool.map(run_shard, shards):
                if returncode != 0:
                    failures.append(output)
                elif not quiet:
                    outputs.append(output)
    finally:
        stop_event.set()
        terminate_active()

    elapsed = time.monotonic() - started
    if failures:
        for output in failures:
            sys.stderr.write(output)
        return 1
    if not quiet:
        for output in outputs:
            sys.stdout.write(output)
    print(f"Ran {len(test_ids)} script test(s) across {shard_count} worker(s) in {elapsed:.2f}s.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
