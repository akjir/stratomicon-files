// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Copy and move batch transfer coordinator with Folio-aligned Replace / Skip / Keep both
 * conflict resolution, safe Trash-before-replace execution, and transfer status formatting.
 */

import { JOB_CANCELLED_ERROR_CODE } from "../domain/file_browser_constants.js";
import {
    extractLocationTitle,
    joinDirectoryPath,
    normalizePathCompareKey,
} from "../domain/file_browser_paths.js";
import {
    appendBatchResult,
    appendNonCancelledOutcomes,
    buildFailedReplaceOutcome,
    buildStubEntry,
    buildTransferSummary,
    createSingleOutcomeResult,
    extractErrorCode,
    isConflictErrorCode,
    recordReplacedDestination,
    stripCancelledBatchOutcomes,
} from "../domain/file_browser_transfer_summary.js";
import { isJobCancelledError } from "./file_browser_jobs.js";

/**
 * Executes a copy or move batch including per-item interactive conflict resolution (`Replace`, `Skip`, `Keep both`).
 * @param {{
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   capabilities: import("../adapters/fs_adapter.js").ExplorerCapabilities,
 *   crossDirEntries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   entryByPath: Map<string, import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   lifecycleSignal: AbortSignal,
 *   mode: "copy" | "move",
 *   operation?: import("./file_browser_jobs.js").FileOperationHandle | null,
 *   overlays: UiOverlayService,
 *   sameParentEntries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>,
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
 * Executes one single-item conflict action (`"skip"`, `"rename"`, or `"replace"`).
 * @param {TransferBatchContext} batchContext Shared batch transfer context.
 * @param {string} action Resolved conflict action ID.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Source entry.
 * @param {SystemFsBatchOutcome} conflictOutcome Original conflict outcome.
 * @param {string} destinationPath Full colliding destination path.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry | null} existingTarget Existing target metadata when known.
 * @param {boolean} canReplace True when replacing is supported.
 * @returns {Promise<{ cancelled: boolean, result: import("../adapters/fs_adapter.js").TransferBatchResult }>}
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
        operation,
        () => isBatchCancelled(batchContext)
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
 * Calls `adapter.copyEntries` or `adapter.moveEntries` with `conflictPolicy` and an optional tracked `jobId`.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active adapter.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Source entries.
 * @param {string} targetDir Destination directory.
 * @param {"copy" | "move"} mode Transfer mode.
 * @param {"fail" | "overwrite" | "rename" | "skip"} conflictPolicy Conflict policy.
 * @param {import("./file_browser_jobs.js").FileOperationHandle | null} [operation] Optional active operation handle.
 * @returns {Promise<import("../adapters/fs_adapter.js").TransferBatchResult>}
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
 * Prompts the user with the Folio-aligned Replace / Skip / Keep both conflict dialog.
 * @param {TransferBatchContext} batchContext Shared batch transfer context.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Source entry.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry | null} existingTarget Existing target metadata.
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
 * Replaces an existing colliding target cleanly: guards against self-replacement (including Windows
 * case-variants), pre-stats the source before any destructive Trash/delete, moves existing targets
 * to OS Trash when supported, and flags post-trash follow-up transfer failures for recovery feedback.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Source entry.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry | null} existingTarget Existing target entry metadata when known.
 * @param {string} targetDir Destination directory path.
 * @param {string} destinationPath Full colliding destination path.
 * @param {"copy" | "move"} mode Transfer mode.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {import("./file_browser_jobs.js").FileOperationHandle | null} [operation] Optional active operation handle.
 * @param {() => boolean} [isCancelled] Cancellation/abort predicate checked before destructive adapter calls.
 * @returns {Promise<{ cancelled?: boolean, result: import("../adapters/fs_adapter.js").TransferBatchResult, trashedBeforeFailure: boolean }>}
 */
async function replaceConflictingEntry(
    adapter,
    entry,
    existingTarget,
    targetDir,
    destinationPath,
    mode,
    capabilities,
    operation = null,
    isCancelled = () => Boolean(operation?.isCancelled())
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
            if (isCancelled()) {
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
            if (isCancelled()) {
                return {
                    cancelled: true,
                    result: { failed: [], outcomes: [], skipped: [], succeeded: [] },
                    trashedBeforeFailure: true,
                };
            }
            const followUpRaw = await invokeAdapterTransfer(adapter, [entry], targetDir, mode, "fail", operation);
            const followUp = stripCancelledBatchOutcomes(followUpRaw);
            return {
                cancelled: followUp.cancelled || isCancelled(),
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
        if (overwriteStripped.cancelled || isCancelled()) {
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
            if (isCancelled()) {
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
                if (isCancelled()) {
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
                if (isCancelled()) {
                    return {
                        cancelled: true,
                        result: { failed: [], outcomes: [], skipped: [], succeeded: [] },
                        trashedBeforeFailure: false,
                    };
                }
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
                    cancelled: retryStripped.cancelled || isCancelled(),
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
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry | null} existingTarget Existing target entry metadata when known.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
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
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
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
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry | null} entry Source entry.
 * @param {number} remainingCount Remaining conflict count including this item.
 * @param {string | null} rememberedAction Active `Apply to all` action ID, or `null`.
 * @returns {Promise<{ cancelled: boolean, rememberedAction: string | null, result: import("../adapters/fs_adapter.js").TransferBatchResult }>}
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
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} crossDirEntries Cross-directory entries.
 * @returns {Promise<boolean>} True when cancelled or aborted.
 */
async function runCrossDirTransfer(batchContext, crossDirEntries) {
    /** @type {import("../adapters/fs_adapter.js").TransferBatchResult} */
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
 * Pre-stats `entryPath` before destructive target removal so vanished sources fail without data loss.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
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
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   capabilities: import("../adapters/fs_adapter.js").ExplorerCapabilities,
 *   entryByPath: Map<string, import("../adapters/fs_adapter.js").ExplorerEntry>,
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

/** @typedef {import("../domain/file_browser_transfer_summary.js").TransferExecutionSummary} TransferExecutionSummary */
