// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * UI action routing for `stratomicon-files`: selection updates, address-bar editing and completion,
 * drop handling, context-menu triggers, view/sort persistence, tree expansion, and inline search toggling.
 */

import { normalizeViewMode } from "../domain/file_browser_config.js";
import {
    OPTION_FOLDERS_FIRST,
    OPTION_HIDDEN_PLACES,
    OPTION_RESTORE_SESSION,
    OPTION_SHOW_HIDDEN,
    OPTION_SORT_BY,
    OPTION_SORT_DIRECTION,
    OPTION_VIEW_MODE,
} from "../domain/file_browser_constants.js";
import { createExplorerLocation, getExplorerViewState } from "../domain/file_browser_model.js";
import {
    completeAddressPath,
    computeAddressCompletionSeed,
} from "../domain/file_browser_navigation_helpers.js";
import {
    isSafeSystemPath,
    isSafeVaultRelativePath,
    stripTrailingSystemSeparators,
} from "../domain/file_browser_path_security.js";
import {
    expandHomeShorthand,
    getLocationPath,
    getParentPath,
    normalizePathForCompare,
    resolveImmediateChildPath,
} from "../domain/file_browser_paths.js";
import { buildShortcutsCatalog } from "../domain/file_browser_shortcuts_catalog.js";
import {
    defaultSortDirectionForField,
    normalizeSortField,
    toggleSortDirection,
} from "../domain/file_browser_sort.js";
import {
    findVisibleEntry,
    getVisibleRowIds,
    resetAddressCompletionState,
    resolveCurrentFocusPath,
} from "../domain/file_browser_state.js";
import { setFocusPath } from "../domain/file_browser_workspace.js";
import { nextViewModeInCycle, renderLeftFooterState } from "../views/file_browser_chrome_view.js";
import { scrollPaneCursorIntoView } from "../views/file_browser_pane_content.js";
import {
    buildMenuActionHandlers,
    openEmptyContextMenuAction,
    openEntryContextMenuAction,
    openPlaceContextMenuAction,
    openSortPopoverAction,
    openTerminalForPaneAction,
} from "./file_browser_menu_actions.js";
import { resolveHoveredDropDirPath } from "./file_browser_transfer_hit_test.js";

/**
 * Creates the full UI actions map for `createFileExplorerController`.
 * @param {ControllerActionsDeps} deps Controller services and mutation callbacks.
 * @returns {{ actions: Record<string, any> }}
 */
export function buildExplorerActions(deps) {
    const {
        fileOps, handleOpenNewWindow, handlePinFolders, handleSetRestoreSession,
        lifecycleSignal, navigateHistory, navigatePane, overlays, persistOption, rebuildAllRows, refreshAllPanes,
        refreshInspectorApps, refreshInspectorPreview = null, refreshPlaces, resolveViewMode, schedulePaneSearch,
        state, syncAllViews, syncSelectionView,
    } = deps;
    const ui = state.ui;
    const { clearSelection, moveCursor, selectAll, selectRange, selectSingle, toggleItem } = ui.selection;

    const syncSelectionAndInspector = () => {
        syncSelectionView();
        void Promise.all([
            refreshInspectorApps(),
            typeof refreshInspectorPreview === "function" ? refreshInspectorPreview() : Promise.resolve(false),
        ]).then(([appsChanged, previewChanged]) => {
            if ((appsChanged || previewChanged) && !lifecycleSignal.aborted) {
                syncSelectionView();
            }
        });
    };

    const commitPaneSelection = (scrollToCursor = false, explicitFocusPath = undefined) => {
        state.entryMenuEpoch += 1;
        const paneState = state.pane;
        paneState.pendingFocusPath = null;
        const focusPath = explicitFocusPath === undefined ? paneState.selection.cursorId : explicitFocusPath;
        setFocusPath(state.navigation, focusPath);
        syncSelectionAndInspector();
        if (scrollToCursor) {
            scrollPaneCursorIntoView(paneState.refs, focusPath);
        }
    };

    const navigateDirectory = (directoryPath) =>
        void navigatePane(createExplorerLocation({ kind: "directory", path: directoryPath }, state.capabilities.homeLabel));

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
            syncSelectionView();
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

    const actions = {
        cancelActiveOperation: () => fileOps.cancelActiveOperation(),
        cancelAddressEditor() {
            resetAddressCompletionState(state.pane);
            if (state.pane.editingAddress) {
                state.pane.editingAddress = false;
                syncAddressBarDom(state, false);
            }
        },
        clearSelection() {
            const paneState = state.pane;
            if (paneState.selection.selectedIds.size === 0 && paneState.selection.cursorId === null) {
                return;
            }
            clearSelection(paneState.selection);
            commitPaneSelection(false, null);
        },
        collapseTreeFolderOrParent: () => collapseTreeFolderOrParentAction(deps),
        commitAddressBar: (rawValue) => commitAddressBarAction(deps, rawValue),
        completeAddressBar: (rawValue, options = {}) => completeAddressBarAction(deps, rawValue, options),
        cycleViewMode() {
            void actions.setViewMode(nextViewModeInCycle(resolveViewMode()), true);
        },
        executeDroppedTransfer: (entries, targetDir, mode) => fileOps.executeTransfer(entries, targetDir, mode),
        expandTreeFolder: (entry) => expandTreeFolderAction(deps, entry),
        goBack: () => void navigateHistory("back"),
        goForward: () => void navigateHistory("forward"),
        goHome: () => void navigatePane(state.navigation.defaultLocation),
        goUp() {
            const location = state.navigation.location;
            const parent = location.kind === "directory"
                ? getParentPath(getLocationPath(location), state.capabilities.mode)
                : null;
            if (parent !== null) {
                navigateDirectory(parent);
            }
        },
        handleDrop: (dropPayload) => handleDropAction(deps, dropPayload),
        handleExternalFileDrop: (payload) => handleExternalFileDropAction(deps, payload),
        hasCancelableOperation: () => fileOps.hasCancelableOperation(),
        menuActions,
        moveSelection(delta, modifierOptions) {
            const paneState = state.pane;
            moveCursor(paneState.selection, getVisibleRowIds(paneState), delta, modifierOptions);
            commitPaneSelection(true);
        },
        navigatePath: (targetPath) => navigateDirectory(targetPath),
        navigateToPlace: (placePath) => navigateDirectory(placePath),
        navigateToSpecialView: (kind) =>
            void navigatePane(
                createExplorerLocation({ kind, title: kind === "trash" ? "Trash" : "Recents" }, state.capabilities.homeLabel)
            ),
        openAddressEditor() {
            state.entryMenuEpoch += 1;
            resetAddressCompletionState(state.pane);
            state.pane.editingAddress = true;
            syncAddressBarDom(state, true);
            const refs = state.pane.refs;
            const loc = state.navigation.location;
            if (refs) {
                refs.addressInput.value = loc.kind === "directory" ? getLocationPath(loc) : state.capabilities.homePath;
                refs.addressInput.focus();
                refs.addressInput.select();
            }
        },
        openEmptyContextMenu: (event) => openEmptyContextMenuAction(deps, menuActions, event),
        openEntryContextMenu: (entryPath, event) => openEntryContextMenuAction(deps, menuActions, entryPath, event),
        openNewWindow: (targetPath = null) => void handleOpenNewWindow(targetPath),
        openPlaceContextMenu: (placePath, event) => openPlaceContextMenuAction(deps, menuActions, placePath, event),
        openShortcutsModal: () => overlays.showShortcutsModal("Keyboard shortcuts", buildShortcutsCatalog()),
        openSortPopover: (anchorElement) => openSortPopoverAction(deps, actions, anchorElement),
        openTerminalForPane: () => openTerminalForPaneAction(deps, menuActions),
        openVaultContextTarget: async (target) => {
            if (lifecycleSignal.aborted || !state.windowMounted || !target || typeof target.directoryPath !== "string") {
                return;
            }
            await navigatePane(
                createExplorerLocation({ kind: "directory", path: target.directoryPath }, state.capabilities.homeLabel),
                { focusPath: target.focusPath ?? null }
            );
            if (!lifecycleSignal.aborted && state.windowMounted && state.windowId && typeof deps.shell?.focusWindow === "function") {
                void Promise.resolve(deps.shell.focusWindow(state.windowId)).catch(() => {});
            }
        },
        pinFolders: (directoryPaths) => handlePinFolders(directoryPaths),
        redo: () => void fileOps.runRedo(),
        resetAddressCompletion: () => resetAddressCompletionState(state.pane),
        resetHiddenPlaces: async () => {
            state.config.hiddenPlaces = [];
            const persistPromise = persistOption(OPTION_HIDDEN_PLACES, []);
            if (!(typeof deps.reprojectPlaces === "function" && deps.reprojectPlaces())) {
                await refreshPlaces({ useCachedRaw: true });
            }
            if (!lifecycleSignal.aborted) {
                syncSelectionView();
            }
            await persistPromise;
        },
        selectAllInPane() {
            const paneState = state.pane;
            selectAll(paneState.selection, getVisibleRowIds(paneState));
            commitPaneSelection();
        },
        selectByTypeahead(matchedPath) {
            const paneState = state.pane;
            if (typeof matchedPath !== "string" || matchedPath.length === 0) {
                return;
            }
            selectSingle(paneState.selection, matchedPath);
            commitPaneSelection(true, matchedPath);
        },
        selectEntry(entryPath, modifiers) {
            if (typeof entryPath !== "string" || entryPath.length === 0) {
                return;
            }
            const paneState = state.pane;
            if (modifiers.shiftKey) {
                selectRange(paneState.selection, getVisibleRowIds(paneState), entryPath, Boolean(modifiers.ctrlKey));
            } else if (modifiers.ctrlKey) {
                toggleItem(paneState.selection, entryPath);
            } else {
                selectSingle(paneState.selection, entryPath);
            }
            commitPaneSelection();
        },
        setFoldersFirst: (nextValue) => persistConfigFlag("foldersFirst", OPTION_FOLDERS_FIRST, nextValue, true),
        setInspectorSelectedApp(appId) {
            state.pane.selectedOpenWithAppId = typeof appId === "string" && appId.length > 0 ? appId : null;
            syncSelectionView();
        },
        setRestoreSession: (nextValue) =>
            typeof handleSetRestoreSession === "function"
                ? handleSetRestoreSession(Boolean(nextValue))
                : persistConfigFlag("restoreSession", OPTION_RESTORE_SESSION, nextValue, false),
        setSearchQuery(nextQuery) {
            getExplorerViewState(state.navigation).searchQuery = String(nextQuery ?? "");
            schedulePaneSearch();
        },
        setShowHidden,
        setSortBy: (nextSort) => setSortByAction(deps, nextSort, persistSortState),
        setViewMode: (nextMode, perWindowOverride = false) => setViewModeAction(deps, nextMode, perWindowOverride),
        toggleExpandFolder: (dirPath) => toggleExpandFolderAction(deps, dirPath),
        toggleSearch: (forceOpen = null) => toggleSearchAction(deps, forceOpen),
        toggleSortColumn: (column) => toggleSortColumnAction(deps, column, persistSortState),
        toggleSortDirection: () => toggleSortDirectionAction(deps, persistSortState),
        trashDroppedEntries: (entries) => fileOps.trashEntries(entries),
        undo: () => void fileOps.runUndo(),
    };

    return { actions };
}

/**
 * Stores a completed address-bar value on `completion` and moves the input caret to the end.
 * @param {import("../domain/file_browser_state.js").AddressCompletionState} completion Mutable pane completion state.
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
 * Collapses the focused expanded folder in List view or collapses its expanded parent folder.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 */
function collapseTreeFolderOrParentAction(deps) {
    const viewState = getListTreeViewState(deps);
    if (!viewState) {
        return;
    }
    const paneState = deps.state.pane;
    const focusPath = resolveCurrentFocusPath(paneState.selection);
    const row = focusPath !== null ? paneState.visibleRows.find((candidate) => candidate.entry.path === focusPath) : null;
    if (!row) {
        return;
    }
    if (row.entry.isDir && viewState.expandedDirs.has(row.entry.path)) {
        toggleExpandFolderAction(deps, row.entry.path);
        return;
    }
    if (row.depth > 0) {
        const parentPath = getParentPath(row.entry.path, deps.state.capabilities.mode);
        if (parentPath !== null && viewState.expandedDirs.has(parentPath)) {
            toggleExpandFolderAction(deps, parentPath);
        }
    }
}

/**
 * Validates and commits the `Ctrl+L` editable directory path bar input.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {unknown} rawValue Raw input text.
 */
function commitAddressBarAction(deps, rawValue) {
    const { navigatePane, notifyStatus, state } = deps;
    const paneState = state.pane;
    if (!paneState.editingAddress) {
        return;
    }
    resetAddressCompletionState(paneState);
    paneState.editingAddress = false;
    syncAddressBarDom(state, false);
    const location = state.navigation.location;
    const trimmed = String(rawValue ?? "").trim();
    if (trimmed.length === 0 && location.kind !== "directory") {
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
    const unchanged = location.kind === "directory" &&
        normalizePathForCompare(getLocationPath(location), mode) === normalizePathForCompare(resolvedPath, mode);
    if (!unchanged) {
        void navigatePane(createExplorerLocation({ kind: "directory", path: resolvedPath }, homeLabel));
    }
}

/**
 * Tab-completes or cycles directory path candidates inside the active address bar.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {unknown} rawValue Current raw address input text.
 * @param {{ reverse?: boolean }} [options] Optional reverse-cycle flag for `Shift+Tab`.
 */
async function completeAddressBarAction(deps, rawValue, options = {}) {
    const { adapter, lifecycleSignal, state } = deps;
    const paneState = state.pane;
    if (!paneState.editingAddress || !paneState.refs) {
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
 * Expands an inline folder row in List view when browsing an unfiltered directory.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry | null | undefined} entry Target folder entry.
 */
function expandTreeFolderAction(deps, entry) {
    if (!entry || !entry.isDir || entry.trashId !== null) {
        return;
    }
    const viewState = getListTreeViewState(deps);
    if (viewState && !viewState.expandedDirs.has(entry.path)) {
        toggleExpandFolderAction(deps, entry.path);
    }
}

/**
 * Returns active view state when showing an unfiltered directory in List view.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @returns {import("../domain/file_browser_model.js").ExplorerViewState | null}
 */
function getListTreeViewState(deps) {
    if (deps.resolveViewMode() !== "list") {
        return null;
    }
    if (deps.state.navigation.location.kind !== "directory") {
        return null;
    }
    const viewState = getExplorerViewState(deps.state.navigation);
    return viewState.searchQuery.trim().length === 0 ? viewState : null;
}

/**
 * Dispatches a local pointer drag-and-drop payload to sidebar pin reorder/pinning, Trash, or directory transfer.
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
    if (sourceZone !== "main") {
        return;
    }
    const dragged = items
        .map((itemPath) => findVisibleEntry(state.pane, itemPath))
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
        void fileOps.trashEntries(dragged);
    } else if (target.kind === "directory" && typeof target.path === "string") {
        void fileOps.executeTransfer(dragged, target.path, mode);
    }
}

/**
 * Handles external OS desktop file drops delivered by Stratomicon's window host hook.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {{ clientX?: number, clientY?: number, paths: ReadonlyArray<string> }} payload External OS drop payload.
 */
function handleExternalFileDropAction(deps, payload) {
    const { fileOps, isActiveOwner, overlays, shell, state } = deps;
    if (
        !isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen() ||
        !payload || !Array.isArray(payload.paths) || payload.paths.length === 0
    ) {
        return;
    }
    const hoveredFolder = resolveHoveredDropDirPath(
        state.pane.refs ?? null, payload.clientX ?? NaN, payload.clientY ?? NaN, state.ui.dom.readBoundingRect
    );
    void fileOps.importExternalDrop(payload.paths, hoveredFolder);
}

/**
 * Returns true when the pane cursor or any selected item is a strict descendant of `dirPath`.
 * @param {UiSelectionState} selection Pane selection state.
 * @param {string} dirPath Collapsed folder path.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active filesystem capabilities.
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
 * Updates active sort field and direction, persists both options, and refreshes views with epoch guarding.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {"kind" | "name" | "newest" | "oldest" | "size"} nextSortBy Canonical sort field.
 * @param {"asc" | "desc"} nextSortDirection Canonical sort direction.
 * @param {number} epoch Monotonic sort-persistence epoch captured at invocation.
 * @param {() => number} getCurrentEpoch Callback reading the latest active sort epoch.
 */
async function persistSortStateAction(deps, nextSortBy, nextSortDirection, epoch, getCurrentEpoch) {
    const {
        lifecycleSignal, persistOption, persistOptionsBatch = null, rebuildAllRows, state, syncAllViews,
    } = deps;
    state.config.sortBy = nextSortBy;
    state.config.sortDirection = nextSortDirection;
    rebuildAllRows();
    syncAllViews();
    if (typeof persistOptionsBatch === "function") {
        await persistOptionsBatch([
            [OPTION_SORT_BY, nextSortBy],
            [OPTION_SORT_DIRECTION, nextSortDirection],
        ]);
    } else {
        state.pendingConfigWrites += 1;
        try {
            await persistOption(OPTION_SORT_BY, nextSortBy);
            if (lifecycleSignal.aborted || epoch !== getCurrentEpoch()) {
                return;
            }
            await persistOption(OPTION_SORT_DIRECTION, nextSortDirection);
        } finally {
            state.pendingConfigWrites = Math.max(0, state.pendingConfigWrites - 1);
        }
    }
    if (
        !lifecycleSignal.aborted &&
        epoch === getCurrentEpoch() &&
        (state.config.sortBy !== nextSortBy || state.config.sortDirection !== nextSortDirection)
    ) {
        state.config.sortBy = nextSortBy;
        state.config.sortDirection = nextSortDirection;
        rebuildAllRows();
        syncAllViews();
    }
}

/**
 * Triggers a subtree refresh when switching into List view with unhydrated expanded folders.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 */
function refreshExpandedListIfNeeded(deps) {
    const { refreshPane, resolveViewMode, state } = deps;
    const needsListRefresh =
        resolveViewMode() === "list" &&
        state.navigation.location.kind === "directory" &&
        getExplorerViewState(state.navigation).expandedDirs.size > 0 &&
        state.pane.expandedChildren.size === 0;
    if (needsListRefresh) {
        void refreshPane();
    }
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
 * Persists a global or per-window view mode (`list`, `grid`) and updates mounted views.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {string} nextMode Requested view mode.
 * @param {boolean} perWindowOverride True when triggered from this window's footer/shortcut.
 */
async function setViewModeAction(deps, nextMode, perWindowOverride) {
    const {
        documentObject, lifecycleSignal, markSessionStateDirty, persistOption, rebuildAllRows,
        renderPaneOnly, state, syncAllViews,
    } = deps;
    const normalized = normalizeViewMode(nextMode);
    getExplorerViewState(state.navigation).viewMode = perWindowOverride ? normalized : null;
    markSessionStateDirty?.();
    if (!perWindowOverride) {
        state.config.viewMode = normalized;
        await persistOption(OPTION_VIEW_MODE, normalized);
        if (lifecycleSignal.aborted) {
            return;
        }
    }
    rebuildAllRows();
    if (perWindowOverride) {
        renderPaneOnly();
        if (state.leftFooterRefs) {
            renderLeftFooterState(documentObject, state.ui, state.leftFooterRefs, normalized);
        }
    } else {
        syncAllViews();
    }
    refreshExpandedListIfNeeded(deps);
}

/**
 * Toggles visibility between breadcrumbs and the `Ctrl+L` address input on the mounted pane.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {boolean} editing Whether the address editor is open.
 */
function syncAddressBarDom(state, editing) {
    const refs = state.pane.refs;
    if (refs) {
        refs.breadcrumbs.hidden = editing;
        refs.addressInput.hidden = !editing;
    }
}

/**
 * Toggles inline folder tree expansion on `dirPath` and moves focus up if collapsing hid the selection.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {string | null} dirPath Target folder path.
 */
function toggleExpandFolderAction(deps, dirPath) {
    const { collapseSubtree = null, expandSubtree = null, refreshPane, state } = deps;
    if (typeof dirPath !== "string" || dirPath.length === 0 || state.navigation.location.kind !== "directory") {
        return;
    }
    const viewState = getExplorerViewState(state.navigation);
    if (viewState.expandedDirs.has(dirPath)) {
        if (typeof collapseSubtree === "function") {
            collapseSubtree(dirPath);
            return;
        }
        viewState.expandedDirs.delete(dirPath);
        if (hasSelectionInsideDirectory(state.pane.selection, dirPath, state.capabilities)) {
            state.pane.pendingFocusPath = dirPath;
        }
    } else if (typeof expandSubtree === "function") {
        void expandSubtree(dirPath);
        return;
    } else {
        viewState.expandedDirs.add(dirPath);
    }
    void refreshPane();
}

/**
 * Opens or closes the inline folder search bar, cancelling pending search jobs and resetting non-empty queries.
 * @param {ControllerActionsDeps} deps Controller action dependencies.
 * @param {boolean | null} forceOpen Optional explicit open state.
 */
function toggleSearchAction(deps, forceOpen) {
    const { cancelPaneSearchJob, refreshPane, renderPaneOnly, state } = deps;
    state.entryMenuEpoch += 1;
    const viewState = getExplorerViewState(state.navigation);
    const nextOpen = forceOpen === null ? !viewState.searchOpen : Boolean(forceOpen);
    viewState.searchOpen = nextOpen;
    let needsRefresh = false;
    if (!nextOpen) {
        cancelPaneSearchJob();
        if (viewState.searchQuery.length > 0) {
            viewState.searchQuery = "";
            needsRefresh = true;
        }
    }
    const refs = state.pane.refs;
    if (refs) {
        refs.searchBar.hidden = !nextOpen;
        refs.searchToggleButton.classList.toggle("sf-icon-btn-active", nextOpen);
        refs.searchToggleButton.setAttribute("aria-pressed", String(nextOpen));
        if (nextOpen) {
            refs.searchInput.value = viewState.searchQuery;
            refs.searchInput.focus();
        } else if (needsRefresh) {
            refs.searchInput.value = "";
            refs.searchCount.textContent = "";
        }
    } else if (!needsRefresh) {
        renderPaneOnly();
    }
    if (needsRefresh) {
        void refreshPane();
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
    if (sortBy === "newest" || sortBy === "oldest") {
        await persistSortState(nextDirection === "asc" ? "oldest" : "newest", nextDirection);
        return;
    }
    await persistSortState(sortBy, nextDirection);
}

/**
 * @typedef {(nextSortBy: "kind" | "name" | "newest" | "oldest" | "size", nextSortDirection: "asc" | "desc") => Promise<void>} SortPersistCallback
 */

/**
 * @typedef {{
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   cancelPaneSearchJob: () => void,
 *   clipboard?: import("../ops/file_browser_clipboard.js").ExplorerClipboardController | null,
 *   collapseSubtree?: ((dirPath: string) => boolean) | null,
 *   contextMenu?: import("../views/file_browser_context_menu.js").ExplorerContextMenuController | null,
 *   documentObject: Document,
 *   expandSubtree?: ((dirPath: string) => Promise<"aborted" | "error" | "ok">) | null,
 *   fileOps: import("../ops/file_browser_ops.js").FileOperationsApi,
 *   getSelected: () => Array<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   handleHidePlace: (placePath: string) => Promise<void>,
 *   handleOpenNewWindow: (path?: string | null) => Promise<string | null>,
 *   handlePinFolders: (directoryPaths: ReadonlyArray<string>) => Promise<void>,
 *   handleReorderPinnedPath: (draggedPath: string, targetPath: string, position: "after" | "before") => Promise<void>,
 *   handleSetRestoreSession: (nextValue: boolean) => Promise<void>,
 *   handleTogglePin: (dirPath: string) => Promise<void>,
 *   isActiveOwner: () => boolean,
 *   lifecycleSignal: AbortSignal,
 *   markSessionStateDirty?: () => void,
 *   navigateHistory: (direction: "back" | "forward") => Promise<void>,
 *   navigatePane: (location: UiWorkspaceLocationInput, options?: { focusPath?: string | null }) => Promise<void>,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   overlays: UiOverlayService,
 *   persistOption: (key: string, value: SettingsValue | null) => Promise<void>,
 *   persistOptionsBatch?: ((entries: ReadonlyArray<[string, SettingsValue | null]>) => Promise<void>) | null,
 *   rebuildAllRows: () => void,
 *   refreshAllPanes: () => Promise<void>,
 *   refreshInspectorApps: () => Promise<boolean>,
 *   refreshInspectorPreview?: () => Promise<boolean>,
 *   refreshPane: () => Promise<"aborted" | "error" | "ok">,
 *   refreshPlaces: (options?: { useCachedRaw?: boolean }) => Promise<void>,
 *   renderPaneOnly: () => void,
 *   reprojectPlaces?: (() => boolean) | null,
 *   resolveViewMode: () => "grid" | "list",
 *   schedulePaneSearch: () => void,
 *   shell: ShellPluginApi,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 *   syncAllViews: () => void,
 *   syncSelectionView: () => void,
 * }} ControllerActionsDeps
 */
