// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Context-menu command handler builder and entry/empty-pane/sidebar-place/sort-popover
 * openers delegated by `file_browser_actions.js`.
 */

import { renderSortPopoverContent } from "./file_browser_chrome_view.js";
import {
    buildEmptyPaneContextMenu,
    buildEntryContextMenu,
    buildSidebarPlaceContextMenu,
} from "./file_browser_menus.js";
import {
    createExplorerLocation,
    extractLocationTitle,
    formatPluginError,
    getExplorerViewState,
    getLocationPath,
    getParentPath,
    normalizePathCompareKey,
    OPTION_PINNED_PATHS,
    setFocusPath,
} from "./file_browser_model.js";
import { findVisibleEntry, usesStratomiconFileHandling } from "./file_browser_state.js";

/**
 * Builds the `MenuActionHandlers` dispatch table shared across entry, empty-pane, and sidebar-place
 * context menus as well as keyboard shortcuts.
 * @param {MenuActionBuilderDeps} deps Controller services and mutation callbacks.
 * @returns {import("./file_browser_menus.js").MenuActionHandlers}
 */
export function buildMenuActionHandlers(deps) {
    const { adapter, fileOps, lifecycleSignal, notifyStatus, refreshAllPanes, state } = deps;
    return {
        ...buildClipboardMenuHandlers(deps),
        ...buildNavigationMenuHandlers(deps),
        ...buildPlaceMenuHandlers(deps),
        compressEntries: (entries) => void fileOps.compressEntries(entries),
        createFile: () => void fileOps.createFile(),
        createFolder: () => void fileOps.createFolder(),
        deleteEntriesPermanently: (entries) => {
            const deletable = entries.filter((item) => Boolean(item) && item.trashId === null);
            if (deletable.length > 0) {
                void fileOps.deletePermanently(deletable);
            }
        },
        emptyTrash: () => void fileOps.emptyTrash(),
        renameEntries: (entries) => void fileOps.renameEntries(entries),
        renameEntry: (entry) => void fileOps.renameEntry(entry),
        restoreTrashEntries: (entries) => {
            restoreSelectedTrashEntries({ adapter, entries, lifecycleSignal, notifyStatus, refreshAllPanes, state });
        },
        toggleExecutable: (entry) => {
            toggleEntryExecutableFlag({ adapter, entry, lifecycleSignal, notifyStatus, refreshAllPanes, state });
        },
        trashEntries: (entries) => {
            const trashable = entries.filter((item) => Boolean(item) && item.trashId === null);
            if (trashable.length > 0) {
                void fileOps.trashEntries(trashable);
            }
        },
    };
}

/**
 * Opens the empty-pane background context menu after checking owner, modal, popover, and address-edit guards.
 * @param {import("./file_browser_actions.js").ControllerActionsDeps} deps Controller action dependencies.
 * @param {import("./file_browser_menus.js").MenuActionHandlers} menuActions Bound menu handlers.
 * @param {MouseEvent | { clientX?: number, clientY?: number, preventDefault?: () => void }} event Triggering event or anchor coordinates.
 */
export function openEmptyContextMenuAction(deps, menuActions, event) {
    const { clipboard = null, contextMenu = null, isActiveOwner, overlays, shell, state } = deps;
    if (
        !isActiveOwner() ||
        shell.isModalOpen?.() ||
        overlays.isModalOpen() ||
        overlays.isPopoverOpen?.() ||
        state.pane.editingAddress
    ) {
        return;
    }
    state.entryMenuEpoch += 1;
    event?.preventDefault?.();
    const location = state.navigation.location;
    showContextMenuItems(
        contextMenu,
        shell,
        resolveMenuCoord(event?.clientX),
        resolveMenuCoord(event?.clientY),
        buildEmptyPaneContextMenu({
            actions: menuActions,
            canOpenTerminal: state.capabilities.canOpenTerminal,
            canPaste: clipboard ? clipboard.canPaste() : state.clipboard.entries.length > 0,
            canWrite: state.capabilities.canWrite,
            capabilities: state.capabilities,
            clipboard: clipboard ? undefined : state.clipboard,
            currentDirPath: location.kind === "directory" ? getLocationPath(location) : null,
            showHidden: state.config.showHidden,
        })
    );
}

/**
 * Opens the entry context menu, preloading Open With apps asynchronously when required and epoch-guarded.
 * @param {import("./file_browser_actions.js").ControllerActionsDeps} deps Controller action dependencies.
 * @param {import("./file_browser_menus.js").MenuActionHandlers} menuActions Bound menu handlers.
 * @param {string | null} entryPath Clicked or focused entry path.
 * @param {MouseEvent | { clientX?: number, clientY?: number, preventDefault?: () => void }} event Triggering event or anchor coordinates.
 */
export function openEntryContextMenuAction(deps, menuActions, entryPath, event) {
    const {
        clipboard = null, contextMenu = null, getSelected, isActiveOwner, lifecycleSignal, overlays,
        refreshInspectorApps, refreshInspectorPreview = null, shell, state, syncSelectionView,
    } = deps;
    if (
        !isActiveOwner() ||
        shell.isModalOpen?.() ||
        overlays.isModalOpen() ||
        typeof entryPath !== "string" ||
        entryPath.length === 0
    ) {
        return;
    }
    event?.preventDefault?.();
    const paneState = state.pane;
    const entry = findVisibleEntry(paneState, entryPath);
    if (!entry) {
        return;
    }
    const requestEpoch = state.entryMenuEpoch + 1;
    state.entryMenuEpoch = requestEpoch;
    if (!paneState.selection.selectedIds.has(entryPath)) {
        paneState.pendingFocusPath = null;
        state.ui.selection.selectSingle(paneState.selection, entryPath);
        setFocusPath(state.navigation, entryPath);
        syncSelectionView();
        if (typeof refreshInspectorPreview === "function") {
            void refreshInspectorPreview().then((previewChanged) => {
                if (previewChanged && !lifecycleSignal.aborted) {
                    syncSelectionView();
                }
            });
        }
    }
    const clientX = resolveMenuCoord(event?.clientX);
    const clientY = resolveMenuCoord(event?.clientY);
    const openMenuNow = () => {
        if (
            !paneState.selection.selectedIds.has(entryPath) ||
            overlays.isPopoverOpen() ||
            paneState.editingAddress
        ) {
            return;
        }
        const currentEntry = findVisibleEntry(paneState, entryPath);
        const selectedEntries = getSelected();
        if (!currentEntry || selectedEntries.length === 0) {
            return;
        }
        const currentLoc = state.navigation.location;
        const viewSearchQuery = getExplorerViewState(state.navigation).searchQuery.trim();
        const showRevealContainingFolder = Boolean(
            currentEntry.trashId === null &&
                (currentLoc.kind === "recents" ||
                    (currentLoc.kind === "directory" && viewSearchQuery.length > 0)) &&
                getParentPath(currentEntry.path, state.capabilities.mode) !== null
        );
        showContextMenuItems(
            contextMenu,
            shell,
            clientX,
            clientY,
            buildEntryContextMenu(currentEntry, {
                actions: menuActions,
                canPaste: clipboard ? clipboard.canPaste() : state.clipboard.entries.length > 0,
                capabilities: state.capabilities,
                clipboard: clipboard ? undefined : state.clipboard,
                isPinned: hasNormalizedPath(state.config.pinnedPaths, currentEntry.path, state.capabilities.mode),
                isTrashView: currentLoc.kind === "trash",
                openWithApps: paneState.openWithAppsPath === currentEntry.path ? paneState.openWithApps : [],
                selectedEntries,
                showRevealContainingFolder,
                useFileHandling: usesStratomiconFileHandling(currentEntry, state, shell),
            })
        );
    };

    const needsAppsRefresh =
        paneState.selection.selectedIds.size === 1 &&
        !entry.isDir &&
        state.navigation.location.kind !== "trash" &&
        state.capabilities.canOpenWith &&
        paneState.openWithAppsPath !== entryPath;
    if (!needsAppsRefresh) {
        openMenuNow();
        return;
    }
    contextMenu?.close?.();
    void refreshInspectorApps().then((changed) => {
        if (
            lifecycleSignal.aborted ||
            state.entryMenuEpoch !== requestEpoch ||
            !isActiveOwner() ||
            shell.isModalOpen?.() ||
            overlays.isModalOpen() ||
            overlays.isPopoverOpen() ||
            paneState.editingAddress ||
            !paneState.selection.selectedIds.has(entryPath)
        ) {
            return;
        }
        if (changed) {
            syncSelectionView();
        }
        openMenuNow();
    });
}

/**
 * Opens the sidebar `HOME` place context menu after verifying owner and modal guards.
 * @param {import("./file_browser_actions.js").ControllerActionsDeps} deps Controller action dependencies.
 * @param {import("./file_browser_menus.js").MenuActionHandlers} menuActions Bound menu handlers.
 * @param {string} placePath Sidebar place path.
 * @param {MouseEvent} event Triggering contextmenu event.
 */
export function openPlaceContextMenuAction(deps, menuActions, placePath, event) {
    const { contextMenu = null, isActiveOwner, overlays, shell, state } = deps;
    if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
        return;
    }
    const place = state.places.find((item) => item.path === placePath);
    if (!place) {
        return;
    }
    state.entryMenuEpoch += 1;
    event?.preventDefault?.();
    showContextMenuItems(
        contextMenu,
        shell,
        resolveMenuCoord(event?.clientX),
        resolveMenuCoord(event?.clientY),
        buildSidebarPlaceContextMenu(place, {
            actions: menuActions,
            canTrash: state.capabilities.canTrash,
            canWrite: state.capabilities.canWrite,
            capabilities: state.capabilities,
            isHome: place.kind === "home",
            isPinned: hasNormalizedPath(state.config.pinnedPaths, place.path, state.capabilities.mode),
        })
    );
}

/**
 * Toggles the Left panel footer Sort order popover anchored to `anchorElement`.
 * @param {import("./file_browser_actions.js").ControllerActionsDeps} deps Controller action dependencies.
 * @param {{ setFoldersFirst: (nextValue: boolean) => Promise<void>, setSortBy: (nextSort: string) => Promise<void>, toggleSortDirection: () => Promise<void> }} actions Bound sort actions.
 * @param {HTMLElement} anchorElement Triggering footer button.
 */
export function openSortPopoverAction(deps, actions, anchorElement) {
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
                onSelectSort: (nextSort) => { close(); void actions.setSortBy(nextSort); },
                onToggleFoldersFirst: () => { close(); void actions.setFoldersFirst(!state.config.foldersFirst); },
                onToggleSortDirection: () => { close(); void actions.toggleSortDirection(); },
                sortBy: state.config.sortBy,
                sortDirection: state.config.sortDirection,
            });
        },
        placement: "top",
    });
}

/**
 * Opens a system terminal in the sole selected folder or the active directory of this window.
 * @param {import("./file_browser_actions.js").ControllerActionsDeps} deps Controller action dependencies.
 * @param {import("./file_browser_menus.js").MenuActionHandlers} menuActions Bound menu handlers.
 */
export function openTerminalForPaneAction(deps, menuActions) {
    const { getSelected, state } = deps;
    if (!state.capabilities.canOpenTerminal) {
        return;
    }
    const selected = getSelected();
    if (selected.length === 1 && selected[0].isDir && selected[0].trashId === null && selected[0].path.length > 0) {
        menuActions.openTerminal(selected[0].path);
        return;
    }
    const loc = state.navigation.location;
    const directoryPath = loc.kind === "directory" ? getLocationPath(loc) : "";
    if (directoryPath.length > 0) {
        menuActions.openTerminal(directoryPath);
    }
}

/**
 * Builds clipboard handlers for context menus and keyboard shortcuts.
 * @param {MenuActionBuilderDeps} deps Controller services and mutation callbacks.
 * @returns {Pick<import("./file_browser_menus.js").MenuActionHandlers, "copyPath" | "copyToClipboard" | "cutToClipboard" | "paste" | "pasteIntoFolder">}
 */
function buildClipboardMenuHandlers(deps) {
    const { clipboard = null, fileOps, notifyStatus, state, syncSelectionView } = deps;
    const allowFolderCopy = () =>
        typeof state.capabilities.canCopyFolder === "boolean"
            ? state.capabilities.canCopyFolder
            : state.capabilities.mode !== "vault";
    return {
        copyPath: (entryOrEntries) => void fileOps.copyPath(entryOrEntries),
        copyToClipboard: (entries) => {
            if (clipboard) {
                void clipboard.copyEntries(entries);
                return;
            }
            if (!state.capabilities.canCopy) {
                return;
            }
            const copyable = entries.filter(
                (item) => Boolean(item) && item.trashId === null && (!item.isDir || allowFolderCopy())
            );
            if (copyable.length === 0) {
                return;
            }
            state.clipboard = { clipboardId: null, entries: [...copyable], mode: "copy", paths: [] };
            notifyStatus(`Copied ${copyable.length} item${copyable.length === 1 ? "" : "s"} to clipboard.`, "info");
            syncSelectionView();
        },
        cutToClipboard: (entries) => {
            if (clipboard) {
                void clipboard.cutEntries(entries);
                return;
            }
            if (!state.capabilities.canWrite) {
                return;
            }
            const cuttable = entries.filter(
                (item) => Boolean(item) && item.trashId === null && (!item.isDir || state.capabilities.canMoveFolder)
            );
            if (cuttable.length === 0) {
                return;
            }
            state.clipboard = {
                clipboardId: null,
                entries: [...cuttable],
                mode: "cut",
                paths: cuttable.map((item) => item.path),
            };
            notifyStatus(`Cut ${cuttable.length} item${cuttable.length === 1 ? "" : "s"}.`, "info");
            syncSelectionView();
        },
        paste: () => void (clipboard ? clipboard.pasteEntries() : fileOps.paste()),
        pasteIntoFolder: (targetDirectory) =>
            void (clipboard ? clipboard.pasteEntries(targetDirectory) : fileOps.paste(targetDirectory)),
    };
}

/**
 * Builds launch, new-window, reveal, and view-refresh handlers for context menus and shortcuts.
 * @param {MenuActionBuilderDeps} deps Controller services and mutation callbacks.
 * @returns {Pick<import("./file_browser_menus.js").MenuActionHandlers, "openContainingFolder" | "openEntry" | "openEntryExternally" | "openInNewWindow" | "openTerminal" | "previewEntry" | "refreshPane" | "revealInExplorer" | "toggleShowHidden">}
 */
function buildNavigationMenuHandlers(deps) {
    const {
        adapter, fileOps, handleOpenNewWindow, notifyStatus, refreshPane, setShowHidden, state,
    } = deps;
    return {
        openContainingFolder: (entry) => openContainingFolderAction(deps, entry),
        openEntry: (entry, appId) => void fileOps.openEntry(entry, appId),
        openEntryExternally: (entry) => void fileOps.openEntryExternally(entry),
        openInNewWindow: (path = null) => void handleOpenNewWindow(path),
        openTerminal: (directoryPath) =>
            void adapter.openTerminal(directoryPath).catch((error) => notifyStatus(formatPluginError(error), "error")),
        previewEntry: (entry) => fileOps.previewEntry(entry),
        refreshPane: () => void refreshPane(),
        revealInExplorer: (entry) =>
            void adapter.revealInExplorer(entry).catch((error) => notifyStatus(formatPluginError(error), "error")),
        toggleShowHidden: () => void setShowHidden(!state.config.showHidden),
    };
}

/**
 * Builds sidebar place and pin-synchronization menu handlers (`hidePlace`, `renamePlace`, `togglePin`, `trashPlace`).
 * @param {MenuActionBuilderDeps} deps Controller services and mutation callbacks.
 * @returns {Pick<import("./file_browser_menus.js").MenuActionHandlers, "hidePlace" | "renamePlace" | "togglePin" | "trashPlace">}
 */
function buildPlaceMenuHandlers(deps) {
    const {
        fileOps, handleHidePlace, handleTogglePin, lifecycleSignal, persistOption, refreshPlaces,
        state, syncSelectionView,
    } = deps;
    const syncPinAfterMutation = (previousPath, nextPath) =>
        syncPinnedPathMutation({
            lifecycleSignal, nextPath, persistOption, previousPath, refreshPlaces, state, syncSelectionView,
        });
    return {
        hidePlace: (path) => void handleHidePlace(path),
        renamePlace: (place) => {
            void fileOps
                .renameEntry(toPlaceFolderEntry(place))
                .then((renamedPath) =>
                    renamedPath && !lifecycleSignal.aborted ? syncPinAfterMutation(place.path, renamedPath) : undefined
                );
        },
        togglePin: (path) => void handleTogglePin(path),
        trashPlace: (place) => {
            void fileOps
                .trashEntries([toPlaceFolderEntry(place)], { preserveSelection: true })
                .then((trashed) =>
                    trashed && !lifecycleSignal.aborted ? syncPinAfterMutation(place.path, null) : undefined
                );
        },
    };
}

/**
 * Returns true when `paths` contains an entry matching `targetPath` under normalized comparison.
 * @param {ReadonlyArray<string>} paths Candidate path list.
 * @param {string} targetPath Path to match.
 * @param {"system" | "vault"} mode Path mode.
 * @returns {boolean}
 */
function hasNormalizedPath(paths, targetPath, mode) {
    const normalizedTarget = normalizePathCompareKey(targetPath, mode);
    for (const candidate of paths) {
        if (normalizePathCompareKey(candidate, mode) === normalizedTarget) {
            return true;
        }
    }
    return false;
}

/**
 * Navigates the window to the parent folder containing `entry` and focuses `entry.path`.
 * @param {MenuActionBuilderDeps} deps Controller services and mutation callbacks.
 * @param {import("./fs_adapter.js").ExplorerEntry | null | undefined} entry Target entry.
 */
function openContainingFolderAction(deps, entry) {
    const { navigatePane, state } = deps;
    if (!entry || entry.trashId !== null) {
        return;
    }
    const parentPath = getParentPath(entry.path, state.capabilities.mode);
    if (parentPath === null) {
        return;
    }
    void navigatePane(
        createExplorerLocation({ kind: "directory", path: parentPath }, state.capabilities.homeLabel),
        { focusPath: entry.path }
    );
}

/**
 * Normalizes a menu anchor coordinate to a finite number, defaulting to `0`.
 * @param {unknown} value Raw coordinate value.
 * @returns {number}
 */
function resolveMenuCoord(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Restores one or more selected Trash items via the adapter and refreshes the window.
 * @param {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   refreshAllPanes: () => Promise<void>,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} options Restore Trash options.
 */
function restoreSelectedTrashEntries(options) {
    const { adapter, entries, lifecycleSignal, notifyStatus, refreshAllPanes, state } = options;
    if (!state.capabilities.canTrash) {
        return;
    }
    const ids = entries.map((item) => item?.trashId ?? null).filter(Boolean);
    if (ids.length === 0) {
        return;
    }
    void adapter
        .restoreTrashEntries(ids)
        .then(async () => {
            if (lifecycleSignal.aborted) {
                return;
            }
            notifyStatus(`Restored ${ids.length} item${ids.length === 1 ? "" : "s"} from Trash.`, "success");
            await refreshAllPanes();
        })
        .catch(async (error) => {
            if (!lifecycleSignal.aborted) {
                notifyStatus(formatPluginError(error), "error");
                await refreshAllPanes();
            }
        });
}

/**
 * Updates or prunes `config.pinnedPaths` when a pinned sidebar folder is renamed or trashed.
 * @param {{
 *   lifecycleSignal: AbortSignal,
 *   nextPath: string | null,
 *   persistOption: (key: string, value: ConfigValue) => Promise<void>,
 *   previousPath: string,
 *   refreshPlaces: () => Promise<void>,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 *   syncSelectionView: () => void,
 * }} options Pin sync options.
 */
async function syncPinnedPathMutation(options) {
    const { lifecycleSignal, nextPath, persistOption, previousPath, refreshPlaces, state, syncSelectionView } =
        options;
    const mode = state.capabilities.mode;
    const normalizedTarget = normalizePathCompareKey(previousPath, mode);
    let changed = false;
    /** @type {Array<string>} */
    const updatedPins = [];
    /** @type {Set<string>} */
    const seenKeys = new Set();
    for (const pin of state.config.pinnedPaths) {
        const isMatch = normalizePathCompareKey(pin, mode) === normalizedTarget;
        if (isMatch) {
            changed = true;
        }
        const candidate = isMatch ? nextPath : pin;
        if (typeof candidate !== "string" || candidate.length === 0) {
            continue;
        }
        const candidateKey = normalizePathCompareKey(candidate, mode);
        if (seenKeys.has(candidateKey)) {
            changed = true;
            continue;
        }
        seenKeys.add(candidateKey);
        updatedPins.push(candidate);
    }
    if (!changed || lifecycleSignal.aborted) {
        return;
    }
    state.config.pinnedPaths = updatedPins;
    await persistOption(OPTION_PINNED_PATHS, updatedPins);
    if (lifecycleSignal.aborted) {
        return;
    }
    await refreshPlaces();
    if (!lifecycleSignal.aborted) {
        syncSelectionView();
    }
}

/**
 * Toggles the executable permission bit on a regular non-trashed file.
 * @param {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   entry: import("./fs_adapter.js").ExplorerEntry | null,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   refreshAllPanes: () => Promise<void>,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} options Executable toggle options.
 */
function toggleEntryExecutableFlag(options) {
    const { adapter, entry, lifecycleSignal, notifyStatus, refreshAllPanes, state } = options;
    if (!state.capabilities.canChmod || !entry || entry.isDir || entry.isSymlink || entry.trashId !== null) {
        return;
    }
    void adapter
        .setExecutable(entry.path, !entry.isExecutable)
        .then(() => (!lifecycleSignal.aborted ? refreshAllPanes() : undefined))
        .catch((error) => {
            if (!lifecycleSignal.aborted) {
                notifyStatus(formatPluginError(error), "error");
            }
        });
}

/**
 * Opens a floating context menu through the in-iframe controller, falling back to `shell.showContextMenu` if provided.
 * @param {import("./file_browser_context_menu.js").ExplorerContextMenuController | null | undefined} contextMenu Local in-iframe context menu controller.
 * @param {Partial<ShellPluginApi> | null | undefined} shell Optional host Shell API.
 * @param {number} clientX Pointer X coordinate.
 * @param {number} clientY Pointer Y coordinate.
 * @param {Array<ContextMenuItem>} items Menu item descriptors.
 */
function showContextMenuItems(contextMenu, shell, clientX, clientY, items) {
    if (contextMenu && typeof contextMenu.show === "function") {
        contextMenu.show({ clientX, clientY }, items);
        return;
    }
    shell?.showContextMenu?.(clientX, clientY, items);
}

/**
 * Builds a minimal directory entry for sidebar place Rename/Trash operations using the true basename.
 * @param {SystemPlaceEntry} place Sidebar place descriptor.
 * @returns {import("./fs_adapter.js").ExplorerEntry}
 */
function toPlaceFolderEntry(place) {
    return {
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
        name: extractLocationTitle({ kind: "directory", path: place.path }, place.label),
        originalPath: null,
        path: place.path,
        permissionsText: null,
        sizeBytes: 0,
        symlinkTarget: null,
        trashId: null,
    };
}

/**
 * @typedef {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   clipboard?: import("./file_browser_clipboard.js").ExplorerClipboardController | null,
 *   fileOps: import("./file_browser_ops.js").FileOperationsApi,
 *   handleHidePlace: (placePath: string) => Promise<void>,
 *   handleOpenNewWindow: (path?: string | null) => Promise<string | null>,
 *   handleTogglePin: (dirPath: string) => Promise<void>,
 *   lifecycleSignal: AbortSignal,
 *   navigatePane: (location: UiWorkspaceLocationInput, options?: { focusPath?: string | null }) => Promise<void>,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   persistOption: (key: string, value: ConfigValue) => Promise<void>,
 *   refreshAllPanes: () => Promise<void>,
 *   refreshPane: () => Promise<"aborted" | "error" | "ok">,
 *   refreshPlaces: () => Promise<void>,
 *   setShowHidden: (nextValue: boolean) => Promise<void>,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 *   syncSelectionView: () => void,
 * }} MenuActionBuilderDeps
 */
