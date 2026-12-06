// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Copy and move batch transfer coordinator with Folio-aligned Replace / Skip / Keep both
 * conflict resolution, safe Trash-before-replace execution, and transfer status formatting.
 */

import {
    extractLocationTitle,
    getParentPath,
    isSameOrDescendantPath,
    joinDirectoryPath,
    normalizePathForCompare,
} from "./file_browser_model.js";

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
 * Extracts verified Undo move records from host `succeeded` batch outcomes, excluding replaced targets
 * so Undo never implies restoring an overwritten or trashed sibling.
 * @param {ReadonlyArray<SystemFsBatchOutcome>} succeeded Succeeded move outcomes.
 * @param {Map<string, import("./fs_adapter.js").ExplorerEntry>} entryByPath Original entries keyed by source path.
 * @param {ReadonlySet<string>} replacedSourcePaths Source paths that replaced an existing destination entry.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {Array<{ entry: import("./fs_adapter.js").ExplorerEntry, movedPath: string, parentDir: string }>}
 */
export function buildUndoMoveRecords(succeeded, entryByPath, replacedSourcePaths, mode) {
    const records = [];
    for (const outcome of succeeded) {
        if (replacedSourcePaths.has(outcome.sourcePath)) {
            continue;
        }
        const entry = entryByPath.get(outcome.sourcePath);
        if (entry && outcome.destinationPath) {
            records.push({
                entry,
                movedPath: outcome.destinationPath,
                parentDir: getParentPath(entry.path, mode) ?? "",
            });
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
    const okCount = result.succeeded.length;
    const failCount = result.failed.length;
    const skipCount = result.skipped.length;
    const actionLabel = verb === "Copied" ? "Copy" : "Move";
    if (result.cancelled && okCount === 0 && failCount === 0) {
        return { message: `${actionLabel} cancelled.`, tone: "info" };
    }
    if (okCount === 0 && failCount === 0 && skipCount > 0) {
        return { message: `Skipped ${skipCount} item${skipCount === 1 ? "" : "s"}.`, tone: "info" };
    }
    if (okCount === 0 && failCount > 0) {
        const reason = result.failed[0].errorCode ?? "operation_failed";
        return { message: `${actionLabel} failed (${reason}).`, tone: "error" };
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
    const normalizedTarget = normalizePathForCompare(targetDir, capabilities.mode);
    let selfTargetCount = 0;

    for (const entry of entries) {
        if (
            entry.isDir &&
            isSameOrDescendantPath(entry.path, targetDir, capabilities.mode, capabilities.pathSeparator)
        ) {
            selfTargetCount += 1;
            continue;
        }
        const parentPath = getParentPath(entry.path, capabilities.mode) ?? "";
        const isSameParent = normalizePathForCompare(parentPath, capabilities.mode) === normalizedTarget;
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
 *   overlays: import("./kit/overlay_service.js").OverlayService,
 *   sameParentEntries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   targetDir: string,
 * }} options Transfer execution parameters.
 * @returns {Promise<TransferExecutionSummary>}
 */
export async function runTransferBatch(options) {
    const {
        adapter,
        capabilities,
        crossDirEntries,
        entryByPath,
        lifecycleSignal,
        mode,
        overlays,
        sameParentEntries,
        targetDir,
    } = options;
    /** @type {Array<SystemFsBatchOutcome>} */
    const succeeded = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const skipped = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const failed = [];
    /** @type {Set<string>} */
    const replacedSourcePaths = new Set();
    let cancelled = false;

    if (mode === "copy" && sameParentEntries.length > 0) {
        const sameResult = await adapter.copyEntries(sameParentEntries, targetDir, {
            conflictPolicy: "rename",
        });
        appendBatchResult(sameResult, succeeded, skipped, failed);
    }

    if (crossDirEntries.length > 0) {
        const initialResult = await invokeAdapterTransfer(adapter, crossDirEntries, targetDir, mode, "fail");
        succeeded.push(...initialResult.succeeded);
        skipped.push(...initialResult.skipped);

        const conflicts = [];
        for (const item of initialResult.failed) {
            if (item.errorCode === "system_fs_conflict") {
                conflicts.push(item);
            } else {
                failed.push(item);
            }
        }

        if (conflicts.length > 0 && !lifecycleSignal.aborted) {
            const resolved = await resolveConflictsSequentially({
                adapter,
                capabilities,
                conflicts,
                entryByPath,
                lifecycleSignal,
                mode,
                overlays,
                replacedSourcePaths,
                targetDir,
            });
            cancelled = resolved.cancelled;
            appendBatchResult(resolved, succeeded, skipped, failed);
        }
    }

    return {
        cancelled,
        failed,
        outcomes: [...succeeded, ...skipped, ...failed],
        replacedSourcePaths,
        skipped,
        succeeded,
    };
}

/**
 * Appends outcomes from one transfer batch result into aggregate arrays.
 * @param {{ failed: ReadonlyArray<SystemFsBatchOutcome>, skipped: ReadonlyArray<SystemFsBatchOutcome>, succeeded: ReadonlyArray<SystemFsBatchOutcome> }} source Source batch.
 * @param {Array<SystemFsBatchOutcome>} succeeded Aggregate succeeded array.
 * @param {Array<SystemFsBatchOutcome>} skipped Aggregate skipped array.
 * @param {Array<SystemFsBatchOutcome>} failed Aggregate failed array.
 */
function appendBatchResult(source, succeeded, skipped, failed) {
    succeeded.push(...source.succeeded);
    skipped.push(...source.skipped);
    failed.push(...source.failed);
}

/**
 * Executes one single-item conflict action (`"skip"`, `"rename"`, or `"replace"`).
 * @param {{
 *   action: string,
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   canReplace: boolean,
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   conflictOutcome: SystemFsBatchOutcome,
 *   destinationPath: string,
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   mode: "copy" | "move",
 *   replacedSourcePaths: Set<string>,
 *   targetDir: string,
 * }} options Conflict execution options.
 * @returns {Promise<import("./fs_adapter.js").TransferBatchResult>}
 */
async function applyConflictAction(options) {
    const {
        action,
        adapter,
        canReplace,
        capabilities,
        conflictOutcome,
        destinationPath,
        entry,
        mode,
        replacedSourcePaths,
        targetDir,
    } = options;
    if (action === "skip") {
        const item = { destinationPath: null, errorCode: null, sourcePath: entry.path, status: "skipped" };
        return { failed: [], outcomes: [item], skipped: [item], succeeded: [] };
    }
    if (action === "rename") {
        return invokeAdapterTransfer(adapter, [entry], targetDir, mode, "rename");
    }
    if (action !== "replace" || !canReplace) {
        return { failed: [conflictOutcome], outcomes: [conflictOutcome], skipped: [], succeeded: [] };
    }
    const replaced = await replaceConflictingEntry(
        adapter,
        entry,
        targetDir,
        destinationPath,
        mode,
        capabilities
    );
    if (replaced.succeeded.length > 0) {
        replacedSourcePaths.add(entry.path);
    }
    return replaced;
}

/**
 * Calls `adapter.copyEntries` or `adapter.moveEntries` with the requested `conflictPolicy`.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active adapter.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Source entries.
 * @param {string} targetDir Destination directory.
 * @param {"copy" | "move"} mode Transfer mode.
 * @param {"fail" | "overwrite" | "rename" | "skip"} conflictPolicy Conflict policy.
 * @returns {Promise<import("./fs_adapter.js").TransferBatchResult>}
 */
function invokeAdapterTransfer(adapter, entries, targetDir, mode, conflictPolicy) {
    return mode === "copy"
        ? adapter.copyEntries(entries, targetDir, { conflictPolicy })
        : adapter.moveEntries(entries, targetDir, { conflictPolicy });
}

/**
 * Prompts the user with the Folio-aligned Replace / Skip / Keep both conflict dialog.
 * @param {{
 *   canReplace: boolean,
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   existingTarget: import("./fs_adapter.js").ExplorerEntry | null,
 *   overlays: import("./kit/overlay_service.js").OverlayService,
 *   remainingCount: number,
 *   targetFolderLabel: string,
 * }} options Prompt context.
 * @returns {Promise<{ action: string, applyToAll: boolean } | null>}
 */
function promptConflictChoice(options) {
    const { canReplace, capabilities, entry, existingTarget, overlays, remainingCount, targetFolderLabel } = options;
    return overlays.choose({
        applyToAllLabel: remainingCount > 1 ? `Apply to remaining ${remainingCount} items` : null,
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
 * Replaces an existing colliding target cleanly: moves the existing target to OS Trash when supported
 * (supporting both files and folders safely), or falls back to host overwrite / permanent replacement.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Source entry.
 * @param {string} targetDir Destination directory path.
 * @param {string} destinationPath Full colliding destination path.
 * @param {"copy" | "move"} mode Transfer mode.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {Promise<import("./fs_adapter.js").TransferBatchResult>}
 */
async function replaceConflictingEntry(adapter, entry, targetDir, destinationPath, mode, capabilities) {
    try {
        if (capabilities.mode === "system" && capabilities.canTrash) {
            await adapter.trashEntries([buildStubEntry(destinationPath, entry.name, entry.isDir)]);
            return invokeAdapterTransfer(adapter, [entry], targetDir, mode, "fail");
        }

        const overwriteResult = await invokeAdapterTransfer(adapter, [entry], targetDir, mode, "overwrite");
        const stillConflicted =
            overwriteResult.succeeded.length === 0 &&
            overwriteResult.failed.some((item) => item.errorCode === "system_fs_conflict");
        if (stillConflicted && capabilities.mode === "system" && capabilities.canDeleteNonNom) {
            const existingTarget = await adapter.statPath(destinationPath);
            if (existingTarget?.isDir) {
                await adapter.deletePermanently([existingTarget]);
                return invokeAdapterTransfer(adapter, [entry], targetDir, mode, "fail");
            }
        }
        return overwriteResult;
    } catch {
        const failedItem = {
            destinationPath: null,
            errorCode: "replace_failed",
            sourcePath: entry.path,
            status: "error",
        };
        return { failed: [failedItem], outcomes: [failedItem], skipped: [], succeeded: [] };
    }
}

/**
 * Determines whether the active adapter can replace `existingTarget` safely.
 * @param {import("./fs_adapter.js").ExplorerEntry | null} existingTarget Existing target entry metadata when known.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {"copy" | "move"} mode Transfer mode.
 * @returns {boolean}
 */
function resolveCanReplaceTarget(existingTarget, capabilities, mode) {
    if (capabilities.mode === "system") {
        return capabilities.canTrash || capabilities.canWrite;
    }
    if (!existingTarget) {
        return mode === "copy" ? capabilities.canCopy : capabilities.canWrite;
    }
    if (existingTarget.isDir) {
        return capabilities.canDeleteNonNom;
    }
    if (mode === "copy") {
        return capabilities.canCopy;
    }
    return capabilities.canDeleteNonNom || Boolean(existingTarget.documentId);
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
 * @param {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   conflicts: ReadonlyArray<SystemFsBatchOutcome>,
 *   entryByPath: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   lifecycleSignal: AbortSignal,
 *   mode: "copy" | "move",
 *   overlays: import("./kit/overlay_service.js").OverlayService,
 *   replacedSourcePaths: Set<string>,
 *   targetDir: string,
 * }} options Conflict resolution parameters.
 * @returns {Promise<{ cancelled: boolean, failed: Array<SystemFsBatchOutcome>, skipped: Array<SystemFsBatchOutcome>, succeeded: Array<SystemFsBatchOutcome> }>}
 */
async function resolveConflictsSequentially(options) {
    const { adapter, capabilities, conflicts, entryByPath, lifecycleSignal, mode, overlays, replacedSourcePaths, targetDir } =
        options;
    const targetFolderLabel = extractLocationTitle(
        { kind: "directory", path: targetDir },
        capabilities.homeLabel
    );
    /** @type {Array<SystemFsBatchOutcome>} */
    const succeeded = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const skipped = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const failed = [];
    /** @type {string | null} */
    let rememberedAction = null;
    let cancelled = false;

    for (let index = 0; index < conflicts.length; index += 1) {
        const step = await resolveOneConflictStep({
            adapter,
            capabilities,
            conflictOutcome: conflicts[index],
            entry: entryByPath.get(conflicts[index].sourcePath) ?? null,
            lifecycleSignal,
            mode,
            overlays,
            remainingCount: conflicts.length - index,
            rememberedAction,
            replacedSourcePaths,
            targetDir,
            targetFolderLabel,
        });
        if (step.cancelled) {
            cancelled = true;
            break;
        }
        rememberedAction = step.rememberedAction;
        appendBatchResult(step.result, succeeded, skipped, failed);
    }

    return { cancelled, failed, skipped, succeeded };
}

/**
 * Handles one colliding entry: checks destination metadata, prompts if needed, and applies the chosen policy.
 * @param {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   conflictOutcome: SystemFsBatchOutcome,
 *   entry: import("./fs_adapter.js").ExplorerEntry | null,
 *   lifecycleSignal: AbortSignal,
 *   mode: "copy" | "move",
 *   overlays: import("./kit/overlay_service.js").OverlayService,
 *   remainingCount: number,
 *   rememberedAction: string | null,
 *   replacedSourcePaths: Set<string>,
 *   targetDir: string,
 *   targetFolderLabel: string,
 * }} options Single-item conflict context.
 * @returns {Promise<{ cancelled: boolean, rememberedAction: string | null, result: import("./fs_adapter.js").TransferBatchResult }>}
 */
async function resolveOneConflictStep(options) {
    const {
        adapter,
        capabilities,
        conflictOutcome,
        entry,
        lifecycleSignal,
        mode,
        overlays,
        remainingCount,
        rememberedAction,
        replacedSourcePaths,
        targetDir,
        targetFolderLabel,
    } = options;
    const emptyResult = { failed: [], outcomes: [], skipped: [], succeeded: [] };
    if (lifecycleSignal.aborted) {
        return { cancelled: true, rememberedAction, result: emptyResult };
    }
    if (!entry) {
        return {
            cancelled: false,
            rememberedAction,
            result: { failed: [conflictOutcome], outcomes: [conflictOutcome], skipped: [], succeeded: [] },
        };
    }

    const destinationPath = joinDirectoryPath(
        targetDir,
        entry.name,
        capabilities.mode,
        capabilities.pathSeparator
    );
    const existingTarget = await adapter.statPath(destinationPath).catch(() => null);
    const canReplace = resolveCanReplaceTarget(existingTarget, capabilities, mode);

    let action = rememberedAction;
    let nextRemembered = rememberedAction;
    if (action === null) {
        const decision = await promptConflictChoice({
            canReplace,
            capabilities,
            entry,
            existingTarget,
            overlays,
            remainingCount,
            targetFolderLabel,
        });
        if (!decision || lifecycleSignal.aborted) {
            return { cancelled: true, rememberedAction: nextRemembered, result: emptyResult };
        }
        action = decision.action;
        if (decision.applyToAll) {
            nextRemembered = action;
        }
    }

    const result = await applyConflictAction({
        action,
        adapter,
        canReplace,
        capabilities,
        conflictOutcome,
        destinationPath,
        entry,
        mode,
        replacedSourcePaths,
        targetDir,
    });
    return { cancelled: false, rememberedAction: nextRemembered, result };
}

/**
 * @typedef {{
 *   cancelled: boolean,
 *   failed: Array<SystemFsBatchOutcome>,
 *   outcomes: Array<SystemFsBatchOutcome>,
 *   replacedSourcePaths: Set<string>,
 *   skipped: Array<SystemFsBatchOutcome>,
 *   succeeded: Array<SystemFsBatchOutcome>,
 * }} TransferExecutionSummary
 */
