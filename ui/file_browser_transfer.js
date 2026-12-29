// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Copy and move batch transfer coordinator with Folio-aligned Replace / Skip / Keep both
 * conflict resolution, safe Trash-before-replace execution, and transfer status formatting.
 */

import { isJobCancelledError, JOB_CANCELLED_ERROR_CODE } from "./file_browser_jobs.js";
import {
    extractBasename,
    extractLocationTitle,
    getParentPath,
    isSameOrDescendantPath,
    joinDirectoryPath,
    normalizePathCompareKey,
    normalizePathForCompare,
} from "./file_browser_model.js";

const CONFLICT_ERROR_CODES = Object.freeze(
    new Set(["already_exists", "folder_already_exists", "system_fs_conflict", "target_path_exists"])
);
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:\//;

/**
 * Builds a minimal `ExplorerEntry` stub for a known path (for example Trash replacement or OS drop fallback).
 * @param {string} entryPath Absolute or vault-relative entry path.
 * @param {string} name Display filename or folder name.
 * @param {boolean} isDir True when known to be a directory.
 * @returns {import("./fs_adapter.js").ExplorerEntry}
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
 * Extracts verified Undo move records from host `succeeded` batch outcomes, excluding replaced targets,
 * overwritten batch duplicates, Keep-both renamed destinations, and rootless system entries.
 * @param {ReadonlyArray<SystemFsBatchOutcome>} succeeded Succeeded move outcomes.
 * @param {Map<string, import("./fs_adapter.js").ExplorerEntry>} entryByPath Original entries keyed by source path.
 * @param {ReadonlySet<string>} replacedSourcePaths Source paths that replaced an existing destination entry.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {ReadonlySet<string> | null} [replacedDestinationPaths] Normalized destination paths replaced during the batch.
 * @returns {Array<{ entry: import("./fs_adapter.js").ExplorerEntry, movedPath: string, parentDir: string }>}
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
 * Splits candidate transfer entries into same-parent copies, cross-directory transfers, and invalid self-descendant targets.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Cleaned entries.
 * @param {string} targetDir Target directory path.
 * @param {"copy" | "move"} mode Transfer mode.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {{
 *   crossDirEntries: Array<import("./fs_adapter.js").ExplorerEntry>,
 *   sameParentEntries: Array<import("./fs_adapter.js").ExplorerEntry>,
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
 * Executes a copy or move batch including per-item interactive conflict resolution (`Replace`, `Skip`, `Keep both`).
 * @param {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   crossDirEntries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   entryByPath: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   lifecycleSignal: AbortSignal,
 *   mode: "copy" | "move",
 *   operation?: import("./file_browser_jobs.js").FileOperationHandle | null,
 *   overlays: UiOverlayService,
 *   sameParentEntries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   targetDir: string,
 * }} options Transfer execution parameters.
 * @returns {Promise<TransferExecutionSummary>}
 */
export async function runTransferBatch(options) {
    /** @type {TransferBatchContext} */
    const batchContext = {
        adapter: options.adapter,
        capabilities: options.capabilities,
        entryByPath: options.entryByPath,
        failed: [],
        lifecycleSignal: options.lifecycleSignal,
        mode: options.mode,
        operation: options.operation ?? null,
        overlays: options.overlays,
        replacedDestinationPaths: new Set(),
        replacedSourcePaths: new Set(),
        skipped: [],
        succeeded: [],
        targetDir: options.targetDir,
        targetFolderLabel: extractLocationTitle(
            { kind: "directory", path: options.targetDir },
            options.capabilities.homeLabel
        ),
        trashedBeforeFailureCount: 0,
    };
    let cancelled = false;

    if (options.mode === "copy" && options.sameParentEntries.length > 0) {
        if (isBatchCancelled(batchContext)) {
            return buildTransferSummary(true, batchContext);
        }
        try {
            const sameResult = await invokeAdapterTransfer(
                batchContext.adapter,
                options.sameParentEntries,
                batchContext.targetDir,
                "copy",
                "rename",
                batchContext.operation
            );
            cancelled = appendNonCancelledOutcomes(sameResult, batchContext) || isBatchCancelled(batchContext);
        } catch (error) {
            if (isJobCancelledError(error)) {
                return buildTransferSummary(true, batchContext);
            }
            throw error;
        }
        if (cancelled) {
            return buildTransferSummary(true, batchContext);
        }
    }

    if (options.crossDirEntries.length > 0) {
        if (isBatchCancelled(batchContext)) {
            return buildTransferSummary(true, batchContext);
        }
        cancelled = await runCrossDirTransfer(batchContext, options.crossDirEntries);
    }

    return buildTransferSummary(cancelled || isBatchCancelled(batchContext), batchContext);
}

/**
 * Appends outcomes from one transfer batch result into `batchContext`'s aggregate arrays.
 * @param {{ failed: ReadonlyArray<SystemFsBatchOutcome>, skipped: ReadonlyArray<SystemFsBatchOutcome>, succeeded: ReadonlyArray<SystemFsBatchOutcome> }} source Source batch.
 * @param {TransferBatchContext} batchContext Shared batch transfer context.
 */
function appendBatchResult(source, batchContext) {
    batchContext.succeeded.push(...source.succeeded);
    batchContext.skipped.push(...source.skipped);
    batchContext.failed.push(...source.failed);
}

/**
 * Appends batch outcomes while filtering out `system_fs_job_cancelled` items and reporting cancellation.
 * @param {{ failed: ReadonlyArray<SystemFsBatchOutcome>, skipped: ReadonlyArray<SystemFsBatchOutcome>, succeeded: ReadonlyArray<SystemFsBatchOutcome> }} source Source batch.
 * @param {TransferBatchContext} batchContext Shared batch transfer context.
 * @returns {boolean}
 */
function appendNonCancelledOutcomes(source, batchContext) {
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
 * Executes one single-item conflict action (`"skip"`, `"rename"`, or `"replace"`).
 * @param {TransferBatchContext} batchContext Shared batch transfer context.
 * @param {string} action Resolved conflict action ID.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Source entry.
 * @param {SystemFsBatchOutcome} conflictOutcome Original conflict outcome.
 * @param {string} destinationPath Full colliding destination path.
 * @param {import("./fs_adapter.js").ExplorerEntry | null} existingTarget Existing target metadata when known.
 * @param {boolean} canReplace True when replacing is supported.
 * @returns {Promise<{ cancelled: boolean, result: import("./fs_adapter.js").TransferBatchResult }>}
 */
async function applyConflictAction(
    batchContext,
    action,
    entry,
    conflictOutcome,
    destinationPath,
    existingTarget,
    canReplace
) {
    const {
        adapter, capabilities, mode, operation, replacedDestinationPaths, replacedSourcePaths, targetDir,
    } = batchContext;
    if (action === "skip") {
        return {
            cancelled: false,
            result: createSingleOutcomeResult("skipped", {
                destinationPath: null,
                errorCode: null,
                sourcePath: entry.path,
                status: "skipped",
            }),
        };
    }
    if (action === "rename") {
        try {
            const renamed = await invokeAdapterTransfer(adapter, [entry], targetDir, mode, "rename", operation);
            const stripped = stripCancelledBatchOutcomes(renamed);
            return {
                cancelled: stripped.cancelled || isBatchCancelled(batchContext),
                result: stripped.result,
            };
        } catch (error) {
            if (isJobCancelledError(error)) {
                return { cancelled: true, result: { failed: [], outcomes: [], skipped: [], succeeded: [] } };
            }
            throw error;
        }
    }
    if (action !== "replace" || !canReplace) {
        return { cancelled: false, result: createSingleOutcomeResult("failed", conflictOutcome) };
    }
    const replaced = await replaceConflictingEntry(
        adapter,
        entry,
        existingTarget,
        targetDir,
        destinationPath,
        mode,
        capabilities,
        operation
    );
    if (replaced.trashedBeforeFailure) {
        batchContext.trashedBeforeFailureCount += 1;
    }
    if (replaced.result.succeeded.length > 0) {
        replacedSourcePaths.add(entry.path);
        recordReplacedDestination(replacedDestinationPaths, destinationPath, capabilities.mode);
        if (existingTarget?.path) {
            recordReplacedDestination(replacedDestinationPaths, existingTarget.path, capabilities.mode);
        }
    }
    return {
        cancelled: Boolean(replaced.cancelled) || isBatchCancelled(batchContext),
        result: replaced.result,
    };
}

/**
 * Constructs a failed replacement result wrapping one single-item error outcome.
 * @param {string} sourcePath Source entry path.
 * @param {string} errorCode Structured error code.
 * @param {boolean} [trashedBeforeFailure] True when an existing target was trashed before failing.
 * @returns {{ result: import("./fs_adapter.js").TransferBatchResult, trashedBeforeFailure: boolean }}
 */
function buildFailedReplaceOutcome(sourcePath, errorCode, trashedBeforeFailure = false) {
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
 * Constructs a monomorphic `TransferExecutionSummary` object from `batchContext`.
 * @param {boolean} cancelled True when transfer was cancelled or aborted.
 * @param {TransferBatchContext} batchContext Shared batch transfer context.
 * @returns {TransferExecutionSummary}
 */
function buildTransferSummary(cancelled, batchContext) {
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
 * Constructs a single-item `TransferBatchResult` placed in either the `"failed"` or `"skipped"` bucket.
 * @param {"failed" | "skipped"} bucket Target outcome bucket.
 * @param {SystemFsBatchOutcome} item Single outcome record.
 * @returns {import("./fs_adapter.js").TransferBatchResult}
 */
function createSingleOutcomeResult(bucket, item) {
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
function extractErrorCode(error, fallbackCode) {
    if (error && typeof error === "object") {
        const rawCode = /** @type {{ code?: unknown }} */ (error).code;
        if (typeof rawCode === "string" && rawCode.length > 0) {
            return rawCode;
        }
    }
    return fallbackCode;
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
 * Calls `adapter.copyEntries` or `adapter.moveEntries` with `conflictPolicy` and an optional tracked `jobId`.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active adapter.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Source entries.
 * @param {string} targetDir Destination directory.
 * @param {"copy" | "move"} mode Transfer mode.
 * @param {"fail" | "overwrite" | "rename" | "skip"} conflictPolicy Conflict policy.
 * @param {import("./file_browser_jobs.js").FileOperationHandle | null} [operation] Optional active operation handle.
 * @returns {Promise<import("./fs_adapter.js").TransferBatchResult>}
 */
function invokeAdapterTransfer(adapter, entries, targetDir, mode, conflictPolicy, operation = null) {
    return runTrackedTransferStep(operation, (jobId) => {
        const transferOptions = jobId ? { conflictPolicy, jobId } : { conflictPolicy };
        return mode === "copy"
            ? adapter.copyEntries(entries, targetDir, transferOptions)
            : adapter.moveEntries(entries, targetDir, transferOptions);
    });
}

/**
 * Returns true when the batch transfer lifecycle or operation handle has been cancelled.
 * @param {TransferBatchContext} batchContext Shared batch transfer context.
 * @returns {boolean}
 */
function isBatchCancelled(batchContext) {
    return batchContext.lifecycleSignal.aborted || Boolean(batchContext.operation?.isCancelled());
}

/**
 * Returns true when `errorCode` represents a destination-exists conflict across host backends.
 * @param {unknown} errorCode Outcome error code.
 * @returns {boolean}
 */
function isConflictErrorCode(errorCode) {
    return typeof errorCode === "string" && CONFLICT_ERROR_CODES.has(errorCode);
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
 * Prompts the user with the Folio-aligned Replace / Skip / Keep both conflict dialog.
 * @param {TransferBatchContext} batchContext Shared batch transfer context.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Source entry.
 * @param {import("./fs_adapter.js").ExplorerEntry | null} existingTarget Existing target metadata.
 * @param {boolean} canReplace True when replacing is supported.
 * @param {number} remainingCount Remaining conflict count including current item.
 * @returns {Promise<{ actionId: string, applyToAll: boolean } | null>}
 */
function promptConflictChoice(batchContext, entry, existingTarget, canReplace, remainingCount) {
    const { capabilities, overlays, targetFolderLabel } = batchContext;
    return overlays.choose({
        applyToAllLabel: remainingCount > 1 ? `Apply to remaining ${remainingCount} items` : undefined,
        choices: [
            { disabled: !canReplace, id: "replace", label: "Replace", variant: "default" },
            { id: "skip", label: "Skip", variant: "default" },
            { defaultFocus: true, id: "rename", label: "Keep both", variant: "primary" },
        ],
        lead: `\u201C${entry.name}\u201D already exists in ${targetFolderLabel}.`,
        message: resolveConflictDialogMessage(capabilities, canReplace),
        title: entry.isDir || existingTarget?.isDir ? "Folder already exists" : "File already exists",
        width: "md",
    });
}

/**
 * Records a normalized replaced destination path (plus lowercase key on case-insensitive modes).
 * @param {Set<string>} targetSet Destination tracking set.
 * @param {string} rawPath Replaced destination path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 */
function recordReplacedDestination(targetSet, rawPath, mode) {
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
 * Replaces an existing colliding target cleanly: guards against self-replacement (including Windows
 * case-variants), pre-stats the source before any destructive Trash/delete, moves existing targets
 * to OS Trash when supported, and flags post-trash follow-up transfer failures for recovery feedback.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Source entry.
 * @param {import("./fs_adapter.js").ExplorerEntry | null} existingTarget Existing target entry metadata when known.
 * @param {string} targetDir Destination directory path.
 * @param {string} destinationPath Full colliding destination path.
 * @param {"copy" | "move"} mode Transfer mode.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {import("./file_browser_jobs.js").FileOperationHandle | null} [operation] Optional active operation handle.
 * @returns {Promise<{ cancelled?: boolean, result: import("./fs_adapter.js").TransferBatchResult, trashedBeforeFailure: boolean }>}
 */
async function replaceConflictingEntry(
    adapter,
    entry,
    existingTarget,
    targetDir,
    destinationPath,
    mode,
    capabilities,
    operation = null
) {
    const entryCompareKey = normalizePathCompareKey(entry.path, capabilities.mode);
    const targetPath = existingTarget?.path || destinationPath;
    if (
        normalizePathCompareKey(targetPath, capabilities.mode) === entryCompareKey ||
        normalizePathCompareKey(destinationPath, capabilities.mode) === entryCompareKey
    ) {
        return buildFailedReplaceOutcome(entry.path, "self_replace_blocked");
    }

    let trashedExistingTarget = false;
    try {
        if (capabilities.mode === "system" && capabilities.canTrash) {
            const sourceCheck = await verifySourceExistsBeforeDestroy(adapter, entry.path);
            if (operation?.isCancelled()) {
                return {
                    cancelled: true,
                    result: { failed: [], outcomes: [], skipped: [], succeeded: [] },
                    trashedBeforeFailure: false,
                };
            }
            if (!sourceCheck.exists) {
                return buildFailedReplaceOutcome(entry.path, sourceCheck.errorCode ?? "source_not_found");
            }
            const targetIsDir = existingTarget?.isDir ?? entry.isDir;
            const targetName = existingTarget?.name || entry.name;
            await adapter.trashEntries([buildStubEntry(targetPath, targetName, targetIsDir)]);
            trashedExistingTarget = true;
            const followUpRaw = await invokeAdapterTransfer(adapter, [entry], targetDir, mode, "fail", operation);
            const followUp = stripCancelledBatchOutcomes(followUpRaw);
            return {
                cancelled: followUp.cancelled,
                result: followUp.result,
                trashedBeforeFailure: followUp.result.succeeded.length === 0,
            };
        }

        const overwriteRaw = await invokeAdapterTransfer(
            adapter,
            [entry],
            targetDir,
            mode,
            "overwrite",
            operation
        );
        const overwriteStripped = stripCancelledBatchOutcomes(overwriteRaw);
        if (overwriteStripped.cancelled) {
            return {
                cancelled: true,
                result: overwriteStripped.result,
                trashedBeforeFailure: false,
            };
        }
        const overwriteResult = overwriteStripped.result;
        const stillConflicted =
            overwriteResult.succeeded.length === 0 &&
            overwriteResult.failed.some((item) => isConflictErrorCode(item.errorCode));
        if (stillConflicted && capabilities.mode === "system" && capabilities.canDeleteNonNom) {
            const resolvedTarget = existingTarget ?? (await adapter.statPath(destinationPath).catch(() => null));
            if (operation?.isCancelled()) {
                return {
                    cancelled: true,
                    result: { failed: [], outcomes: [], skipped: [], succeeded: [] },
                    trashedBeforeFailure: false,
                };
            }
            if (resolvedTarget && (resolvedTarget.isDir || entry.isDir !== resolvedTarget.isDir)) {
                if (normalizePathCompareKey(resolvedTarget.path, capabilities.mode) === entryCompareKey) {
                    return buildFailedReplaceOutcome(entry.path, "self_replace_blocked");
                }
                const sourceCheck = await verifySourceExistsBeforeDestroy(adapter, entry.path);
                if (operation?.isCancelled()) {
                    return {
                        cancelled: true,
                        result: { failed: [], outcomes: [], skipped: [], succeeded: [] },
                        trashedBeforeFailure: false,
                    };
                }
                if (!sourceCheck.exists) {
                    return buildFailedReplaceOutcome(entry.path, sourceCheck.errorCode ?? "source_not_found");
                }
                await runTrackedTransferStep(operation, (jobId) =>
                    adapter.deletePermanently([resolvedTarget], jobId ? { jobId } : undefined)
                );
                const retryRaw = await invokeAdapterTransfer(
                    adapter,
                    [entry],
                    targetDir,
                    mode,
                    "overwrite",
                    operation
                );
                const retryStripped = stripCancelledBatchOutcomes(retryRaw);
                return {
                    cancelled: retryStripped.cancelled,
                    result: retryStripped.result,
                    trashedBeforeFailure: false,
                };
            }
        }
        return { result: overwriteResult, trashedBeforeFailure: false };
    } catch (error) {
        if (isJobCancelledError(error)) {
            return {
                cancelled: true,
                result: { failed: [], outcomes: [], skipped: [], succeeded: [] },
                trashedBeforeFailure: trashedExistingTarget,
            };
        }
        return buildFailedReplaceOutcome(
            entry.path,
            extractErrorCode(error, "replace_failed"),
            trashedExistingTarget
        );
    }
}

/**
 * Determines whether the active adapter can replace `existingTarget` safely.
 * @param {import("./fs_adapter.js").ExplorerEntry | null} existingTarget Existing target entry metadata when known.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {"copy" | "move"} mode Transfer mode.
 * @param {string} [destinationPath] Intended destination path for case-collision checks.
 * @returns {boolean}
 */
function resolveCanReplaceTarget(existingTarget, capabilities, mode, destinationPath = "") {
    if (capabilities.mode === "system") {
        const canTransfer = mode === "copy" ? capabilities.canCopy : capabilities.canWrite;
        return Boolean(canTransfer && (capabilities.canTrash || capabilities.canWrite));
    }
    if (!existingTarget) {
        return mode === "copy" ? capabilities.canCopy : capabilities.canWrite;
    }
    if (existingTarget.isDir) {
        return capabilities.canDeleteNonNom;
    }
    if (mode === "copy") {
        if (!capabilities.canCopy) {
            return false;
        }
        if (destinationPath && existingTarget.path !== destinationPath) {
            return capabilities.canDeleteNonNom || Boolean(existingTarget.documentId);
        }
        return true;
    }
    return capabilities.canWrite && (capabilities.canDeleteNonNom || Boolean(existingTarget.documentId));
}

/**
 * Returns the honest secondary explanation line shown inside the file-exists conflict dialog.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {boolean} canReplace True when the active host can replace the existing target.
 * @returns {string}
 */
function resolveConflictDialogMessage(capabilities, canReplace) {
    if (!canReplace) {
        return "Replacing is unavailable in this mode. Choose Skip or Keep both.";
    }
    if (capabilities.mode === "system" && capabilities.canTrash) {
        return "Replacing moves the one there now to the trash.";
    }
    return "Replacing permanently overwrites the existing item.";
}

/**
 * Resolves a list of colliding transfer outcomes sequentially while respecting `Apply to all` and cancellation.
 * @param {TransferBatchContext} batchContext Shared batch transfer context.
 * @param {ReadonlyArray<SystemFsBatchOutcome>} conflicts Colliding outcomes.
 * @returns {Promise<boolean>} True when cancelled or aborted.
 */
async function resolveConflictsSequentially(batchContext, conflicts) {
    /** @type {string | null} */
    let rememberedAction = null;
    for (let index = 0; index < conflicts.length; index += 1) {
        const conflictOutcome = conflicts[index];
        const entry = batchContext.entryByPath.get(conflictOutcome.sourcePath) ?? null;
        const step = await resolveOneConflictStep(
            batchContext,
            conflictOutcome,
            entry,
            conflicts.length - index,
            rememberedAction
        );
        if (step.cancelled) {
            appendBatchResult(step.result, batchContext);
            return true;
        }
        rememberedAction = step.rememberedAction;
        appendBatchResult(step.result, batchContext);
    }
    return false;
}

/**
 * Handles one colliding entry: checks destination metadata only when needed, prompts if needed, and applies policy.
 * @param {TransferBatchContext} batchContext Shared batch transfer context.
 * @param {SystemFsBatchOutcome} conflictOutcome Colliding outcome.
 * @param {import("./fs_adapter.js").ExplorerEntry | null} entry Source entry.
 * @param {number} remainingCount Remaining conflict count including this item.
 * @param {string | null} rememberedAction Active `Apply to all` action ID, or `null`.
 * @returns {Promise<{ cancelled: boolean, rememberedAction: string | null, result: import("./fs_adapter.js").TransferBatchResult }>}
 */
async function resolveOneConflictStep(batchContext, conflictOutcome, entry, remainingCount, rememberedAction) {
    const { adapter, capabilities, mode, targetDir } = batchContext;
    const emptyResult = { failed: [], outcomes: [], skipped: [], succeeded: [] };
    if (isBatchCancelled(batchContext)) {
        return { cancelled: true, rememberedAction, result: emptyResult };
    }
    if (!entry) {
        return {
            cancelled: false,
            rememberedAction,
            result: createSingleOutcomeResult("failed", conflictOutcome),
        };
    }

    const destinationPath = joinDirectoryPath(targetDir, entry.name, capabilities.mode, capabilities.pathSeparator);
    const needsTargetStat = rememberedAction === null || rememberedAction === "replace";
    const existingTarget = needsTargetStat ? await adapter.statPath(destinationPath).catch(() => null) : null;
    if (isBatchCancelled(batchContext)) {
        return { cancelled: true, rememberedAction, result: emptyResult };
    }
    const canReplace = needsTargetStat
        ? resolveCanReplaceTarget(existingTarget, capabilities, mode, destinationPath)
        : false;

    let action = rememberedAction;
    let nextRemembered = rememberedAction;
    if (action === null || (action === "replace" && !canReplace)) {
        const decision = await promptConflictChoice(
            batchContext,
            entry,
            existingTarget,
            canReplace,
            remainingCount
        );
        if (!decision || isBatchCancelled(batchContext)) {
            return { cancelled: true, rememberedAction: nextRemembered, result: emptyResult };
        }
        action = decision.actionId;
        if (decision.applyToAll) {
            nextRemembered = action;
        }
    }

    const outcome = await applyConflictAction(
        batchContext,
        action,
        entry,
        conflictOutcome,
        destinationPath,
        existingTarget,
        canReplace
    );
    return {
        cancelled: outcome.cancelled,
        rememberedAction: nextRemembered,
        result: outcome.result,
    };
}

/**
 * Runs the cross-directory transfer phase and any subsequent sequential conflict resolution.
 * @param {TransferBatchContext} batchContext Shared batch transfer context.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} crossDirEntries Cross-directory entries.
 * @returns {Promise<boolean>} True when cancelled or aborted.
 */
async function runCrossDirTransfer(batchContext, crossDirEntries) {
    /** @type {import("./fs_adapter.js").TransferBatchResult} */
    let initialResult;
    try {
        initialResult = await invokeAdapterTransfer(
            batchContext.adapter,
            crossDirEntries,
            batchContext.targetDir,
            batchContext.mode,
            "fail",
            batchContext.operation
        );
    } catch (error) {
        if (isJobCancelledError(error)) {
            return true;
        }
        throw error;
    }
    batchContext.succeeded.push(...initialResult.succeeded);
    batchContext.skipped.push(...initialResult.skipped);

    const conflicts = [];
    let sawCancelledOutcome = false;
    for (const item of initialResult.failed) {
        if (item.errorCode === JOB_CANCELLED_ERROR_CODE) {
            sawCancelledOutcome = true;
        } else if (isConflictErrorCode(item.errorCode)) {
            conflicts.push(item);
        } else {
            batchContext.failed.push(item);
        }
    }
    if (sawCancelledOutcome || isBatchCancelled(batchContext)) {
        return true;
    }
    if (conflicts.length === 0) {
        return false;
    }
    return resolveConflictsSequentially(batchContext, conflicts);
}

/**
 * Executes one host adapter RPC step with an allocated `jobId`, clearing `currentJobId` in `finally`.
 * @template T
 * @param {import("./file_browser_jobs.js").FileOperationHandle | null} operation Optional active operation handle.
 * @param {(jobId: string | undefined) => Promise<T>} runner Adapter call receiving optional `jobId`.
 * @returns {Promise<T>}
 */
async function runTrackedTransferStep(operation, runner) {
    const jobId = operation ? operation.allocateJobId() : undefined;
    try {
        return await runner(jobId);
    } finally {
        if (operation && jobId) {
            operation.clearCurrentJobId(jobId);
        }
    }
}

/**
 * Removes `system_fs_job_cancelled` error outcomes from a single-step `TransferBatchResult`.
 * @param {import("./fs_adapter.js").TransferBatchResult} result Raw step result.
 * @returns {{ cancelled: boolean, result: import("./fs_adapter.js").TransferBatchResult }}
 */
function stripCancelledBatchOutcomes(result) {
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
 * Pre-stats `entryPath` before destructive target removal so vanished sources fail without data loss.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {string} entryPath Source entry path.
 * @returns {Promise<{ errorCode: string | null, exists: boolean }>}
 */
async function verifySourceExistsBeforeDestroy(adapter, entryPath) {
    if (typeof adapter.statPath !== "function") {
        return { errorCode: null, exists: true };
    }
    try {
        const sourceEntry = await adapter.statPath(entryPath);
        if (!sourceEntry || sourceEntry.trashId !== null) {
            return { errorCode: "source_not_found", exists: false };
        }
        return { errorCode: null, exists: true };
    } catch (error) {
        return { errorCode: extractErrorCode(error, "source_not_found"), exists: false };
    }
}

/**
 * @typedef {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   entryByPath: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   failed: Array<SystemFsBatchOutcome>,
 *   lifecycleSignal: AbortSignal,
 *   mode: "copy" | "move",
 *   operation: import("./file_browser_jobs.js").FileOperationHandle | null,
 *   overlays: UiOverlayService,
 *   replacedDestinationPaths: Set<string>,
 *   replacedSourcePaths: Set<string>,
 *   skipped: Array<SystemFsBatchOutcome>,
 *   succeeded: Array<SystemFsBatchOutcome>,
 *   targetDir: string,
 *   targetFolderLabel: string,
 *   trashedBeforeFailureCount: number,
 * }} TransferBatchContext
 */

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
