// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * UI action and context-menu callback builders for `stratomicon-files`.
 * Separates user-facing command routing from low-level directory loading and state management.
 */

import { nextViewModeInCycle, renderSortPopoverContent } from "./file_browser_chrome_view.js";
import {
    buildEmptyPaneContextMenu,
    buildEntryContextMenu,
    buildShortcutsCatalog,
    buildSidebarPlaceContextMenu,
    buildTabContextMenu,
} from "./file_browser_menus.js";
import {
    expandHomeShorthand,
    extractLocationTitle,
    formatPluginError,
    getParentPath,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    normalizeSortField,
    normalizeViewMode,
    OPTION_FOLDERS_FIRST,
    OPTION_HIDDEN_PLACES,
    OPTION_SHOW_HIDDEN,
    OPTION_SORT_BY,
    OPTION_START_SPLIT,
    OPTION_VIEW_MODE,
    resolveImmediateChildPath,
} from "./file_browser_model.js";
import { scrollPaneCursorIntoView } from "./file_browser_pane_view.js";
import { readBoundingRect } from "./kit/dom_helpers.js";
import {
    clearSelection,
    moveCursor,
    selectAll,
    selectRange,
    selectSingle,
    toggleItem,
} from "./kit/selection_engine.js";
import {
    getActiveTab,
    getOppositePaneId,
    getPane,
    setTabFocusPath,
} from "./kit/split_workspace.js";

/**
 * Creates the full UI actions map and tab context menu handler for `createFileExplorerController`.
 * @param {ControllerActionsDeps} deps Controller services and mutation callbacks.
 * @returns {{ actions: Record<string, any>, openTabContextMenu: (paneId: ViewportPaneId, tabId: string, event: MouseEvent) => void }}
 */
export function buildExplorerActions(deps) {
    const {
        adapter,
        cancelPaneSearchJob,
        documentObject,
        fileOps,
        focusPane,
        getSelected,
        handleCloseOtherTabs,
        handleCloseSplitPane,
        handleCloseTab,
        handleHidePlace,
        handleMoveTab,
        handleNewTab,
        handleTogglePin,
        handleToggleSplit,
        isActiveOwner,
        lifecycleSignal,
        navigateHistory,
        navigatePane,
        notifyStatus,
        overlays,
        persistOption,
        rebuildAllRows,
        refreshAllPanes,
        refreshInspectorApps,
        refreshPane,
        refreshPlaces,
        resolveViewMode,
        schedulePaneSearch,
        shell,
        state,
        syncAllViews,
        syncSelectionView,
    } = deps;
    let entryMenuEpoch = 0;

    const toPlaceFolderEntry = (place) => ({
        childCount: null,
        createdAtMs: null,
        documentId: null,
        extension: "",
        isDir: true,
        isExecutable: false,
        isHidden: false,
        isNom: false,
        isReadonly: false,
        isSymlink: false,
        mimeType: "inode/directory",
        modifiedAtMs: null,
        name: place.label,
        originalPath: null,
        path: place.path,
        permissionsText: null,
        sizeBytes: 0,
        symlinkTarget: null,
        trashId: null,
    });

    /** @type {import("./file_browser_menus.js").MenuActionHandlers} */
    const menuActions = {
        closeOtherTabs: (paneId, tabId) => void handleCloseOtherTabs(paneId, tabId),
        closeSplitPane: (paneId) => void handleCloseSplitPane(paneId),
        closeTab: (paneId, tabId) => void handleCloseTab(paneId, tabId),
        compressEntries: (paneId, entries) => void fileOps.compressEntries(paneId, entries),
        copyPath: (entry) => void fileOps.copyPath(entry),
        copyToClipboard: (entries) => {
            const copyable = entries.filter((item) => item && item.trashId === null);
            if (copyable.length === 0) {
                return;
            }
            state.clipboard = { entries: [...copyable], mode: "copy" };
            notifyStatus(`Copied ${copyable.length} item${copyable.length === 1 ? "" : "s"} to clipboard.`, "info");
            syncSelectionView(null);
        },
        copyToOppositePane: (paneId) => void fileOps.transferToOppositePane(paneId, "copy"),
        createFile: (paneId) => void fileOps.createFile(paneId),
        createFolder: (paneId) => void fileOps.createFolder(paneId),
        cutToClipboard: (entries) => {
            if (!state.capabilities.canWrite) {
                return;
            }
            const cuttable = entries.filter((item) => item && item.trashId === null);
            if (cuttable.length === 0) {
                return;
            }
            state.clipboard = { entries: [...cuttable], mode: "cut" };
            notifyStatus(`Cut ${cuttable.length} item${cuttable.length === 1 ? "" : "s"}.`, "info");
            syncSelectionView(null);
        },
        deleteEntriesPermanently: (paneId, entries) => {
            const deletable = entries.filter((item) => item.trashId === null);
            if (deletable.length > 0) {
                void fileOps.deletePermanently(paneId, deletable);
            }
        },
        duplicateEntries: (paneId, entries) => void fileOps.duplicateEntries(paneId, entries),
        emptyTrash: () => void fileOps.emptyTrash(),
        hidePlace: (path) => void handleHidePlace(path),
        moveTabToPane: (sourcePaneId, tabId, targetPaneId) =>
            void handleMoveTab({ sourcePaneId, tabId, targetIndex: 99, targetPaneId }),
        moveToOppositePane: (paneId) => void fileOps.transferToOppositePane(paneId, "move"),
        newTab: (paneId) => void handleNewTab(paneId),
        openEntry: (paneId, entry, appId) => void fileOps.openEntry(paneId, entry, appId),
        openInNewTab: (path) =>
            void handleNewTab(state.workspace.focusedPaneId, {
                kind: "directory",
                path,
                title: extractLocationTitle({ path }, state.capabilities.homeLabel),
            }),
        openInOppositePane: (path) => {
            const loc = {
                kind: /** @type {"directory"} */ ("directory"),
                path,
                title: extractLocationTitle({ path }, state.capabilities.homeLabel),
            };
            if (!state.workspace.split) {
                void handleToggleSplit(loc);
            } else {
                void navigatePane(getOppositePaneId(state.workspace.focusedPaneId), loc);
            }
        },
        openTerminal: (dirPath) =>
            void adapter.openTerminal(dirPath).catch((err) => notifyStatus(formatPluginError(err), "error")),
        paste: (paneId) => void fileOps.paste(paneId),
        pasteIntoFolder: (paneId, targetDir) => void fileOps.paste(paneId, targetDir),
        previewEntry: (paneId, entry) => fileOps.previewEntry(paneId, entry),
        refreshPane: (paneId) => void refreshPane(paneId),
        renameEntry: (paneId, entry) => void fileOps.renameEntry(paneId, entry),
        renamePlace: (place) => void fileOps.renameEntry(state.workspace.focusedPaneId, toPlaceFolderEntry(place)),
        restoreTrashEntries: (_paneId, entries) => {
            const ids = entries.map((item) => item.trashId).filter(Boolean);
            if (ids.length === 0) {
                return;
            }
            void adapter
                .restoreTrashEntries(ids)
                .then(async () => {
                    notifyStatus(`Restored ${ids.length} item${ids.length === 1 ? "" : "s"} from Trash.`, "success");
                    await refreshAllPanes();
                })
                .catch((err) => notifyStatus(formatPluginError(err), "error"));
        },
        revealInExplorer: (entry) =>
            void adapter.revealInExplorer(entry).catch((err) => notifyStatus(formatPluginError(err), "error")),
        splitFromTab: (paneId, tabId) => {
            const tab = getPane(state.workspace, paneId)?.tabs.find((item) => item.id === tabId);
            void handleToggleSplit(tab?.location ?? null);
        },
        toggleExecutable: (paneId, entry) =>
            void adapter
                .setExecutable(entry.path, !entry.isExecutable)
                .then(() => refreshPane(paneId))
                .catch((err) => notifyStatus(formatPluginError(err), "error")),
        togglePin: (path) => void handleTogglePin(path),
        toggleShowHidden: () => void actions.setShowHidden(!state.config.showHidden),
        toggleSplit: () => void handleToggleSplit(),
        trashEntries: (paneId, entries) => {
            const trashable = entries.filter((item) => item.trashId === null);
            if (trashable.length > 0) {
                void fileOps.trashEntries(paneId, trashable);
            }
        },
        trashPlace: (place) => void fileOps.trashEntries(state.workspace.focusedPaneId, [toPlaceFolderEntry(place)]),
    };

    const openTabContextMenu = (paneId, tabId, event) => {
        if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
            return;
        }
        entryMenuEpoch += 1;
        const pane = getPane(state.workspace, paneId);
        shell.showContextMenu(
            event.clientX ?? 0,
            event.clientY ?? 0,
            buildTabContextMenu(paneId, tabId, {
                actions: menuActions,
                isSplit: state.workspace.split,
                tabCount: pane?.tabs.length ?? 0,
            })
        );
    };

    const actions = {
        cancelAddressEditor(paneId) {
            if (!state.panes[paneId].editingAddress) {
                return;
            }
            state.panes[paneId].editingAddress = false;
            syncAllViews();
        },
        clearSelection(paneId) {
            const paneState = state.panes[paneId];
            if (paneState.selection.selectedIds.size === 0 && paneState.selection.cursorId === null) {
                return;
            }
            paneState.pendingFocusPath = null;
            clearSelection(paneState.selection);
            setTabFocusPath(state.workspace, paneId, null);
            syncSelectionView(paneId);
            void refreshInspectorApps(paneId).then(() => {
                if (!lifecycleSignal.aborted) {
                    syncSelectionView(paneId);
                }
            });
        },
        commitAddressBar(paneId, rawValue) {
            if (!state.panes[paneId].editingAddress) {
                return;
            }
            state.panes[paneId].editingAddress = false;
            const tab = getActiveTab(state.workspace, paneId);
            const trimmed = String(rawValue ?? "").trim();
            if (trimmed.length === 0 && tab && tab.location.kind !== "directory") {
                syncAllViews();
                return;
            }
            const isSystem = state.capabilities.mode === "system";
            const resolvedPath = isSystem
                ? expandHomeShorthand(trimmed, state.capabilities.homePath, state.capabilities.pathSeparator)
                : trimmed;
            const isValid = isSystem
                ? isSafeSystemPath(trimmed) && isSafeSystemPath(resolvedPath)
                : trimmed === "" || isSafeVaultRelativePath(trimmed);
            if (!isValid) {
                notifyStatus("Enter a valid folder path.", "error");
                syncAllViews();
                return;
            }
            if (tab?.location.kind === "directory" && tab.location.path === resolvedPath) {
                syncAllViews();
                return;
            }
            void navigatePane(paneId, {
                kind: "directory",
                path: resolvedPath,
                title: extractLocationTitle({ path: resolvedPath }, state.capabilities.homeLabel),
            });
        },
        cycleViewMode() {
            const paneId = state.workspace.focusedPaneId;
            void actions.setViewMode(nextViewModeInCycle(resolveViewMode(paneId)), paneId);
        },
        focusPane,
        goBack: (paneId) => void navigateHistory(paneId, "back"),
        goForward: (paneId) => void navigateHistory(paneId, "forward"),
        goHome: (paneId) => void navigatePane(paneId, state.workspace.defaultLocation),
        goUp(paneId) {
            const tab = getActiveTab(state.workspace, paneId);
            if (!tab || tab.location.kind !== "directory") {
                return;
            }
            const parent = getParentPath(tab.location.path, state.capabilities.mode);
            if (parent !== null) {
                void navigatePane(paneId, {
                    kind: "directory",
                    path: parent,
                    title: extractLocationTitle({ path: parent }, state.capabilities.homeLabel),
                });
            }
        },
        handleDrop(dropPayload) {
            const { items, mode, sourcePaneId, target } = dropPayload;
            const entryByPath = new Map(
                state.panes[sourcePaneId].visibleRows.map((row) => [row.entry.path, row.entry])
            );
            const dragged = items
                .map((path) => entryByPath.get(path))
                .filter((entry) => Boolean(entry) && entry.trashId === null);
            if (dragged.length === 0) {
                return;
            }
            if (target.kind === "trash") {
                if (state.capabilities.canTrash) {
                    void fileOps.trashEntries(sourcePaneId, dragged);
                }
            } else if (target.kind === "directory" && typeof target.path === "string") {
                void fileOps.executeTransfer(dragged, target.path, mode);
            }
        },
        handleExternalFileDrop(payload) {
            if (!payload || !Array.isArray(payload.paths) || payload.paths.length === 0) {
                return;
            }
            const paneId = payload.paneId === "right" && state.workspace.split ? "right" : "left";
            focusPane(paneId);
            const hoveredFolder = resolveHoveredDropDirPath(
                state.panes[paneId].refs?.root ?? null,
                payload.clientX,
                payload.clientY
            );
            void fileOps.importExternalDrop(paneId, payload.paths, hoveredFolder);
        },
        menuActions,
        moveSelection(paneId, delta, modOptions) {
            const paneState = state.panes[paneId];
            paneState.pendingFocusPath = null;
            moveCursor(
                paneState.selection,
                paneState.visibleRows.map((row) => row.entry.path),
                delta,
                modOptions
            );
            setTabFocusPath(state.workspace, paneId, paneState.selection.cursorId);
            syncSelectionView(paneId);
            scrollPaneCursorIntoView(paneState.refs, paneState.selection.cursorId);
            void refreshInspectorApps(paneId).then(() => {
                if (!lifecycleSignal.aborted) {
                    syncSelectionView(paneId);
                }
            });
        },
        navigatePanePath(paneId, targetPath) {
            void navigatePane(paneId, {
                kind: "directory",
                path: targetPath,
                title: extractLocationTitle({ path: targetPath }, state.capabilities.homeLabel),
            });
        },
        navigateToPlace(placePath) {
            void navigatePane(state.workspace.focusedPaneId, {
                kind: "directory",
                path: placePath,
                title: extractLocationTitle({ path: placePath }, state.capabilities.homeLabel),
            });
        },
        navigateToSpecialView(kind) {
            void navigatePane(state.workspace.focusedPaneId, {
                kind,
                path: "",
                title: kind === "trash" ? "Trash" : "Recents",
            });
        },
        openAddressEditor(paneId) {
            const tab = getActiveTab(state.workspace, paneId);
            if (!tab) {
                return;
            }
            state.panes[paneId].editingAddress = true;
            syncAllViews();
            const refs = state.panes[paneId].refs;
            if (refs) {
                refs.addressInput.value =
                    tab.location.kind === "directory" ? tab.location.path : state.capabilities.homePath;
                refs.addressInput.focus();
                refs.addressInput.select();
            }
        },
        openEmptyContextMenu(paneId, event) {
            if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
                return;
            }
            entryMenuEpoch += 1;
            event.preventDefault();
            focusPane(paneId);
            const tab = getActiveTab(state.workspace, paneId);
            shell.showContextMenu(
                event.clientX ?? 0,
                event.clientY ?? 0,
                buildEmptyPaneContextMenu({
                    actions: menuActions,
                    canOpenTerminal: state.capabilities.canOpenTerminal,
                    canPaste: state.clipboard.entries.length > 0,
                    canWrite: state.capabilities.canWrite,
                    currentDirPath: tab?.location.kind === "directory" ? tab.location.path : null,
                    isSplit: state.workspace.split,
                    paneId,
                    showHidden: state.config.showHidden,
                })
            );
        },
        openEntryContextMenu(paneId, entryPath, event) {
            if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
                return;
            }
            event.preventDefault();
            focusPane(paneId);
            const paneState = state.panes[paneId];
            const row = paneState.visibleRows.find((item) => item.entry.path === entryPath);
            if (!row) {
                return;
            }
            if (!paneState.selection.selectedIds.has(entryPath)) {
                paneState.pendingFocusPath = null;
                selectSingle(paneState.selection, entryPath);
                setTabFocusPath(state.workspace, paneId, entryPath);
                syncSelectionView(paneId);
            }
            const tab = getActiveTab(state.workspace, paneId);
            const clientX = event.clientX ?? 0;
            const clientY = event.clientY ?? 0;
            const openMenuNow = () => {
                shell.showContextMenu(
                    clientX,
                    clientY,
                    buildEntryContextMenu(row.entry, {
                        actions: menuActions,
                        canPaste: state.clipboard.entries.length > 0,
                        capabilities: state.capabilities,
                        isPinned: state.config.pinnedPaths.includes(row.entry.path),
                        isSplit: state.workspace.split,
                        isTrashView: tab?.location.kind === "trash",
                        openWithApps:
                            paneState.openWithAppsPath === row.entry.path ? paneState.openWithApps : [],
                        paneId,
                        selectedEntries: getSelected(paneId),
                    })
                );
            };

            const needsAppsRefresh =
                !row.entry.isDir &&
                tab?.location.kind !== "trash" &&
                state.capabilities.canOpenWith &&
                paneState.openWithAppsPath !== entryPath;
            if (!needsAppsRefresh) {
                openMenuNow();
                return;
            }
            const requestEpoch = entryMenuEpoch + 1;
            entryMenuEpoch = requestEpoch;
            void refreshInspectorApps(paneId).then(() => {
                if (
                    lifecycleSignal.aborted ||
                    entryMenuEpoch !== requestEpoch ||
                    !isActiveOwner() ||
                    shell.isModalOpen?.() ||
                    overlays.isModalOpen()
                ) {
                    return;
                }
                syncSelectionView(paneId);
                openMenuNow();
            });
        },
        openPlaceContextMenu(placePath, event) {
            if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
                return;
            }
            const place = state.places.find((item) => item.path === placePath);
            if (!place) {
                return;
            }
            entryMenuEpoch += 1;
            event.preventDefault();
            shell.showContextMenu(
                event.clientX ?? 0,
                event.clientY ?? 0,
                buildSidebarPlaceContextMenu(place, {
                    actions: menuActions,
                    canTrash: state.capabilities.canTrash,
                    canWrite: state.capabilities.canWrite,
                    isHome: place.kind === "home",
                    isPinned: state.config.pinnedPaths.includes(place.path),
                })
            );
        },
        openShortcutsModal: () => overlays.showShortcutsModal("Keyboard shortcuts", buildShortcutsCatalog()),
        openSortPopover(anchorElement) {
            if (overlays.isPopoverOpen()) {
                overlays.closePopover();
                return;
            }
            overlays.showPopover({
                anchor: anchorElement,
                ariaLabel: "Sort order",
                mount(container, close) {
                    renderSortPopoverContent(documentObject, container, {
                        foldersFirst: state.config.foldersFirst,
                        onSelectSort: (nextSort) => {
                            close();
                            void actions.setSortBy(nextSort);
                        },
                        onToggleFoldersFirst: () => {
                            close();
                            void actions.setFoldersFirst(!state.config.foldersFirst);
                        },
                        sortBy: state.config.sortBy,
                    });
                },
                placement: "top",
            });
        },
        redo: () => void fileOps.runRedo(),
        resetHiddenPlaces: async () => {
            state.config.hiddenPlaces = [];
            await persistOption(OPTION_HIDDEN_PLACES, []);
            await refreshPlaces();
            syncAllViews();
        },
        selectAllInPane(paneId) {
            const paneState = state.panes[paneId];
            paneState.pendingFocusPath = null;
            selectAll(paneState.selection, paneState.visibleRows.map((row) => row.entry.path));
            setTabFocusPath(state.workspace, paneId, paneState.selection.cursorId);
            syncSelectionView(paneId);
            void refreshInspectorApps(paneId).then(() => {
                if (!lifecycleSignal.aborted) {
                    syncSelectionView(paneId);
                }
            });
        },
        selectEntry(paneId, entryPath, modifiers) {
            entryMenuEpoch += 1;
            focusPane(paneId);
            const paneState = state.panes[paneId];
            paneState.pendingFocusPath = null;
            const visibleIds = paneState.visibleRows.map((row) => row.entry.path);
            if (modifiers.shiftKey) {
                selectRange(paneState.selection, visibleIds, entryPath, Boolean(modifiers.ctrlKey));
            } else if (modifiers.ctrlKey) {
                toggleItem(paneState.selection, entryPath);
            } else {
                selectSingle(paneState.selection, entryPath);
            }
            setTabFocusPath(state.workspace, paneId, paneState.selection.cursorId);
            syncSelectionView(paneId);
            void refreshInspectorApps(paneId).then(() => {
                if (!lifecycleSignal.aborted) {
                    syncSelectionView(paneId);
                }
            });
        },
        setFoldersFirst: async (nextValue) => {
            state.config.foldersFirst = Boolean(nextValue);
            await persistOption(OPTION_FOLDERS_FIRST, state.config.foldersFirst);
            rebuildAllRows();
            syncAllViews();
        },
        setInspectorSelectedApp(paneId, appId) {
            const paneState = state.panes[paneId];
            if (!paneState) {
                return;
            }
            paneState.selectedOpenWithAppId = typeof appId === "string" && appId.length > 0 ? appId : null;
            syncSelectionView(paneId);
        },
        setSearchQuery(paneId, nextQuery) {
            const tab = getActiveTab(state.workspace, paneId);
            if (tab) {
                tab.searchQuery = String(nextQuery ?? "");
                schedulePaneSearch(paneId);
            }
        },
        setShowHidden: async (nextValue) => {
            state.config.showHidden = Boolean(nextValue);
            await persistOption(OPTION_SHOW_HIDDEN, state.config.showHidden);
            await refreshAllPanes();
        },
        setSortBy: async (nextSort) => {
            state.config.sortBy = normalizeSortField(nextSort);
            await persistOption(OPTION_SORT_BY, state.config.sortBy);
            rebuildAllRows();
            syncAllViews();
        },
        setStartSplit: async (nextValue) => {
            state.config.startSplit = Boolean(nextValue);
            await persistOption(OPTION_START_SPLIT, state.config.startSplit);
            syncAllViews();
        },
        setViewMode: async (nextMode, paneId = null) => {
            const normalized = normalizeViewMode(nextMode);
            if (paneId) {
                const tab = getActiveTab(state.workspace, paneId);
                if (tab) {
                    tab.viewMode = normalized;
                }
            } else {
                for (const paneKey of /** @type {Array<ViewportPaneId>} */ (["left", "right"])) {
                    const pane = getPane(state.workspace, paneKey);
                    for (const tab of pane?.tabs ?? []) {
                        tab.viewMode = null;
                    }
                }
            }
            state.config.viewMode = normalized;
            await persistOption(OPTION_VIEW_MODE, normalized);
            rebuildAllRows();
            syncAllViews();
        },
        switchFocusedPane() {
            if (state.workspace.split) {
                focusPane(getOppositePaneId(state.workspace.focusedPaneId));
            }
        },
        toggleExpandFolder(paneId, dirPath) {
            const tab = getActiveTab(state.workspace, paneId);
            if (!tab) {
                return;
            }
            if (tab.expandedDirs.has(dirPath)) {
                tab.expandedDirs.delete(dirPath);
                if (hasSelectionInsideDirectory(state.panes[paneId].selection, dirPath, state.capabilities)) {
                    state.panes[paneId].pendingFocusPath = dirPath;
                }
            } else {
                tab.expandedDirs.add(dirPath);
            }
            void refreshPane(paneId);
        },
        toggleSearch(paneId, forceOpen = null) {
            const tab = getActiveTab(state.workspace, paneId);
            if (!tab) {
                return;
            }
            const nextOpen = forceOpen === null ? !tab.searchOpen : Boolean(forceOpen);
            tab.searchOpen = nextOpen;
            if (!nextOpen) {
                cancelPaneSearchJob(paneId);
                if (tab.searchQuery) {
                    tab.searchQuery = "";
                    void refreshPane(paneId);
                    return;
                }
            }
            syncAllViews();
            if (nextOpen) {
                state.panes[paneId].refs?.searchInput.focus();
            }
        },
        undo: () => void fileOps.runUndo(),
    };

    return { actions, openTabContextMenu };
}

/**
 * Returns true when the pane cursor or any selected item is a strict descendant of `dirPath`.
 * @param {import("./kit/selection_engine.js").SelectionState} selection Pane selection state.
 * @param {string} dirPath Collapsed folder path.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active filesystem capabilities.
 * @returns {boolean}
 */
function hasSelectionInsideDirectory(selection, dirPath, capabilities) {
    if (
        selection.cursorId !== null &&
        resolveImmediateChildPath(selection.cursorId, dirPath, capabilities.mode, capabilities.pathSeparator) !== null
    ) {
        return true;
    }
    for (const selectedPath of selection.selectedIds) {
        if (
            resolveImmediateChildPath(selectedPath, dirPath, capabilities.mode, capabilities.pathSeparator) !== null
        ) {
            return true;
        }
    }
    return false;
}

/**
 * Resolves a hovered `[data-sf-drop-dir]` path inside `paneRoot` for external OS file drops.
 * @param {Element | null} paneRoot Mounted pane root element.
 * @param {number} clientX Pointer viewport X coordinate.
 * @param {number} clientY Pointer viewport Y coordinate.
 * @returns {string | null}
 */
function resolveHoveredDropDirPath(paneRoot, clientX, clientY) {
    if (!paneRoot || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
        return null;
    }
    for (const candidate of paneRoot.querySelectorAll("[data-sf-drop-dir]")) {
        const rect = readBoundingRect(candidate);
        if (
            rect &&
            clientX >= rect.left &&
            clientX <= rect.right &&
            clientY >= rect.top &&
            clientY <= rect.bottom
        ) {
            return candidate.getAttribute("data-sf-drop-dir");
        }
    }
    return null;
}

/**
 * @typedef {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   cancelPaneSearchJob: (paneId: ViewportPaneId) => void,
 *   documentObject: Document,
 *   fileOps: import("./file_browser_ops.js").FileOperationsApi,
 *   focusPane: (paneId: ViewportPaneId) => void,
 *   getSelected: (paneId: ViewportPaneId) => Array<import("./fs_adapter.js").ExplorerEntry>,
 *   handleCloseOtherTabs: (paneId: ViewportPaneId, keepTabId: string) => Promise<void>,
 *   handleCloseSplitPane: (paneId: ViewportPaneId) => Promise<void>,
 *   handleCloseTab: (paneId: ViewportPaneId, tabId: string) => Promise<void>,
 *   handleHidePlace: (placePath: string) => Promise<void>,
 *   handleMoveTab: (moveRequest: ShellTabMoveRequest) => Promise<void>,
 *   handleNewTab: (paneId: ViewportPaneId, location?: import("./kit/split_workspace.js").WorkspaceLocation | null) => Promise<void>,
 *   handleTogglePin: (dirPath: string) => Promise<void>,
 *   handleToggleSplit: (optionalRightLocation?: import("./kit/split_workspace.js").WorkspaceLocation | null) => Promise<void>,
 *   isActiveOwner: () => boolean,
 *   lifecycleSignal: AbortSignal,
 *   navigateHistory: (paneId: ViewportPaneId, direction: "back" | "forward") => Promise<void>,
 *   navigatePane: (paneId: ViewportPaneId, location: import("./kit/split_workspace.js").WorkspaceLocation) => Promise<void>,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   overlays: import("./kit/overlay_service.js").OverlayService,
 *   persistOption: (key: string, value: ConfigValue) => Promise<void>,
 *   rebuildAllRows: () => void,
 *   refreshAllPanes: () => Promise<void>,
 *   refreshInspectorApps: (paneId: ViewportPaneId) => Promise<void>,
 *   refreshPane: (paneId: ViewportPaneId) => Promise<void>,
 *   refreshPlaces: () => Promise<void>,
 *   resolveViewMode: (paneId: ViewportPaneId) => "columns" | "grid" | "list",
 *   schedulePaneSearch: (paneId: ViewportPaneId) => void,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 *   syncAllViews: () => void,
 *   syncSelectionView: (paneId?: ViewportPaneId | null) => void,
 * }} ControllerActionsDeps
 */
