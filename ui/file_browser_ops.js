// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * File mutation, clipboard, drag-and-drop transfer, Trash, Quick Preview, and undo/redo
 * operations delegated by `file_browser_controller.js`.
 */

import {
    createExplorerLocation,
    formatPluginError,
    getLocationPath,
    getParentPath,
    isSafeSingleSegment,
    isSafeSystemPath,
    joinDirectoryPath,
} from "./file_browser_model.js";
import {
    appendSelfTargetWarning,
    buildSiblingNameSet,
    copyPathText,
    createMoveUndoAction,
    createUndoHistoryController,
    deduplicateValidSystemPaths,
    emptyTransferResult,
    groupEntriesByParentDir,
    openEntryPreviewModal,
    resolveSiblingNamesForDir,
    statPathsInChunks,
    validateCreateCandidate,
} from "./file_browser_ops_helpers.js";
import {
    buildUndoMoveRecords,
    formatTransferStatus,
    partitionTransferEntries,
    runTransferBatch,
} from "./file_browser_transfer.js";

/**
 * Creates the file-operation command handler bundle bound to controller state and adapter.
 * @param {FileOperationsDeps} deps Operation dependencies.
 * @returns {FileOperationsApi}
 */
export function createFileOperations(deps) {
    const {
        adapter,
        documentObject,
        getSelected,
        globalObject,
        lifecycleSignal,
        navigatePane,
        notifyStatus,
        overlays,
        refreshAllPanes,
        shell,
        state,
    } = deps;
    const { clearSelection } = state.ui.selection;
    const { getActiveTab, getOppositePaneId } = state.ui.splitWorkspace;
    const history = createUndoHistoryController({ lifecycleSignal, notifyStatus, refreshAllPanes, state });

    /** @type {FileOperationsRuntime} */
    const runtime = {
        adapter,
        clearSelection,
        getActiveTab,
        history,
        lifecycleSignal,
        notifyStatus,
        overlays,
        refreshAllPanes,
        state,
    };

    const executeTransfer = async (entries, targetDir, mode, options = {}) => {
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
        try {
            const aggregate = await runTransferBatch({
                adapter,
                capabilities: state.capabilities,
                crossDirEntries: partition.crossDirEntries,
                entryByPath,
                lifecycleSignal,
                mode,
                overlays,
                sameParentEntries: partition.sameParentEntries,
                targetDir,
            });
            if (lifecycleSignal.aborted) {
                return aggregate;
            }
            reportTransferOutcome(runtime, aggregate, entryByPath, mode, partition.selfTargetCount, targetDir);
            if (typeof options?.onBeforeRefresh === "function") {
                options.onBeforeRefresh(aggregate);
            }
            await refreshAllPanes();
            return aggregate;
        } catch (error) {
            if (!lifecycleSignal.aborted) {
                notifyStatus(formatPluginError(error), "error");
                await refreshAllPanes();
            }
            return emptyTransferResult();
        }
    };

    const previewEntry = (paneId, entry) => {
        if (!entry) {
            return;
        }
        openEntryPreviewModal({
            adapter,
            documentObject,
            entry,
            lifecycleSignal,
            onOpenEntry: openEntry,
            overlays,
            paneId,
            state,
        });
    };

    const openEntry = async (paneId, entry, appId = null) => {
        if (!entry) {
            return;
        }
        if (entry.trashId !== null) {
            previewEntry(paneId, entry);
            return;
        }
        if (entry.isDir) {
            await navigatePane(
                paneId,
                createExplorerLocation(
                    { kind: "directory", path: entry.path, title: entry.name, tooltip: entry.path },
                    state.capabilities.homeLabel
                )
            );
            return;
        }
        if (state.capabilities.mode === "system" && !state.capabilities.canOpenWith) {
            notifyStatus("Opening files externally requires Stratomicon os:launch approval.", "error");
            return;
        }
        try {
            await adapter.openEntry(entry, appId);
        } catch (error) {
            if (!lifecycleSignal.aborted) {
                notifyStatus(formatPluginError(error), "error");
            }
        }
    };

    return {
        compressEntries: (paneId, entries) => runCompressEntries(runtime, paneId, entries),
        async copyPath(entry) {
            if (!entry) {
                return;
            }
            const text =
                (entry.trashId !== null && entry.originalPath ? entry.originalPath : entry.path) ||
                state.capabilities.homeLabel;
            await copyPathText({ globalObject, lifecycleSignal, notifyStatus, shell, text });
        },
        createFile: (paneId) => runPromptAndCreateEntry(runtime, "file", paneId),
        createFolder: (paneId) => runPromptAndCreateEntry(runtime, "folder", paneId),
        deletePermanently: (paneId, entries) => runDeletePermanently(runtime, paneId, entries),
        duplicateEntries: (paneId, entries) => runDuplicateEntries(runtime, paneId, entries),
        emptyTrash: () => runEmptyTrash(runtime),
        executeTransfer,
        async importExternalDrop(paneId, rawPaths, explicitTargetDir = null) {
            const targetDir = resolveDropTargetDir(runtime, paneId, explicitTargetDir);
            if (targetDir === null || !Array.isArray(rawPaths) || rawPaths.length === 0) {
                return;
            }
            const validPaths = deduplicateValidSystemPaths(rawPaths);
            if (validPaths.length === 0) {
                return;
            }
            const dropEntries = await statPathsInChunks(adapter, validPaths, lifecycleSignal);
            if (!dropEntries || lifecycleSignal.aborted) {
                return;
            }
            await executeTransfer(dropEntries, targetDir, "copy");
        },
        openEntry,
        async paste(paneId, explicitTargetDir = null) {
            if (state.clipboard.entries.length === 0) {
                return;
            }
            const tab = getActiveTab(state.workspace, paneId);
            const targetDir =
                explicitTargetDir !== null
                    ? explicitTargetDir
                    : tab?.location.kind === "directory"
                      ? getLocationPath(tab.location)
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
        renameEntry: (paneId, entry) => runRenameEntry(runtime, paneId, entry),
        runRedo: history.runRedo,
        runUndo: history.runUndo,
        async transferToOppositePane(paneId, mode) {
            if (!state.workspace.split) {
                notifyStatus("Open the vertical split (Ctrl+\\) to transfer between panes.", "info");
                return;
            }
            const oppositeTab = getActiveTab(state.workspace, getOppositePaneId(paneId));
            if (!oppositeTab || oppositeTab.location.kind !== "directory") {
                notifyStatus("Opposite pane must show a folder to receive items.", "error");
                return;
            }
            const selected = getSelected(paneId);
            if (selected.length > 0) {
                await executeTransfer(selected, getLocationPath(oppositeTab.location), mode);
            }
        },
        trashEntries: (paneId, entries, options = {}) => runTrashEntries(runtime, paneId, entries, options),
    };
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
    if (state.clipboard.entries.length === 0) {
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
 */
function reportTransferOutcome(runtime, aggregate, entryByPath, mode, selfTargetCount, targetDir) {
    const { adapter, history, notifyStatus, state } = runtime;
    if (mode === "move") {
        const movedRecords = buildUndoMoveRecords(
            aggregate.succeeded,
            entryByPath,
            aggregate.replacedSourcePaths,
            state.capabilities.mode,
            aggregate.replacedDestinationPaths
        );
        let toastUndoHandler = null;
        if (movedRecords.length > 0) {
            const moveAction = createMoveUndoAction(adapter, movedRecords, targetDir);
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
 * @param {ViewportPaneId} paneId Target pane.
 * @param {string | null} explicitTargetDir Optional drop-target directory override.
 * @returns {string | null}
 */
function resolveDropTargetDir(runtime, paneId, explicitTargetDir) {
    const { getActiveTab, notifyStatus, state } = runtime;
    if (state.capabilities.mode !== "system") {
        notifyStatus("External OS file drop requires approved Desktop System-FS permissions.", "info");
        return null;
    }
    if (!state.capabilities.canCopy) {
        notifyStatus("Copying dropped files requires Stratomicon system_fs:write approval.", "error");
        return null;
    }
    const tab = getActiveTab(state.workspace, paneId);
    const targetDir =
        explicitTargetDir !== null
            ? explicitTargetDir
            : tab?.location.kind === "directory"
              ? getLocationPath(tab.location)
              : null;
    return targetDir && isSafeSystemPath(targetDir) ? targetDir : null;
}

/**
 * Prompts for an archive filename and compresses the selected entries inside the active folder.
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 */
async function runCompressEntries(runtime, paneId, entries) {
    const { adapter, getActiveTab, lifecycleSignal, notifyStatus, overlays, refreshAllPanes, state } = runtime;
    if (!state.capabilities.canCompress) {
        return;
    }
    const tab = getActiveTab(state.workspace, paneId);
    const compressible = entries.filter((entry) => entry && entry.trashId === null);
    if (!tab || tab.location.kind !== "directory" || compressible.length === 0) {
        return;
    }
    const targetDir = getLocationPath(tab.location);
    const rawArchiveName = await overlays.prompt({
        confirmLabel: "Compress",
        defaultValue: `${compressible[0].name}.zip`,
        selectStem: true,
        title: "Compress selection",
        validate: (value) => (isSafeSingleSegment(value) ? null : "Enter a valid archive filename."),
    });
    if (typeof rawArchiveName !== "string" || lifecycleSignal.aborted) {
        return;
    }
    const archiveName = rawArchiveName.trim();
    if (!isSafeSingleSegment(archiveName)) {
        notifyStatus("Enter a valid archive filename.", "error");
        return;
    }
    try {
        await adapter.compressEntries(compressible, archiveName, targetDir);
        if (lifecycleSignal.aborted) {
            return;
        }
        notifyStatus(`Created ${archiveName}.`, "success");
        await refreshAllPanes();
    } catch (error) {
        if (!lifecycleSignal.aborted) {
            notifyStatus(formatPluginError(error), "error");
        }
    }
}

/**
 * Confirms and permanently deletes the supplied entries while enforcing host delete capability guards.
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 */
async function runDeletePermanently(runtime, paneId, entries) {
    const { adapter, clearSelection, lifecycleSignal, notifyStatus, overlays, refreshAllPanes, state } = runtime;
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
    if (!confirmed || lifecycleSignal.aborted) {
        return;
    }
    try {
        await adapter.deletePermanently(deletable);
        if (lifecycleSignal.aborted) {
            return;
        }
        clearSelection(state.panes[paneId].selection);
        notifyStatus(`Deleted ${label}.`, "success");
        await refreshAllPanes();
    } catch (error) {
        if (!lifecycleSignal.aborted) {
            notifyStatus(formatPluginError(error), "error");
            await refreshAllPanes();
        }
    }
}

/**
 * Duplicates entries grouped by actual parent directory (supporting expanded tree children).
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 */
async function runDuplicateEntries(runtime, paneId, entries) {
    const { adapter, getActiveTab, lifecycleSignal, notifyStatus, refreshAllPanes, state } = runtime;
    const tab = getActiveTab(state.workspace, paneId);
    const duplicable = entries.filter((entry) => entry && entry.trashId === null);
    if (!tab || tab.location.kind !== "directory" || duplicable.length === 0 || !state.capabilities.canCopy) {
        return;
    }
    const paneState = state.panes[paneId];
    const currentDirPath = getLocationPath(tab.location);
    const groupsByParent = groupEntriesByParentDir(duplicable, currentDirPath, state.capabilities.mode);
    try {
        let totalCreated = 0;
        for (const [parentDir, group] of groupsByParent) {
            if (lifecycleSignal.aborted) {
                return;
            }
            const siblingNames = resolveSiblingNamesForDir(
                paneState,
                parentDir,
                currentDirPath,
                state.capabilities.mode
            );
            const created = await adapter.duplicateEntries(group, parentDir, siblingNames);
            totalCreated += Array.isArray(created) ? created.length : group.length;
        }
        if (lifecycleSignal.aborted) {
            return;
        }
        notifyStatus(`Duplicated ${totalCreated} item${totalCreated === 1 ? "" : "s"}.`, "success");
        await refreshAllPanes();
    } catch (error) {
        if (!lifecycleSignal.aborted) {
            notifyStatus(formatPluginError(error), "error");
            await refreshAllPanes();
        }
    }
}

/**
 * Confirms and empties OS Trash.
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 */
async function runEmptyTrash(runtime) {
    const { adapter, lifecycleSignal, notifyStatus, overlays, refreshAllPanes, state } = runtime;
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
    if (!confirmed || lifecycleSignal.aborted) {
        return;
    }
    try {
        await adapter.emptyTrash();
        if (lifecycleSignal.aborted) {
            return;
        }
        notifyStatus("Trash emptied.", "success");
        await refreshAllPanes();
    } catch (error) {
        if (!lifecycleSignal.aborted) {
            notifyStatus(formatPluginError(error), "error");
        }
    }
}

/**
 * Prompts for a new file or folder name, validates against sibling collisions, and creates the entry.
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {"file" | "folder"} kind Entry kind.
 * @param {ViewportPaneId} paneId Target pane.
 */
async function runPromptAndCreateEntry(runtime, kind, paneId) {
    const { adapter, getActiveTab, lifecycleSignal, notifyStatus, overlays, refreshAllPanes, state } = runtime;
    const tab = getActiveTab(state.workspace, paneId);
    if (!tab || tab.location.kind !== "directory" || !state.capabilities.canWrite) {
        return;
    }
    const isFile = kind === "file";
    const targetDir = getLocationPath(tab.location);
    const caseInsensitive = state.capabilities.mode === "vault" || state.capabilities.pathSeparator === "\\";
    const existingNames = buildSiblingNameSet(state.panes[paneId].entries, caseInsensitive);
    const rawName = await overlays.prompt({
        confirmLabel: isFile ? "Create file" : "New folder",
        defaultValue: isFile ? "untitled.txt" : "Untitled folder",
        label: isFile ? "File name" : "Folder name",
        selectStem: isFile,
        title: isFile ? "New file" : "New folder",
        validate: (candidate) => validateCreateCandidate(candidate, isFile, existingNames, caseInsensitive),
    });
    if (typeof rawName !== "string" || lifecycleSignal.aborted) {
        return;
    }
    const name = rawName.trim();
    const activeTab = getActiveTab(state.workspace, paneId);
    const latestNames =
        isFile && activeTab?.location.kind === "directory" && getLocationPath(activeTab.location) === targetDir
            ? buildSiblingNameSet(state.panes[paneId].entries, caseInsensitive)
            : existingNames;
    const validationError = validateCreateCandidate(name, isFile, latestNames, caseInsensitive);
    if (validationError !== null) {
        notifyStatus(validationError, "error");
        return;
    }
    try {
        await (isFile ? adapter.createFile(targetDir, name) : adapter.createDirectory(targetDir, name));
        if (lifecycleSignal.aborted) {
            return;
        }
        state.panes[paneId].pendingFocusPath = joinDirectoryPath(
            targetDir,
            name,
            state.capabilities.mode,
            state.capabilities.pathSeparator
        );
        notifyStatus(isFile ? `Created file ${name}.` : `Created folder ${name}.`, "success");
        await refreshAllPanes();
    } catch (error) {
        if (!lifecycleSignal.aborted) {
            notifyStatus(formatPluginError(error), "error");
        }
    }
}

/**
 * Prompts for a new entry name, renames via the adapter, and pushes an undoable rename record.
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {import("./fs_adapter.js").ExplorerEntry | null} entry Target entry.
 * @returns {Promise<string | null>}
 */
async function runRenameEntry(runtime, paneId, entry) {
    const { adapter, history, lifecycleSignal, notifyStatus, overlays, refreshAllPanes, state } = runtime;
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
    if (typeof rawNewName !== "string" || lifecycleSignal.aborted) {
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
    const fallbackPath = joinDirectoryPath(
        parentDir,
        newName,
        state.capabilities.mode,
        state.capabilities.pathSeparator
    );
    try {
        const updated = await adapter.renameEntry(entry, newName);
        if (lifecycleSignal.aborted) {
            return null;
        }
        const renamedPath = updated?.path || fallbackPath;
        const renamedEntry = { ...entry, name: newName, path: renamedPath };
        const renameAction = {
            label: `rename ${entry.name}`,
            redo: async () => {
                await adapter.renameEntry(entry, newName);
            },
            undo: async () => {
                await adapter.renameEntry(renamedEntry, entry.name);
            },
        };
        history.pushUndoAction(renameAction);
        state.panes[paneId].pendingFocusPath = renamedPath;
        notifyStatus(`Renamed to ${newName}.`, "success", history.createToastUndoHandler(renameAction));
        await refreshAllPanes();
        return renamedPath;
    } catch (error) {
        if (!lifecycleSignal.aborted) {
            notifyStatus(formatPluginError(error), "error");
        }
        return null;
    }
}

/**
 * Moves non-trashed entries into OS Trash and refreshes panes.
 * @param {FileOperationsRuntime} runtime Shared file-operations runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 * @param {{ preserveSelection?: boolean }} options Trash options.
 * @returns {Promise<boolean>}
 */
async function runTrashEntries(runtime, paneId, entries, options) {
    const { adapter, clearSelection, lifecycleSignal, notifyStatus, refreshAllPanes, state } = runtime;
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
        if (lifecycleSignal.aborted) {
            return false;
        }
        if (!options.preserveSelection) {
            clearSelection(state.panes[paneId].selection);
        }
        notifyStatus(`Moved ${trashable.length} item${trashable.length === 1 ? "" : "s"} to Trash.`, "success");
        await refreshAllPanes();
        return true;
    } catch (error) {
        if (!lifecycleSignal.aborted) {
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
 *   clearSelection: StratomiconUiSelectionApi["clearSelection"],
 *   getActiveTab: StratomiconUiSplitWorkspaceApi["getActiveTab"],
 *   history: ReturnType<typeof createUndoHistoryController>,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   overlays: UiOverlayService,
 *   refreshAllPanes: () => Promise<void>,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} FileOperationsRuntime
 */

/**
 * @typedef {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   documentObject: Document,
 *   getSelected: (paneId: ViewportPaneId) => Array<import("./fs_adapter.js").ExplorerEntry>,
 *   globalObject: Record<string, unknown> | undefined,
 *   lifecycleSignal: AbortSignal,
 *   navigatePane: (paneId: ViewportPaneId, location: UiWorkspaceLocation) => Promise<void>,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   overlays: UiOverlayService,
 *   refreshAllPanes: () => Promise<void>,
 *   shell?: Partial<ShellPluginApi> | null,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} FileOperationsDeps
 */

/**
 * @typedef {{
 *   compressEntries: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => Promise<void>,
 *   copyPath: (entry: import("./fs_adapter.js").ExplorerEntry | null) => Promise<void>,
 *   createFile: (paneId: ViewportPaneId) => Promise<void>,
 *   createFolder: (paneId: ViewportPaneId) => Promise<void>,
 *   deletePermanently: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => Promise<void>,
 *   duplicateEntries: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => Promise<void>,
 *   emptyTrash: () => Promise<void>,
 *   executeTransfer: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>, targetDir: string, mode: "copy" | "move", options?: { onBeforeRefresh?: (result: import("./file_browser_transfer.js").TransferExecutionSummary) => void }) => Promise<{ cancelled: boolean, failed: Array<SystemFsBatchOutcome>, outcomes: Array<SystemFsBatchOutcome>, skipped: Array<SystemFsBatchOutcome>, succeeded: Array<SystemFsBatchOutcome> }>,
 *   importExternalDrop: (paneId: ViewportPaneId, rawPaths: ReadonlyArray<string>, explicitTargetDir?: string | null) => Promise<void>,
 *   openEntry: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry | null, appId?: string | null) => Promise<void>,
 *   paste: (paneId: ViewportPaneId, explicitTargetDir?: string | null) => Promise<void>,
 *   previewEntry: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry | null) => void,
 *   renameEntry: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry | null) => Promise<string | null>,
 *   runRedo: () => Promise<void>,
 *   runUndo: () => Promise<void>,
 *   transferToOppositePane: (paneId: ViewportPaneId, mode: "copy" | "move") => Promise<void>,
 *   trashEntries: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>, options?: { preserveSelection?: boolean }) => Promise<boolean>,
 * }} FileOperationsApi
 */
