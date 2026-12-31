// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import {
    buildStubEntry,
    buildUndoMoveRecords,
    formatTransferStatus,
    partitionTransferEntries,
} from "../ui/domain/file_browser_transfer_summary.js";
import { runTransferBatch } from "../ui/ops/file_browser_transfer.js";

function makeEntry(overrides = {}) {
    const path = overrides.path ?? "/home/stefan/file.txt";
    const name = overrides.name ?? path.split(/[\\/]/).pop() ?? "file.txt";
    const isDir = Boolean(overrides.isDir);
    return {
        childCount: isDir ? 0 : null,
        createdAtMs: 1796550000000,
        documentId: null,
        extension: isDir ? "" : name.includes(".") ? name.split(".").pop().toLowerCase() : "",
        isDir,
        isExecutable: false,
        isHidden: name.startsWith("."),
        isNom: !isDir && name.endsWith(".nom"),
        isReadonly: false,
        isSymlink: false,
        mimeType: isDir ? "inode/directory" : "text/plain",
        modifiedAtMs: 1796551000000,
        name,
        originalPath: null,
        path,
        permissionsText: isDir ? "rwxr-xr-x" : "rw-r--r--",
        sizeBytes: isDir ? 0 : 64,
        symlinkTarget: null,
        trashId: null,
        ...overrides,
    };
}
function makeCapabilities(overrides = {}) {
    return {
        canChmod: true,
        canCompress: true,
        canCopy: true,
        canDeleteNonNom: true,
        canMoveFolder: true,
        canOpenTerminal: true,
        canOpenWith: true,
        canRecents: true,
        canReveal: false,
        canTrash: true,
        canWatch: true,
        canWrite: true,
        homeLabel: "~",
        homePath: "/home/stefan",
        mode: "system",
        pathSeparator: "/",
        platform: "linux",
        ...overrides,
    };
}

test("partitionTransferEntries catches self/descendant paths even on stub entries with isDir: false", () => {
    const caps = makeCapabilities();
    const stubFolder = buildStubEntry("/home/stefan/docs", "docs", false);
    const regularFile = makeEntry({ name: "readme.md", path: "/home/stefan/readme.md" });
    const sameParentFile = makeEntry({ name: "inside.txt", path: "/home/stefan/docs/sub/inside.txt" });

    const copyPartition = partitionTransferEntries(
        [stubFolder, regularFile, sameParentFile],
        "/home/stefan/docs/sub",
        "copy",
        caps
    );
    assert.equal(copyPartition.selfTargetCount, 1, "stub entry targeting descendant must be caught");
    assert.deepEqual(copyPartition.sameParentEntries.map((item) => item.path), [sameParentFile.path]);
    assert.deepEqual(copyPartition.crossDirEntries.map((item) => item.path), [regularFile.path]);

    const movePartition = partitionTransferEntries([sameParentFile], "/home/stefan/docs/sub", "move", caps);
    assert.equal(movePartition.sameParentEntries.length, 0);
    assert.equal(movePartition.crossDirEntries.length, 0);
});

test("buildUndoMoveRecords excludes replaced duplicates, Keep-both renames, and rootless system entries", () => {
    const item1 = makeEntry({ name: "a.txt", path: "/src1/a.txt" });
    const item2 = makeEntry({ name: "a.txt", path: "/src2/a.txt" });
    const renamed = makeEntry({ name: "b.txt", path: "/src1/b.txt" });
    const valid = makeEntry({ name: "c.txt", path: "/src1/c.txt" });
    const rootless = makeEntry({ name: "/", path: "/" });
    const entryByPath = new Map([
        [item1.path, item1],
        [item2.path, item2],
        [renamed.path, renamed],
        [valid.path, valid],
        [rootless.path, rootless],
    ]);

    const succeeded = [
        { destinationPath: "/dest/a.txt", errorCode: null, sourcePath: "/src1/a.txt", status: "ok" },
        { destinationPath: "/dest/a.txt", errorCode: null, sourcePath: "/src2/a.txt", status: "ok" },
        { destinationPath: "/dest/b (copy).txt", errorCode: null, sourcePath: "/src1/b.txt", status: "ok" },
        { destinationPath: "/dest/c.txt", errorCode: null, sourcePath: "/src1/c.txt", status: "ok" },
        { destinationPath: "/dest/", errorCode: null, sourcePath: "/", status: "ok" },
    ];
    const records = buildUndoMoveRecords(
        succeeded,
        entryByPath,
        new Set(["/src2/a.txt"]),
        "system",
        new Set(["/dest/a.txt"])
    );
    assert.deepEqual(
        records.map((record) => ({ movedPath: record.movedPath, parentDir: record.parentDir })),
        [{ movedPath: "/dest/c.txt", parentDir: "/src1" }]
    );

    // Vault root parent ("") remains valid and must NOT be skipped.
    const vaultItem = makeEntry({ name: "root.nom", path: "root.nom" });
    const vaultRecords = buildUndoMoveRecords(
        [{ destinationPath: "docs/root.nom", errorCode: null, sourcePath: "root.nom", status: "ok" }],
        new Map([[vaultItem.path, vaultItem]]),
        new Set(),
        "vault",
        new Set()
    );
    assert.deepEqual(vaultRecords, [{ entry: vaultItem, movedPath: "docs/root.nom", parentDir: "" }]);
});

test("formatTransferStatus guards okCount === 0 and covers every status branch", () => {
    const empty = { cancelled: false, failed: [], outcomes: [], replacedSourcePaths: new Set(), skipped: [], succeeded: [] };
    assert.deepEqual(formatTransferStatus("Copied", empty), {
        message: "No items transferred.",
        tone: "info",
    });
    assert.deepEqual(formatTransferStatus("Moved", empty), {
        message: "No items transferred.",
        tone: "info",
    });

    const okItem = { destinationPath: "/d/a", errorCode: null, sourcePath: "/s/a", status: "ok" };
    const skipItem = { destinationPath: null, errorCode: null, sourcePath: "/s/b", status: "skipped" };
    const failItem = { destinationPath: null, errorCode: "eacces", sourcePath: "/s/c", status: "error" };

    assert.deepEqual(formatTransferStatus("Copied", { ...empty, cancelled: true }), {
        message: "Copy cancelled.",
        tone: "info",
    });
    assert.deepEqual(formatTransferStatus("Moved", { ...empty, cancelled: true, skipped: [skipItem] }), {
        message: "Skipped 1 item (remaining cancelled).",
        tone: "info",
    });
    assert.deepEqual(formatTransferStatus("Copied", { ...empty, skipped: [skipItem, skipItem] }), {
        message: "Skipped 2 items.",
        tone: "info",
    });
    assert.deepEqual(formatTransferStatus("Moved", { ...empty, failed: [failItem] }), {
        message: "Move failed (eacces).",
        tone: "error",
    });
    assert.deepEqual(
        formatTransferStatus("Moved", {
            ...empty,
            cancelled: true,
            failed: [failItem],
            skipped: [skipItem],
            succeeded: [okItem, okItem],
        }),
        {
            message: "Moved 2 items (1 failed, 1 skipped, remaining cancelled).",
            tone: "error",
        }
    );
    assert.deepEqual(formatTransferStatus("Copied", { ...empty, skipped: [skipItem], succeeded: [okItem] }), {
        message: "Copied 1 item (1 skipped).",
        tone: "info",
    });
    assert.deepEqual(formatTransferStatus("Copied", { ...empty, succeeded: [okItem] }), {
        message: "Copied 1 item.",
        tone: "success",
    });
});

test("runTransferBatch skips statPath during Skip all / Keep both all, handles aborts, and falls through unreplaceable Replace all", async () => {
    const fileA = makeEntry({ name: "a.txt", path: "/src/a.txt" });
    const fileB = makeEntry({ name: "b.txt", path: "/src/b.txt" });
    const fileC = makeEntry({ name: "c.txt", path: "/src/c.txt" });
    const entryByPath = new Map([
        [fileA.path, fileA],
        [fileB.path, fileB],
        [fileC.path, fileC],
    ]);

    // 1. Skip all calls statPath ONLY for the first conflict, not remaining conflicts.
    let statCalls = 0;
    const skipAllResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries, _targetDir, opts) {
                if (opts.conflictPolicy === "fail") {
                    const conflicts = entries.map((e) => ({
                        destinationPath: null,
                        errorCode: "system_fs_conflict",
                        sourcePath: e.path,
                        status: "error",
                    }));
                    return { failed: conflicts, outcomes: conflicts, skipped: [], succeeded: [] };
                }
                return { failed: [], outcomes: [], skipped: [], succeeded: [] };
            },
            async statPath(destPath) {
                statCalls += 1;
                return makeEntry({ path: destPath });
            },
        },
        capabilities: makeCapabilities(),
        crossDirEntries: [fileA, fileB, fileC],
        entryByPath,
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: {
            async choose() {
                return { actionId: "skip", applyToAll: true };
            },
        },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(skipAllResult.skipped.length, 3);
    assert.equal(statCalls, 1, "Skip all must not call statPath on subsequent conflicts");

    // 2. Abort between sameParentEntries and crossDirEntries stops before crossDirEntries.
    const midBatchController = new AbortController();
    let crossDirCalled = false;
    const midBatchResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries, targetDir, opts) {
                if (opts.conflictPolicy === "rename") {
                    midBatchController.abort();
                    const ok = entries.map((e) => ({
                        destinationPath: `${targetDir}/${e.name} copy`,
                        errorCode: null,
                        sourcePath: e.path,
                        status: "ok",
                    }));
                    return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
                }
                crossDirCalled = true;
                return { failed: [], outcomes: [], skipped: [], succeeded: [] };
            },
        },
        capabilities: makeCapabilities(),
        crossDirEntries: [fileB],
        entryByPath,
        lifecycleSignal: midBatchController.signal,
        mode: "copy",
        overlays: { async choose() { return null; } },
        sameParentEntries: [fileA],
        targetDir: "/dest",
    });
    assert.equal(crossDirCalled, false, "must not start crossDirEntries after abort");
    assert.equal(midBatchResult.cancelled, true);

    // 3. Abort during initial crossDir transfer with conflicts must set cancelled = true (not drop conflicts silently).
    const conflictAbortController = new AbortController();
    const droppedConflictResult = await runTransferBatch({
        adapter: {
            async moveEntries(entries) {
                conflictAbortController.abort();
                const failed = entries.map((e) => ({
                    destinationPath: null,
                    errorCode: "system_fs_conflict",
                    sourcePath: e.path,
                    status: "error",
                }));
                return { failed, outcomes: failed, skipped: [], succeeded: [] };
            },
        },
        capabilities: makeCapabilities(),
        crossDirEntries: [fileA],
        entryByPath,
        lifecycleSignal: conflictAbortController.signal,
        mode: "move",
        overlays: { async choose() { throw new Error("must not prompt when aborted"); } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(droppedConflictResult.cancelled, true);

    // 4. Abort immediately after statPath cancels without opening conflict dialog.
    const postStatController = new AbortController();
    let promptCalled = false;
    const postStatResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                const failed = entries.map((e) => ({
                    destinationPath: null,
                    errorCode: "system_fs_conflict",
                    sourcePath: e.path,
                    status: "error",
                }));
                return { failed, outcomes: failed, skipped: [], succeeded: [] };
            },
            async statPath(destPath) {
                postStatController.abort();
                return makeEntry({ path: destPath });
            },
        },
        capabilities: makeCapabilities(),
        crossDirEntries: [fileA],
        entryByPath,
        lifecycleSignal: postStatController.signal,
        mode: "copy",
        overlays: {
            async choose() {
                promptCalled = true;
                return { actionId: "skip", applyToAll: false };
            },
        },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(promptCalled, false);
    assert.equal(postStatResult.cancelled, true);

    // 5. Replace all encountering a non-replaceable target falls through to prompt with Replace disabled.
    const vaultNom = makeEntry({ documentId: "doc-1", isNom: true, name: "a.nom", path: "src/a.nom" });
    const vaultTxt = makeEntry({ documentId: null, isNom: false, name: "b.txt", path: "src/b.txt" });
    const promptSpecs = [];
    const fallthroughResult = await runTransferBatch({
        adapter: {
            async moveEntries(entries, targetDir, opts) {
                if (opts.conflictPolicy === "fail") {
                    const failed = entries.map((e) => ({
                        destinationPath: null,
                        errorCode: "system_fs_conflict",
                        sourcePath: e.path,
                        status: "error",
                    }));
                    return { failed, outcomes: failed, skipped: [], succeeded: [] };
                }
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}/${opts.conflictPolicy === "rename" ? `${e.name} copy` : e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async statPath(destPath) {
                if (destPath === "dest/a.nom") {
                    return makeEntry({ documentId: "doc-existing", isNom: true, name: "a.nom", path: destPath });
                }
                return makeEntry({ documentId: null, isNom: false, name: "b.txt", path: destPath });
            },
        },
        capabilities: makeCapabilities({
            canDeleteNonNom: false,
            canTrash: false,
            mode: "vault",
        }),
        crossDirEntries: [vaultNom, vaultTxt],
        entryByPath: new Map([
            [vaultNom.path, vaultNom],
            [vaultTxt.path, vaultTxt],
        ]),
        lifecycleSignal: new AbortController().signal,
        mode: "move",
        overlays: {
            async choose(spec) {
                promptSpecs.push(spec);
                if (promptSpecs.length === 1) {
                    return { actionId: "replace", applyToAll: true };
                }
                return { actionId: "rename", applyToAll: false };
            },
        },
        sameParentEntries: [],
        targetDir: "dest",
    });
    assert.equal(promptSpecs.length, 2, "unreplaceable item under Replace all must re-prompt user");
    assert.equal(promptSpecs[0].choices.find((c) => c.id === "replace")?.disabled, false);
    assert.equal(promptSpecs[1].choices.find((c) => c.id === "replace")?.disabled, true);
    assert.equal(fallthroughResult.succeeded.length, 2);
});

test("runTransferBatch replacement handles type mismatches, preserves error codes, and gates Vault case-differing copies", async () => {
    const fileEntry = makeEntry({ isDir: false, name: "item", path: "/src/item" });

    // 1. Trash-capable System-FS passes existingTarget.isDir (true) instead of entry.isDir (false) to trashEntries.
    const trashedStubs = [];
    const trashReplaceResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries, targetDir, opts) {
                if (trashedStubs.length === 0 && opts.conflictPolicy === "fail") {
                    const f = [{ destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" }];
                    return { failed: f, outcomes: f, skipped: [], succeeded: [] };
                }
                const ok = [{ destinationPath: `${targetDir}/item`, errorCode: null, sourcePath: entries[0].path, status: "ok" }];
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async statPath(destPath) {
                return makeEntry({ isDir: true, name: "item", path: destPath });
            },
            async trashEntries(entries) {
                trashedStubs.push(...entries);
            },
        },
        capabilities: makeCapabilities({ canTrash: true }),
        crossDirEntries: [fileEntry],
        entryByPath: new Map([[fileEntry.path, fileEntry]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(trashReplaceResult.succeeded.length, 1);
    assert.equal(trashedStubs[0].isDir, true, "trash stub must use existingTarget.isDir");

    // 2. Non-Trash System-FS deletes colliding target on file-replacing-dir OR dir-replacing-file type mismatch before retry.
    const dirEntry = makeEntry({ isDir: true, name: "item", path: "/src/item" });
    const deletedTargets = [];
    const retryPolicies = [];
    const nonTrashMismatch = await runTransferBatch({
        adapter: {
            async copyEntries(entries, targetDir, opts) {
                retryPolicies.push(opts.conflictPolicy);
                if (deletedTargets.length === 0) {
                    const f = [{ destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" }];
                    return { failed: f, outcomes: f, skipped: [], succeeded: [] };
                }
                const ok = [{ destinationPath: `${targetDir}/item`, errorCode: null, sourcePath: entries[0].path, status: "ok" }];
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async deletePermanently(entries) {
                deletedTargets.push(...entries);
            },
            async statPath(destPath) {
                return makeEntry({ isDir: false, name: "item", path: destPath });
            },
        },
        capabilities: makeCapabilities({ canDeleteNonNom: true, canTrash: false }),
        crossDirEntries: [dirEntry],
        entryByPath: new Map([[dirEntry.path, dirEntry]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(deletedTargets.length, 1, "dir replacing file must delete colliding file target");
    assert.equal(nonTrashMismatch.succeeded.length, 1);
    assert.equal(retryPolicies[retryPolicies.length - 1], "overwrite");

    // 3. Thrown error with structured `.code` preserves that errorCode instead of generic replace_failed.
    const codedErrorResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                const f = [{ destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" }];
                return { failed: f, outcomes: f, skipped: [], succeeded: [] };
            },
            async statPath(destPath) {
                return makeEntry({ path: destPath });
            },
            async trashEntries() {
                throw Object.assign(new Error("Denied"), { code: "permission_denied" });
            },
        },
        capabilities: makeCapabilities({ canTrash: true }),
        crossDirEntries: [fileEntry],
        entryByPath: new Map([[fileEntry.path, fileEntry]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(codedErrorResult.failed[0].errorCode, "permission_denied");

    // 4. Vault case-differing non-.nom copy conflict (src/note.md -> dest/Note.md) disables Replace when !canDeleteNonNom.
    const lowerNote = makeEntry({ documentId: null, isNom: false, name: "note.md", path: "src/note.md" });
    let capturedSpec = null;
    await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                const f = [{ destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" }];
                return { failed: f, outcomes: f, skipped: [], succeeded: [] };
            },
            async statPath() {
                return makeEntry({ documentId: null, isNom: false, name: "Note.md", path: "dest/Note.md" });
            },
        },
        capabilities: makeCapabilities({ canCopy: true, canDeleteNonNom: false, canTrash: false, mode: "vault" }),
        crossDirEntries: [lowerNote],
        entryByPath: new Map([[lowerNote.path, lowerNote]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: {
            async choose(spec) {
                capturedSpec = spec;
                return { actionId: "skip", applyToAll: false };
            },
        },
        sameParentEntries: [],
        targetDir: "dest",
    });
    assert.equal(
        capturedSpec?.choices.find((choice) => choice.id === "replace")?.disabled,
        true,
        "case-differing Vault non-.nom copy requires deleteVaultFile"
    );
});

test("transfer batch covers pre-aborted sameParent, non-conflict errors, missing entries, duplicate-basename batch replace, and non-coded errors", async () => {
    const fileA = makeEntry({ name: "a.txt", path: "/src1/a.txt" });
    const fileA2 = makeEntry({ name: "a.txt", path: "/src2/a.txt" });
    const fileB = makeEntry({ name: "b.txt", path: "/src1/b.txt" });

    // 1. Pre-aborted signal before sameParentEntries returns cancelled immediately.
    const preAborted = new AbortController();
    preAborted.abort();
    const abortedSame = await runTransferBatch({
        adapter: {
            async copyEntries() {
                throw new Error("must not invoke adapter when pre-aborted");
            },
        },
        capabilities: makeCapabilities(),
        crossDirEntries: [],
        entryByPath: new Map([[fileA.path, fileA]]),
        lifecycleSignal: preAborted.signal,
        mode: "copy",
        overlays: { async choose() { return null; } },
        sameParentEntries: [fileA],
        targetDir: "/src1",
    });
    assert.equal(abortedSame.cancelled, true);

    // 2. Non-conflict failures and missing entryByPath conflict outcomes stay in failed; duplicate-basename Replace populates replacedDestinationPaths.
    const moved = new Set();
    const batchResult = await runTransferBatch({
        adapter: {
            async moveEntries(entries, targetDir, opts) {
                if (opts.conflictPolicy === "fail" && entries.length > 1) {
                    moved.add(`${targetDir}/a.txt`);
                    return {
                        failed: [
                            { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: fileA2.path, status: "error" },
                            { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: "/missing/ghost.txt", status: "error" },
                            { destinationPath: null, errorCode: "eacces", sourcePath: fileB.path, status: "error" },
                        ],
                        outcomes: [],
                        skipped: [],
                        succeeded: [
                            { destinationPath: `${targetDir}/a.txt`, errorCode: null, sourcePath: fileA.path, status: "ok" },
                        ],
                    };
                }
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}/${e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async statPath(destPath) {
                return makeEntry({ name: "a.txt", path: destPath });
            },
            async trashEntries() {},
        },
        capabilities: makeCapabilities({ canTrash: true }),
        crossDirEntries: [fileA, fileA2, fileB],
        entryByPath: new Map([
            [fileA.path, fileA],
            [fileA2.path, fileA2],
            [fileB.path, fileB],
        ]),
        lifecycleSignal: new AbortController().signal,
        mode: "move",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(batchResult.failed.length, 2);
    assert.equal(batchResult.replacedDestinationPaths?.has("/dest/a.txt"), true);
    const undoRecords = buildUndoMoveRecords(
        batchResult.succeeded,
        new Map([[fileA.path, fileA], [fileA2.path, fileA2]]),
        batchResult.replacedSourcePaths,
        "system",
        batchResult.replacedDestinationPaths
    );
    assert.equal(undoRecords.length, 0, "earlier batch item overwritten by later duplicate must not be undoable");

    // 3. Vault conflict with null statPath, directory target, and non-coded error fallback ("replace_failed").
    const vaultFile = makeEntry({ name: "x.txt", path: "src/x.txt" });
    const nonCodedErrorResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries, _targetDir, opts) {
                if (opts.conflictPolicy === "fail") {
                    const f = [{ destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" }];
                    return { failed: f, outcomes: f, skipped: [], succeeded: [] };
                }
                throw new Error("plain failure without code");
            },
            async statPath() {
                return null;
            },
        },
        capabilities: makeCapabilities({ canCopy: true, canDeleteNonNom: false, canTrash: false, mode: "vault" }),
        crossDirEntries: [vaultFile],
        entryByPath: new Map([[vaultFile.path, vaultFile]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "dest",
    });
    assert.equal(nonCodedErrorResult.failed[0].errorCode, "replace_failed");

    let dirTargetSpec = null;
    await runTransferBatch({
        adapter: {
            async moveEntries(entries) {
                const f = [{ destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" }];
                return { failed: f, outcomes: f, skipped: [], succeeded: [] };
            },
            async statPath(destPath) {
                return makeEntry({ isDir: true, name: "x.txt", path: destPath });
            },
        },
        capabilities: makeCapabilities({ canDeleteNonNom: false, canTrash: false, mode: "vault" }),
        crossDirEntries: [vaultFile],
        entryByPath: new Map([[vaultFile.path, vaultFile]]),
        lifecycleSignal: new AbortController().signal,
        mode: "move",
        overlays: {
            async choose(spec) {
                dirTargetSpec = spec;
                return { actionId: "skip", applyToAll: false };
            },
        },
        sameParentEntries: [],
        targetDir: "dest",
    });
    assert.equal(dirTargetSpec?.choices.find((c) => c.id === "replace")?.disabled, true);
});

test("file_browser_transfer handles all conflict error codes, guards Windows case-variant self-deletion, pre-stats vanished source, and notes Trash on post-trash failure", async () => {
    // 1. already_exists, folder_already_exists, target_path_exists all trigger conflict prompts.
    for (const conflictCode of ["already_exists", "folder_already_exists", "target_path_exists"]) {
        const fileEntry = makeEntry({ name: "doc.txt", path: "/src/doc.txt" });
        let prompted = false;
        const result = await runTransferBatch({
            adapter: {
                async copyEntries(entries, targetDir, opts) {
                    if (opts.conflictPolicy === "fail") {
                        const failed = [
                            { destinationPath: null, errorCode: conflictCode, sourcePath: entries[0].path, status: "error" },
                        ];
                        return { failed, outcomes: failed, skipped: [], succeeded: [] };
                    }
                    const ok = [
                        { destinationPath: `${targetDir}/doc (copy).txt`, errorCode: null, sourcePath: entries[0].path, status: "ok" },
                    ];
                    return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
                },
                async statPath(candidatePath) {
                    return makeEntry({ name: "doc.txt", path: candidatePath });
                },
            },
            capabilities: makeCapabilities(),
            crossDirEntries: [fileEntry],
            entryByPath: new Map([[fileEntry.path, fileEntry]]),
            lifecycleSignal: new AbortController().signal,
            mode: "copy",
            overlays: {
                async choose() {
                    prompted = true;
                    return { actionId: "rename", applyToAll: false };
                },
            },
            sameParentEntries: [],
            targetDir: "/dest",
        });
        assert.equal(prompted, true, `errorCode ${conflictCode} must trigger conflict resolution dialog`);
        assert.equal(result.succeeded.length, 1);
    }

    // 2. partitionTransferEntries treats Windows case-variant parent directory as same-parent.
    const winCaps = makeCapabilities({
        homeLabel: "Stefan",
        homePath: "C:\\Users\\Stefan",
        pathSeparator: "\\",
        platform: "windows",
    });
    const winFile = makeEntry({ name: "note.txt", path: "C:\\Users\\Stefan\\Docs\\note.txt" });
    const winMovePartition = partitionTransferEntries([winFile], "c:\\users\\stefan\\docs", "move", winCaps);
    assert.equal(winMovePartition.crossDirEntries.length, 0, "Windows case-variant move into same dir must be a no-op");
    assert.equal(winMovePartition.sameParentEntries.length, 0);

    const winCopyPartition = partitionTransferEntries([winFile], "c:\\users\\stefan\\docs", "copy", winCaps);
    assert.equal(winCopyPartition.crossDirEntries.length, 0);
    assert.deepEqual(winCopyPartition.sameParentEntries.map((item) => item.path), [winFile.path]);

    // 3. replaceConflictingEntry blocks Windows case-variant self-path BEFORE trashEntries or deletePermanently.
    let selfTrashed = false;
    let selfDeleted = false;
    const selfGuardResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                const failed = [
                    { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" },
                ];
                return { failed, outcomes: failed, skipped: [], succeeded: [] };
            },
            async deletePermanently() {
                selfDeleted = true;
            },
            async statPath(candidatePath) {
                return makeEntry({ name: "note.txt", path: candidatePath });
            },
            async trashEntries() {
                selfTrashed = true;
            },
        },
        capabilities: winCaps,
        crossDirEntries: [winFile],
        entryByPath: new Map([[winFile.path, winFile]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "c:\\users\\stefan\\docs",
    });
    assert.equal(selfTrashed, false, "self-path guard must prevent trashing Windows case-variant source");
    assert.equal(selfDeleted, false, "self-path guard must prevent permanently deleting Windows case-variant source");
    assert.equal(selfGuardResult.failed.length, 1);

    // 4. Vanished source fails pre-stat cleanly without trashing/deleting the existing target.
    const vanishedSource = makeEntry({ name: "vanished.txt", path: "/src/vanished.txt" });
    let trashedExisting = false;
    const vanishedResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                const failed = [
                    { destinationPath: null, errorCode: "already_exists", sourcePath: entries[0].path, status: "error" },
                ];
                return { failed, outcomes: failed, skipped: [], succeeded: [] };
            },
            async statPath(candidatePath) {
                if (candidatePath === "/src/vanished.txt") {
                    return null;
                }
                return makeEntry({ name: "vanished.txt", path: candidatePath });
            },
            async trashEntries() {
                trashedExisting = true;
            },
        },
        capabilities: makeCapabilities({ canTrash: true }),
        crossDirEntries: [vanishedSource],
        entryByPath: new Map([[vanishedSource.path, vanishedSource]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(trashedExisting, false, "vanished source must NOT destroy existing destination target");
    assert.equal(vanishedResult.failed.length, 1);

    // 5. Post-trash follow-up transfer failure surfaces clear status note that previous target was moved to Trash.
    const flakySource = makeEntry({ name: "flaky.txt", path: "/src/flaky.txt" });
    let trashCount = 0;
    const postTrashFailResult = await runTransferBatch({
        adapter: {
            async moveEntries(entries) {
                if (trashCount === 0) {
                    const failed = [
                        { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" },
                    ];
                    return { failed, outcomes: failed, skipped: [], succeeded: [] };
                }
                const failed = [
                    { destinationPath: null, errorCode: "eacces", sourcePath: entries[0].path, status: "error" },
                ];
                return { failed, outcomes: failed, skipped: [], succeeded: [] };
            },
            async statPath(candidatePath) {
                return makeEntry({ name: "flaky.txt", path: candidatePath });
            },
            async trashEntries() {
                trashCount += 1;
            },
        },
        capabilities: makeCapabilities({ canTrash: true }),
        crossDirEntries: [flakySource],
        entryByPath: new Map([[flakySource.path, flakySource]]),
        lifecycleSignal: new AbortController().signal,
        mode: "move",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(trashCount, 1);
    const failNotice = formatTransferStatus("Moved", postTrashFailResult);
    assert.equal(failNotice.tone, "error");
    assert.match(failNotice.message, /Trash/, "failed follow-up transfer after Trash must tell user target is in Trash");

    // 6. Post-trash thrown error in follow-up transfer also surfaces Trash recovery note.
    let throwTrashCount = 0;
    const postTrashThrowResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                if (throwTrashCount === 0) {
                    const failed = [
                        { destinationPath: null, errorCode: "target_path_exists", sourcePath: entries[0].path, status: "error" },
                    ];
                    return { failed, outcomes: failed, skipped: [], succeeded: [] };
                }
                throw Object.assign(new Error("Disk full"), { code: "enospc" });
            },
            async statPath(candidatePath) {
                return makeEntry({ name: "flaky.txt", path: candidatePath });
            },
            async trashEntries() {
                throwTrashCount += 1;
            },
        },
        capabilities: makeCapabilities({ canTrash: true }),
        crossDirEntries: [flakySource],
        entryByPath: new Map([[flakySource.path, flakySource]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(postTrashThrowResult.failed[0].errorCode, "enospc");
    const throwNotice = formatTransferStatus("Copied", postTrashThrowResult);
    assert.equal(throwNotice.tone, "error");
    assert.match(throwNotice.message, /Trash/);

    // 7. Non-Trash System-FS type mismatch handles folder_already_exists AND skips deletePermanently if source vanished.
    const dirSource = makeEntry({ isDir: true, name: "dir", path: "/src/dir" });
    let permanentDeletes = 0;
    const nonTrashVanished = await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                const failed = [
                    { destinationPath: null, errorCode: "folder_already_exists", sourcePath: entries[0].path, status: "error" },
                ];
                return { failed, outcomes: failed, skipped: [], succeeded: [] };
            },
            async deletePermanently() {
                permanentDeletes += 1;
            },
            async statPath(candidatePath) {
                if (candidatePath === "/src/dir") {
                    return null;
                }
                return makeEntry({ isDir: false, name: "dir", path: candidatePath });
            },
        },
        capabilities: makeCapabilities({ canDeleteNonNom: true, canTrash: false }),
        crossDirEntries: [dirSource],
        entryByPath: new Map([[dirSource.path, dirSource]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(permanentDeletes, 0, "vanished source must not permanently delete existing destination");
    assert.equal(nonTrashVanished.failed[0].errorCode, "source_not_found");
});

test("runTransferBatch preserves trashedBeforeFailureCount and stops remaining conflicts when Replace follow-up is cancelled", async () => {
    const lifecycleController = new AbortController();
    const conflictA = makeEntry({ name: "a.bin", path: "/home/stefan/src/a.bin" });
    const conflictB = makeEntry({ name: "b.bin", path: "/home/stefan/src/b.bin" });
    const chooseCalls = [];
    const jobIdsSeen = [];
    let trashedCount = 0;

    const adapter = {
        async cancelJob() {
            return true;
        },
        async copyEntries(entries, targetDir, options) {
            jobIdsSeen.push(options?.jobId ?? null);
            if (entries.length === 2) {
                const conflicts = entries.map((entry) => ({
                    destinationPath: null,
                    errorCode: "system_fs_conflict",
                    sourcePath: entry.path,
                    status: "error",
                }));
                return { failed: conflicts, outcomes: conflicts, skipped: [], succeeded: [] };
            }
            throw Object.assign(new Error("Cancelled during replace"), { code: "system_fs_job_cancelled" });
        },
        async statPath(entryPath) {
            return makeEntry({ name: entryPath.split("/").pop(), path: entryPath });
        },
        async trashEntries() {
            trashedCount += 1;
        },
    };

    let stepSeq = 0;
    const fakeOperation = {
        allocateJobId() {
            stepSeq += 1;
            return `sf-test-replace-${stepSeq}`;
        },
        cancel() {},
        clearCurrentJobId() {},
        finish() {},
        isCancelled: () => false,
    };

    const summary = await runTransferBatch({
        adapter: /** @type {any} */ (adapter),
        capabilities: makeCapabilities({ canTrash: true, mode: "system" }),
        crossDirEntries: [conflictA, conflictB],
        entryByPath: new Map([
            [conflictA.path, conflictA],
            [conflictB.path, conflictB],
        ]),
        lifecycleSignal: lifecycleController.signal,
        mode: "copy",
        operation: /** @type {any} */ (fakeOperation),
        overlays: /** @type {any} */ ({
            async choose(spec) {
                chooseCalls.push(spec.lead);
                return { actionId: "replace", applyToAll: false };
            },
        }),
        sameParentEntries: [],
        targetDir: "/home/stefan/dest",
    });

    assert.equal(summary.cancelled, true, "cancellation during replace must mark summary cancelled");
    assert.equal(summary.trashedBeforeFailureCount, 1, "post-trash cancellation must still report previous target trashed");
    assert.equal(chooseCalls.length, 1, "remaining conflicts must not prompt after cancellation");
    assert.deepEqual(jobIdsSeen, ["sf-test-replace-1", "sf-test-replace-2"]);
    assert.equal(trashedCount, 1);
    const notice = formatTransferStatus("Copied", summary);
    assert.equal(notice.message.includes("Previous target was moved to Trash."), true);
});

test("runTransferBatch checks cancellation before trashing target during Replace and filters system_fs_job_cancelled outcomes", async () => {
    const lifecycleController = new AbortController();
    const entryA = makeEntry({ name: "a.bin", path: "/home/stefan/src/a.bin" });
    let cancelled = false;
    let trashCalls = 0;

    // 1. Cancellation arriving while pre-statting source must abort BEFORE trashEntries runs.
    const preTrashSummary = await runTransferBatch({
        adapter: /** @type {any} */ ({
            async copyEntries() {
                const conflict = {
                    destinationPath: null,
                    errorCode: "system_fs_conflict",
                    sourcePath: entryA.path,
                    status: "error",
                };
                return { failed: [conflict], outcomes: [conflict], skipped: [], succeeded: [] };
            },
            async statPath(entryPath) {
                if (entryPath === entryA.path) {
                    cancelled = true;
                }
                return makeEntry({ name: "a.bin", path: entryPath });
            },
            async trashEntries() {
                trashCalls += 1;
            },
        }),
        capabilities: makeCapabilities({ canTrash: true, mode: "system" }),
        crossDirEntries: [entryA],
        entryByPath: new Map([[entryA.path, entryA]]),
        lifecycleSignal: lifecycleController.signal,
        mode: "copy",
        operation: /** @type {any} */ ({
            allocateJobId: () => "sf-pre-trash-1",
            cancel: () => {
                cancelled = true;
                return true;
            },
            clearCurrentJobId() {},
            finish() {},
            isCancelled: () => cancelled,
        }),
        overlays: /** @type {any} */ ({
            async choose() {
                return { actionId: "replace", applyToAll: false };
            },
        }),
        sameParentEntries: [],
        targetDir: "/home/stefan/dest",
    });

    assert.equal(preTrashSummary.cancelled, true);
    assert.equal(trashCalls, 0, "cancellation during source pre-stat must never trash existing destination");
    assert.equal(preTrashSummary.trashedBeforeFailureCount, 0);

    // 2. Host returning system_fs_job_cancelled inside failed outcomes during Replace must mark cancelled with 0 failed.
    let copyStep = 0;
    const outcomeCancelSummary = await runTransferBatch({
        adapter: /** @type {any} */ ({
            async copyEntries() {
                copyStep += 1;
                if (copyStep === 1) {
                    const conflict = {
                        destinationPath: null,
                        errorCode: "system_fs_conflict",
                        sourcePath: entryA.path,
                        status: "error",
                    };
                    return { failed: [conflict], outcomes: [conflict], skipped: [], succeeded: [] };
                }
                const cancelledOutcome = {
                    destinationPath: null,
                    errorCode: "system_fs_job_cancelled",
                    sourcePath: entryA.path,
                    status: "error",
                };
                return { failed: [cancelledOutcome], outcomes: [cancelledOutcome], skipped: [], succeeded: [] };
            },
            async statPath(entryPath) {
                return makeEntry({ name: "a.bin", path: entryPath });
            },
        }),
        capabilities: makeCapabilities({ canTrash: false, mode: "system" }),
        crossDirEntries: [entryA],
        entryByPath: new Map([[entryA.path, entryA]]),
        lifecycleSignal: lifecycleController.signal,
        mode: "copy",
        operation: /** @type {any} */ ({
            allocateJobId: () => `sf-outcome-cancel-${copyStep + 1}`,
            cancel: () => true,
            clearCurrentJobId() {},
            finish() {},
            isCancelled: () => false,
        }),
        overlays: /** @type {any} */ ({
            async choose() {
                return { actionId: "replace", applyToAll: false };
            },
        }),
        sameParentEntries: [],
        targetDir: "/home/stefan/dest",
    });

    assert.equal(outcomeCancelSummary.cancelled, true);
    assert.equal(outcomeCancelSummary.failed.length, 0, "system_fs_job_cancelled outcome must not remain in failed");
});

test("runTransferBatch checks lifecycleSignal abort inside replaceConflictingEntry before trashEntries and deletePermanently even when operation is null", async () => {
    const fileA = makeEntry({ name: "a.bin", path: "/home/stefan/src/a.bin" });

    // 1. Aborting lifecycleSignal during source pre-stat must stop BEFORE adapter.trashEntries when operation is null.
    const trashAbort = new AbortController();
    let trashCalls = 0;
    const trashAbortSummary = await runTransferBatch({
        adapter: /** @type {any} */ ({
            async copyEntries() {
                const conflict = {
                    destinationPath: null,
                    errorCode: "system_fs_conflict",
                    sourcePath: fileA.path,
                    status: "error",
                };
                return { failed: [conflict], outcomes: [conflict], skipped: [], succeeded: [] };
            },
            async statPath(entryPath) {
                if (entryPath === fileA.path) {
                    trashAbort.abort();
                }
                return makeEntry({ name: "a.bin", path: entryPath });
            },
            async trashEntries() {
                trashCalls += 1;
            },
        }),
        capabilities: makeCapabilities({ canTrash: true, mode: "system" }),
        crossDirEntries: [fileA],
        entryByPath: new Map([[fileA.path, fileA]]),
        lifecycleSignal: trashAbort.signal,
        mode: "copy",
        operation: null,
        overlays: /** @type {any} */ ({
            async choose() {
                return { actionId: "replace", applyToAll: false };
            },
        }),
        sameParentEntries: [],
        targetDir: "/home/stefan/dest",
    });
    assert.equal(trashAbortSummary.cancelled, true);
    assert.equal(trashCalls, 0, "lifecycleSignal abort during source pre-stat must prevent trashEntries");

    // 2. Aborting lifecycleSignal during non-Trash type-mismatch pre-stat must stop BEFORE adapter.deletePermanently.
    const deleteAbort = new AbortController();
    let deleteCalls = 0;
    const dirSource = makeEntry({ isDir: true, name: "dir", path: "/home/stefan/src/dir" });
    const deleteAbortSummary = await runTransferBatch({
        adapter: /** @type {any} */ ({
            async copyEntries() {
                const conflict = {
                    destinationPath: null,
                    errorCode: "system_fs_conflict",
                    sourcePath: dirSource.path,
                    status: "error",
                };
                return { failed: [conflict], outcomes: [conflict], skipped: [], succeeded: [] };
            },
            async deletePermanently() {
                deleteCalls += 1;
            },
            async statPath(entryPath) {
                if (entryPath === dirSource.path) {
                    deleteAbort.abort();
                }
                return makeEntry({ isDir: false, name: "dir", path: entryPath });
            },
        }),
        capabilities: makeCapabilities({ canDeleteNonNom: true, canTrash: false, mode: "system" }),
        crossDirEntries: [dirSource],
        entryByPath: new Map([[dirSource.path, dirSource]]),
        lifecycleSignal: deleteAbort.signal,
        mode: "copy",
        operation: null,
        overlays: /** @type {any} */ ({
            async choose() {
                return { actionId: "replace", applyToAll: false };
            },
        }),
        sameParentEntries: [],
        targetDir: "/home/stefan/dest",
    });
    assert.equal(deleteAbortSummary.cancelled, true);
    assert.equal(deleteCalls, 0, "lifecycleSignal abort during type-mismatch pre-stat must prevent deletePermanently");
});
