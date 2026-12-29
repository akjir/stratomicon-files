// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Entry creation, single/batch rename, archive compression, Trash, permanent deletion, and
 * Empty Trash mutation flows extracted from `file_browser_ops.js`.
 * Dynamically imports the batch rename engine/modal and compress dialog on demand.
 */

import { MAX_BATCH_RENAME_ENTRIES } from "../domain/file_browser_constants.js";
import { formatPluginError } from "../domain/file_browser_formatters.js";
import { getExplorerViewState } from "../domain/file_browser_model.js";
import { isSafeSingleSegment } from "../domain/file_browser_path_security.js";
import {
    getLocationPath,
    getParentPath,
    joinDirectoryPath,
    normalizePathCompareKey,
} from "../domain/file_browser_paths.js";
import { setPendingFocusPath } from "../domain/file_browser_state.js";
import { formatOperationLabel, isJobCancelledError } from "./file_browser_jobs.js";
import { buildDirectSiblingNameSet, validateCreateCandidate } from "./file_browser_ops_helpers.js";

/** @type {typeof import("../views/file_browser_compress_dialog.js") | null} */
let cachedCompressDialogModule = null;
/** @type {{ engine: typeof import("./file_browser_batch_rename.js"), modal: typeof import("../views/file_browser_batch_rename_modal.js") } | null} */
let cachedBatchRenameModules = null;
/** @type {Promise<typeof import("../views/file_browser_compress_dialog.js")> | null} */
let pendingCompressDialogPromise = null;
/** @type {Promise<{ engine: typeof import("./file_browser_batch_rename.js"), modal: typeof import("../views/file_browser_batch_rename_modal.js") }> | null} */
let pendingBatchRenameModulesPromise = null;

/**
 * Returns true when the lifecycle has aborted or the vault/history epoch has advanced.
 * @param {AbortSignal} lifecycleSignal Plugin lifecycle abort signal.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {number} expectedEpoch Captured `state.historyEpoch`.
 * @returns {boolean}
 */
export function isOperationStale(lifecycleSignal, state, expectedEpoch) {
    return lifecycleSignal.aborted || state.historyEpoch !== expectedEpoch;
}

/**
 * Prompts for an archive filename and format (`.zip` or `.tar.gz`), then compresses the selection.
 * Dynamically imports `file_browser_compress_dialog.js` only when invoked.
 * @param {import("./file_browser_ops.js").FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 */
export async function runCompressEntries(runtime, entries) {
    const {
        adapter, documentObject, lifecycleSignal, notifyStatus, operations, overlays, refreshAllPanes, state,
    } = runtime;
    const expectedEpoch = state.historyEpoch;
    if (!state.capabilities.canCompress || runtime.compressInProgress || overlays.isModalOpen?.()) {
        return;
    }
    const location = state.navigation.location;
    const compressible = entries.filter((entry) => entry && entry.trashId === null);
    if (location.kind !== "directory" || compressible.length === 0) {
        return;
    }
    runtime.compressInProgress = true;
    /** @type {typeof import("../views/file_browser_compress_dialog.js")} */
    let compressDialog;
    try {
        compressDialog = cachedCompressDialogModule ?? (await loadCompressDialogModule());
    } catch (error) {
        runtime.compressInProgress = false;
        if (!isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            notifyStatus(formatPluginError(error), "error");
        }
        return;
    }
    let selection;
    const targetDir = getLocationPath(location);
    const mode = state.capabilities.mode;
    const caseInsensitive = mode === "vault" || state.capabilities.pathSeparator === "\\";
    try {
        if (
            !state.capabilities.canCompress ||
            overlays.isModalOpen?.() ||
            isOperationStale(lifecycleSignal, state, expectedEpoch)
        ) {
            return;
        }
        const isSearchActive = getExplorerViewState(state.navigation).searchQuery.trim().length > 0;
        const existingNames = isSearchActive
            ? new Set()
            : buildDirectSiblingNameSet(state.pane.entries, targetDir, mode, caseInsensitive);
        selection = await compressDialog.promptCompressArchive({
            caseInsensitive,
            defaultFormat: compressDialog.DEFAULT_ARCHIVE_FORMAT,
            documentObject,
            entries: compressible,
            existingNames,
            lifecycleSignal,
            overlays,
            ui: state.ui,
        });
    } finally {
        runtime.compressInProgress = false;
    }
    if (!selection || !state.capabilities.canCompress || isOperationStale(lifecycleSignal, state, expectedEpoch)) {
        return;
    }
    const archiveName = typeof selection.archiveName === "string" ? selection.archiveName.trim() : "";
    const format = selection.format;
    if (!isSafeSingleSegment(archiveName)) {
        notifyStatus("Enter a valid archive filename.", "error");
        return;
    }
    if (!compressDialog.isSupportedArchiveFormat(format)) {
        notifyStatus("Unsupported archive format. Choose ZIP or TAR.GZ.", "error");
        return;
    }
    const operation = operations.beginOperation({
        kind: "compress",
        label: formatOperationLabel("compress", compressible, archiveName),
    });
    try {
        const jobId = operation.allocateJobId();
        try {
            await adapter.compressEntries(compressible, archiveName, targetDir, { format, jobId });
        } finally {
            operation.clearCurrentJobId(jobId);
            operation.finish();
        }
        if (isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            return;
        }
        setPendingFocusPath(
            state,
            joinDirectoryPath(targetDir, archiveName, mode, state.capabilities.pathSeparator)
        );
        notifyStatus(`Created ${archiveName}.`, "success");
        await refreshAllPanes(targetDir);
    } catch (error) {
        operation.finish();
        if (isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            return;
        }
        if (isJobCancelledError(error)) {
            notifyStatus("Compression cancelled.", "info");
            await refreshAllPanes(targetDir);
            return;
        }
        notifyStatus(formatPluginError(error), "error");
    }
}

/**
 * Confirms and permanently deletes the supplied entries while enforcing host delete capability guards.
 * @param {import("./file_browser_ops.js").FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 */
export async function runDeletePermanently(runtime, entries) {
    const {
        adapter, clearSelection, lifecycleSignal, notifyStatus, operations, overlays, refreshAllPanes, state,
    } = runtime;
    const expectedEpoch = state.historyEpoch;
    const deletable = entries.filter((entry) => entry && entry.trashId === null);
    if (deletable.length === 0) {
        return;
    }
    if (state.capabilities.mode === "system" && !state.capabilities.canDeleteNonNom) {
        notifyStatus("Permanent deletion requires Stratomicon system_fs:write approval.", "error");
        return;
    }
    if (
        state.capabilities.mode === "vault" &&
        !state.capabilities.canDeleteNonNom &&
        deletable.some((entry) => entry.isDir || !entry.documentId)
    ) {
        notifyStatus(
            "Deleting folders or non-.nom files requires Stratomicon deleteVaultFile or system_fs:write support.",
            "error"
        );
        return;
    }
    const label = deletable.length === 1 ? `"${deletable[0].name}"` : `${deletable.length} items`;
    const confirmed = await overlays.confirm({
        body: `Permanently delete ${label}? This action cannot be undone.`,
        confirmDanger: true,
        confirmLabel: "Delete permanently",
        title: "Delete permanently",
    });
    if (!confirmed || isOperationStale(lifecycleSignal, state, expectedEpoch)) {
        return;
    }
    const operation = operations.beginOperation({
        kind: "delete",
        label: formatOperationLabel("delete", deletable),
    });
    try {
        const jobId = operation.allocateJobId();
        try {
            await adapter.deletePermanently(deletable, { jobId });
        } finally {
            operation.clearCurrentJobId(jobId);
            operation.finish();
        }
        if (isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            return;
        }
        clearSelection(state.pane.selection);
        notifyStatus(`Deleted ${label}.`, "success");
        await refreshAllPanes();
    } catch (error) {
        operation.finish();
        if (isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            return;
        }
        if (isJobCancelledError(error)) {
            notifyStatus("Deletion cancelled.", "info");
            await refreshAllPanes();
            return;
        }
        notifyStatus(formatPluginError(error), "error");
        await refreshAllPanes();
    }
}

/**
 * Confirms and empties OS Trash.
 * @param {import("./file_browser_ops.js").FileOperationsRuntime} runtime Shared file-operations runtime context.
 */
export async function runEmptyTrash(runtime) {
    const { adapter, lifecycleSignal, notifyStatus, overlays, refreshAllPanes, state } = runtime;
    const expectedEpoch = state.historyEpoch;
    if (!state.capabilities.canTrash) {
        notifyStatus("OS Trash requires Stratomicon system_fs:trash approval.", "error");
        return;
    }
    const confirmed = await overlays.confirm({
        body: "Permanently remove all items from Trash? This action cannot be undone.",
        confirmDanger: true,
        confirmLabel: "Empty Trash",
        title: "Empty Trash",
    });
    if (!confirmed || isOperationStale(lifecycleSignal, state, expectedEpoch)) {
        return;
    }
    try {
        await adapter.emptyTrash();
        if (isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            return;
        }
        notifyStatus("Trash emptied.", "success");
        await refreshAllPanes();
    } catch (error) {
        if (!isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            notifyStatus(formatPluginError(error), "error");
        }
    }
}

/**
 * Prompts for a new file or folder name, validates against sibling collisions, and creates the entry.
 * @param {import("./file_browser_ops.js").FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {"file" | "folder"} kind Entry kind.
 */
export async function runPromptAndCreateEntry(runtime, kind) {
    const { adapter, lifecycleSignal, notifyStatus, overlays, refreshAllPanes, state } = runtime;
    const expectedEpoch = state.historyEpoch;
    const location = state.navigation.location;
    if (location.kind !== "directory" || !state.capabilities.canWrite) {
        return;
    }
    const isFile = kind === "file";
    const targetDir = getLocationPath(location);
    const mode = state.capabilities.mode;
    const caseInsensitive = mode === "vault" || state.capabilities.pathSeparator === "\\";
    const isSearchActive = getExplorerViewState(state.navigation).searchQuery.trim().length > 0;
    const existingNames = isSearchActive
        ? new Set()
        : buildDirectSiblingNameSet(state.pane.entries, targetDir, mode, caseInsensitive);
    const rawName = await overlays.prompt({
        confirmLabel: isFile ? "Create file" : "New folder",
        defaultValue: isFile ? "untitled.txt" : "Untitled folder",
        label: isFile ? "File name" : "Folder name",
        selectStem: isFile,
        title: isFile ? "New file" : "New folder",
        validate: (candidate) => validateCreateCandidate(candidate, isFile, existingNames, caseInsensitive),
    });
    if (typeof rawName !== "string" || isOperationStale(lifecycleSignal, state, expectedEpoch)) {
        return;
    }
    const name = rawName.trim();
    const activeLoc = state.navigation.location;
    const canReadLiveEntries =
        isFile &&
        activeLoc.kind === "directory" &&
        getLocationPath(activeLoc) === targetDir &&
        getExplorerViewState(state.navigation).searchQuery.trim().length === 0;
    const latestNames = canReadLiveEntries
        ? buildDirectSiblingNameSet(state.pane.entries, targetDir, mode, caseInsensitive)
        : existingNames;
    const validationError = validateCreateCandidate(name, isFile, latestNames, caseInsensitive);
    if (validationError !== null) {
        notifyStatus(validationError, "error");
        return;
    }
    const candidatePath = joinDirectoryPath(targetDir, name, mode, state.capabilities.pathSeparator);
    if (isFile) {
        const existing = await adapter.statPath(candidatePath).catch(() => null);
        if (isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            return;
        }
        if (existing !== null) {
            notifyStatus(`"${name}" already exists in this folder.`, "error");
            return;
        }
    }
    try {
        await (isFile ? adapter.createFile(targetDir, name) : adapter.createDirectory(targetDir, name));
        if (isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            return;
        }
        setPendingFocusPath(state, candidatePath);
        notifyStatus(isFile ? `Created file ${name}.` : `Created folder ${name}.`, "success");
        await refreshAllPanes(targetDir);
    } catch (error) {
        if (!isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            notifyStatus(formatPluginError(error), "error");
        }
    }
}

/**
 * Opens the batch rename modal for multiple selected entries, executes conflict-free steps on top of
 * `adapter.renameEntry`, rolls back on mid-batch error, and records an atomic Undo/Redo entry.
 * Dynamically imports the batch rename scheduler and modal only when invoked.
 * @param {import("./file_browser_ops.js").FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 * @returns {Promise<number>}
 */
export async function runRenameEntries(runtime, entries) {
    const { adapter, documentObject, history, lifecycleSignal, notifyStatus, overlays, refreshAllPanes, state } = runtime;
    const expectedEpoch = state.historyEpoch;
    if (!state.capabilities.canWrite || runtime.batchRenameInProgress || !Array.isArray(entries)) {
        return 0;
    }
    const seenPaths = new Set();
    const cleanEntries = [];
    for (const entry of entries) {
        if (!entry || entry.trashId !== null || typeof entry.path !== "string") {
            continue;
        }
        const key = normalizePathCompareKey(entry.path, state.capabilities.mode);
        if (!seenPaths.has(key)) {
            seenPaths.add(key);
            cleanEntries.push(entry);
        }
    }
    if (cleanEntries.length === 0) {
        return 0;
    }
    if (cleanEntries.length === 1) {
        const renamed = await runRenameEntry(runtime, cleanEntries[0]);
        return renamed ? 1 : 0;
    }
    if (cleanEntries.length > MAX_BATCH_RENAME_ENTRIES) {
        notifyStatus(`Cannot batch rename more than ${MAX_BATCH_RENAME_ENTRIES} items at once.`, "error");
        return 0;
    }
    if (overlays.isModalOpen?.()) {
        return 0;
    }

    runtime.batchRenameInProgress = true;
    try {
        let loadedModules;
        try {
            loadedModules = cachedBatchRenameModules ?? (await loadBatchRenameModules());
        } catch (error) {
            if (!isOperationStale(lifecycleSignal, state, expectedEpoch)) {
                notifyStatus(formatPluginError(error), "error");
            }
            return 0;
        }
        const { engine: batchRenameEngine, modal: batchRenameModal } = loadedModules;
        if (
            !state.capabilities.canWrite ||
            overlays.isModalOpen?.() ||
            isOperationStale(lifecycleSignal, state, expectedEpoch)
        ) {
            return 0;
        }

        const plan = await batchRenameModal.openBatchRenameModal({
            adapter,
            documentObject,
            entries: cleanEntries,
            lifecycleSignal,
            overlays,
            state,
        });
        if (!plan || !plan.canExecute || plan.steps.length === 0 || isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            return 0;
        }

        const shouldContinue = () => !isOperationStale(lifecycleSignal, state, expectedEpoch);
        const commonParent = batchRenameEngine.resolveCommonParentDir(plan.items, state.capabilities.mode);
        const result = await batchRenameEngine.executeBatchRenameSteps(adapter, plan.steps, { shouldContinue });
        if (result.aborted || isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            return 0;
        }
        if (!result.ok) {
            const detail = formatPluginError(result.error);
            const message =
                result.rollbackFailedCount > 0
                    ? `Batch rename failed (${detail}); rolled back ${result.rolledBackCount} of ${result.completedSteps.length} steps.`
                    : `Batch rename failed and was rolled back: ${detail}`;
            notifyStatus(message, "error");
            await refreshAllPanes(commonParent);
            return 0;
        }
        const undoAction = batchRenameEngine.createBatchRenameUndoAction(
            adapter,
            result.completedSteps,
            plan.changedCount,
            shouldContinue
        );
        history.pushUndoAction(undoAction);
        const firstChanged = plan.items.find((item) => item.status === "changed");
        if (firstChanged) {
            setPendingFocusPath(state, firstChanged.newPath);
        }
        const countLabel = plan.changedCount === 1 ? "1 item" : `${plan.changedCount} items`;
        notifyStatus(`Renamed ${countLabel}.`, "success", history.createToastUndoHandler(undoAction));
        await refreshAllPanes(commonParent);
        return plan.changedCount;
    } finally {
        runtime.batchRenameInProgress = false;
    }
}

/**
 * Prompts for a new entry name, renames via the adapter, and pushes an undoable rename record.
 * @param {import("./file_browser_ops.js").FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry | null} entry Target entry.
 * @returns {Promise<string | null>}
 */
export async function runRenameEntry(runtime, entry) {
    const { adapter, history, lifecycleSignal, notifyStatus, overlays, refreshAllPanes, state } = runtime;
    const expectedEpoch = state.historyEpoch;
    if (!entry || entry.trashId !== null || !state.capabilities.canWrite) {
        return null;
    }
    const rawNewName = await overlays.prompt({
        confirmLabel: "Rename",
        defaultValue: entry.name,
        label: "New name",
        selectStem: !entry.isDir,
        title: "Rename",
        validate: (candidate) =>
            isSafeSingleSegment(candidate) ? null : "Enter a valid name without slashes or traversal.",
    });
    if (typeof rawNewName !== "string" || isOperationStale(lifecycleSignal, state, expectedEpoch)) {
        return null;
    }
    const newName = rawNewName.trim();
    if (!newName || newName === entry.name) {
        return null;
    }
    if (!isSafeSingleSegment(newName)) {
        notifyStatus("Enter a valid name without slashes or traversal.", "error");
        return null;
    }
    const parentDir = getParentPath(entry.path, state.capabilities.mode) ?? "";
    const fallbackPath = joinDirectoryPath(parentDir, newName, state.capabilities.mode, state.capabilities.pathSeparator);
    try {
        const updated = await adapter.renameEntry(entry, newName);
        if (isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            return null;
        }
        const renamedPath = updated?.path || fallbackPath;
        const renamedEntry = { ...entry, name: newName, path: renamedPath };
        const renameAction = {
            label: `rename ${entry.name}`,
            redo: async () => { await adapter.renameEntry(entry, newName); },
            undo: async () => { await adapter.renameEntry(renamedEntry, entry.name); },
        };
        history.pushUndoAction(renameAction);
        setPendingFocusPath(state, renamedPath);
        notifyStatus(`Renamed to ${newName}.`, "success", history.createToastUndoHandler(renameAction));
        await refreshAllPanes(parentDir);
        return renamedPath;
    } catch (error) {
        if (!isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            notifyStatus(formatPluginError(error), "error");
        }
        return null;
    }
}

/**
 * Moves non-trashed entries into OS Trash and refreshes panes.
 * @param {import("./file_browser_ops.js").FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 * @param {{ preserveSelection?: boolean }} options Trash options.
 * @returns {Promise<boolean>}
 */
export async function runTrashEntries(runtime, entries, options) {
    const { adapter, clearSelection, lifecycleSignal, notifyStatus, refreshAllPanes, state } = runtime;
    const expectedEpoch = state.historyEpoch;
    const trashable = entries.filter((entry) => entry && entry.trashId === null);
    if (trashable.length === 0) {
        return false;
    }
    if (!state.capabilities.canTrash) {
        notifyStatus("Moving items to Trash requires Stratomicon system_fs:trash approval.", "error");
        return false;
    }
    try {
        await adapter.trashEntries(trashable);
        if (isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            return false;
        }
        if (!options.preserveSelection) {
            clearSelection(state.pane.selection);
        }
        notifyStatus(`Moved ${trashable.length} item${trashable.length === 1 ? "" : "s"} to Trash.`, "success");
        await refreshAllPanes();
        return true;
    } catch (error) {
        if (!isOperationStale(lifecycleSignal, state, expectedEpoch)) {
            notifyStatus(formatPluginError(error), "error");
            await refreshAllPanes();
        }
        return false;
    }
}

function loadBatchRenameModules() {
    if (cachedBatchRenameModules !== null) {
        return Promise.resolve(cachedBatchRenameModules);
    }
    if (pendingBatchRenameModulesPromise === null) {
        pendingBatchRenameModulesPromise = Promise.all([
            import("./file_browser_batch_rename.js"),
            import("../views/file_browser_batch_rename_modal.js"),
        ])
            .then(([engine, modal]) => {
                cachedBatchRenameModules = { engine, modal };
                return cachedBatchRenameModules;
            })
            .finally(() => {
                pendingBatchRenameModulesPromise = null;
            });
    }
    return pendingBatchRenameModulesPromise;
}

function loadCompressDialogModule() {
    if (cachedCompressDialogModule !== null) {
        return Promise.resolve(cachedCompressDialogModule);
    }
    if (pendingCompressDialogPromise === null) {
        pendingCompressDialogPromise = import("../views/file_browser_compress_dialog.js")
            .then((mod) => {
                cachedCompressDialogModule = mod;
                return mod;
            })
            .finally(() => {
                pendingCompressDialogPromise = null;
            });
    }
    return pendingCompressDialogPromise;
}
