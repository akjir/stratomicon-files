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

const TRAILING_SEPARATORS_PATTERN = /[\\/]+$/;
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
        if (isSameOrDescendantPath(entry.path, targetDir, capabilities.mode, capabilities.pathSeparator)) {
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
    /** @type {Set<string>} */
    const replacedDestinationPaths = new Set();
    let cancelled = false;

    if (mode === "copy" && sameParentEntries.length > 0) {
        if (lifecycleSignal.aborted) {
            return buildTransferSummary(true, succeeded, skipped, failed, replacedSourcePaths, replacedDestinationPaths);
        }
        const sameResult = await adapter.copyEntries(sameParentEntries, targetDir, {
            conflictPolicy: "rename",
        });
        appendBatchResult(sameResult, succeeded, skipped, failed);
    }

    if (crossDirEntries.length > 0) {
        if (lifecycleSignal.aborted) {
            return buildTransferSummary(true, succeeded, skipped, failed, replacedSourcePaths, replacedDestinationPaths);
        }
        cancelled = await runCrossDirTransfer({
            adapter,
            capabilities,
            crossDirEntries,
            entryByPath,
            failed,
            lifecycleSignal,
            mode,
            overlays,
            replacedDestinationPaths,
            replacedSourcePaths,
            skipped,
            succeeded,
            targetDir,
        });
    }

    return buildTransferSummary(cancelled, succeeded, skipped, failed, replacedSourcePaths, replacedDestinationPaths);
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
 * @param {ConflictActionOptions} options Conflict execution options.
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
        existingTarget,
        mode,
        replacedDestinationPaths,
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
        existingTarget,
        targetDir,
        destinationPath,
        mode,
        capabilities
    );
    if (replaced.succeeded.length > 0) {
        replacedSourcePaths.add(entry.path);
        recordReplacedDestination(replacedDestinationPaths, destinationPath, capabilities.mode);
        if (existingTarget?.path) {
            recordReplacedDestination(replacedDestinationPaths, existingTarget.path, capabilities.mode);
        }
    }
    return replaced;
}

/**
 * Constructs a monomorphic `TransferExecutionSummary` object.
 * @param {boolean} cancelled True when transfer was cancelled or aborted.
 * @param {Array<SystemFsBatchOutcome>} succeeded Succeeded items.
 * @param {Array<SystemFsBatchOutcome>} skipped Skipped items.
 * @param {Array<SystemFsBatchOutcome>} failed Failed items.
 * @param {Set<string>} replacedSourcePaths Source paths that replaced existing items.
 * @param {Set<string>} replacedDestinationPaths Normalized destination paths replaced in this batch.
 * @returns {TransferExecutionSummary}
 */
function buildTransferSummary(
    cancelled,
    succeeded,
    skipped,
    failed,
    replacedSourcePaths,
    replacedDestinationPaths
) {
    return {
        cancelled,
        failed,
        outcomes: [...succeeded, ...skipped, ...failed],
        replacedDestinationPaths,
        replacedSourcePaths,
        skipped,
        succeeded,
    };
}

/**
 * Extracts the final non-empty basename segment from a file or folder path.
 * @param {string} entryPath File or folder path.
 * @returns {string}
 */
function extractBasename(entryPath) {
    const trimmed = String(entryPath ?? "").replace(TRAILING_SEPARATORS_PATTERN, "");
    if (trimmed.length === 0) {
        return "";
    }
    const lastSep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    return lastSep >= 0 ? trimmed.slice(lastSep + 1) : trimmed;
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
 * Replaces an existing colliding target cleanly: moves the existing target to OS Trash when supported
 * (supporting both files and folders safely), or falls back to host overwrite / permanent replacement.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Source entry.
 * @param {import("./fs_adapter.js").ExplorerEntry | null} existingTarget Existing target entry metadata when known.
 * @param {string} targetDir Destination directory path.
 * @param {string} destinationPath Full colliding destination path.
 * @param {"copy" | "move"} mode Transfer mode.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {Promise<import("./fs_adapter.js").TransferBatchResult>}
 */
async function replaceConflictingEntry(
    adapter,
    entry,
    existingTarget,
    targetDir,
    destinationPath,
    mode,
    capabilities
) {
    try {
        if (capabilities.mode === "system" && capabilities.canTrash) {
            const targetIsDir = existingTarget?.isDir ?? entry.isDir;
            const targetPath = existingTarget?.path || destinationPath;
            const targetName = existingTarget?.name || entry.name;
            await adapter.trashEntries([buildStubEntry(targetPath, targetName, targetIsDir)]);
            return invokeAdapterTransfer(adapter, [entry], targetDir, mode, "fail");
        }

        const overwriteResult = await invokeAdapterTransfer(adapter, [entry], targetDir, mode, "overwrite");
        const stillConflicted =
            overwriteResult.succeeded.length === 0 &&
            overwriteResult.failed.some((item) => item.errorCode === "system_fs_conflict");
        if (stillConflicted && capabilities.mode === "system" && capabilities.canDeleteNonNom) {
            const resolvedTarget = existingTarget ?? (await adapter.statPath(destinationPath).catch(() => null));
            if (resolvedTarget && (resolvedTarget.isDir || entry.isDir !== resolvedTarget.isDir)) {
                await adapter.deletePermanently([resolvedTarget]);
                return invokeAdapterTransfer(adapter, [entry], targetDir, mode, "overwrite");
            }
        }
        return overwriteResult;
    } catch (error) {
        const failedItem = {
            destinationPath: null,
            errorCode: extractErrorCode(error, "replace_failed"),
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
 * @param {ConflictSequenceOptions} options Conflict resolution parameters.
 * @returns {Promise<{ cancelled: boolean, failed: Array<SystemFsBatchOutcome>, skipped: Array<SystemFsBatchOutcome>, succeeded: Array<SystemFsBatchOutcome> }>}
 */
async function resolveConflictsSequentially(options) {
    const {
        adapter,
        capabilities,
        conflicts,
        entryByPath,
        lifecycleSignal,
        mode,
        overlays,
        replacedDestinationPaths,
        replacedSourcePaths,
        targetDir,
    } = options;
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
            replacedDestinationPaths,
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
 * Handles one colliding entry: checks destination metadata only when needed, prompts if needed, and applies policy.
 * @param {ConflictStepOptions} options Single-item conflict context.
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
        replacedDestinationPaths,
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
    const needsTargetStat = rememberedAction === null || rememberedAction === "replace";
    const existingTarget = needsTargetStat
        ? await adapter.statPath(destinationPath).catch(() => null)
        : null;
    if (lifecycleSignal.aborted) {
        return { cancelled: true, rememberedAction, result: emptyResult };
    }
    const canReplace = needsTargetStat
        ? resolveCanReplaceTarget(existingTarget, capabilities, mode, destinationPath)
        : false;

    let action = rememberedAction;
    let nextRemembered = rememberedAction;
    if (action === null || (action === "replace" && !canReplace)) {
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
        existingTarget,
        mode,
        replacedDestinationPaths,
        replacedSourcePaths,
        targetDir,
    });
    return { cancelled: false, rememberedAction: nextRemembered, result };
}

/**
 * Runs the cross-directory transfer phase and any subsequent sequential conflict resolution.
 * @param {CrossDirTransferOptions} options Cross-directory transfer context.
 * @returns {Promise<boolean>} True when cancelled or aborted.
 */
async function runCrossDirTransfer(options) {
    const {
        adapter,
        capabilities,
        crossDirEntries,
        entryByPath,
        failed,
        lifecycleSignal,
        mode,
        overlays,
        replacedDestinationPaths,
        replacedSourcePaths,
        skipped,
        succeeded,
        targetDir,
    } = options;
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
    if (conflicts.length === 0) {
        return false;
    }
    if (lifecycleSignal.aborted) {
        return true;
    }
    const resolved = await resolveConflictsSequentially({
        adapter,
        capabilities,
        conflicts,
        entryByPath,
        lifecycleSignal,
        mode,
        overlays,
        replacedDestinationPaths,
        replacedSourcePaths,
        targetDir,
    });
    appendBatchResult(resolved, succeeded, skipped, failed);
    return resolved.cancelled;
}

/**
 * @typedef {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   mode: "copy" | "move",
 *   replacedDestinationPaths: Set<string>,
 *   replacedSourcePaths: Set<string>,
 *   targetDir: string,
 * }} ConflictTransferBase
 */

/**
 * @typedef {ConflictTransferBase & {
 *   action: string,
 *   canReplace: boolean,
 *   conflictOutcome: SystemFsBatchOutcome,
 *   destinationPath: string,
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   existingTarget: import("./fs_adapter.js").ExplorerEntry | null,
 * }} ConflictActionOptions
 */

/**
 * @typedef {ConflictTransferBase & {
 *   conflicts: ReadonlyArray<SystemFsBatchOutcome>,
 *   entryByPath: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   lifecycleSignal: AbortSignal,
 *   overlays: import("./kit/overlay_service.js").OverlayService,
 * }} ConflictSequenceOptions
 */

/**
 * @typedef {ConflictTransferBase & {
 *   conflictOutcome: SystemFsBatchOutcome,
 *   entry: import("./fs_adapter.js").ExplorerEntry | null,
 *   lifecycleSignal: AbortSignal,
 *   overlays: import("./kit/overlay_service.js").OverlayService,
 *   remainingCount: number,
 *   rememberedAction: string | null,
 *   targetFolderLabel: string,
 * }} ConflictStepOptions
 */

/**
 * @typedef {ConflictTransferBase & {
 *   crossDirEntries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   entryByPath: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   failed: Array<SystemFsBatchOutcome>,
 *   lifecycleSignal: AbortSignal,
 *   overlays: import("./kit/overlay_service.js").OverlayService,
 *   skipped: Array<SystemFsBatchOutcome>,
 *   succeeded: Array<SystemFsBatchOutcome>,
 * }} CrossDirTransferOptions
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
 * }} TransferExecutionSummary
 */
