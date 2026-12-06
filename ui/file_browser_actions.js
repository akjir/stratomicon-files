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
} from "./file_browser_model.js";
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
    goBack,
    goForward,
} from "./kit/split_workspace.js";

/**
 * Creates the full UI actions map and tab context menu handler for `createFileExplorerController`.
 * @param {ControllerActionsDeps} deps Controller services and mutation callbacks.
 * @returns {{ actions: Record<string, any>, openTabContextMenu: (paneId: ViewportPaneId, tabId: string, event: MouseEvent) => void }}
 */
export function buildExplorerActions(deps) {
    const {
        adapter,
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
        shell,
        state,
        syncAllViews,
    } = deps;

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
            state.clipboard = { entries: [...entries], mode: "copy" };
            notifyStatus(`Copied ${entries.length} item${entries.length === 1 ? "" : "s"} to clipboard.`, "info");
            syncAllViews();
        },
        copyToOppositePane: (paneId) => void fileOps.transferToOppositePane(paneId, "copy"),
        createFile: (paneId) => void fileOps.createFile(paneId),
        createFolder: (paneId) => void fileOps.createFolder(paneId),
        cutToClipboard: (entries) => {
            state.clipboard = { entries: [...entries], mode: "cut" };
            notifyStatus(`Cut ${entries.length} item${entries.length === 1 ? "" : "s"}.`, "info");
            syncAllViews();
        },
        deleteEntriesPermanently: (paneId, entries) => void fileOps.deletePermanently(paneId, entries),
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
            void adapter
                .restoreTrashEntries(ids)
                .then(() => refreshAllPanes())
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
        trashEntries: (paneId, entries) => void fileOps.trashEntries(paneId, entries),
        trashPlace: (place) => void fileOps.trashEntries(state.workspace.focusedPaneId, [toPlaceFolderEntry(place)]),
    };

    const openTabContextMenu = (paneId, tabId, event) => {
        if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
            return;
        }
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
        commitAddressBar(paneId, rawValue) {
            state.panes[paneId].editingAddress = false;
            const trimmed = String(rawValue ?? "").trim();
            const isValid =
                state.capabilities.mode === "system"
                    ? isSafeSystemPath(trimmed)
                    : trimmed === "" || isSafeVaultRelativePath(trimmed);
            if (!isValid) {
                notifyStatus("Enter a valid folder path.", "error");
                syncAllViews();
                return;
            }
            const resolvedPath =
                state.capabilities.mode === "system" && trimmed === "~"
                    ? state.capabilities.homePath
                    : trimmed;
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
        goBack(paneId) {
            if (goBack(state.workspace, paneId)) {
                clearSelection(state.panes[paneId].selection);
                void refreshPane(paneId);
            }
        },
        goForward(paneId) {
            if (goForward(state.workspace, paneId)) {
                clearSelection(state.panes[paneId].selection);
                void refreshPane(paneId);
            }
        },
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
            const dragged = items.map((path) => entryByPath.get(path)).filter(Boolean);
            if (dragged.length === 0) {
                return;
            }
            if (target.kind === "trash") {
                void fileOps.trashEntries(sourcePaneId, dragged);
            } else if (target.kind === "directory" && typeof target.path === "string") {
                void fileOps.executeTransfer(dragged, target.path, mode);
            }
        },
        menuActions,
        moveSelection(paneId, delta, modOptions) {
            const paneState = state.panes[paneId];
            moveCursor(
                paneState.selection,
                paneState.visibleRows.map((row) => row.entry.path),
                delta,
                modOptions
            );
            void refreshInspectorApps(paneId).then(() => syncAllViews());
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
                refs.addressInput.value = tab.location.path;
                refs.addressInput.focus();
                refs.addressInput.select();
            }
        },
        openEmptyContextMenu(paneId, event) {
            if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
                return;
            }
            event.preventDefault();
            focusPane(paneId);
            shell.showContextMenu(
                event.clientX ?? 0,
                event.clientY ?? 0,
                buildEmptyPaneContextMenu({
                    actions: menuActions,
                    canPaste: state.clipboard.entries.length > 0,
                    canWrite: state.capabilities.canWrite,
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
                selectSingle(paneState.selection, entryPath);
                syncAllViews();
            }
            const tab = getActiveTab(state.workspace, paneId);
            shell.showContextMenu(
                event.clientX ?? 0,
                event.clientY ?? 0,
                buildEntryContextMenu(row.entry, {
                    actions: menuActions,
                    canPaste: state.clipboard.entries.length > 0,
                    capabilities: state.capabilities,
                    isPinned: state.config.pinnedPaths.includes(row.entry.path),
                    isSplit: state.workspace.split,
                    isTrashView: tab?.location.kind === "trash",
                    openWithApps: paneState.openWithApps,
                    paneId,
                    selectedEntries: getSelected(paneId),
                })
            );
        },
        openPlaceContextMenu(placePath, event) {
            if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
                return;
            }
            const place = state.places.find((item) => item.path === placePath);
            if (!place) {
                return;
            }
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
            selectAll(paneState.selection, paneState.visibleRows.map((row) => row.entry.path));
            syncAllViews();
        },
        selectEntry(paneId, entryPath, modifiers) {
            focusPane(paneId);
            const paneState = state.panes[paneId];
            const visibleIds = paneState.visibleRows.map((row) => row.entry.path);
            if (modifiers.shiftKey) {
                selectRange(paneState.selection, visibleIds, entryPath, Boolean(modifiers.ctrlKey));
            } else if (modifiers.ctrlKey) {
                toggleItem(paneState.selection, entryPath);
            } else {
                selectSingle(paneState.selection, entryPath);
            }
            void refreshInspectorApps(paneId).then(() => syncAllViews());
        },
        setFoldersFirst: async (nextValue) => {
            state.config.foldersFirst = Boolean(nextValue);
            await persistOption(OPTION_FOLDERS_FIRST, state.config.foldersFirst);
            rebuildAllRows();
            syncAllViews();
        },
        setSearchQuery(paneId, nextQuery) {
            const tab = getActiveTab(state.workspace, paneId);
            if (tab) {
                tab.searchQuery = String(nextQuery ?? "");
                void refreshPane(paneId);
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
            if (!nextOpen && tab.searchQuery) {
                tab.searchQuery = "";
                void refreshPane(paneId);
                return;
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
 * @typedef {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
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
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 *   syncAllViews: () => void,
 * }} ControllerActionsDeps
 */
