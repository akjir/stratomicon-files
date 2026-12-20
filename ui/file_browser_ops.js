// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * File mutation, clipboard, drag-and-drop transfer, Trash, Quick Preview, and undo/redo
 * operations delegated by `file_browser_controller.js`.
 */

import { renderDetailsInspector } from "./file_browser_inspector_view.js";
import {
    createExplorerLocation,
    formatPluginError,
    getLocationPath,
    getParentPath,
    isSafeSingleSegment,
    isSafeSystemPath,
    joinDirectoryPath,
    normalizePathForCompare,
} from "./file_browser_model.js";
import {
    buildStubEntry,
    buildUndoMoveRecords,
    formatTransferStatus,
    partitionTransferEntries,
    runTransferBatch,
} from "./file_browser_transfer.js";

const MAX_STAT_CONCURRENCY = 16;
const MAX_UNDO_HISTORY = 30;
const TRAILING_SEPARATORS_PATTERN = /[\\/]+$/;
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:\//;

/**
 * Creates the file-operation command handler bundle bound to controller state and adapter.
 * @param {{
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
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 * }} deps Operation dependencies.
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
    const ui = state.ui;
    const { clearSelection } = ui.selection;
    const { getActiveTab, getOppositePaneId } = ui.splitWorkspace;
    let undoInProgress = false;

    const pushUndoAction = (action) => {
        pushBoundedHistory(state.undoStack, action);
        state.redoStack.length = 0;
    };

    const createToastUndoHandler = (expectedAction) => () => {
        if (
            !undoInProgress &&
            state.undoStack.length > 0 &&
            state.undoStack[state.undoStack.length - 1] === expectedAction
        ) {
            void runUndo();
        }
    };

    const runHistoryStep = async (direction) => {
        if (undoInProgress || lifecycleSignal.aborted) {
            return;
        }
        const sourceStack = direction === "undo" ? state.undoStack : state.redoStack;
        const targetStack = direction === "undo" ? state.redoStack : state.undoStack;
        const action = sourceStack.pop();
        if (!action) {
            return;
        }
        const expectedEpoch = readHistoryEpoch(state);
        undoInProgress = true;
        try {
            await (direction === "undo" ? action.undo() : action.redo());
            if (lifecycleSignal.aborted || readHistoryEpoch(state) !== expectedEpoch) {
                return;
            }
            pushBoundedHistory(targetStack, action);
            notifyStatus(`${direction === "undo" ? "Undid" : "Redid"} ${action.label}.`, "info");
            await refreshAllPanes();
        } catch (error) {
            if (!lifecycleSignal.aborted) {
                notifyStatus(formatPluginError(error), "error");
                if (readHistoryEpoch(state) === expectedEpoch) {
                    await refreshAllPanes();
                }
            }
        } finally {
            undoInProgress = false;
        }
    };

    const runUndo = () => runHistoryStep("undo");
    const runRedo = () => runHistoryStep("redo");

    const promptAndCreateEntry = async (kind, paneId) => {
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
            isFile &&
            activeTab?.location.kind === "directory" &&
            getLocationPath(activeTab.location) === targetDir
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
    };

    const executeTransfer = async (entries, targetDir, mode, options = {}) => {
        const cleanEntries = entries.filter((entry) => entry && entry.trashId === null);
        if (cleanEntries.length === 0) {
            return emptyTransferResult();
        }
        if (mode === "copy" && !state.capabilities.canCopy) {
            notifyStatus("Copying items requires Stratomicon system_fs:write approval.", "error");
            return emptyTransferResult();
        }
        if (mode === "move" && !state.capabilities.canWrite) {
            notifyStatus("Moving items requires Stratomicon system_fs:write approval.", "error");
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
                    pushUndoAction(moveAction);
                    toastUndoHandler = createToastUndoHandler(moveAction);
                }
                const notice = appendSelfTargetWarning(
                    formatTransferStatus("Moved", aggregate),
                    partition.selfTargetCount
                );
                notifyStatus(notice.message, notice.tone, toastUndoHandler);
            } else {
                const notice = appendSelfTargetWarning(
                    formatTransferStatus("Copied", aggregate),
                    partition.selfTargetCount
                );
                notifyStatus(notice.message, notice.tone);
            }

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
        /** @type {{ close: () => void } | null} */
        let modalHandle = null;
        modalHandle = overlays.showCustomModal({
            body(container) {
                const previewAbort = new AbortController();
                const initialApps =
                    state.panes[paneId].openWithAppsPath === entry.path
                        ? state.panes[paneId].openWithApps
                        : [];

                const renderPreviewBody = (apps) => {
                    renderDetailsInspector(documentObject, ui, container, {
                        capabilities: state.capabilities,
                        openWithApps: apps,
                        selectedEntries: [entry],
                    });
                    const selectEl = /** @type {HTMLSelectElement | null} */ (
                        container.querySelector("[data-sf-opens-with]")
                    );
                    const openButton = /** @type {HTMLButtonElement | null} */ (
                        container.querySelector("[data-sf-inspector-open]")
                    );
                    if (openButton && entry.trashId !== null) {
                        openButton.disabled = true;
                    }
                    selectEl?.addEventListener(
                        "change",
                        () => {
                            const selectedApp = apps.find((app) => app.id === selectEl.value) ?? null;
                            const labelNode = openButton?.firstElementChild ?? openButton?.children?.[0] ?? null;
                            if (labelNode && selectedApp) {
                                labelNode.textContent = `Open with ${selectedApp.name}`;
                            }
                        },
                        { signal: previewAbort.signal }
                    );
                    openButton?.addEventListener(
                        "click",
                        () => {
                            if (entry.trashId !== null) {
                                return;
                            }
                            const chosenAppId =
                                selectEl && typeof selectEl.value === "string" && selectEl.value.length > 0
                                    ? selectEl.value
                                    : null;
                            modalHandle?.close();
                            void openEntry(paneId, entry, chosenAppId);
                        },
                        { signal: previewAbort.signal }
                    );
                };

                renderPreviewBody(initialApps);
                if (
                    initialApps.length === 0 &&
                    !entry.isDir &&
                    entry.trashId === null &&
                    state.capabilities.canOpenWith
                ) {
                    void adapter
                        .listOpenWithApps(entry.path)
                        .then((loadedApps) => {
                            if (!previewAbort.signal.aborted && !lifecycleSignal.aborted && loadedApps.length > 0) {
                                renderPreviewBody(loadedApps);
                            }
                        })
                        .catch(() => {});
                }
                return () => previewAbort.abort();
            },
            title: entry.name,
            width: "md",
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
                    {
                        kind: "directory",
                        path: entry.path,
                        title: entry.name,
                        tooltip: entry.path,
                    },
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
        async compressEntries(paneId, entries) {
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
        },
        async copyPath(entry) {
            if (!entry) {
                return;
            }
            const text =
                (entry.trashId !== null && entry.originalPath ? entry.originalPath : entry.path) ||
                state.capabilities.homeLabel;
            if (typeof shell?.copyText === "function") {
                try {
                    const copied = await shell.copyText(text);
                    if (!lifecycleSignal.aborted) {
                        notifyStatus(
                            copied ? `Copied path: ${text}` : "Clipboard is unavailable in this environment.",
                            copied ? "info" : "warn"
                        );
                    }
                } catch (error) {
                    if (!lifecycleSignal.aborted) {
                        notifyStatus(formatPluginError(error), "error");
                    }
                }
                return;
            }
            const navigatorRecord = /** @type {Record<string, any> | undefined} */ (
                globalObject?.navigator
            );
            if (typeof navigatorRecord?.clipboard?.writeText !== "function") {
                notifyStatus("Clipboard is unavailable in this environment.", "warn");
                return;
            }
            try {
                await navigatorRecord.clipboard.writeText(text);
                if (!lifecycleSignal.aborted) {
                    notifyStatus(`Copied path: ${text}`, "info");
                }
            } catch (error) {
                if (!lifecycleSignal.aborted) {
                    notifyStatus(formatPluginError(error), "error");
                }
            }
        },
        createFile: (paneId) => promptAndCreateEntry("file", paneId),
        createFolder: (paneId) => promptAndCreateEntry("folder", paneId),
        async deletePermanently(paneId, entries) {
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
        },
        async duplicateEntries(paneId, entries) {
            const tab = getActiveTab(state.workspace, paneId);
            const duplicable = entries.filter((entry) => entry && entry.trashId === null);
            if (!tab || tab.location.kind !== "directory" || duplicable.length === 0 || !state.capabilities.canCopy) {
                return;
            }
            const paneState = state.panes[paneId];
            const currentDirPath = getLocationPath(tab.location);
            const groupsByParent = groupEntriesByParentDir(
                duplicable,
                currentDirPath,
                state.capabilities.mode
            );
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
        },
        async emptyTrash() {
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
        },
        executeTransfer,
        async importExternalDrop(paneId, rawPaths, explicitTargetDir = null) {
            if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
                return;
            }
            if (state.capabilities.mode !== "system") {
                notifyStatus(
                    "External OS file drop requires approved Desktop System-FS permissions.",
                    "info"
                );
                return;
            }
            if (!state.capabilities.canCopy) {
                notifyStatus(
                    "Copying dropped files requires Stratomicon system_fs:write approval.",
                    "error"
                );
                return;
            }
            const tab = getActiveTab(state.workspace, paneId);
            const targetDir =
                explicitTargetDir !== null
                    ? explicitTargetDir
                    : tab?.location.kind === "directory"
                      ? getLocationPath(tab.location)
                      : null;
            if (!targetDir || !isSafeSystemPath(targetDir)) {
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
                    if (
                        mode === "cut" &&
                        state.clipboard.mode === "cut" &&
                        result.succeeded.length > 0
                    ) {
                        const movedSources = new Set(result.succeeded.map((item) => item.sourcePath));
                        state.clipboard.entries = state.clipboard.entries.filter(
                            (item) => !movedSources.has(item.path)
                        );
                        if (state.clipboard.entries.length === 0) {
                            state.clipboard.mode = "copy";
                        }
                    }
                },
            });
        },
        previewEntry,
        async renameEntry(paneId, entry) {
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
                    isSafeSingleSegment(candidate)
                        ? null
                        : "Enter a valid name without slashes or traversal.",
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
                pushUndoAction(renameAction);
                state.panes[paneId].pendingFocusPath = renamedPath;
                notifyStatus(`Renamed to ${newName}.`, "success", createToastUndoHandler(renameAction));
                await refreshAllPanes();
                return renamedPath;
            } catch (error) {
                if (!lifecycleSignal.aborted) {
                    notifyStatus(formatPluginError(error), "error");
                }
                return null;
            }
        },
        runRedo,
        runUndo,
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
        async trashEntries(paneId, entries, options = {}) {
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
                notifyStatus(
                    `Moved ${trashable.length} item${trashable.length === 1 ? "" : "s"} to Trash.`,
                    "success"
                );
                await refreshAllPanes();
                return true;
            } catch (error) {
                if (!lifecycleSignal.aborted) {
                    notifyStatus(formatPluginError(error), "error");
                    await refreshAllPanes();
                }
                return false;
            }
        },
    };
}

/**
 * Appends a self-target skip warning suffix and escalates non-error notices to `"warn"` when needed.
 * @param {{ message: string, tone: string }} notice Base transfer status notice.
 * @param {number} selfTargetCount Count of entries targeting themselves or a descendant.
 * @returns {{ message: string, tone: string }}
 */
function appendSelfTargetWarning(notice, selfTargetCount) {
    if (selfTargetCount <= 0) {
        return notice;
    }
    const suffix =
        selfTargetCount === 1
            ? "skipped 1 item targeting itself"
            : `skipped ${selfTargetCount} items targeting themselves`;
    const baseMessage = notice.message.endsWith(".") ? notice.message.slice(0, -1) : notice.message;
    return {
        message: `${baseMessage} (${suffix}).`,
        tone: notice.tone === "error" ? "error" : "warn",
    };
}

/**
 * Throws a descriptive Error when an Undo or Redo batch transfer fails or moves zero entries.
 * @param {import("./fs_adapter.js").TransferBatchResult | null | undefined} result Adapter batch result.
 * @param {string} actionLabel Human-readable label (`"Undo move"` or `"Redo move"`).
 */
function assertTransferBatchSucceeded(result, actionLabel) {
    if (!result || !Array.isArray(result.failed) || !Array.isArray(result.succeeded)) {
        return;
    }
    if (result.failed.length > 0) {
        const reason = result.failed[0]?.errorCode ?? "operation_failed";
        throw new Error(`${actionLabel} failed (${reason}).`);
    }
    if (result.succeeded.length === 0) {
        throw new Error(`${actionLabel} failed (no items moved).`);
    }
}

/**
 * Collects sibling entry names into a `Set<string>`, optionally folded to lowercase.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Directory entries.
 * @param {boolean} caseInsensitive Whether names are compared case-insensitively.
 * @returns {Set<string>}
 */
function buildSiblingNameSet(entries, caseInsensitive) {
    const names = new Set();
    for (const item of entries) {
        if (typeof item?.name === "string" && item.name.length > 0) {
            names.add(caseInsensitive ? item.name.toLowerCase() : item.name);
        }
    }
    return names;
}

/**
 * Builds the Undo/Redo history record for a move batch, grouping Undo moves by unique `parentDir`.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {ReadonlyArray<{ entry: import("./fs_adapter.js").ExplorerEntry, movedPath: string, parentDir: string }>} movedRecords Verified moved records.
 * @param {string} targetDir Original transfer target directory.
 * @returns {{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }}
 */
function createMoveUndoAction(adapter, movedRecords, targetDir) {
    return {
        label: `move ${movedRecords.length} item(s)`,
        redo: async () => {
            const result = await adapter.moveEntries(
                movedRecords.map((item) => item.entry),
                targetDir,
                { conflictPolicy: "fail" }
            );
            assertTransferBatchSucceeded(result, "Redo move");
        },
        undo: async () => {
            const groupsByParent = groupMovedRecordsByParent(movedRecords);
            for (const [parentDir, group] of groupsByParent) {
                const result = await adapter.moveEntries(group, parentDir, {
                    conflictPolicy: "fail",
                });
                assertTransferBatchSucceeded(result, "Undo move");
            }
        },
    };
}

/**
 * Validates and deduplicates external desktop drop paths using normalized path comparison keys.
 * @param {ReadonlyArray<string>} rawPaths Raw dropped paths.
 * @returns {Array<string>}
 */
function deduplicateValidSystemPaths(rawPaths) {
    const seen = new Set();
    const unique = [];
    for (const candidate of rawPaths) {
        if (!isSafeSystemPath(candidate)) {
            continue;
        }
        const normalized = normalizePathForCompare(candidate, "system");
        const compareKey = WINDOWS_DRIVE_PREFIX_PATTERN.test(normalized) ? normalized.toLowerCase() : normalized;
        if (!seen.has(compareKey)) {
            seen.add(compareKey);
            unique.push(candidate);
        }
    }
    return unique;
}

/**
 * Returns a fresh empty transfer execution summary object.
 * @returns {{ cancelled: boolean, failed: Array<SystemFsBatchOutcome>, outcomes: Array<SystemFsBatchOutcome>, skipped: Array<SystemFsBatchOutcome>, succeeded: Array<SystemFsBatchOutcome> }}
 */
function emptyTransferResult() {
    return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] };
}

/**
 * Extracts a non-empty fallback basename from a system path after stripping trailing `/` or `\`.
 * @param {string} sourcePath Validated system path.
 * @returns {string}
 */
function extractFallbackEntryName(sourcePath) {
    const trimmed = sourcePath.replace(TRAILING_SEPARATORS_PATTERN, "");
    if (trimmed.length === 0) {
        return "/";
    }
    const lastSep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    const base = lastSep >= 0 ? trimmed.slice(lastSep + 1) : trimmed;
    return base || trimmed;
}

/**
 * Groups entries by their parent directory path (falling back to `fallbackDir` when parent is null).
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Entries to group.
 * @param {string} fallbackDir Active tab directory path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>}
 */
function groupEntriesByParentDir(entries, fallbackDir, mode) {
    /** @type {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>} */
    const groups = new Map();
    for (const entry of entries) {
        const parentDir = getParentPath(entry.path, mode) ?? fallbackDir;
        let bucket = groups.get(parentDir);
        if (!bucket) {
            bucket = [];
            groups.set(parentDir, bucket);
        }
        bucket.push(entry);
    }
    return groups;
}

/**
 * Groups verified moved records by original `parentDir`, remapping each entry's `path` to `movedPath`.
 * @param {ReadonlyArray<{ entry: import("./fs_adapter.js").ExplorerEntry, movedPath: string, parentDir: string }>} movedRecords Verified moved records.
 * @returns {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>}
 */
function groupMovedRecordsByParent(movedRecords) {
    /** @type {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>} */
    const groups = new Map();
    for (const item of movedRecords) {
        let bucket = groups.get(item.parentDir);
        if (!bucket) {
            bucket = [];
            groups.set(item.parentDir, bucket);
        }
        bucket.push({ ...item.entry, path: item.movedPath });
    }
    return groups;
}

/**
 * Pushes a history entry onto `stack` while enforcing `MAX_UNDO_HISTORY`.
 * @param {Array<{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }>} stack Target history stack.
 * @param {{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }} action History record.
 */
function pushBoundedHistory(stack, action) {
    stack.push(action);
    if (stack.length > MAX_UNDO_HISTORY) {
        stack.splice(0, stack.length - MAX_UNDO_HISTORY);
    }
}

/**
 * Reads the current vault/history invalidation epoch from `state` when present.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Runtime explorer state.
 * @returns {number}
 */
function readHistoryEpoch(state) {
    const record = /** @type {{ historyEpoch?: unknown }} */ (state);
    return typeof record.historyEpoch === "number" && Number.isFinite(record.historyEpoch)
        ? record.historyEpoch
        : 0;
}

/**
 * Stats a bounded slice of dropped paths concurrently.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active adapter.
 * @param {ReadonlyArray<string>} chunk Bounded chunk of validated system paths.
 * @returns {Promise<Array<import("./fs_adapter.js").ExplorerEntry>>}
 */
function resolveDropChunk(adapter, chunk) {
    return Promise.all(chunk.map((sourcePath) => statSingleDropPath(adapter, sourcePath)));
}

/**
 * Resolves known sibling entry names for `parentDir` from expanded tree children or active pane entries.
 * @param {import("./file_browser_controller.js").PaneRuntimeState} paneState Active pane runtime state.
 * @param {string} parentDir Target parent directory path.
 * @param {string} tabDir Active tab root directory path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {Array<string>}
 */
function resolveSiblingNamesForDir(paneState, parentDir, tabDir, mode) {
    const expanded = paneState.expandedChildren?.get(parentDir);
    if (Array.isArray(expanded)) {
        return expanded.map((item) => item.name);
    }
    if (normalizePathForCompare(parentDir, mode) === normalizePathForCompare(tabDir, mode)) {
        return paneState.entries.map((item) => item.name);
    }
    const normalizedParent = normalizePathForCompare(parentDir, mode);
    const matching = [];
    for (const item of paneState.entries) {
        const itemParent = getParentPath(item.path, mode) ?? "";
        if (normalizePathForCompare(itemParent, mode) === normalizedParent) {
            matching.push(item.name);
        }
    }
    return matching;
}

/**
 * Stats validated external drop paths in chunks of `MAX_STAT_CONCURRENCY`, checking `lifecycleSignal` between chunks.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active adapter.
 * @param {ReadonlyArray<string>} paths Deduplicated safe system paths.
 * @param {AbortSignal} lifecycleSignal Plugin lifecycle abort signal.
 * @returns {Promise<Array<import("./fs_adapter.js").ExplorerEntry> | null>}
 */
async function statPathsInChunks(adapter, paths, lifecycleSignal) {
    /** @type {Array<import("./fs_adapter.js").ExplorerEntry>} */
    const dropEntries = [];
    for (let offset = 0; offset < paths.length; offset += MAX_STAT_CONCURRENCY) {
        if (lifecycleSignal.aborted) {
            return null;
        }
        const chunk = paths.slice(offset, offset + MAX_STAT_CONCURRENCY);
        const resolvedChunk = await resolveDropChunk(adapter, chunk);
        if (lifecycleSignal.aborted) {
            return null;
        }
        dropEntries.push(...resolvedChunk);
    }
    return dropEntries;
}

/**
 * Stats a single dropped system path or constructs a safe fallback stub entry.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active adapter.
 * @param {string} sourcePath Validated system path.
 * @returns {Promise<import("./fs_adapter.js").ExplorerEntry>}
 */
async function statSingleDropPath(adapter, sourcePath) {
    const statted = await adapter.statPath(sourcePath).catch(() => null);
    if (statted) {
        return statted;
    }
    return buildStubEntry(sourcePath, extractFallbackEntryName(sourcePath), false);
}

/**
 * Validates a new file or folder name segment and rejects existing sibling collisions when creating files.
 * @param {unknown} rawValue Raw prompt input.
 * @param {boolean} isFile True when creating a file (guards against overwriting existing siblings).
 * @param {ReadonlySet<string>} existingNames Existing sibling name set.
 * @param {boolean} caseInsensitive Whether sibling lookup folds case.
 * @returns {string | null}
 */
function validateCreateCandidate(rawValue, isFile, existingNames, caseInsensitive) {
    const candidate = String(rawValue ?? "").trim();
    if (!isSafeSingleSegment(candidate)) {
        return isFile
            ? "Enter a valid file name without slashes or traversal."
            : "Enter a valid folder name without slashes or traversal.";
    }
    if (isFile && existingNames.has(caseInsensitive ? candidate.toLowerCase() : candidate)) {
        return `"${candidate}" already exists in this folder.`;
    }
    return null;
}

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
