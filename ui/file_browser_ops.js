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
import { clearSelection, selectSingle } from "./kit/selection_engine.js";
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
        if (entries.length === 0) {
            return;
        }
        const filtered = entries.filter((entry) => {
            const parent = getParentPath(entry.path, state.capabilities.mode) ?? "";
            return mode === "copy" || (parent !== targetDir && entry.path !== targetDir);
        });
        if (filtered.length === 0) {
            return;
        }
        try {
            if (mode === "copy") {
                const sameParentCopy = filtered.some(
                    (entry) => (getParentPath(entry.path, state.capabilities.mode) ?? "") === targetDir
                );
                const copyOptions = sameParentCopy ? { conflictPolicy: "rename" } : {};
                const result = await adapter.copyEntries(filtered, targetDir, copyOptions);
                const notice = formatTransferStatus("Copied", result);
                notifyStatus(notice.message, notice.tone);
            } else {
                const entryByPath = new Map(filtered.map((entry) => [entry.path, entry]));
                const result = await adapter.moveEntries(filtered, targetDir);
                const movedRecords = buildUndoMoveRecords(
                    result.succeeded,
                    entryByPath,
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
                const notice = formatTransferStatus("Moved", result);
                notifyStatus(
                    notice.message,
                    notice.tone,
                    movedRecords.length > 0 ? () => void runUndo() : null
                );
            }
            await refreshAllPanes();
        } catch (error) {
            notifyStatus(formatPluginError(error), "error");
        }
    };

    const previewEntry = (paneId, entry) => {
        if (!entry) {
            return;
        }
        overlays.showCustomModal({
            body(container) {
                const previewAbort = new AbortController();
                const openWithApps =
                    state.panes[paneId].openWithAppsPath === entry.path
                        ? state.panes[paneId].openWithApps
                        : [];
                renderDetailsInspector(documentObject, container, {
                    capabilities: state.capabilities,
                    openWithApps,
                    selectedEntries: [entry],
                });
                const openButton = container.querySelector("[data-sf-inspector-open]");
                openButton?.addEventListener(
                    "click",
                    () => {
                        const selectEl = /** @type {HTMLSelectElement | null} */ (
                            container.querySelector("[data-sf-opens-with]")
                        );
                        const chosenAppId =
                            selectEl && typeof selectEl.value === "string" && selectEl.value.length > 0
                                ? selectEl.value
                                : null;
                        void openEntry(paneId, entry, chosenAppId);
                    },
                    { signal: previewAbort.signal }
                );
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
            if (!tab || tab.location.kind !== "directory") {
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
                notifyStatus(`Created file ${name}.`, "success");
                await refreshAllPanes();
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
            }
        },
        async createFolder(paneId) {
            const tab = getActiveTab(state.workspace, paneId);
            if (!tab || tab.location.kind !== "directory") {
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
                notifyStatus(`Created folder ${name}.`, "success");
                await refreshAllPanes();
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
            }
        },
        async deletePermanently(paneId, entries) {
            if (entries.length === 0) {
                return;
            }
            const label = entries.length === 1 ? `"${entries[0].name}"` : `${entries.length} items`;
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
                await adapter.deletePermanently(entries);
                clearSelection(state.panes[paneId].selection);
                notifyStatus(`Deleted ${label}.`, "success");
                await refreshAllPanes();
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
            }
        },
        async duplicateEntries(paneId, entries) {
            const tab = getActiveTab(state.workspace, paneId);
            if (!tab || tab.location.kind !== "directory" || entries.length === 0) {
                return;
            }
            const siblingNames = state.panes[paneId].entries.map((item) => item.name);
            try {
                const created = await adapter.duplicateEntries(entries, tab.location.path, siblingNames);
                const count = Array.isArray(created) ? created.length : entries.length;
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
            const dropEntries = validPaths.map((sourcePath) => ({
                childCount: null,
                createdAtMs: null,
                documentId: null,
                extension: "",
                isDir: false,
                isExecutable: false,
                isHidden: false,
                isNom: false,
                isReadonly: false,
                isSymlink: false,
                mimeType: "",
                modifiedAtMs: null,
                name: sourcePath.split(/[\\/]/).pop() ?? sourcePath,
                originalPath: null,
                path: sourcePath,
                permissionsText: null,
                sizeBytes: 0,
                symlinkTarget: null,
                trashId: null,
            }));
            try {
                const result = await adapter.copyEntries(dropEntries, targetDir, {
                    conflictPolicy: "rename",
                });
                const notice = formatTransferStatus("Copied", result);
                notifyStatus(notice.message, notice.tone);
                await refreshAllPanes();
            } catch (error) {
                notifyStatus(formatPluginError(error), "error");
            }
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
            if (mode === "cut") {
                state.clipboard.entries = [];
                state.clipboard.mode = "copy";
            }
            await executeTransfer(entries, targetDir, mode === "cut" ? "move" : "copy");
        },
        previewEntry,
        async renameEntry(paneId, entry) {
            if (!entry) {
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
                selectSingle(state.panes[paneId].selection, renamedPath);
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
 * Extracts verified Undo move records from host `succeeded` batch outcomes.
 * @param {ReadonlyArray<SystemFsBatchOutcome>} succeeded Succeeded move outcomes.
 * @param {Map<string, import("./fs_adapter.js").ExplorerEntry>} entryByPath Original entries keyed by source path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {Array<{ entry: import("./fs_adapter.js").ExplorerEntry, movedPath: string, parentDir: string }>}
 */
function buildUndoMoveRecords(succeeded, entryByPath, mode) {
    const records = [];
    for (const outcome of succeeded) {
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
 * Formats a concise status message and tone summarizing a `TransferBatchResult`.
 * @param {"Copied" | "Moved"} verb Past-tense transfer verb.
 * @param {import("./fs_adapter.js").TransferBatchResult} result Normalized transfer outcomes.
 * @returns {{ message: string, tone: string }}
 */
function formatTransferStatus(verb, result) {
    const okCount = result.succeeded.length;
    const failCount = result.failed.length;
    const skipCount = result.skipped.length;
    if (okCount === 0 && failCount > 0) {
        const reason = result.failed[0].errorCode ?? "operation_failed";
        const actionLabel = verb === "Copied" ? "Copy" : "Move";
        return { message: `${actionLabel} failed (${reason}).`, tone: "error" };
    }
    if (failCount > 0 || skipCount > 0) {
        const details = [];
        if (failCount > 0) {
            details.push(`${failCount} failed`);
        }
        if (skipCount > 0) {
            details.push(`${skipCount} skipped`);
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
 * @typedef {{
 *   compressEntries: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => Promise<void>,
 *   copyPath: (entry: import("./fs_adapter.js").ExplorerEntry | null) => Promise<void>,
 *   createFile: (paneId: ViewportPaneId) => Promise<void>,
 *   createFolder: (paneId: ViewportPaneId) => Promise<void>,
 *   deletePermanently: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => Promise<void>,
 *   duplicateEntries: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => Promise<void>,
 *   emptyTrash: () => Promise<void>,
 *   executeTransfer: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>, targetDir: string, mode: "copy" | "move") => Promise<void>,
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
