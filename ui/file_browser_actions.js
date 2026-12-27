// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * UI action routing for `stratomicon-files`: selection updates, address-bar editing and completion,
 * drop handling, context-menu triggers, view/sort persistence, tree expansion, and inline search toggling.
 */

import { nextViewModeInCycle } from "./file_browser_chrome_view.js";
import {
    buildMenuActionHandlers, openEmptyContextMenuAction, openEntryContextMenuAction,
    openPlaceContextMenuAction, openSortPopoverAction, openTabContextMenuAction, openTerminalForPaneAction,
} from "./file_browser_menu_actions.js";
import { buildShortcutsCatalog } from "./file_browser_menus.js";
import {
    createExplorerLocation, defaultSortDirectionForField, expandHomeShorthand, getExplorerTabState,
    getLocationPath, getParentPath, isSafeSystemPath, isSafeVaultRelativePath, normalizePathForCompare,
    normalizeSortField, normalizeViewMode, OPTION_FOLDERS_FIRST, OPTION_HIDDEN_PLACES,
    OPTION_RESTORE_SESSION, OPTION_SHOW_HIDDEN, OPTION_SORT_BY, OPTION_SORT_DIRECTION,
    OPTION_START_SPLIT, OPTION_VIEW_MODE, resolveImmediateChildPath, setTabFocusPath, toggleSortDirection,
} from "./file_browser_model.js";
import { completeAddressPath, computeAddressCompletionSeed } from "./file_browser_navigation_helpers.js";
import { getPaneScrollContainer, scrollPaneCursorIntoView } from "./file_browser_pane_view.js";
import { findVisibleEntry, getVisibleRowIds, resetAddressCompletionState, resolveCurrentFocusPath } from "./file_browser_state.js";
import { isPointInPositiveRect } from "./file_browser_ui_helpers.js";
import { getActiveTab, getOppositePaneId, getPane } from "./file_browser_workspace.js";

const POSIX_ROOT_ONLY_PATTERN = /^\/+$/;
const TRAILING_SEPARATORS_PATTERN = /[\\/]+$/;
const WINDOWS_DRIVE_ROOT_TRAILING_PATTERN = /^[A-Za-z]:[\\/]+$/;

/**
 * Creates the full UI actions map and tab context menu handler for `createFileExplorerController`.
 * @param {ControllerActionsDeps} deps Controller services and mutation callbacks.
 * @returns {{ actions: Record<string, any>, openTabContextMenu: (paneId: ViewportPaneId, tabId: string, event: MouseEvent) => void }}
 */
export function buildExplorerActions(deps) {
    const {
        contextMenu = null, fileOps, focusPane, handleActivateTab, handleSetRestoreSession, isActiveOwner,
        lifecycleSignal, navigateHistory, navigatePane, overlays, persistOption, rebuildAllRows, refreshAllPanes,
        refreshInspectorApps, refreshPlaces, resolveViewMode, schedulePaneSearch, shell, state, syncAllViews,
        syncSelectionView,
    } = deps;
    const ui = state.ui;
    const { clearSelection, moveCursor, selectAll, selectRange, selectSingle, toggleItem } = ui.selection;

    const syncSelectionAndInspector = (paneId) => {
        syncSelectionView(paneId);
        void refreshInspectorApps(paneId).then((changed) => {
            if (changed && !lifecycleSignal.aborted) {
                syncSelectionView(paneId);
            }
        });
    };

    const commitPaneSelection = (paneId, scrollToCursor = false, explicitFocusPath = undefined) => {
        state.entryMenuEpoch += 1;
        const paneState = state.panes[paneId];
        paneState.pendingFocusPath = null;
        const focusPath = explicitFocusPath === undefined ? paneState.selection.cursorId : explicitFocusPath;
        setTabFocusPath(state.workspace, paneId, focusPath);
        syncSelectionAndInspector(paneId);
        if (scrollToCursor) {
            scrollPaneCursorIntoView(paneState.refs, focusPath);
        }
    };

    const navigateDirectory = (paneId, directoryPath) =>
        void navigatePane(paneId, createExplorerLocation({ kind: "directory", path: directoryPath }, state.capabilities.homeLabel));

    let sortPersistEpoch = 0;
    const persistSortState = (nextSortBy, nextSortDirection) => {
        sortPersistEpoch += 1;
        return persistSortStateAction(deps, nextSortBy, nextSortDirection, sortPersistEpoch, () => sortPersistEpoch);
    };

    const persistConfigFlag = async (configKey, optionKey, nextValue, rebuildRows) => {
        state.config[configKey] = Boolean(nextValue);
        await persistOption(optionKey, state.config[configKey]);
        if (lifecycleSignal.aborted) {
            return;
        }
        if (rebuildRows) {
            rebuildAllRows();
            syncAllViews();
        } else {
            syncSelectionView(null);
        }
    };

    const setShowHidden = async (nextValue) => {
        state.config.showHidden = Boolean(nextValue);
        await persistOption(OPTION_SHOW_HIDDEN, state.config.showHidden);
        if (!lifecycleSignal.aborted) {
            await refreshAllPanes();
        }
    };

    const menuActions = buildMenuActionHandlers({ ...deps, setShowHidden });
    const openTabContextMenu = (paneId, tabId, event) =>
        openTabContextMenuAction({ contextMenu, event, isActiveOwner, menuActions, overlays, paneId, shell, state, tabId });

    const actions = {
        activateTab: (paneId, tabId) => void handleActivateTab?.(paneId, tabId),
        cancelAddressEditor(paneId) {
            resetAddressCompletionState(state.panes[paneId]);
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
            clearSelection(paneState.selection);
            commitPaneSelection(paneId, false, null);
        },
        collapseTreeFolderOrParent: (paneId) => collapseTreeFolderOrParentAction(deps, paneId),
        commitAddressBar: (paneId, rawValue) => commitAddressBarAction(deps, paneId, rawValue),
        completeAddressBar: (paneId, rawValue, options = {}) => completeAddressBarAction(deps, paneId, rawValue, options),
        cycleTab: (paneId, delta) => cycleTabAction(deps, paneId, delta),
        cycleViewMode() {
            const paneId = state.workspace.focusedPaneId;
            void actions.setViewMode(nextViewModeInCycle(resolveViewMode(paneId)), paneId);
        },
        expandTreeFolder: (paneId, entry) => expandTreeFolderAction(deps, paneId, entry),
        focusPane,
        goBack: (paneId) => void navigateHistory(paneId, "back"),
        goForward: (paneId) => void navigateHistory(paneId, "forward"),
        goHome: (paneId) => void navigatePane(paneId, state.workspace.defaultLocation),
        goUp(paneId) {
            const tab = getActiveTab(state.workspace, paneId);
            const parent = tab?.location.kind === "directory"
                ? getParentPath(getLocationPath(tab.location), state.capabilities.mode)
                : null;
            if (parent !== null) {
                navigateDirectory(paneId, parent);
            }
        },
        handleDrop: (dropPayload) => handleDropAction(deps, dropPayload),
        handleExternalFileDrop: (payload) => handleExternalFileDropAction(deps, payload),
        menuActions,
        moveSelection(paneId, delta, modifierOptions) {
            const paneState = state.panes[paneId];
            moveCursor(paneState.selection, getVisibleRowIds(paneState), delta, modifierOptions);
            commitPaneSelection(paneId, true);
        },
        navigatePanePath: (paneId, targetPath) => navigateDirectory(paneId, targetPath),
        navigateToPlace: (placePath) => navigateDirectory(state.workspace.focusedPaneId, placePath),
        navigateToSpecialView: (kind) =>
            void navigatePane(state.workspace.focusedPaneId, createExplorerLocation({ kind, title: kind === "trash" ? "Trash" : "Recents" }, state.capabilities.homeLabel)),
        openAddressEditor(paneId) {
            const tab = getActiveTab(state.workspace, paneId);
            if (!tab) {
                return;
            }
            state.entryMenuEpoch += 1;
            resetAddressCompletionState(state.panes[paneId]);
            state.panes[paneId].editingAddress = true;
            syncAddressBarDom(state, paneId, true);
            const refs = state.panes[paneId].refs;
            if (refs) {
                refs.addressInput.value = tab.location.kind === "directory" ? getLocationPath(tab.location) : state.capabilities.homePath;
                refs.addressInput.focus();
                refs.addressInput.select();
            }
        },
        openEmptyContextMenu: (paneId, event) => openEmptyContextMenuAction(deps, menuActions, paneId, event),
        openEntryContextMenu: (paneId, entryPath, event) => openEntryContextMenuAction(deps, menuActions, paneId, entryPath, event),
        openPlaceContextMenu: (placePath, event) => openPlaceContextMenuAction(deps, menuActions, placePath, event),
        openShortcutsModal: () => overlays.showShortcutsModal("Keyboard shortcuts", buildShortcutsCatalog()),
        openSortPopover: (anchorElement) => openSortPopoverAction(deps, actions, anchorElement),
        openTabContextMenu,
        openTerminalForPane: (paneId) => openTerminalForPaneAction(deps, menuActions, paneId),
        redo: () => void fileOps.runRedo(),
        resetAddressCompletion: (paneId) => resetAddressCompletionState(state.panes[paneId]),
        resetHiddenPlaces: async () => {
            state.config.hiddenPlaces = [];
            await persistOption(OPTION_HIDDEN_PLACES, []);
            if (lifecycleSignal.aborted) {
                return;
            }
            await refreshPlaces();
            if (!lifecycleSignal.aborted) {
                syncSelectionView(null);
            }
        },
        selectAllInPane(paneId) {
            const paneState = state.panes[paneId];
            selectAll(paneState.selection, getVisibleRowIds(paneState));
            commitPaneSelection(paneId);
        },
        selectByTypeahead(paneId, matchedPath) {
            const paneState = state.panes[paneId];
            if (!paneState || typeof matchedPath !== "string" || matchedPath.length === 0) {
                return;
            }
            selectSingle(paneState.selection, matchedPath);
            commitPaneSelection(paneId, true, matchedPath);
        },
        selectEntry(paneId, entryPath, modifiers) {
            if (typeof entryPath !== "string" || entryPath.length === 0) {
                return;
            }
            focusPane(paneId);
            const paneState = state.panes[paneId];
            if (modifiers.shiftKey) {
                selectRange(paneState.selection, getVisibleRowIds(paneState), entryPath, Boolean(modifiers.ctrlKey));
            } else if (modifiers.ctrlKey) {
                toggleItem(paneState.selection, entryPath);
            } else {
                selectSingle(paneState.selection, entryPath);
            }
            commitPaneSelection(paneId);
        },
        setFoldersFirst: (nextValue) => persistConfigFlag("foldersFirst", OPTION_FOLDERS_FIRST, nextValue, true),
        setInspectorSelectedApp(paneId, appId) {
            const paneState = state.panes[paneId];
            if (paneState) {
                paneState.selectedOpenWithAppId = typeof appId === "string" && appId.length > 0 ? appId : null;
                syncSelectionView(paneId);
            }
        },
        setRestoreSession: (nextValue) =>
            typeof handleSetRestoreSession === "function"
                ? handleSetRestoreSession(Boolean(nextValue))
                : persistConfigFlag("restoreSession", OPTION_RESTORE_SESSION, nextValue, false),
        setSearchQuery(paneId, nextQuery) {
            const tab = getActiveTab(state.workspace, paneId);
            if (tab) {
                getExplorerTabState(tab).searchQuery = String(nextQuery ?? "");
                schedulePaneSearch(paneId);
            }
        },
        setShowHidden,
        setSortBy: (nextSort) => setSortByAction(deps, nextSort, persistSortState),
        setStartSplit: (nextValue) => persistConfigFlag("startSplit", OPTION_START_SPLIT, nextValue, false),
        setViewMode: (nextMode, paneId = null) => setViewModeAction(deps, nextMode, paneId),
        switchFocusedPane() {
            if (state.workspace.split) {
                focusPane(getOppositePaneId(state.workspace.focusedPaneId));
            }
        },
        toggleExpandFolder: (paneId, dirPath) => toggleExpandFolderAction(deps, paneId, dirPath),
        toggleSearch: (paneId, forceOpen = null) => toggleSearchAction(deps, paneId, forceOpen),
        toggleSortColumn: (column) => toggleSortColumnAction(deps, column, persistSortState),
        toggleSortDirection: () => toggleSortDirectionAction(deps, persistSortState),
        undo: () => void fileOps.runUndo(),
    };

    return { actions, openTabContextMenu };
}

/**
 * Stores a completed address-bar value on `completion` and moves the input caret to the end.
 * @param {import("./file_browser_state.js").AddressCompletionState} completion Mutable pane completion state.
 * @param {HTMLInputElement} addressInput Mounted address input element.
 * @param {string} nextValue Completed path string.
 * @param {number} nextIndex Selected candidate index.
 * @param {Array<string>} [candidates] Updated candidate list when starting a fresh completion.
 */
function applyAddressCompletion(completion, addressInput, nextValue, nextIndex, candidates) {
    if (candidates) {
        completion.candidates = candidates;
    }
    completion.index = nextIndex;
    completion.seedInput = nextValue;
    addressInput.value = nextValue;
    if (typeof addressInput.setSelectionRange === "function") {
        addressInput.setSelectionRange(nextValue.length, nextValue.length);
    }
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
 * Collapses the focused expanded folder in List view or collapses its expanded parent folder.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {ViewportPaneId} paneId Target pane identifier.
 */
function collapseTreeFolderOrParentAction(deps, paneId) {
    const tabState = getListTreeTabState(deps, paneId);
    if (!tabState) {
        return;
    }
    const paneState = deps.state.panes[paneId];
    const focusPath = resolveCurrentFocusPath(paneState.selection);
    const row = focusPath !== null ? paneState.visibleRows.find((candidate) => candidate.entry.path === focusPath) : null;
    if (!row) {
        return;
    }
    if (row.entry.isDir && tabState.expandedDirs.has(row.entry.path)) {
        toggleExpandFolderAction(deps, paneId, row.entry.path);
        return;
    }
    if (row.depth > 0) {
        const parentPath = getParentPath(row.entry.path, deps.state.capabilities.mode);
        if (parentPath !== null && tabState.expandedDirs.has(parentPath)) {
            toggleExpandFolderAction(deps, paneId, parentPath);
        }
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
    const paneState = state.panes[paneId];
    if (!paneState.editingAddress) {
        return;
    }
    resetAddressCompletionState(paneState);
    paneState.editingAddress = false;
    syncAddressBarDom(state, paneId, false);
    const tab = getActiveTab(state.workspace, paneId);
    const trimmed = String(rawValue ?? "").trim();
    if (trimmed.length === 0 && tab && tab.location.kind !== "directory") {
        return;
    }
    const { homeLabel, homePath, mode, pathSeparator } = state.capabilities;
    const stripVaultSlash = mode === "vault" && trimmed.length > 1 && !trimmed.startsWith("/") && !trimmed.endsWith("//") && trimmed.endsWith("/");
    const resolvedPath = mode === "system"
        ? stripTrailingSystemSeparators(expandHomeShorthand(trimmed, homePath, pathSeparator))
        : (stripVaultSlash ? trimmed.slice(0, -1) : trimmed);
    const isValid = mode === "system"
        ? isSafeSystemPath(trimmed) && isSafeSystemPath(resolvedPath)
        : resolvedPath === "" || isSafeVaultRelativePath(resolvedPath);
    if (!isValid) {
        notifyStatus("Enter a valid folder path.", "error");
        return;
    }
    const unchanged = tab?.location.kind === "directory" &&
        normalizePathForCompare(getLocationPath(tab.location), mode) === normalizePathForCompare(resolvedPath, mode);
    if (!unchanged) {
        void navigatePane(paneId, createExplorerLocation({ kind: "directory", path: resolvedPath }, homeLabel));
    }
}

/**
 * Tab-completes or cycles directory path candidates inside the active pane address bar.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {unknown} rawValue Current raw address input text.
 * @param {{ reverse?: boolean }} [options] Optional reverse-cycle flag for `Shift+Tab`.
 */
async function completeAddressBarAction(deps, paneId, rawValue, options = {}) {
    const { adapter, lifecycleSignal, state } = deps;
    const paneState = state.panes[paneId];
    if (!paneState || !paneState.editingAddress || !paneState.refs) {
        return;
    }
    const addressInput = paneState.refs.addressInput;
    const inputValue = typeof rawValue === "string" ? rawValue : String(rawValue ?? "");
    const reverse = Boolean(options?.reverse);
    const completion = paneState.addressCompletion;
    if (completion.candidates.length > 1 && completion.seedInput === inputValue) {
        const count = completion.candidates.length;
        const nextIndex = completion.index < 0
            ? (reverse ? count - 1 : 0)
            : (completion.index + (reverse ? -1 : 1) + count) % count;
        applyAddressCompletion(completion, addressInput, completion.candidates[nextIndex], nextIndex);
        return;
    }
    const { homePath, mode, pathSeparator } = state.capabilities;
    const seed = computeAddressCompletionSeed(inputValue, { homePath, mode, separator: pathSeparator });
    if (!seed) {
        return;
    }
    const epoch = completion.epoch + 1;
    completion.epoch = epoch;
    const listing = await adapter
        .listDirectory(seed.parentDir, { includeHidden: state.config.showHidden || seed.prefix.startsWith(".") })
        .catch(() => null);
    if (lifecycleSignal.aborted || !paneState.editingAddress || completion.epoch !== epoch || !listing || paneState.refs?.addressInput !== addressInput || addressInput.value !== inputValue) {
        return;
    }
    const result = completeAddressPath(seed, listing.entries, { appendSeparatorOnSingle: true, mode, reverse });
    if (result.completedValue !== null) {
        applyAddressCompletion(completion, addressInput, result.completedValue, result.index, result.candidates);
    }
}

/**
 * Activates the next or previous workspace tab in `paneId` with wrap-around.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {number} delta Relative tab step (`1` or `-1`).
 */
function cycleTabAction(deps, paneId, delta) {
    const { handleActivateTab, state } = deps;
    const pane = getPane(state.workspace, paneId);
    if (!pane || pane.tabs.length <= 1 || typeof handleActivateTab !== "function" || !Number.isFinite(delta) || delta === 0) {
        return;
    }
    const currentIndex = pane.tabs.findIndex((tab) => tab.id === pane.activeTabId);
    const tabCount = pane.tabs.length;
    const nextIndex = ((((currentIndex >= 0 ? currentIndex : 0) + Math.trunc(delta)) % tabCount) + tabCount) % tabCount;
    void handleActivateTab(paneId, pane.tabs[nextIndex].id);
}

/**
 * Expands an inline folder row in List view when browsing an unfiltered directory.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {import("./fs_adapter.js").ExplorerEntry | null | undefined} entry Target folder entry.
 */
function expandTreeFolderAction(deps, paneId, entry) {
    if (!entry || !entry.isDir || entry.trashId !== null) {
        return;
    }
    const tabState = getListTreeTabState(deps, paneId);
    if (tabState && !tabState.expandedDirs.has(entry.path)) {
        toggleExpandFolderAction(deps, paneId, entry.path);
    }
}

/**
 * Returns active tab state when `paneId` is showing an unfiltered directory in List view.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {import("./file_browser_model.js").ExplorerTabState | null}
 */
function getListTreeTabState(deps, paneId) {
    if (deps.resolveViewMode(paneId) !== "list") {
        return null;
    }
    const tab = getActiveTab(deps.state.workspace, paneId);
    if (!tab || tab.location.kind !== "directory") {
        return null;
    }
    const tabState = getExplorerTabState(tab);
    return tabState.searchQuery.trim().length === 0 ? tabState : null;
}

/**
 * Dispatches an in-app pointer drag-and-drop payload to sidebar pin reorder/pinning, Trash, or directory transfer.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {UiPointerDropPayload} dropPayload Completed drag-and-drop payload.
 */
function handleDropAction(deps, dropPayload) {
    const { fileOps, state } = deps;
    const { items, mode, sourceZone, target } = dropPayload;
    if (!target) {
        return;
    }
    if (sourceZone === "sidebar-pins" && target.kind === "reorder-pin") {
        if (typeof deps.handleReorderPinnedPath === "function" && typeof items[0] === "string" && typeof target.path === "string") {
            void deps.handleReorderPinnedPath(items[0], target.path, target.position === "after" ? "after" : "before");
        }
        return;
    }
    const sourcePaneId = sourceZone === "right" ? "right" : sourceZone === "left" ? "left" : null;
    if (!sourcePaneId) {
        return;
    }
    const dragged = items
        .map((itemPath) => findVisibleEntry(state.panes[sourcePaneId], itemPath))
        .filter((entry) => Boolean(entry) && entry.trashId === null);
    if (dragged.length === 0) {
        return;
    }
    if (target.kind === "pin") {
        const directoryPaths = dragged.filter((entry) => entry.isDir).map((entry) => entry.path);
        if (directoryPaths.length > 0 && typeof deps.handlePinFolders === "function") {
            void deps.handlePinFolders(directoryPaths);
        }
        return;
    }
    if (target.kind === "trash" && state.capabilities.canTrash) {
        void fileOps.trashEntries(sourcePaneId, dragged);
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
    if (
        !isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen() ||
        !payload || !Array.isArray(payload.paths) || payload.paths.length === 0
    ) {
        return;
    }
    const paneId = resolveExternalDropPaneId(state, payload);
    focusPane(paneId);
    const hoveredFolder = resolveHoveredDropDirPath(
        state.panes[paneId].refs ?? null, payload.clientX, payload.clientY, state.ui.dom.readBoundingRect
    );
    void fileOps.importExternalDrop(paneId, payload.paths, hoveredFolder);
}

/**
 * Resolves the target pane (`"left"` or `"right"`) for an OS external file drop event.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
 * @param {{ clientX?: number, clientY?: number, paneId?: ViewportPaneId }} payload External drop payload.
 * @returns {ViewportPaneId}
 */
function resolveExternalDropPaneId(state, payload) {
    if (!state.workspace.split) {
        return "left";
    }
    if (payload.paneId === "right" || payload.paneId === "left") {
        return payload.paneId;
    }
    if (Number.isFinite(payload.clientX) && Number.isFinite(payload.clientY)) {
        const readRect = state.ui.dom.readBoundingRect;
        if (isPointInPositiveRect(readRect(state.panes.right.refs?.root), payload.clientX, payload.clientY)) {
            return "right";
        }
        if (isPointInPositiveRect(readRect(state.panes.left.refs?.root), payload.clientX, payload.clientY)) {
            return "left";
        }
    }
    return state.workspace.focusedPaneId;
}

/**
 * Returns true when the pane cursor or any selected item is a strict descendant of `dirPath`.
 * @param {UiSelectionState} selection Pane selection state.
 * @param {string} dirPath Collapsed folder path.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active filesystem capabilities.
 * @returns {boolean}
 */
function hasSelectionInsideDirectory(selection, dirPath, capabilities) {
    const { mode, pathSeparator } = capabilities;
    if (selection.cursorId !== null && resolveImmediateChildPath(selection.cursorId, dirPath, mode, pathSeparator) !== null) {
        return true;
    }
    for (const selectedPath of selection.selectedIds) {
        if (resolveImmediateChildPath(selectedPath, dirPath, mode, pathSeparator) !== null) {
            return true;
        }
    }
    return false;
}

/**
 * Updates active sort field and direction, persists both options, and refreshes all views with epoch guarding.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {"kind" | "name" | "newest" | "oldest" | "size"} nextSortBy Canonical sort field.
 * @param {"asc" | "desc"} nextSortDirection Canonical sort direction.
 * @param {number} epoch Monotonic sort-persistence epoch captured at invocation.
 * @param {() => number} getCurrentEpoch Callback reading the latest active sort epoch.
 */
async function persistSortStateAction(deps, nextSortBy, nextSortDirection, epoch, getCurrentEpoch) {
    const { lifecycleSignal, persistOption, rebuildAllRows, state, syncAllViews } = deps;
    state.config.sortBy = nextSortBy;
    state.config.sortDirection = nextSortDirection;
    await persistOption(OPTION_SORT_BY, nextSortBy);
    if (lifecycleSignal.aborted || epoch !== getCurrentEpoch()) {
        return;
    }
    await persistOption(OPTION_SORT_DIRECTION, nextSortDirection);
    if (!lifecycleSignal.aborted && epoch === getCurrentEpoch()) {
        rebuildAllRows();
        syncAllViews();
    }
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
        const tab = getActiveTab(state.workspace, targetPaneId);
        const needsListRefresh = resolveViewMode(targetPaneId) === "list" && tab?.location.kind === "directory" &&
            getExplorerTabState(tab).expandedDirs.size > 0 && state.panes[targetPaneId].expandedChildren.size === 0;
        if (needsListRefresh) {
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
        if (clipContainer && clipRect && clipContainer.contains(candidate) && !isPointInPositiveRect(clipRect, clientX, clientY)) {
            continue;
        }
        if (isPointInPositiveRect(readBoundingRect(candidate), clientX, clientY)) {
            return candidate.getAttribute("data-sf-drop-dir");
        }
    }
    return null;
}

/**
 * Selects a sort field, flipping direction on repeat selection for `"name"`, `"kind"`, and `"size"`.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {string} nextSort Requested sort field.
 * @param {SortPersistCallback} persistSortState Epoch-guarded sort persistence callback.
 */
async function setSortByAction(deps, nextSort, persistSortState) {
    const normalized = normalizeSortField(nextSort);
    const { sortBy, sortDirection } = deps.state.config;
    const nextDirection =
        normalized === "newest" ? "desc"
            : normalized === "oldest" ? "asc"
            : normalized === sortBy ? toggleSortDirection(sortDirection)
            : defaultSortDirectionForField(normalized);
    await persistSortState(normalized, nextDirection);
}

/**
 * Persists a global or per-tab view mode (`list`, `grid`, `columns`) and updates mounted panes.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {string} nextMode Requested view mode.
 * @param {ViewportPaneId | null} paneId Target pane override or `null` for global setting.
 */
async function setViewModeAction(deps, nextMode, paneId) {
    const { lifecycleSignal, markSessionStateDirty, persistOption, rebuildAllRows, renderPaneOnly, state, syncAllViews } = deps;
    const normalized = normalizeViewMode(nextMode);
    if (paneId) {
        const tab = getActiveTab(state.workspace, paneId);
        if (tab) {
            getExplorerTabState(tab).viewMode = normalized;
        }
        const oppositeTab = state.workspace.split ? getActiveTab(state.workspace, getOppositePaneId(paneId)) : null;
        if (oppositeTab && getExplorerTabState(oppositeTab).viewMode === null) {
            getExplorerTabState(oppositeTab).viewMode = normalizeViewMode(state.config.viewMode);
        }
    } else {
        clearPaneTabViewModes(getPane(state.workspace, "left"));
        clearPaneTabViewModes(getPane(state.workspace, "right"));
    }
    markSessionStateDirty?.();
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
 * Strips trailing non-root path separators from a desktop system path, preserving `"/"` and `"C:\\"`/`"C:/"`.
 * @param {string} rawPath Expanded system directory path.
 * @returns {string}
 */
function stripTrailingSystemSeparators(rawPath) {
    if (rawPath.length === 0 || POSIX_ROOT_ONLY_PATTERN.test(rawPath)) {
        return rawPath.length > 0 ? "/" : "";
    }
    return WINDOWS_DRIVE_ROOT_TRAILING_PATTERN.test(rawPath) ? rawPath.slice(0, 3) : rawPath.replace(TRAILING_SEPARATORS_PATTERN, "");
}

/**
 * Toggles visibility between breadcrumbs and the `Ctrl+L` address input on one mounted pane.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {boolean} editing Whether the address editor is open.
 */
function syncAddressBarDom(state, paneId, editing) {
    const refs = state.panes[paneId].refs;
    if (refs) {
        refs.breadcrumbs.hidden = editing;
        refs.addressInput.hidden = !editing;
    }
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
    const tab = getActiveTab(state.workspace, paneId);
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
    const tab = getActiveTab(state.workspace, paneId);
    if (!tab) {
        return;
    }
    const tabState = getExplorerTabState(tab);
    const nextOpen = forceOpen === null ? !tabState.searchOpen : Boolean(forceOpen);
    tabState.searchOpen = nextOpen;
    let needsRefresh = false;
    if (!nextOpen) {
        cancelPaneSearchJob(paneId);
        if (tabState.searchQuery.length > 0) {
            tabState.searchQuery = "";
            needsRefresh = true;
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
        } else if (needsRefresh) {
            refs.searchInput.value = "";
            refs.searchCount.textContent = "";
        }
    } else if (!needsRefresh) {
        renderPaneOnly(paneId);
    }
    if (needsRefresh) {
        void refreshPane(paneId);
    }
}

/**
 * Applies List-view column header sorting for `"name"`, `"size"`, or `"modified"`.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {string} column Clicked column identifier.
 * @param {SortPersistCallback} persistSortState Epoch-guarded sort persistence callback.
 */
async function toggleSortColumnAction(deps, column, persistSortState) {
    const { sortBy, sortDirection } = deps.state.config;
    if (column === "name") {
        await persistSortState("name", sortBy === "name" ? toggleSortDirection(sortDirection) : "asc");
    } else if (column === "size") {
        await persistSortState("size", sortBy === "size" ? toggleSortDirection(sortDirection) : "desc");
    } else if (column === "modified") {
        await persistSortState(sortBy === "newest" ? "oldest" : "newest", sortBy === "newest" ? "asc" : "desc");
    }
}

/**
 * Reverses the active sort direction while keeping `"newest"` and `"oldest"` synchronized.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {SortPersistCallback} persistSortState Epoch-guarded sort persistence callback.
 */
async function toggleSortDirectionAction(deps, persistSortState) {
    const nextDirection = toggleSortDirection(deps.state.config.sortDirection);
    const { sortBy } = deps.state.config;
    const nextSortBy =
        sortBy === "newest" && nextDirection === "asc" ? "oldest"
            : sortBy === "oldest" && nextDirection === "desc" ? "newest"
            : sortBy;
    await persistSortState(nextSortBy, nextDirection);
}

/** @typedef {(nextSortBy: "kind" | "name" | "newest" | "oldest" | "size", nextSortDirection: "asc" | "desc") => Promise<void>} SortPersistCallback */
/** @typedef {Omit<import("./file_browser_menu_actions.js").MenuActionBuilderDeps, "setShowHidden"> & { cancelPaneSearchJob: (paneId: ViewportPaneId) => void, contextMenu?: import("./file_browser_context_menu.js").ExplorerContextMenuController | null, documentObject: Document, focusPane: (paneId: ViewportPaneId) => void, getSelected: (paneId: ViewportPaneId) => Array<import("./fs_adapter.js").ExplorerEntry>, handleActivateTab?: (paneId: ViewportPaneId, tabId: string) => Promise<void>, handlePinFolders?: (paths: ReadonlyArray<string>) => Promise<void>, handleReorderPinnedPath?: (draggedPath: string, targetPath: string, position: "after" | "before") => Promise<void>, handleSetRestoreSession?: (nextValue: boolean) => Promise<void>, isActiveOwner: () => boolean, markSessionStateDirty?: () => void, navigateHistory: (paneId: ViewportPaneId, direction: "back" | "forward") => Promise<void>, overlays: UiOverlayService, rebuildAllRows: () => void, refreshInspectorApps: (paneId: ViewportPaneId) => Promise<boolean>, renderPaneOnly: (paneId: ViewportPaneId) => void, resolveViewMode: (paneId: ViewportPaneId) => "columns" | "grid" | "list", schedulePaneSearch: (paneId: ViewportPaneId) => void, shell: ShellPluginApi, syncAllViews: () => void }} ControllerActionsDeps */
