// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * UI action routing for `stratomicon-files`: selection updates, address-bar editing,
 * drop handling, context-menu triggers, view/sort persistence, and inline search toggling.
 */

import { nextViewModeInCycle, renderSortPopoverContent } from "./file_browser_chrome_view.js";
import {
    buildMenuActionHandlers,
    openEmptyContextMenuAction,
    openEntryContextMenuAction,
    openPlaceContextMenuAction,
    openTabContextMenuAction,
} from "./file_browser_menu_actions.js";
import { buildShortcutsCatalog } from "./file_browser_menus.js";
import {
    createExplorerLocation,
    expandHomeShorthand,
    getExplorerTabState,
    getLocationPath,
    getParentPath,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    normalizePathForCompare,
    normalizeSortField,
    normalizeViewMode,
    OPTION_FOLDERS_FIRST,
    OPTION_HIDDEN_PLACES,
    OPTION_SHOW_HIDDEN,
    OPTION_SORT_BY,
    OPTION_START_SPLIT,
    OPTION_VIEW_MODE,
    resolveImmediateChildPath,
    setTabFocusPath,
} from "./file_browser_model.js";
import { getPaneScrollContainer, scrollPaneCursorIntoView } from "./file_browser_pane_view.js";
import { findVisibleEntry, getVisibleRowIds } from "./file_browser_state.js";
import { isPointInPositiveRect } from "./file_browser_ui_helpers.js";

/**
 * Creates the full UI actions map and tab context menu handler for `createFileExplorerController`.
 * @param {ControllerActionsDeps} deps Controller services and mutation callbacks.
 * @returns {{ actions: Record<string, any>, openTabContextMenu: (paneId: ViewportPaneId, tabId: string, event: MouseEvent) => void }}
 */
export function buildExplorerActions(deps) {
    const {
        fileOps,
        focusPane,
        isActiveOwner,
        lifecycleSignal,
        navigateHistory,
        navigatePane,
        overlays,
        persistOption,
        rebuildAllRows,
        refreshAllPanes,
        refreshInspectorApps,
        refreshPlaces,
        resolveViewMode,
        schedulePaneSearch,
        shell,
        state,
        syncAllViews,
        syncSelectionView,
    } = deps;
    const ui = state.ui;
    const { clearSelection, moveCursor, selectAll, selectRange, selectSingle, toggleItem } = ui.selection;
    const { getActiveTab, getOppositePaneId } = ui.splitWorkspace;

    const syncSelectionAndInspector = (paneId) => {
        syncSelectionView(paneId);
        void refreshInspectorApps(paneId).then((changed) => {
            if (changed && !lifecycleSignal.aborted) {
                syncSelectionView(paneId);
            }
        });
    };

    const setShowHidden = async (nextValue) => {
        state.config.showHidden = Boolean(nextValue);
        await persistOption(OPTION_SHOW_HIDDEN, state.config.showHidden);
        if (!lifecycleSignal.aborted) {
            await refreshAllPanes();
        }
    };

    const menuActions = buildMenuActionHandlers({ ...deps, setShowHidden });

    const openTabContextMenu = (paneId, tabId, event) => {
        openTabContextMenuAction({ event, isActiveOwner, menuActions, overlays, paneId, shell, state, tabId });
    };

    const actions = {
        cancelAddressEditor(paneId) {
            if (state.panes[paneId].editingAddress) {
                state.panes[paneId].editingAddress = false;
                syncAddressBarDom(state, paneId, false);
            }
        },
        clearSelection(paneId) {
            const paneState = state.panes[paneId];
            if (paneState.selection.selectedIds.size === 0 && paneState.selection.cursorId === null) {
                return;
            }
            paneState.pendingFocusPath = null;
            clearSelection(paneState.selection);
            setTabFocusPath(ui.splitWorkspace, state.workspace, paneId, null);
            syncSelectionAndInspector(paneId);
        },
        commitAddressBar: (paneId, rawValue) => commitAddressBarAction(deps, paneId, rawValue),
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
            const parent = getParentPath(getLocationPath(tab.location), state.capabilities.mode);
            if (parent !== null) {
                void navigatePane(
                    paneId,
                    createExplorerLocation({ kind: "directory", path: parent }, state.capabilities.homeLabel)
                );
            }
        },
        handleDrop: (dropPayload) => handleDropAction(deps, dropPayload),
        handleExternalFileDrop: (payload) => handleExternalFileDropAction(deps, payload),
        menuActions,
        moveSelection(paneId, delta, modOptions) {
            const paneState = state.panes[paneId];
            paneState.pendingFocusPath = null;
            moveCursor(paneState.selection, getVisibleRowIds(paneState), delta, modOptions);
            setTabFocusPath(ui.splitWorkspace, state.workspace, paneId, paneState.selection.cursorId);
            syncSelectionAndInspector(paneId);
            scrollPaneCursorIntoView(paneState.refs, paneState.selection.cursorId);
        },
        navigatePanePath(paneId, targetPath) {
            void navigatePane(
                paneId,
                createExplorerLocation({ kind: "directory", path: targetPath }, state.capabilities.homeLabel)
            );
        },
        navigateToPlace(placePath) {
            void navigatePane(
                state.workspace.focusedPaneId,
                createExplorerLocation({ kind: "directory", path: placePath }, state.capabilities.homeLabel)
            );
        },
        navigateToSpecialView(kind) {
            void navigatePane(
                state.workspace.focusedPaneId,
                createExplorerLocation(
                    { kind, title: kind === "trash" ? "Trash" : "Recents" },
                    state.capabilities.homeLabel
                )
            );
        },
        openAddressEditor(paneId) {
            const tab = getActiveTab(state.workspace, paneId);
            if (!tab) {
                return;
            }
            state.panes[paneId].editingAddress = true;
            syncAddressBarDom(state, paneId, true);
            const refs = state.panes[paneId].refs;
            if (refs) {
                refs.addressInput.value =
                    tab.location.kind === "directory"
                        ? getLocationPath(tab.location)
                        : state.capabilities.homePath;
                refs.addressInput.focus();
                refs.addressInput.select();
            }
        },
        openEmptyContextMenu: (paneId, event) => openEmptyContextMenuAction(deps, menuActions, paneId, event),
        openEntryContextMenu: (paneId, entryPath, event) =>
            openEntryContextMenuAction(deps, menuActions, paneId, entryPath, event),
        openPlaceContextMenu: (placePath, event) => openPlaceContextMenuAction(deps, menuActions, placePath, event),
        openShortcutsModal: () => overlays.showShortcutsModal("Keyboard shortcuts", buildShortcutsCatalog()),
        openSortPopover: (anchorElement) => openSortPopoverAction(deps, actions, anchorElement),
        redo: () => void fileOps.runRedo(),
        resetHiddenPlaces: async () => {
            state.config.hiddenPlaces = [];
            await persistOption(OPTION_HIDDEN_PLACES, []);
            if (!lifecycleSignal.aborted) {
                await refreshPlaces();
                if (!lifecycleSignal.aborted) {
                    syncSelectionView(null);
                }
            }
        },
        selectAllInPane(paneId) {
            const paneState = state.panes[paneId];
            paneState.pendingFocusPath = null;
            selectAll(paneState.selection, getVisibleRowIds(paneState));
            setTabFocusPath(ui.splitWorkspace, state.workspace, paneId, paneState.selection.cursorId);
            syncSelectionAndInspector(paneId);
        },
        selectEntry(paneId, entryPath, modifiers) {
            if (typeof entryPath !== "string" || entryPath.length === 0) {
                return;
            }
            state.entryMenuEpoch += 1;
            focusPane(paneId);
            const paneState = state.panes[paneId];
            paneState.pendingFocusPath = null;
            if (modifiers.shiftKey) {
                selectRange(paneState.selection, getVisibleRowIds(paneState), entryPath, Boolean(modifiers.ctrlKey));
            } else if (modifiers.ctrlKey) {
                toggleItem(paneState.selection, entryPath);
            } else {
                selectSingle(paneState.selection, entryPath);
            }
            setTabFocusPath(ui.splitWorkspace, state.workspace, paneId, paneState.selection.cursorId);
            syncSelectionAndInspector(paneId);
        },
        setFoldersFirst: async (nextValue) => {
            state.config.foldersFirst = Boolean(nextValue);
            await persistOption(OPTION_FOLDERS_FIRST, state.config.foldersFirst);
            if (!lifecycleSignal.aborted) {
                rebuildAllRows();
                syncAllViews();
            }
        },
        setInspectorSelectedApp(paneId, appId) {
            const paneState = state.panes[paneId];
            if (paneState) {
                paneState.selectedOpenWithAppId = typeof appId === "string" && appId.length > 0 ? appId : null;
                syncSelectionView(paneId);
            }
        },
        setSearchQuery(paneId, nextQuery) {
            const tab = getActiveTab(state.workspace, paneId);
            if (tab) {
                getExplorerTabState(tab).searchQuery = String(nextQuery ?? "");
                schedulePaneSearch(paneId);
            }
        },
        setShowHidden,
        setSortBy: async (nextSort) => {
            state.config.sortBy = normalizeSortField(nextSort);
            await persistOption(OPTION_SORT_BY, state.config.sortBy);
            if (!lifecycleSignal.aborted) {
                rebuildAllRows();
                syncAllViews();
            }
        },
        setStartSplit: async (nextValue) => {
            state.config.startSplit = Boolean(nextValue);
            await persistOption(OPTION_START_SPLIT, state.config.startSplit);
            if (!lifecycleSignal.aborted) {
                syncSelectionView(null);
            }
        },
        setViewMode: (nextMode, paneId = null) => setViewModeAction(deps, nextMode, paneId),
        switchFocusedPane() {
            if (state.workspace.split) {
                focusPane(getOppositePaneId(state.workspace.focusedPaneId));
            }
        },
        toggleExpandFolder: (paneId, dirPath) => toggleExpandFolderAction(deps, paneId, dirPath),
        toggleSearch: (paneId, forceOpen = null) => toggleSearchAction(deps, paneId, forceOpen),
        undo: () => void fileOps.runUndo(),
    };

    return { actions, openTabContextMenu };
}

/**
 * Resets per-tab `viewMode` overrides across one pane so global Settings take effect.
 * @param {{ tabs: Array<UiWorkspaceTab> } | null} pane Target pane state.
 */
function clearPaneTabViewModes(pane) {
    for (const tab of pane?.tabs ?? []) {
        getExplorerTabState(tab).viewMode = null;
    }
}

/**
 * Validates and commits the `Ctrl+L` editable directory path bar input.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {unknown} rawValue Raw input text.
 */
function commitAddressBarAction(deps, paneId, rawValue) {
    const { navigatePane, notifyStatus, state } = deps;
    if (!state.panes[paneId].editingAddress) {
        return;
    }
    state.panes[paneId].editingAddress = false;
    const tab = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId);
    const trimmed = String(rawValue ?? "").trim();
    if (trimmed.length === 0 && tab && tab.location.kind !== "directory") {
        syncAddressBarDom(state, paneId, false);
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
        syncAddressBarDom(state, paneId, false);
        return;
    }
    if (
        tab?.location.kind === "directory" &&
        normalizePathForCompare(getLocationPath(tab.location), state.capabilities.mode) ===
            normalizePathForCompare(resolvedPath, state.capabilities.mode)
    ) {
        syncAddressBarDom(state, paneId, false);
        return;
    }
    syncAddressBarDom(state, paneId, false);
    void navigatePane(
        paneId,
        createExplorerLocation({ kind: "directory", path: resolvedPath }, state.capabilities.homeLabel)
    );
}

/**
 * Dispatches an in-app pointer drag-and-drop payload to Trash or directory transfer.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {UiPointerDropPayload} dropPayload Completed drag-and-drop payload.
 */
function handleDropAction(deps, dropPayload) {
    const { fileOps, state } = deps;
    const { items, mode, sourceZone, target } = dropPayload;
    const sourcePaneId = sourceZone === "right" ? "right" : sourceZone === "left" ? "left" : null;
    if (!sourcePaneId) {
        return;
    }
    const sourcePaneState = state.panes[sourcePaneId];
    /** @type {Array<import("./fs_adapter.js").ExplorerEntry>} */
    const dragged = [];
    for (const itemPath of items) {
        const entry = findVisibleEntry(sourcePaneState, itemPath);
        if (entry && entry.trashId === null) {
            dragged.push(entry);
        }
    }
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
}

/**
 * Handles external OS desktop file drops delivered by Stratomicon's Viewport host hook.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {{ clientX: number, clientY: number, paneId: ViewportPaneId, paths: ReadonlyArray<string> }} payload External OS drop payload.
 */
function handleExternalFileDropAction(deps, payload) {
    const { fileOps, focusPane, isActiveOwner, overlays, shell, state } = deps;
    if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
        return;
    }
    if (!payload || !Array.isArray(payload.paths) || payload.paths.length === 0) {
        return;
    }
    const paneId = payload.paneId === "right" && state.workspace.split ? "right" : "left";
    focusPane(paneId);
    const hoveredFolder = resolveHoveredDropDirPath(
        state.panes[paneId].refs ?? null,
        payload.clientX,
        payload.clientY,
        state.ui.dom.readBoundingRect
    );
    void fileOps.importExternalDrop(paneId, payload.paths, hoveredFolder);
}

/**
 * Returns true when the pane cursor or any selected item is a strict descendant of `dirPath`.
 * @param {UiSelectionState} selection Pane selection state.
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
 * Toggles the Left panel footer Sort order popover anchored to `anchorElement`.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {{ setFoldersFirst: (nextValue: boolean) => Promise<void>, setSortBy: (nextSort: string) => Promise<void> }} actions Bound sort actions.
 * @param {HTMLElement} anchorElement Triggering footer button.
 */
function openSortPopoverAction(deps, actions, anchorElement) {
    const { documentObject, overlays, state } = deps;
    if (overlays.isPopoverOpen()) {
        overlays.closePopover();
        return;
    }
    overlays.showPopover({
        anchor: anchorElement,
        ariaLabel: "Sort order",
        mount(container, close) {
            renderSortPopoverContent(documentObject, state.ui, container, {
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
}

/**
 * Triggers a subtree refresh when switching into List view on panes with unhydrated expanded folders.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {ViewportPaneId | null} paneId Specific pane or `null` for all active panes.
 */
function refreshExpandedListsIfNeeded(deps, paneId) {
    const { refreshPane, resolveViewMode, state } = deps;
    const targets = paneId ? [paneId] : /** @type {Array<ViewportPaneId>} */ (["left", "right"]);
    for (const targetPaneId of targets) {
        if (targetPaneId === "right" && !state.workspace.split) {
            continue;
        }
        const tab = state.ui.splitWorkspace.getActiveTab(state.workspace, targetPaneId);
        const paneState = state.panes[targetPaneId];
        if (
            resolveViewMode(targetPaneId) === "list" &&
            tab?.location.kind === "directory" &&
            getExplorerTabState(tab).expandedDirs.size > 0 &&
            paneState.expandedChildren.size === 0
        ) {
            void refreshPane(targetPaneId);
        }
    }
}

/**
 * Resolves a hovered `[data-sf-drop-dir]` path inside `refs` for external OS file drops,
 * clipping scrollable body items to the visible scroll container rect in `O(1)`.
 * @param {import("./file_browser_pane_view.js").PaneDomRefs | null} refs Mounted pane DOM refs.
 * @param {number} clientX Pointer viewport X coordinate.
 * @param {number} clientY Pointer viewport Y coordinate.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Host bounding-rect helper.
 * @returns {string | null}
 */
function resolveHoveredDropDirPath(refs, clientX, clientY, readBoundingRect) {
    if (!refs?.root || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
        return null;
    }
    const clipContainer = getPaneScrollContainer(refs);
    const clipRect = clipContainer ? readBoundingRect(clipContainer) : null;
    for (const candidate of refs.root.querySelectorAll("[data-sf-drop-dir]")) {
        if (
            clipContainer &&
            clipRect &&
            clipContainer.contains(candidate) &&
            !isPointInPositiveRect(clipRect, clientX, clientY)
        ) {
            continue;
        }
        if (isPointInPositiveRect(readBoundingRect(candidate), clientX, clientY)) {
            return candidate.getAttribute("data-sf-drop-dir");
        }
    }
    return null;
}

/**
 * Persists a global or per-tab view mode (`list`, `grid`, `columns`) and updates mounted panes.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {string} nextMode Requested view mode.
 * @param {ViewportPaneId | null} paneId Target pane override or `null` for global setting.
 */
async function setViewModeAction(deps, nextMode, paneId) {
    const { lifecycleSignal, persistOption, rebuildAllRows, renderPaneOnly, state, syncAllViews } = deps;
    const { getActiveTab, getPane } = state.ui.splitWorkspace;
    const normalized = normalizeViewMode(nextMode);
    if (paneId) {
        const tab = getActiveTab(state.workspace, paneId);
        if (tab) {
            getExplorerTabState(tab).viewMode = normalized;
        }
    } else {
        clearPaneTabViewModes(getPane(state.workspace, "left"));
        clearPaneTabViewModes(getPane(state.workspace, "right"));
    }
    state.config.viewMode = normalized;
    await persistOption(OPTION_VIEW_MODE, normalized);
    if (lifecycleSignal.aborted) {
        return;
    }
    rebuildAllRows();
    if (paneId) {
        renderPaneOnly(paneId);
    } else {
        syncAllViews();
    }
    refreshExpandedListsIfNeeded(deps, paneId);
}

/**
 * Toggles visibility between breadcrumbs and the `Ctrl+L` address input on one mounted pane.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {boolean} editing Whether the address editor is open.
 */
function syncAddressBarDom(state, paneId, editing) {
    const refs = state.panes[paneId].refs;
    if (!refs) {
        return;
    }
    refs.breadcrumbs.hidden = editing;
    refs.addressInput.hidden = !editing;
}

/**
 * Toggles inline folder tree expansion on `dirPath` and moves focus up if collapsing hid the selection.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {string | null} dirPath Target folder path.
 */
function toggleExpandFolderAction(deps, paneId, dirPath) {
    const { refreshPane, state } = deps;
    if (typeof dirPath !== "string" || dirPath.length === 0) {
        return;
    }
    const tab = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId);
    if (!tab || tab.location.kind !== "directory") {
        return;
    }
    const tabState = getExplorerTabState(tab);
    if (tabState.expandedDirs.has(dirPath)) {
        tabState.expandedDirs.delete(dirPath);
        if (hasSelectionInsideDirectory(state.panes[paneId].selection, dirPath, state.capabilities)) {
            state.panes[paneId].pendingFocusPath = dirPath;
        }
    } else {
        tabState.expandedDirs.add(dirPath);
    }
    void refreshPane(paneId);
}

/**
 * Opens or closes the inline folder search bar, cancelling pending search jobs and resetting non-empty queries.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {boolean | null} forceOpen Optional explicit open state.
 */
function toggleSearchAction(deps, paneId, forceOpen) {
    const { cancelPaneSearchJob, refreshPane, renderPaneOnly, state } = deps;
    const tab = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId);
    if (!tab) {
        return;
    }
    const tabState = getExplorerTabState(tab);
    const nextOpen = forceOpen === null ? !tabState.searchOpen : Boolean(forceOpen);
    tabState.searchOpen = nextOpen;
    if (!nextOpen) {
        cancelPaneSearchJob(paneId);
        if (tabState.searchQuery.length > 0) {
            tabState.searchQuery = "";
            void refreshPane(paneId);
            return;
        }
    }
    const refs = state.panes[paneId].refs;
    if (refs) {
        refs.searchBar.hidden = !nextOpen;
        refs.searchToggleButton.classList.toggle("sf-icon-btn-active", nextOpen);
        refs.searchToggleButton.setAttribute("aria-pressed", String(nextOpen));
        if (nextOpen) {
            refs.searchInput.value = tabState.searchQuery;
            refs.searchInput.focus();
        }
        return;
    }
    renderPaneOnly(paneId);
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
 *   handleNewTab: (paneId: ViewportPaneId, location?: UiWorkspaceLocationInput | null) => Promise<void>,
 *   handleTogglePin: (dirPath: string) => Promise<void>,
 *   handleToggleSplit: (optionalRightLocation?: UiWorkspaceLocationInput | null) => Promise<void>,
 *   isActiveOwner: () => boolean,
 *   lifecycleSignal: AbortSignal,
 *   navigateHistory: (paneId: ViewportPaneId, direction: "back" | "forward") => Promise<void>,
 *   navigatePane: (paneId: ViewportPaneId, location: UiWorkspaceLocationInput) => Promise<void>,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   overlays: UiOverlayService,
 *   persistOption: (key: string, value: ConfigValue) => Promise<void>,
 *   rebuildAllRows: () => void,
 *   refreshAllPanes: () => Promise<void>,
 *   refreshInspectorApps: (paneId: ViewportPaneId) => Promise<boolean>,
 *   refreshPane: (paneId: ViewportPaneId) => Promise<"aborted" | "error" | "ok">,
 *   refreshPlaces: () => Promise<void>,
 *   renderPaneOnly: (paneId: ViewportPaneId) => void,
 *   resolveViewMode: (paneId: ViewportPaneId) => "columns" | "grid" | "list",
 *   schedulePaneSearch: (paneId: ViewportPaneId) => void,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 *   syncAllViews: () => void,
 *   syncSelectionView: (paneId?: ViewportPaneId | null) => void,
 * }} ControllerActionsDeps
 */
