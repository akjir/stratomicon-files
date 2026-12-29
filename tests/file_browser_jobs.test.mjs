// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { JOB_CANCELLED_ERROR_CODE } from "../ui/domain/file_browser_constants.js";
import {
    createFileOperationTracker,
    formatOperationLabel,
    isJobCancelledError,
    OPERATION_REVEAL_DELAY_MS,
    resolveDisplayedOperation,
} from "../ui/ops/file_browser_jobs.js";

test("formatOperationLabel sanitizes control and BiDi characters, enforces bounds, and uses Sentence case", () => {
    const dirtyEntry = { name: "evil\u0000\u202Ereport\n.txt" };
    assert.equal(formatOperationLabel("copy", [dirtyEntry]), 'Copying "evilreport.txt"...');
    assert.equal(formatOperationLabel("move", [dirtyEntry]), 'Moving "evilreport.txt"...');
    assert.equal(formatOperationLabel("delete", [dirtyEntry]), 'Deleting "evilreport.txt"...');
    assert.equal(
        formatOperationLabel("copy", [dirtyEntry, { name: "second.txt" }]),
        "Copying 2 items..."
    );
    assert.equal(
        formatOperationLabel("compress", [dirtyEntry], "archive\u202E\t.zip"),
        'Compressing "archive.zip"...'
    );
    const veryLongName = `${"a".repeat(200)}.zip`;
    const bounded = formatOperationLabel("compress", [dirtyEntry], veryLongName);
    assert.ok(bounded.length <= 120, `formatted operation label must stay bounded (got ${bounded.length})`);
});

test("isJobCancelledError matches code and errorCode strictly without throwing on primitives", () => {
    assert.equal(isJobCancelledError(null), false);
    assert.equal(isJobCancelledError(undefined), false);
    assert.equal(isJobCancelledError("system_fs_job_cancelled"), false);
    assert.equal(isJobCancelledError(new Error("generic")), false);
    assert.equal(
        isJobCancelledError(Object.assign(new Error("cancelled"), { code: JOB_CANCELLED_ERROR_CODE })),
        true
    );
    assert.equal(isJobCancelledError({ errorCode: JOB_CANCELLED_ERROR_CODE }), true);
    assert.equal(isJobCancelledError({ code: "system_fs_conflict" }), false);
});

test("createFileOperationTracker enforces reveal delay, immediate reveal on cancel, unique jobIds, and idempotent cancellation", async (t) => {
    assert.ok(
        OPERATION_REVEAL_DELAY_MS >= 100 && OPERATION_REVEAL_DELAY_MS <= 400,
        "default reveal delay must suppress fast flicker without feeling sluggish"
    );

    const activeOperations = [];
    const cancelledJobIds = [];
    let changeCount = 0;
    const lifecycleController = new AbortController();
    t.after(() => lifecycleController.abort());

    const tracker = createFileOperationTracker({
        activeOperations,
        adapter: {
            async cancelJob(jobId) {
                cancelledJobIds.push(jobId);
                return true;
            },
        },
        lifecycleSignal: lifecycleController.signal,
        onChange() {
            changeCount += 1;
        },
        revealDelayMs: 25,
        windowId: "win:1/bad\u0007id",
    });

    // 1. Fast operation finishes before reveal delay -> never becomes visible and cleans timer cleanly.
    const fastOp = tracker.beginOperation({ kind: "copy", label: 'Copying "small.txt"...' });
    assert.equal(activeOperations.length, 1);
    assert.equal(resolveDisplayedOperation(activeOperations), null, "fast op must stay hidden before reveal delay");
    assert.equal(tracker.hasCancelable(), true, "active operation must remain cancellable even before reveal delay");
    const fastJobId = fastOp.allocateJobId();
    assert.ok(
        /^[a-zA-Z0-9._:-]{8,64}$/.test(fastJobId),
        `jobId must be bounded safe ASCII (got ${fastJobId})`
    );
    fastOp.finish();
    assert.equal(activeOperations.length, 0);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(resolveDisplayedOperation(activeOperations), null, "finished op must never reveal after timer");

    // 2. Slow operation reveals after delay, allocates unique per-step jobIds, and cancels idempotently.
    const slowOp = tracker.beginOperation({ kind: "compress", label: 'Compressing "big.zip"...' });
    const job1 = slowOp.allocateJobId();
    slowOp.clearCurrentJobId(job1);
    const job2 = slowOp.allocateJobId();
    assert.notEqual(job1, job2, "sequential host steps must receive distinct jobIds");
    assert.equal(resolveDisplayedOperation(activeOperations), null, "slow op must start hidden before revealDelayMs");

    await new Promise((resolve) => setTimeout(resolve, 40));
    const displayed = resolveDisplayedOperation(activeOperations);
    assert.ok(displayed !== null, "slow op must reveal after revealDelayMs");
    assert.equal(displayed.label, 'Compressing "big.zip"...');
    assert.equal(displayed.cancelRequested, false);
    assert.equal(displayed.tone, "accent");

    // Clicking cancel twice calls adapter.cancelJob once for the active jobId and switches to cancelling state.
    const changesBeforeCancel = changeCount;
    assert.equal(tracker.cancelActive(), true);
    assert.equal(tracker.cancelActive(), false, "second cancelActive with no remaining non-cancelling op returns false");
    assert.deepEqual(cancelledJobIds, [job2]);
    assert.ok(changeCount > changesBeforeCancel, "cancelling must notify UI listeners");
    const cancellingView = resolveDisplayedOperation(activeOperations);
    assert.ok(cancellingView !== null);
    assert.equal(cancellingView.label, "Cancelling compression...");
    assert.equal(cancellingView.cancelRequested, true);
    assert.equal(cancellingView.tone, "warn");
    assert.throws(
        () => slowOp.allocateJobId(),
        (err) => isJobCancelledError(err),
        "allocating a new host job after cancellation must throw system_fs_job_cancelled"
    );
    slowOp.finish();
    assert.equal(resolveDisplayedOperation(activeOperations), null);

    // 3. Cancelling during the pre-reveal delay reveals cancelling feedback immediately.
    const earlyCancelOp = tracker.beginOperation({ kind: "delete", label: "Deleting 10 items..." });
    const earlyJobId = earlyCancelOp.allocateJobId();
    assert.equal(resolveDisplayedOperation(activeOperations), null);
    assert.equal(tracker.cancelActive(), true);
    assert.equal(cancelledJobIds.at(-1), earlyJobId);
    const immediateCancelView = resolveDisplayedOperation(activeOperations);
    assert.ok(immediateCancelView !== null, "cancelling during delay must reveal Cancelling bar immediately");
    assert.equal(immediateCancelView.label, "Cancelling deletion...");
    assert.equal(immediateCancelView.cancelRequested, true);
    earlyCancelOp.finish();
});

test("createFileOperationTracker handles overlapping operations and cancels all on cancelAll or lifecycleSignal abort", async () => {
    const activeOperations = [];
    const cancelledJobIds = [];
    const lifecycleController = new AbortController();

    const tracker = createFileOperationTracker({
        activeOperations,
        adapter: {
            async cancelJob(jobId) {
                cancelledJobIds.push(jobId);
                return true;
            },
        },
        lifecycleSignal: lifecycleController.signal,
        onChange() {},
        revealDelayMs: 0,
        windowId: "win-multi",
    });

    const copyOp = tracker.beginOperation({ kind: "copy", label: "Copying 3 items..." });
    const copyJob = copyOp.allocateJobId();
    const moveOp = tracker.beginOperation({ kind: "move", label: "Moving 2 items..." });
    const moveJob = moveOp.allocateJobId();

    const multiView = resolveDisplayedOperation(activeOperations);
    assert.ok(multiView !== null);
    assert.equal(multiView.label, "Moving 2 items... (+1 more)");
    assert.equal(multiView.cancelRequested, false);

    // First cancelActive cancels the displayed (most recent) operation first.
    assert.equal(tracker.cancelActive(), true);
    assert.deepEqual(cancelledJobIds, [moveJob]);
    const nextView = resolveDisplayedOperation(activeOperations);
    assert.ok(nextView !== null);
    assert.equal(nextView.label, "Copying 3 items... (+1 more)");
    assert.equal(nextView.cancelRequested, false);

    // Lifecycle abort cancels remaining active operations cleanly.
    lifecycleController.abort();
    assert.deepEqual(cancelledJobIds, [moveJob, copyJob]);
    assert.equal(copyOp.isCancelled(), true);
    assert.equal(moveOp.isCancelled(), true);
    assert.equal(activeOperations.length, 0, "lifecycle abort must clear activeOperations list");
});

test("createFileOperationTracker batches cancelAll({ clearList: true }) into a single onChange notification", () => {
    const activeOperations = [];
    let changeNotifications = 0;
    const lifecycleController = new AbortController();
    const tracker = createFileOperationTracker({
        activeOperations,
        adapter: {
            async cancelJob() {
                return true;
            },
        },
        lifecycleSignal: lifecycleController.signal,
        onChange() {
            changeNotifications += 1;
        },
        revealDelayMs: 0,
        windowId: "win-batch",
    });

    const first = tracker.beginOperation({ kind: "copy", label: "Copying 1 item..." });
    const second = tracker.beginOperation({ kind: "move", label: "Moving 1 item..." });
    first.allocateJobId();
    second.allocateJobId();
    changeNotifications = 0;

    assert.equal(tracker.cancelAll({ clearList: true }), true);
    assert.equal(activeOperations.length, 0);
    assert.equal(changeNotifications, 1, "cancelAll({ clearList: true }) must coalesce notifications to one render");
    lifecycleController.abort();
});
