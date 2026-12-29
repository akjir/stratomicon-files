// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * File mutation, clipboard, drag-and-drop transfer, Trash, Quick Preview, and undo/redo
 * operations delegated by `file_browser_controller.js`.
 */

import { emitPluginEvent, PLUGIN_EVENT_TOPICS, PLUGIN_ID } from "../domain/file_browser_constants.js";
import { formatPluginError } from "../domain/file_browser_formatters.js";
import { createExplorerLocation } from "../domain/file_browser_model.js";
import { isSafeSystemPath } from "../domain/file_browser_path_security.js";
import { getLocationPath } from "../domain/file_browser_paths.js";
import { usesStratomiconFileHandling } from "../domain/file_browser_state.js";
import {
    buildUndoMoveRecords,
    formatTransferStatus,
    partitionTransferEntries,
} from "../domain/file_browser_transfer_summary.js";
import {
    createFileOperationTracker,
    formatOperationLabel,
} from "./file_browser_jobs.js";
import {
    appendSelfTargetWarning,
    collectCopyPaths,
    collectOpenSiblingPaths,
    copyPathText,
    createMoveUndoAction,
    createUndoHistoryController,
    deduplicateValidSystemPaths,
    emptyTransferResult,
    formatCopyPathToast,
    openEntryPreviewModal,
    statPathsInChunks,
} from "./file_browser_ops_helpers.js";
import {
    isOperationStale,
    runCompressEntries,
    runDeletePermanently,
    runEmptyTrash,
    runPromptAndCreateEntry,
    runRenameEntries,
    runRenameEntry,
    runTrashEntries,
} from "./file_browser_ops_mutations.js";
import { runTransferBatch } from "./file_browser_transfer.js";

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
        if (!lifecycleSignal.aborted) {
            emitPluginEvent(shell, pluginId, PLUGIN_EVENT_TOPICS.FS_MUTATED, {
                sourceWindowId: state.windowId ?? null,
                targetDir,
            });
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
        adapter, batchRenameInProgress: false, clearSelection, compressInProgress: false, documentObject,
        history, lifecycleSignal, notifyStatus, operations, overlays, refreshAllPanes: refreshAndBroadcast, state,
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
                /** @type {import("../adapters/fs_adapter.js").ExplorerOpenEntryOptions | undefined} */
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
 * Removes successfully moved paths from the clipboard after a Cut paste completes.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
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
 * @param {Map<string, import("../adapters/fs_adapter.js").ExplorerEntry>} entryByPath Source entries keyed by path.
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
 * Validates copy/move host write capabilities and returns an error string when blocked.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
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
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   batchRenameInProgress: boolean,
 *   clearSelection: StratomiconUiSelectionApi["clearSelection"],
 *   compressInProgress: boolean,
 *   documentObject: Document,
 *   history: ReturnType<typeof createUndoHistoryController>,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   operations: import("./file_browser_jobs.js").FileOperationTracker,
 *   overlays: UiOverlayService,
 *   refreshAllPanes: (targetDir?: string | null) => Promise<void>,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 * }} FileOperationsRuntime
 */

/**
 * @typedef {{
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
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
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 * }} FileOperationsDeps
 */

/**
 * @typedef {{
 *   cancelActiveOperation: () => boolean,
 *   cancelAllOperations: (options?: { clearList?: boolean }) => boolean,
 *   compressEntries: (entries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>) => Promise<void>,
 *   copyPath: (entryOrEntries: import("../adapters/fs_adapter.js").ExplorerEntry | ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry> | null | undefined) => Promise<void>,
 *   createFile: () => Promise<void>,
 *   createFolder: () => Promise<void>,
 *   deletePermanently: (entries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>) => Promise<void>,
 *   emptyTrash: () => Promise<void>,
 *   executeTransfer: (entries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>, targetDir: string, mode: "copy" | "move", options?: { onBeforeRefresh?: (result: import("./file_browser_transfer.js").TransferExecutionSummary) => void }) => Promise<{ cancelled: boolean, failed: Array<SystemFsBatchOutcome>, outcomes: Array<SystemFsBatchOutcome>, skipped: Array<SystemFsBatchOutcome>, succeeded: Array<SystemFsBatchOutcome> }>,
 *   hasCancelableOperation: () => boolean,
 *   importExternalDrop: (rawPaths: ReadonlyArray<string>, explicitTargetDir?: string | null) => Promise<void>,
 *   openEntry: (entry: import("../adapters/fs_adapter.js").ExplorerEntry | null, appId?: string | null) => Promise<void>,
 *   openEntryExternally: (entry: import("../adapters/fs_adapter.js").ExplorerEntry | null) => Promise<void>,
 *   paste: (explicitTargetDir?: string | null) => Promise<void>,
 *   previewEntry: (entry: import("../adapters/fs_adapter.js").ExplorerEntry | null) => void,
 *   renameEntries: (entries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>) => Promise<number>,
 *   renameEntry: (entry: import("../adapters/fs_adapter.js").ExplorerEntry | null) => Promise<string | null>,
 *   runRedo: () => Promise<void>,
 *   runUndo: () => Promise<void>,
 *   trashEntries: (entries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>, options?: { preserveSelection?: boolean }) => Promise<boolean>,
 * }} FileOperationsApi
 */
