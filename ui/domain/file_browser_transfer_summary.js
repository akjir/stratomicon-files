// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure batch transfer partitioning, Undo move record extraction, outcome classification,
 * entry stub construction, and status message formatting for `stratomicon-files`.
 */

import { CONFLICT_ERROR_CODES, JOB_CANCELLED_ERROR_CODE } from "./file_browser_constants.js";
import {
    extractBasename,
    getParentPath,
    isSameOrDescendantPath,
    normalizePathCompareKey,
    normalizePathForCompare,
} from "./file_browser_paths.js";

const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:\//;

/**
 * Appends outcomes from one transfer batch result into `batchContext`'s aggregate arrays.
 * @param {{ failed: ReadonlyArray<SystemFsBatchOutcome>, skipped: ReadonlyArray<SystemFsBatchOutcome>, succeeded: ReadonlyArray<SystemFsBatchOutcome> }} source Source batch.
 * @param {{ failed: Array<SystemFsBatchOutcome>, skipped: Array<SystemFsBatchOutcome>, succeeded: Array<SystemFsBatchOutcome> }} batchContext Shared batch transfer context.
 */
export function appendBatchResult(source, batchContext) {
    batchContext.succeeded.push(...source.succeeded);
    batchContext.skipped.push(...source.skipped);
    batchContext.failed.push(...source.failed);
}

/**
 * Appends batch outcomes while filtering out `system_fs_job_cancelled` items and reporting cancellation.
 * @param {{ failed: ReadonlyArray<SystemFsBatchOutcome>, skipped: ReadonlyArray<SystemFsBatchOutcome>, succeeded: ReadonlyArray<SystemFsBatchOutcome> }} source Source batch.
 * @param {{ failed: Array<SystemFsBatchOutcome>, skipped: Array<SystemFsBatchOutcome>, succeeded: Array<SystemFsBatchOutcome> }} batchContext Shared batch transfer context.
 * @returns {boolean}
 */
export function appendNonCancelledOutcomes(source, batchContext) {
    batchContext.succeeded.push(...source.succeeded);
    batchContext.skipped.push(...source.skipped);
    let sawCancelled = false;
    for (const item of source.failed) {
        if (item.errorCode === JOB_CANCELLED_ERROR_CODE) {
            sawCancelled = true;
        } else {
            batchContext.failed.push(item);
        }
    }
    return sawCancelled;
}

/**
 * Constructs a failed replacement result wrapping one single-item error outcome.
 * @param {string} sourcePath Source entry path.
 * @param {string} errorCode Structured error code.
 * @param {boolean} [trashedBeforeFailure] True when an existing target was trashed before failing.
 * @returns {{ result: import("../adapters/fs_adapter.js").TransferBatchResult, trashedBeforeFailure: boolean }}
 */
export function buildFailedReplaceOutcome(sourcePath, errorCode, trashedBeforeFailure = false) {
    return {
        result: createSingleOutcomeResult("failed", {
            destinationPath: null,
            errorCode,
            sourcePath,
            status: "error",
        }),
        trashedBeforeFailure,
    };
}

/**
 * Builds a minimal `ExplorerEntry` stub for a known path (for example Trash replacement or OS drop fallback).
 * @param {string} entryPath Absolute or vault-relative entry path.
 * @param {string} name Display filename or folder name.
 * @param {boolean} isDir True when known to be a directory.
 * @returns {import("../adapters/fs_adapter.js").ExplorerEntry}
 */
export function buildStubEntry(entryPath, name, isDir) {
    return {
        childCount: null,
        createdAtMs: null,
        documentId: null,
        extension: "",
        isDir,
        isExecutable: false,
        isHidden: false,
        isNom: false,
        isReadonly: false,
        isSymlink: false,
        mimeType: "",
        modifiedAtMs: null,
        name,
        originalPath: null,
        path: entryPath,
        permissionsText: null,
        sizeBytes: 0,
        symlinkTarget: null,
        trashId: null,
    };
}

/**
 * Constructs a monomorphic `TransferExecutionSummary` object from `batchContext`.
 * @param {boolean} cancelled True when transfer was cancelled or aborted.
 * @param {{
 *   failed: Array<SystemFsBatchOutcome>,
 *   replacedDestinationPaths: Set<string>,
 *   replacedSourcePaths: Set<string>,
 *   skipped: Array<SystemFsBatchOutcome>,
 *   succeeded: Array<SystemFsBatchOutcome>,
 *   trashedBeforeFailureCount: number,
 * }} batchContext Shared batch transfer context.
 * @returns {TransferExecutionSummary}
 */
export function buildTransferSummary(cancelled, batchContext) {
    return {
        cancelled,
        failed: batchContext.failed,
        outcomes: [...batchContext.succeeded, ...batchContext.skipped, ...batchContext.failed],
        replacedDestinationPaths: batchContext.replacedDestinationPaths,
        replacedSourcePaths: batchContext.replacedSourcePaths,
        skipped: batchContext.skipped,
        succeeded: batchContext.succeeded,
        trashedBeforeFailureCount: batchContext.trashedBeforeFailureCount,
    };
}

/**
 * Extracts verified Undo move records from host `succeeded` batch outcomes, excluding replaced targets,
 * overwritten batch duplicates, Keep-both renamed destinations, and rootless system entries.
 * @param {ReadonlyArray<SystemFsBatchOutcome>} succeeded Succeeded move outcomes.
 * @param {Map<string, import("../adapters/fs_adapter.js").ExplorerEntry>} entryByPath Original entries keyed by source path.
 * @param {ReadonlySet<string>} replacedSourcePaths Source paths that replaced an existing destination entry.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {ReadonlySet<string> | null} [replacedDestinationPaths] Normalized destination paths replaced during the batch.
 * @returns {Array<{ entry: import("../adapters/fs_adapter.js").ExplorerEntry, movedPath: string, parentDir: string }>}
 */
export function buildUndoMoveRecords(
    succeeded,
    entryByPath,
    replacedSourcePaths,
    mode,
    replacedDestinationPaths = null
) {
    const records = [];
    for (const outcome of succeeded) {
        const entry = replacedSourcePaths.has(outcome.sourcePath) ? null : entryByPath.get(outcome.sourcePath);
        if (!entry || !outcome.destinationPath) {
            continue;
        }
        const normalizedDest = normalizePathForCompare(outcome.destinationPath, mode);
        if (
            isNormalizedDestinationReplaced(normalizedDest, replacedDestinationPaths, mode) ||
            extractBasename(outcome.destinationPath) !== entry.name
        ) {
            continue;
        }
        const parentDir = getParentPath(entry.path, mode);
        if (parentDir !== null) {
            records.push({ entry, movedPath: outcome.destinationPath, parentDir });
        }
    }
    return records;
}

/**
 * Constructs a single-item `TransferBatchResult` placed in either the `"failed"` or `"skipped"` bucket.
 * @param {"failed" | "skipped"} bucket Target outcome bucket.
 * @param {SystemFsBatchOutcome} item Single outcome record.
 * @returns {import("../adapters/fs_adapter.js").TransferBatchResult}
 */
export function createSingleOutcomeResult(bucket, item) {
    return {
        failed: bucket === "failed" ? [item] : [],
        outcomes: [item],
        skipped: bucket === "skipped" ? [item] : [],
        succeeded: [],
    };
}

/**
 * Extracts a structured string error `.code` from `error`, or returns `fallbackCode`.
 * @param {unknown} error Caught exception.
 * @param {string} fallbackCode Default code when unavailable.
 * @returns {string}
 */
export function extractErrorCode(error, fallbackCode) {
    if (error && typeof error === "object") {
        const rawCode = /** @type {{ code?: unknown }} */ (error).code;
        if (typeof rawCode === "string" && rawCode.length > 0) {
            return rawCode;
        }
    }
    return fallbackCode;
}

/**
 * Formats a concise status message and tone summarizing a transfer batch result.
 * @param {"Copied" | "Moved"} verb Past-tense transfer verb.
 * @param {TransferExecutionSummary} result Normalized transfer outcomes.
 * @returns {{ message: string, tone: string }}
 */
export function formatTransferStatus(verb, result) {
    const baseNotice = formatBaseTransferStatus(verb, result);
    const trashedCount =
        typeof result.trashedBeforeFailureCount === "number" && result.trashedBeforeFailureCount > 0
            ? result.trashedBeforeFailureCount
            : 0;
    if (trashedCount === 0) {
        return baseNotice;
    }
    const trashNote =
        trashedCount === 1
            ? "Previous target was moved to Trash."
            : `Previous ${trashedCount} targets were moved to Trash.`;
    return {
        message: `${baseNotice.message} ${trashNote}`,
        tone: "error",
    };
}

/**
 * Returns true when `errorCode` represents a destination-exists conflict across host backends.
 * @param {unknown} errorCode Outcome error code.
 * @returns {boolean}
 */
export function isConflictErrorCode(errorCode) {
    return typeof errorCode === "string" && CONFLICT_ERROR_CODES.has(errorCode);
}

/**
 * Splits candidate transfer entries into same-parent copies, cross-directory transfers, and invalid self-descendant targets.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Cleaned entries.
 * @param {string} targetDir Target directory path.
 * @param {"copy" | "move"} mode Transfer mode.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {{
 *   crossDirEntries: Array<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   sameParentEntries: Array<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   selfTargetCount: number,
 * }}
 */
export function partitionTransferEntries(entries, targetDir, mode, capabilities) {
    const sameParentEntries = [];
    const crossDirEntries = [];
    const normalizedTarget = normalizePathCompareKey(targetDir, capabilities.mode);
    let selfTargetCount = 0;

    for (const entry of entries) {
        if (isSameOrDescendantPath(entry.path, targetDir, capabilities.mode, capabilities.pathSeparator)) {
            selfTargetCount += 1;
            continue;
        }
        const parentPath = getParentPath(entry.path, capabilities.mode) ?? "";
        const isSameParent = normalizePathCompareKey(parentPath, capabilities.mode) === normalizedTarget;
        if (isSameParent) {
            if (mode === "copy") {
                sameParentEntries.push(entry);
            }
            continue;
        }
        crossDirEntries.push(entry);
    }
    return { crossDirEntries, sameParentEntries, selfTargetCount };
}

/**
 * Records a normalized replaced destination path (plus lowercase key on case-insensitive modes).
 * @param {Set<string>} targetSet Destination tracking set.
 * @param {string} rawPath Replaced destination path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 */
export function recordReplacedDestination(targetSet, rawPath, mode) {
    const normalized = normalizePathForCompare(rawPath, mode);
    if (normalized.length === 0) {
        return;
    }
    targetSet.add(normalized);
    if (mode === "vault" || WINDOWS_DRIVE_PREFIX_PATTERN.test(normalized)) {
        targetSet.add(normalized.toLowerCase());
    }
}

/**
 * Removes `system_fs_job_cancelled` error outcomes from a single-step `TransferBatchResult`.
 * @param {import("../adapters/fs_adapter.js").TransferBatchResult} result Raw step result.
 * @returns {{ cancelled: boolean, result: import("../adapters/fs_adapter.js").TransferBatchResult }}
 */
export function stripCancelledBatchOutcomes(result) {
    const cancelled = result.failed.some((item) => item.errorCode === JOB_CANCELLED_ERROR_CODE);
    if (!cancelled) {
        return { cancelled: false, result };
    }
    return {
        cancelled: true,
        result: {
            failed: result.failed.filter((item) => item.errorCode !== JOB_CANCELLED_ERROR_CODE),
            outcomes: result.outcomes.filter((item) => item.errorCode !== JOB_CANCELLED_ERROR_CODE),
            skipped: result.skipped,
            succeeded: result.succeeded,
        },
    };
}

/**
 * Formats the primary transfer outcome message and tone prior to post-trash recovery notes.
 * @param {"Copied" | "Moved"} verb Past-tense transfer verb.
 * @param {TransferExecutionSummary} result Normalized transfer outcomes.
 * @returns {{ message: string, tone: string }}
 */
function formatBaseTransferStatus(verb, result) {
    const okCount = result.succeeded.length;
    const failCount = result.failed.length;
    const skipCount = result.skipped.length;
    const actionLabel = verb === "Copied" ? "Copy" : "Move";
    if (result.cancelled && okCount === 0 && failCount === 0) {
        if (skipCount > 0) {
            return {
                message: `Skipped ${skipCount} item${skipCount === 1 ? "" : "s"} (remaining cancelled).`,
                tone: "info",
            };
        }
        return { message: `${actionLabel} cancelled.`, tone: "info" };
    }
    if (okCount === 0 && failCount === 0 && skipCount > 0) {
        return { message: `Skipped ${skipCount} item${skipCount === 1 ? "" : "s"}.`, tone: "info" };
    }
    if (okCount === 0 && failCount > 0) {
        const reason = result.failed[0].errorCode ?? "operation_failed";
        return { message: `${actionLabel} failed (${reason}).`, tone: "error" };
    }
    if (okCount === 0) {
        return { message: "No items transferred.", tone: "info" };
    }
    if (failCount > 0 || skipCount > 0 || result.cancelled) {
        const details = [];
        if (failCount > 0) {
            details.push(`${failCount} failed`);
        }
        if (skipCount > 0) {
            details.push(`${skipCount} skipped`);
        }
        if (result.cancelled) {
            details.push("remaining cancelled");
        }
        return {
            message: `${verb} ${okCount} item${okCount === 1 ? "" : "s"} (${details.join(", ")}).`,
            tone: failCount > 0 ? "error" : "info",
        };
    }
    return {
        message: `${verb} ${okCount} item${okCount === 1 ? "" : "s"}.`,
        tone: "success",
    };
}

/**
 * Returns true when `normalizedDest` matches a destination replaced later in the same batch.
 * @param {string} normalizedDest Normalized destination path.
 * @param {ReadonlySet<string> | null} replacedDestinationPaths Replaced normalized paths.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {boolean}
 */
function isNormalizedDestinationReplaced(normalizedDest, replacedDestinationPaths, mode) {
    if (!replacedDestinationPaths || replacedDestinationPaths.size === 0) {
        return false;
    }
    if (replacedDestinationPaths.has(normalizedDest)) {
        return true;
    }
    if (mode === "vault" || WINDOWS_DRIVE_PREFIX_PATTERN.test(normalizedDest)) {
        return replacedDestinationPaths.has(normalizedDest.toLowerCase());
    }
    return false;
}

/**
 * @typedef {{
 *   cancelled: boolean,
 *   failed: Array<SystemFsBatchOutcome>,
 *   outcomes: Array<SystemFsBatchOutcome>,
 *   replacedDestinationPaths?: Set<string>,
 *   replacedSourcePaths: Set<string>,
 *   skipped: Array<SystemFsBatchOutcome>,
 *   succeeded: Array<SystemFsBatchOutcome>,
 *   trashedBeforeFailureCount?: number,
 * }} TransferExecutionSummary
 */
