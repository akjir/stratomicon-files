// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * File mutation, clipboard, drag-and-drop transfer, Trash, Quick Preview, and undo/redo
 * operations delegated by `file_browser_controller.js`.
 */

import { renderDetailsInspector } from "./file_browser_inspector_view.js";
import {
    formatPluginError,
    getParentPath,
    isSafeSingleSegment,
    isSafeSystemPath,
    joinDirectoryPath,
} from "./file_browser_model.js";
import {
    buildStubEntry,
    buildUndoMoveRecords,
    formatTransferStatus,
    partitionTransferEntries,
    runTransferBatch,
} from "./file_browser_transfer.js";
import { clearSelection } from "./kit/selection_engine.js";
import { getActiveTab, getOppositePaneId } from "./kit/split_workspace.js";

const MAX_UNDO_HISTORY = 30;

/**
 * Creates the file-operation command handler bundle bound to controller state and adapter.
 * @param {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   documentObject: Document,
 *   getSelected: (paneId: ViewportPaneId) => Array<import("./fs_adapter.js").ExplorerEntry>,
 *   globalObject: Record<string, unknown> | undefined,
 *   lifecycleSignal: AbortSignal,
 *   navigatePane: (paneId: ViewportPaneId, location: import("./kit/split_workspace.js").WorkspaceLocation) => Promise<void>,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   overlays: import("./kit/overlay_service.js").OverlayService,
 *   refreshAllPanes: () => Promise<void>,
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
        state,
    } = deps;

    const pushUndoAction = (action) => {
        state.undoStack.push(action);
        if (state.undoStack.length > MAX_UNDO_HISTORY) {
            state.undoStack.shift();
        }
        state.redoStack.length = 0;
    };

    const runUndo = async () => {
        const action = state.undoStack.pop();
        if (!action) {
            return;
        }
        try {
            await action.undo();
            state.redoStack.push(action);
            notifyStatus(`Undid ${action.label}.`, "info");
            await refreshAllPanes();
        } catch (error) {
            notifyStatus(formatPluginError(error), "error");
        }
    };

    const runRedo = async () => {
        const action = state.redoStack.pop();
        if (!action) {
            return;
        }
        try {
            await action.redo();
            state.undoStack.push(action);
            notifyStatus(`Redid ${action.label}.`, "info");
            await refreshAllPanes();
        } catch (error) {
            notifyStatus(formatPluginError(error), "error");
        }
    };

    const executeTransfer = async (entries, targetDir, mode) => {
        const cleanEntries = entries.filter((entry) => entry && entry.trashId === null);
        if (cleanEntries.length === 0) {
            return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] };
        }
        if (mode === "copy" && !state.capabilities.canCopy) {
            notifyStatus("Copying items requires Stratomicon system_fs:write approval.", "error");
            return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] };
        }
        if (mode === "move" && !state.capabilities.canWrite) {
            notifyStatus("Moving items requires Stratomicon system_fs:write approval.", "error");
            return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] };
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
            return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] };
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

            if (mode === "move") {
                const movedRecords = buildUndoMoveRecords(
                    aggregate.succeeded,
                    entryByPath,
                    aggregate.replacedSourcePaths,
                    state.capabilities.mode
                );
                if (movedRecords.length > 0) {
                    pushUndoAction({
                        label: `move ${movedRecords.length} item(s)`,
                        redo: async () => {
                            await adapter.moveEntries(
                                movedRecords.map((item) => item.entry),
                                targetDir
                            );
                        },
                        undo: async () => {
                            for (const item of movedRecords) {
                                await adapter.moveEntries(
                                    [{ ...item.entry, path: item.movedPath }],
                                    item.parentDir
                                );
                            }
                        },
                    });
                }
                const notice = formatTransferStatus("Moved", aggregate);
                notifyStatus(
                    notice.message,
                    notice.tone,
                    movedRecords.length > 0 ? () => void runUndo() : null
                );
            } else {
                const notice = formatTransferStatus("Copied", aggregate);
                notifyStatus(notice.message, notice.tone);
            }

            await refreshAllPanes();
            return aggregate;
        } catch (error) {
            notifyStatus(formatPluginError(error), "error");
            return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] };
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
                    renderDetailsInspector(documentObject, container, {
                        capabilities: state.capabilities,
                        openWithApps: apps,
                        selectedEntries: [entry],
                    });
                    const selectEl = /** @type {HTMLSelectElement | null} */ (
                        container.querySelector("[data-sf-opens-with]")
                    );
                    const openButton = container.querySelector("[data-sf-inspector-open]");
                    selectEl?.addEventListener(
                        "change",
                        () => {
                            const selectedApp = apps.find((app) => app.id === selectEl.value) ?? null;
                            const labelNode = openButton?.firstElementChild;
                            if (labelNode && selectedApp) {
                                labelNode.textContent = `Open with ${selectedApp.name}`;
                            }
                        },
                        { signal: previewAbort.signal }
                    );
                    openButton?.addEventListener(
                        "click",
                        () => {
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
            await navigatePane(paneId, {
                kind: "directory",
                path: entry.path,
                title: entry.name,
                tooltip: entry.path,
            });
            return;
        }
        try {
            await adapter.openEntry(entry, appId);
        } catch (error) {
            notifyStatus(formatPluginError(error), "error");
        }
    };

    return {
        async compressEntries(paneId, entries) {
            const tab = getActiveTab(state.workspace, paneId);
            if (!tab || tab.location.kind !== "directory" || entries.length === 0) {
                return;
            }
            const archiveName = await overlays.prompt({
                confirmLabel: "Compress",
                defaultValue: `${entries[0].name}.zip`,
                selectStem: true,
                title: "Compress selection",
                validate: (value) => (isSafeSingleSegment(value) ? null : "Enter a valid archive filename."),
            });
            if (!archiveName || lifecycleSignal.aborted) {
                return;
            }
            try {
                await adapter.compressEntries(entries, archiveName, tab.location.path);
                notifyStatus(`Created ${archiveName}.`, "success");
                await refreshAllPanes();
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
            }
        },
        async copyPath(entry) {
            if (!entry) {
                return;
            }
            const text = entry.path || state.capabilities.homeLabel;
            try {
                const navigatorRecord = /** @type {Record<string, any> | undefined} */ (
                    globalObject?.navigator
                );
                if (typeof navigatorRecord?.clipboard?.writeText === "function") {
                    await navigatorRecord.clipboard.writeText(text);
                }
                notifyStatus(`Copied path: ${text}`, "info");
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
            }
        },
        async createFile(paneId) {
            const tab = getActiveTab(state.workspace, paneId);
            if (!tab || tab.location.kind !== "directory" || !state.capabilities.canWrite) {
                return;
            }
            const name = await overlays.prompt({
                confirmLabel: "Create file",
                defaultValue: "untitled.txt",
                label: "File name",
                selectStem: true,
                title: "New file",
                validate: (candidate) =>
                    isSafeSingleSegment(candidate)
                        ? null
                        : "Enter a valid file name without slashes or traversal.",
            });
            if (!name || lifecycleSignal.aborted) {
                return;
            }
            try {
                await adapter.createFile(tab.location.path, name);
                state.panes[paneId].pendingFocusPath = joinDirectoryPath(
                    tab.location.path,
                    name,
                    state.capabilities.mode,
                    state.capabilities.pathSeparator
                );
                notifyStatus(`Created file ${name}.`, "success");
                await refreshAllPanes();
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
            }
        },
        async createFolder(paneId) {
            const tab = getActiveTab(state.workspace, paneId);
            if (!tab || tab.location.kind !== "directory" || !state.capabilities.canWrite) {
                return;
            }
            const name = await overlays.prompt({
                confirmLabel: "New folder",
                defaultValue: "Untitled folder",
                label: "Folder name",
                title: "New folder",
                validate: (candidate) =>
                    isSafeSingleSegment(candidate)
                        ? null
                        : "Enter a valid folder name without slashes or traversal.",
            });
            if (!name || lifecycleSignal.aborted) {
                return;
            }
            try {
                await adapter.createDirectory(tab.location.path, name);
                state.panes[paneId].pendingFocusPath = joinDirectoryPath(
                    tab.location.path,
                    name,
                    state.capabilities.mode,
                    state.capabilities.pathSeparator
                );
                notifyStatus(`Created folder ${name}.`, "success");
                await refreshAllPanes();
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
            }
        },
        async deletePermanently(paneId, entries) {
            const deletable = entries.filter((entry) => entry && entry.trashId === null);
            if (deletable.length === 0) {
                return;
            }
            if (state.capabilities.mode === "system" && !state.capabilities.canDeleteNonNom) {
                notifyStatus("Permanent deletion requires Stratomicon system_fs:write approval.", "error");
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
                clearSelection(state.panes[paneId].selection);
                notifyStatus(`Deleted ${label}.`, "success");
                await refreshAllPanes();
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
            }
        },
        async duplicateEntries(paneId, entries) {
            const tab = getActiveTab(state.workspace, paneId);
            const duplicable = entries.filter((entry) => entry && entry.trashId === null);
            if (!tab || tab.location.kind !== "directory" || duplicable.length === 0 || !state.capabilities.canCopy) {
                return;
            }
            const siblingNames = state.panes[paneId].entries.map((item) => item.name);
            try {
                const created = await adapter.duplicateEntries(duplicable, tab.location.path, siblingNames);
                const count = Array.isArray(created) ? created.length : duplicable.length;
                notifyStatus(`Duplicated ${count} item${count === 1 ? "" : "s"}.`, "success");
                await refreshAllPanes();
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
            }
        },
        async emptyTrash() {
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
                notifyStatus("Trash emptied.", "success");
                await refreshAllPanes();
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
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
                      ? tab.location.path
                      : null;
            if (!targetDir || !isSafeSystemPath(targetDir)) {
                return;
            }
            const validPaths = rawPaths.filter((candidate) => isSafeSystemPath(candidate));
            if (validPaths.length === 0) {
                return;
            }
            const dropEntries = await Promise.all(
                validPaths.map(async (sourcePath) => {
                    const statted = await adapter.statPath(sourcePath).catch(() => null);
                    if (statted) {
                        return statted;
                    }
                    return buildStubEntry(sourcePath, sourcePath.split(/[\\/]/).pop() ?? sourcePath, false);
                })
            );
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
                      ? tab.location.path
                      : null;
            if (targetDir === null) {
                return;
            }
            const entries = [...state.clipboard.entries];
            const mode = state.clipboard.mode;
            const result = await executeTransfer(entries, targetDir, mode === "cut" ? "move" : "copy");
            if (mode === "cut" && result.succeeded.length > 0) {
                const movedSources = new Set(result.succeeded.map((item) => item.sourcePath));
                state.clipboard.entries = state.clipboard.entries.filter(
                    (item) => !movedSources.has(item.path)
                );
                if (state.clipboard.entries.length === 0) {
                    state.clipboard.mode = "copy";
                }
                await refreshAllPanes();
            }
        },
        previewEntry,
        async renameEntry(paneId, entry) {
            if (!entry || entry.trashId !== null || !state.capabilities.canWrite) {
                return;
            }
            const newName = await overlays.prompt({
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
            if (!newName || newName === entry.name || lifecycleSignal.aborted) {
                return;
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
                const renamedPath = updated?.path || fallbackPath;
                const renamedEntry = { ...entry, name: newName, path: renamedPath };
                pushUndoAction({
                    label: `rename ${entry.name}`,
                    redo: async () => {
                        await adapter.renameEntry(entry, newName);
                    },
                    undo: async () => {
                        await adapter.renameEntry(renamedEntry, entry.name);
                    },
                });
                state.panes[paneId].pendingFocusPath = renamedPath;
                notifyStatus(`Renamed to ${newName}.`, "success", () => void runUndo());
                await refreshAllPanes();
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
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
                await executeTransfer(selected, oppositeTab.location.path, mode);
            }
        },
        async trashEntries(paneId, entries) {
            if (entries.length === 0) {
                return;
            }
            try {
                await adapter.trashEntries(entries);
                clearSelection(state.panes[paneId].selection);
                notifyStatus(`Moved ${entries.length} item${entries.length === 1 ? "" : "s"} to Trash.`, "success");
                await refreshAllPanes();
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
            }
        },
    };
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
 *   executeTransfer: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>, targetDir: string, mode: "copy" | "move") => Promise<{ cancelled: boolean, failed: Array<SystemFsBatchOutcome>, outcomes: Array<SystemFsBatchOutcome>, skipped: Array<SystemFsBatchOutcome>, succeeded: Array<SystemFsBatchOutcome> }>,
 *   importExternalDrop: (paneId: ViewportPaneId, rawPaths: ReadonlyArray<string>, explicitTargetDir?: string | null) => Promise<void>,
 *   openEntry: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry | null, appId?: string | null) => Promise<void>,
 *   paste: (paneId: ViewportPaneId, explicitTargetDir?: string | null) => Promise<void>,
 *   previewEntry: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry | null) => void,
 *   renameEntry: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry | null) => Promise<void>,
 *   runRedo: () => Promise<void>,
 *   runUndo: () => Promise<void>,
 *   transferToOppositePane: (paneId: ViewportPaneId, mode: "copy" | "move") => Promise<void>,
 *   trashEntries: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => Promise<void>,
 * }} FileOperationsApi
 */
