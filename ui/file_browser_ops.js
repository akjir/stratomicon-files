// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * File mutation, clipboard, drag-and-drop transfer, Trash, Quick Preview, and undo/redo
 * operations delegated by `file_browser_controller.js`.
 */

import {
    createBatchRenameUndoAction,
    executeBatchRenameSteps,
    MAX_BATCH_RENAME_ENTRIES,
    resolveCommonParentDir,
} from "./file_browser_batch_rename.js";
import { openBatchRenameModal } from "./file_browser_batch_rename_modal.js";
import {
    DEFAULT_ARCHIVE_FORMAT, isSupportedArchiveFormat, promptCompressArchive,
} from "./file_browser_compress_dialog.js";
import {
    createFileOperationTracker, formatOperationLabel, isJobCancelledError,
} from "./file_browser_jobs.js";
import {
    createExplorerLocation, formatPluginError, getExplorerViewState, getLocationPath, getParentPath,
    isSafeSingleSegment, isSafeSystemPath, joinDirectoryPath, normalizePathCompareKey, PLUGIN_ID,
} from "./file_browser_model.js";
import {
    appendSelfTargetWarning, buildDirectSiblingNameSet, collectCopyPaths, collectOpenSiblingPaths,
    copyPathText, createMoveUndoAction, createUndoHistoryController, deduplicateValidSystemPaths,
    emptyTransferResult, formatCopyPathToast, openEntryPreviewModal, statPathsInChunks, validateCreateCandidate,
} from "./file_browser_ops_helpers.js";
import { usesStratomiconFileHandling } from "./file_browser_state.js";
import {
    buildUndoMoveRecords, formatTransferStatus, partitionTransferEntries, runTransferBatch,
} from "./file_browser_transfer.js";

const MAX_COPY_PATHS = 2000;
const MAX_COPY_PATH_CHARS = 4096;
const MAX_COPY_TEXT_CHARS = 262_144;
const MAX_COPY_TOAST_CHARS = 200;

/**
 * Creates the file-operation command handler bundle bound to controller state and adapter.
 * @param {FileOperationsDeps} deps Operation dependencies.
 * @returns {FileOperationsApi}
 */
export function createFileOperations(deps) {
    const {
        adapter, documentObject, globalObject, lifecycleSignal,
        navigatePane, notifyStatus, overlays, pluginId = PLUGIN_ID, refreshAllPanes,
        renderChromeOnly = () => {}, shell, state,
    } = deps;
    const { clearSelection } = state.ui.selection;
    if (!Array.isArray(state.activeOperations)) {
        state.activeOperations = [];
    }
    const operations = createFileOperationTracker({
        activeOperations: state.activeOperations,
        adapter,
        lifecycleSignal,
        onChange: () => renderChromeOnly(),
        windowId: state.windowId ?? null,
    });

    const notifySiblingsMutated = (targetDir = null) => {
        if (!lifecycleSignal.aborted && typeof shell?.emit === "function") {
            try {
                void Promise.resolve(
                    shell.emit(`${pluginId}:fs-mutated`, {
                        sourceWindowId: state.windowId ?? null,
                        targetDir,
                    })
                ).catch(() => {});
            } catch {
                // Ignore cross-window broadcast errors in isolated test doubles.
            }
        }
    };

    const refreshAndBroadcast = async (targetDir = null) => {
        notifySiblingsMutated(targetDir);
        await refreshAllPanes();
    };

    const history = createUndoHistoryController({
        lifecycleSignal,
        notifyStatus,
        refreshAllPanes: () => refreshAndBroadcast(),
        state,
    });

    /** @type {FileOperationsRuntime} */
    const runtime = {
        adapter, batchRenameInProgress: false, clearSelection, documentObject, history, lifecycleSignal, notifyStatus,
        operations, overlays, refreshAllPanes: refreshAndBroadcast, state,
    };

    const executeTransfer = async (entries, targetDir, mode, options = {}) => {
        const expectedEpoch = state.historyEpoch;
        const cleanEntries = entries.filter((entry) => entry && entry.trashId === null);
        if (cleanEntries.length === 0) {
            return emptyTransferResult();
        }
        const capabilityError = validateTransferCapability(state.capabilities, mode);
        if (capabilityError !== null) {
            notifyStatus(capabilityError, "error");
            return emptyTransferResult();
        }
        const partition = partitionTransferEntries(cleanEntries, targetDir, mode, state.capabilities);
        if (partition.sameParentEntries.length === 0 && partition.crossDirEntries.length === 0) {
            if (partition.selfTargetCount > 0) {
                notifyStatus(
                    mode === "copy"
                        ? "Cannot copy a folder into itself."
                        : "Cannot move a folder into itself.",
                    "error"
                );
            }
            return emptyTransferResult();
        }

        const entryByPath = new Map(cleanEntries.map((entry) => [entry.path, entry]));
        const transferEntries = [...partition.sameParentEntries, ...partition.crossDirEntries];
        const operation = operations.beginOperation({
            kind: mode,
            label: formatOperationLabel(mode, transferEntries),
        });
        try {
            let aggregate;
            try {
                aggregate = await runTransferBatch({
                    adapter, capabilities: state.capabilities, crossDirEntries: partition.crossDirEntries,
                    entryByPath, lifecycleSignal, mode, operation, overlays,
                    sameParentEntries: partition.sameParentEntries, targetDir,
                });
            } finally {
                operation.finish();
            }
            if (isOperationStale(lifecycleSignal, state, expectedEpoch)) {
                return aggregate;
            }
            reportTransferOutcome(runtime, aggregate, entryByPath, mode, partition.selfTargetCount, targetDir, expectedEpoch);
            if (typeof options?.onBeforeRefresh === "function") {
                options.onBeforeRefresh(aggregate);
            }
            await refreshAndBroadcast(targetDir);
            return aggregate;
        } catch (error) {
            operation.finish();
            if (!isOperationStale(lifecycleSignal, state, expectedEpoch)) {
                notifyStatus(formatPluginError(error), "error");
                await refreshAndBroadcast(targetDir);
            }
            return emptyTransferResult();
        }
    };

    const previewEntry = (entry) => {
        if (!entry) {
            return;
        }
        openEntryPreviewModal({
            adapter, documentObject, entry, lifecycleSignal, onOpenEntry: openEntry, overlays, state,
            useFileHandling: usesStratomiconFileHandling(entry, state, shell ?? null),
        });
    };

    const openEntry = async (entry, appId = null) => {
        if (!entry) {
            return;
        }
        if (entry.trashId !== null) {
            previewEntry(entry);
            return;
        }
        if (entry.isDir) {
            await navigatePane(
                createExplorerLocation(
                    { kind: "directory", path: entry.path, title: entry.name, tooltip: entry.path },
                    state.capabilities.homeLabel
                )
            );
            return;
        }
        const hasExplicitApp = typeof appId === "string" && appId.length > 0;
        const canRouteViaFileHandling = !hasExplicitApp && usesStratomiconFileHandling(entry, state, shell ?? null);
        if (state.capabilities.mode === "system" && !state.capabilities.canOpenWith && !canRouteViaFileHandling) {
            notifyStatus("Opening files externally requires Stratomicon os:launch approval.", "error");
            return;
        }
        try {
            if (canRouteViaFileHandling) {
                const siblings = collectOpenSiblingPaths(state.pane.visibleRows, entry);
                const hasSystemVaultPath =
                    state.capabilities.mode === "system" &&
                    typeof state.activeVaultPath === "string" &&
                    state.activeVaultPath.length > 0;
                /** @type {import("./fs_adapter.js").ExplorerOpenEntryOptions | undefined} */
                let openOptions;
                if (hasSystemVaultPath || siblings !== null) {
                    openOptions = {};
                    if (hasSystemVaultPath) {
                        openOptions.activeVaultPath = state.activeVaultPath;
                    }
                    if (siblings !== null) {
                        openOptions.siblings = siblings;
                    }
                }
                await adapter.openEntry(entry, appId, openOptions);
            } else {
                await adapter.openEntry(entry, appId);
            }
        } catch (error) {
            if (!lifecycleSignal.aborted) {
                notifyStatus(formatPluginError(error), "error");
            }
        }
    };

    const openEntryExternally = async (entry) => {
        if (!entry || entry.isDir || entry.trashId !== null) {
            return;
        }
        try {
            if (typeof adapter.openExternally === "function") {
                await adapter.openExternally(entry);
            } else {
                await adapter.openEntry(entry, null);
            }
        } catch (error) {
            if (!lifecycleSignal.aborted) {
                notifyStatus(formatPluginError(error), "error");
            }
        }
    };

    return {
        cancelActiveOperation: () => operations.cancelActive(),
        cancelAllOperations: (cancelOptions) => operations.cancelAll(cancelOptions),
        compressEntries: (entries) => runCompressEntries(runtime, entries),
        async copyPath(entryOrEntries) {
            if (lifecycleSignal.aborted) {
                return;
            }
            const resolvedPaths = collectCopyPaths(entryOrEntries, {
                homeLabel: state.capabilities.homeLabel, maxPathChars: MAX_COPY_PATH_CHARS,
                maxPaths: MAX_COPY_PATHS, maxTextChars: MAX_COPY_TEXT_CHARS,
            });
            if (resolvedPaths.length === 0) {
                return;
            }
            await copyPathText({
                globalObject, lifecycleSignal, notifyStatus, shell,
                successMessage: formatCopyPathToast(resolvedPaths, MAX_COPY_TOAST_CHARS),
                text: resolvedPaths.join("\n"),
            });
        },
        createFile: () => runPromptAndCreateEntry(runtime, "file"),
        createFolder: () => runPromptAndCreateEntry(runtime, "folder"),
        deletePermanently: (entries) => runDeletePermanently(runtime, entries),
        emptyTrash: () => runEmptyTrash(runtime),
        executeTransfer,
        hasCancelableOperation: () => operations.hasCancelable(),
        async importExternalDrop(rawPaths, explicitTargetDir = null) {
            const expectedEpoch = state.historyEpoch;
            const targetDir = resolveDropTargetDir(runtime, explicitTargetDir);
            if (targetDir === null || !Array.isArray(rawPaths) || rawPaths.length === 0) {
                return;
            }
            const validPaths = deduplicateValidSystemPaths(rawPaths);
            if (validPaths.length === 0) {
                return;
            }
            const dropEntries = await statPathsInChunks(adapter, validPaths, lifecycleSignal);
            if (!dropEntries || isOperationStale(lifecycleSignal, state, expectedEpoch)) {
                return;
            }
            await executeTransfer(dropEntries, targetDir, "copy");
        },
        openEntry,
        openEntryExternally,
        async paste(explicitTargetDir = null) {
            if (state.clipboard.entries.length === 0) {
                return;
            }
            const location = state.navigation.location;
            const targetDir =
                explicitTargetDir !== null
                    ? explicitTargetDir
                    : location.kind === "directory"
                      ? getLocationPath(location)
                      : null;
            if (targetDir === null) {
                return;
            }
            const entries = [...state.clipboard.entries];
            const mode = state.clipboard.mode;
            await executeTransfer(entries, targetDir, mode === "cut" ? "move" : "copy", {
                onBeforeRefresh(result) {
                    pruneCompletedCutClipboardEntries(state, mode, result);
                },
            });
        },
        previewEntry,
        renameEntries: (entries) => runRenameEntries(runtime, entries),
        renameEntry: (entry) => runRenameEntry(runtime, entry),
        runRedo: history.runRedo,
        runUndo: history.runUndo,
        trashEntries: (entries, options = {}) => runTrashEntries(runtime, entries, options),
    };
}

/**
 * Returns true when the lifecycle has aborted or the vault/history epoch has advanced.
 * @param {AbortSignal} lifecycleSignal Plugin lifecycle abort signal.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {number} expectedEpoch Captured `state.historyEpoch`.
 * @returns {boolean}
 */
function isOperationStale(lifecycleSignal, state, expectedEpoch) {
    return lifecycleSignal.aborted || state.historyEpoch !== expectedEpoch;
}

/**
 * Removes successfully moved paths from the clipboard after a Cut paste completes.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {"copy" | "cut"} transferClipboardMode Clipboard mode captured before transfer.
 * @param {import("./file_browser_transfer.js").TransferExecutionSummary} result Transfer summary.
 */
function pruneCompletedCutClipboardEntries(state, transferClipboardMode, result) {
    if (
        transferClipboardMode !== "cut" ||
        state.clipboard.mode !== "cut" ||
        result.succeeded.length === 0
    ) {
        return;
    }
    const movedSources = new Set(result.succeeded.map((item) => item.sourcePath));
    state.clipboard.entries = state.clipboard.entries.filter((item) => !movedSources.has(item.path));
    state.clipboard.paths = state.clipboard.entries.map((item) => item.path);
    if (state.clipboard.entries.length === 0) {
        state.clipboard.clipboardId = null;
        state.clipboard.mode = "copy";
    }
}

/**
 * Records move undo history (when applicable) and emits the final transfer status toast.
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {import("./file_browser_transfer.js").TransferExecutionSummary} aggregate Batch execution summary.
 * @param {Map<string, import("./fs_adapter.js").ExplorerEntry>} entryByPath Source entries keyed by path.
 * @param {"copy" | "move"} mode Transfer mode.
 * @param {number} selfTargetCount Skipped self-target count.
 * @param {string} targetDir Destination directory path.
 * @param {number} expectedEpoch Captured `state.historyEpoch`.
 */
function reportTransferOutcome(runtime, aggregate, entryByPath, mode, selfTargetCount, targetDir, expectedEpoch) {
    const { adapter, history, lifecycleSignal, notifyStatus, state } = runtime;
    if (mode === "move") {
        const movedRecords = buildUndoMoveRecords(
            aggregate.succeeded, entryByPath, aggregate.replacedSourcePaths,
            state.capabilities.mode, aggregate.replacedDestinationPaths
        );
        let toastUndoHandler = null;
        if (movedRecords.length > 0) {
            const moveAction = createMoveUndoAction(
                adapter, movedRecords, targetDir, () => !isOperationStale(lifecycleSignal, state, expectedEpoch)
            );
            history.pushUndoAction(moveAction);
            toastUndoHandler = history.createToastUndoHandler(moveAction);
        }
        const notice = appendSelfTargetWarning(formatTransferStatus("Moved", aggregate), selfTargetCount);
        notifyStatus(notice.message, notice.tone, toastUndoHandler);
        return;
    }
    const notice = appendSelfTargetWarning(formatTransferStatus("Copied", aggregate), selfTargetCount);
    notifyStatus(notice.message, notice.tone);
}

/**
 * Validates desktop drop capabilities and resolves the safe destination directory path.
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {string | null} explicitTargetDir Optional drop-target directory override.
 * @returns {string | null}
 */
function resolveDropTargetDir(runtime, explicitTargetDir) {
    const { notifyStatus, state } = runtime;
    if (state.capabilities.mode !== "system") {
        notifyStatus("External OS file drop requires approved Desktop System-FS permissions.", "info");
        return null;
    }
    if (!state.capabilities.canCopy) {
        notifyStatus("Copying dropped files requires Stratomicon system_fs:write approval.", "error");
        return null;
    }
    const location = state.navigation.location;
    const targetDir =
        explicitTargetDir !== null
            ? explicitTargetDir
            : location.kind === "directory"
              ? getLocationPath(location)
              : null;
    return targetDir && isSafeSystemPath(targetDir) ? targetDir : null;
}

/**
 * Prompts for an archive filename and format (`.zip` or `.tar.gz`), then compresses the selection.
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 */
async function runCompressEntries(runtime, entries) {
    const {
        adapter, documentObject, lifecycleSignal, notifyStatus, operations, overlays, refreshAllPanes, state,
    } = runtime;
    const expectedEpoch = state.historyEpoch;
    if (!state.capabilities.canCompress) {
        return;
    }
    const location = state.navigation.location;
    const compressible = entries.filter((entry) => entry && entry.trashId === null);
    if (location.kind !== "directory" || compressible.length === 0) {
        return;
    }
    const targetDir = getLocationPath(location);
    const mode = state.capabilities.mode;
    const caseInsensitive = mode === "vault" || state.capabilities.pathSeparator === "\\";
    const isSearchActive = getExplorerViewState(state.navigation).searchQuery.trim().length > 0;
    const existingNames = isSearchActive
        ? new Set()
        : buildDirectSiblingNameSet(state.pane.entries, targetDir, mode, caseInsensitive);
    const selection = await promptCompressArchive({
        caseInsensitive,
        defaultFormat: DEFAULT_ARCHIVE_FORMAT,
        documentObject,
        entries: compressible,
        existingNames,
        lifecycleSignal,
        overlays,
        ui: state.ui,
    });
    if (!selection || !state.capabilities.canCompress || isOperationStale(lifecycleSignal, state, expectedEpoch)) {
        return;
    }
    const archiveName = typeof selection.archiveName === "string" ? selection.archiveName.trim() : "";
    const format = selection.format;
    if (!isSafeSingleSegment(archiveName)) {
        notifyStatus("Enter a valid archive filename.", "error");
        return;
    }
    if (!isSupportedArchiveFormat(format)) {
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
        state.pane.pendingFocusPath = joinDirectoryPath(
            targetDir,
            archiveName,
            mode,
            state.capabilities.pathSeparator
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
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 */
async function runDeletePermanently(runtime, entries) {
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
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 */
async function runEmptyTrash(runtime) {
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
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {"file" | "folder"} kind Entry kind.
 */
async function runPromptAndCreateEntry(runtime, kind) {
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
        state.pane.pendingFocusPath = candidatePath;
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
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 * @returns {Promise<number>}
 */
async function runRenameEntries(runtime, entries) {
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

    const plan = await openBatchRenameModal({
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
    const commonParent = resolveCommonParentDir(plan.items, state.capabilities.mode);
    runtime.batchRenameInProgress = true;
    try {
        const result = await executeBatchRenameSteps(adapter, plan.steps, { shouldContinue });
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
        const undoAction = createBatchRenameUndoAction(
            adapter,
            result.completedSteps,
            plan.changedCount,
            shouldContinue
        );
        history.pushUndoAction(undoAction);
        const firstChanged = plan.items.find((item) => item.status === "changed");
        if (firstChanged) {
            state.pane.pendingFocusPath = firstChanged.newPath;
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
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {import("./fs_adapter.js").ExplorerEntry | null} entry Target entry.
 * @returns {Promise<string | null>}
 */
async function runRenameEntry(runtime, entry) {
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
        state.pane.pendingFocusPath = renamedPath;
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
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 * @param {{ preserveSelection?: boolean }} options Trash options.
 * @returns {Promise<boolean>}
 */
async function runTrashEntries(runtime, entries, options) {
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

/**
 * Validates copy/move host write capabilities and returns an error string when blocked.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {"copy" | "move"} mode Transfer mode.
 * @returns {string | null}
 */
function validateTransferCapability(capabilities, mode) {
    if (mode === "copy" && !capabilities.canCopy) {
        return "Copying items requires Stratomicon system_fs:write approval.";
    }
    if (mode === "move" && !capabilities.canWrite) {
        return "Moving items requires Stratomicon system_fs:write approval.";
    }
    return null;
}

/**
 * @typedef {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   batchRenameInProgress: boolean,
 *   clearSelection: StratomiconUiSelectionApi["clearSelection"],
 *   documentObject: Document,
 *   history: ReturnType<typeof createUndoHistoryController>,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   operations: import("./file_browser_jobs.js").FileOperationTracker,
 *   overlays: UiOverlayService,
 *   refreshAllPanes: (targetDir?: string | null) => Promise<void>,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} FileOperationsRuntime
 */

/**
 * @typedef {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   documentObject: Document,
 *   globalObject: Record<string, unknown> | undefined,
 *   lifecycleSignal: AbortSignal,
 *   navigatePane: (location: UiWorkspaceLocation) => Promise<void>,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   overlays: UiOverlayService,
 *   pluginId?: string,
 *   refreshAllPanes: () => Promise<void>,
 *   renderChromeOnly?: () => void,
 *   shell?: Partial<ShellPluginApi> | null,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} FileOperationsDeps
 */

/**
 * @typedef {{
 *   cancelActiveOperation: () => boolean,
 *   cancelAllOperations: (options?: { clearList?: boolean }) => boolean,
 *   compressEntries: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => Promise<void>,
 *   copyPath: (entryOrEntries: import("./fs_adapter.js").ExplorerEntry | ReadonlyArray<import("./fs_adapter.js").ExplorerEntry> | null | undefined) => Promise<void>,
 *   createFile: () => Promise<void>,
 *   createFolder: () => Promise<void>,
 *   deletePermanently: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => Promise<void>,
 *   emptyTrash: () => Promise<void>,
 *   executeTransfer: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>, targetDir: string, mode: "copy" | "move", options?: { onBeforeRefresh?: (result: import("./file_browser_transfer.js").TransferExecutionSummary) => void }) => Promise<{ cancelled: boolean, failed: Array<SystemFsBatchOutcome>, outcomes: Array<SystemFsBatchOutcome>, skipped: Array<SystemFsBatchOutcome>, succeeded: Array<SystemFsBatchOutcome> }>,
 *   hasCancelableOperation: () => boolean,
 *   importExternalDrop: (rawPaths: ReadonlyArray<string>, explicitTargetDir?: string | null) => Promise<void>,
 *   openEntry: (entry: import("./fs_adapter.js").ExplorerEntry | null, appId?: string | null) => Promise<void>,
 *   openEntryExternally: (entry: import("./fs_adapter.js").ExplorerEntry | null) => Promise<void>,
 *   paste: (explicitTargetDir?: string | null) => Promise<void>,
 *   previewEntry: (entry: import("./fs_adapter.js").ExplorerEntry | null) => void,
 *   renameEntries: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => Promise<number>,
 *   renameEntry: (entry: import("./fs_adapter.js").ExplorerEntry | null) => Promise<string | null>,
 *   runRedo: () => Promise<void>,
 *   runUndo: () => Promise<void>,
 *   trashEntries: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>, options?: { preserveSelection?: boolean }) => Promise<boolean>,
 * }} FileOperationsApi
 */
