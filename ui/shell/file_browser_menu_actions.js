// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Context-menu command handler builder and entry/empty-pane/sidebar-place/sort-popover
 * openers delegated by `file_browser_actions.js`.
 */

import {
    OPTION_PINNED_PATHS,
    RIGHT_DRAWER_VIEW_ID,
    supportsFolderCopy,
} from "../domain/file_browser_constants.js";
import { formatPluginError } from "../domain/file_browser_formatters.js";
import {
    buildEmptyPaneContextMenuContext,
    buildEntryContextMenuContext,
    buildSidebarPlaceContextMenuContext,
} from "../domain/file_browser_menu_policy.js";
import { createExplorerLocation, getExplorerViewState } from "../domain/file_browser_model.js";
import {
    extractLocationTitle,
    getLocationPath,
    getParentPath,
    normalizePathCompareKey,
} from "../domain/file_browser_paths.js";
import { findVisibleEntry, usesStratomiconFileHandling } from "../domain/file_browser_state.js";
import { setFocusPath } from "../domain/file_browser_workspace.js";
import { renderSortPopoverContent } from "../views/file_browser_chrome_view.js";
import {
    buildEmptyPaneContextMenu,
    buildEntryContextMenu,
    buildSidebarPlaceContextMenu,
} from "../views/file_browser_menus.js";
import {
    captureContextMenuTrigger,
    dismissOpenContextMenu,
    resolveMenuCoord,
    showContextMenuItems,
} from "./file_browser_menu_dispatch.js";

/**
 * Builds the `MenuActionHandlers` dispatch table shared across entry, empty-pane, and sidebar-place
 * context menus as well as keyboard shortcuts.
 * @param {MenuActionBuilderDeps} deps Controller services and mutation callbacks.
 * @returns {import("../views/file_browser_menus.js").MenuActionHandlers}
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
 * @param {import("../views/file_browser_menus.js").MenuActionHandlers} menuActions Bound menu handlers.
 * @param {MouseEvent | { clientX?: number, clientY?: number, preventDefault?: () => void }} event Triggering event or anchor coordinates.
 */
export function openEmptyContextMenuAction(deps, menuActions, event) {
    const { clipboard = null, contextMenu = null, isActiveOwner, lifecycleSignal, overlays, shell, state } = deps;
    if (
        !isActiveOwner() ||
        shell.isModalOpen?.() ||
        overlays.isModalOpen() ||
        overlays.isPopoverOpen?.() ||
        state.pane.editingAddress
    ) {
        return;
    }
    const requestEpoch = state.entryMenuEpoch + 1;
    state.entryMenuEpoch = requestEpoch;
    event?.preventDefault?.();
    const location = state.navigation.location;
    const trigger = captureContextMenuTrigger(event);
    showContextMenuItems({
        clientX: resolveMenuCoord(event?.clientX),
        clientY: resolveMenuCoord(event?.clientY),
        context: buildEmptyPaneContextMenuContext({
            canWrite: state.capabilities.canWrite,
            locationKind: location.kind,
            mode: state.capabilities.mode,
            showHidden: state.config.showHidden,
        }),
        contextMenu,
        isActiveOwner,
        items: buildEmptyPaneContextMenu({
            actions: menuActions,
            canOpenTerminal: state.capabilities.canOpenTerminal,
            canPaste: clipboard ? clipboard.canPaste() : state.clipboard.entries.length > 0,
            canWrite: state.capabilities.canWrite,
            capabilities: state.capabilities,
            clipboard: clipboard ? undefined : state.clipboard,
            currentDirPath: location.kind === "directory" ? getLocationPath(location) : null,
            showHidden: state.config.showHidden,
        }),
        lifecycleSignal,
        requestEpoch,
        shell,
        state,
        trigger,
    });
}

/**
 * Opens the entry context menu, preloading Open With apps asynchronously when required and epoch-guarded.
 * @param {import("./file_browser_actions.js").ControllerActionsDeps} deps Controller action dependencies.
 * @param {import("../views/file_browser_menus.js").MenuActionHandlers} menuActions Bound menu handlers.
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
        overlays.isPopoverOpen?.() ||
        state.pane.editingAddress ||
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
    const trigger = captureContextMenuTrigger(event);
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
        const isPinned = hasNormalizedPath(state.config.pinnedPaths, currentEntry.path, state.capabilities.mode);
        const isTrashView = currentLoc.kind === "trash";
        showContextMenuItems({
            clientX,
            clientY,
            context: buildEntryContextMenuContext(currentEntry, {
                activeVaultPath: state.activeVaultPath,
                isPinned,
                isTrashView,
                mode: state.capabilities.mode,
                selectedEntries,
            }),
            contextMenu,
            isActiveOwner,
            items: buildEntryContextMenu(currentEntry, {
                actions: menuActions,
                canCompressInLocation: currentLoc.kind === "directory",
                canPaste: clipboard ? clipboard.canPaste() : state.clipboard.entries.length > 0,
                capabilities: state.capabilities,
                clipboard: clipboard ? undefined : state.clipboard,
                isPinned,
                isTrashView,
                openWithApps: paneState.openWithAppsPath === currentEntry.path ? paneState.openWithApps : [],
                selectedEntries,
                showRevealContainingFolder,
                useFileHandling: usesStratomiconFileHandling(currentEntry, state, shell),
            }),
            lifecycleSignal,
            requestEpoch,
            shell,
            state,
            trigger,
        });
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
    dismissOpenContextMenu(contextMenu, shell, state);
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
 * @param {import("../views/file_browser_menus.js").MenuActionHandlers} menuActions Bound menu handlers.
 * @param {string} placePath Sidebar place path.
 * @param {MouseEvent} event Triggering contextmenu event.
 */
export function openPlaceContextMenuAction(deps, menuActions, placePath, event) {
    const { contextMenu = null, isActiveOwner, lifecycleSignal, overlays, shell, state } = deps;
    if (
        !isActiveOwner() ||
        shell.isModalOpen?.() ||
        overlays.isModalOpen() ||
        overlays.isPopoverOpen?.() ||
        state.pane.editingAddress
    ) {
        return;
    }
    const place = state.places.find((item) => item.path === placePath);
    if (!place) {
        return;
    }
    const requestEpoch = state.entryMenuEpoch + 1;
    state.entryMenuEpoch = requestEpoch;
    event?.preventDefault?.();
    const isHome = place.kind === "home";
    const isPinned = hasNormalizedPath(state.config.pinnedPaths, place.path, state.capabilities.mode);
    const trigger = captureContextMenuTrigger(event);
    showContextMenuItems({
        clientX: resolveMenuCoord(event?.clientX),
        clientY: resolveMenuCoord(event?.clientY),
        context: buildSidebarPlaceContextMenuContext(place, { isHome, isPinned }),
        contextMenu,
        isActiveOwner,
        items: buildSidebarPlaceContextMenu(place, {
            actions: menuActions,
            canTrash: state.capabilities.canTrash,
            canWrite: state.capabilities.canWrite,
            capabilities: state.capabilities,
            isHome,
            isPinned,
        }),
        lifecycleSignal,
        requestEpoch,
        shell,
        state,
        trigger,
    });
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
 * @param {import("../views/file_browser_menus.js").MenuActionHandlers} menuActions Bound menu handlers.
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
 * @returns {Pick<import("../views/file_browser_menus.js").MenuActionHandlers, "copyPath" | "copyToClipboard" | "cutToClipboard" | "paste" | "pasteIntoFolder">}
 */
function buildClipboardMenuHandlers(deps) {
    const { clipboard = null, fileOps } = deps;
    return {
        copyPath: (entryOrEntries) => void fileOps.copyPath(entryOrEntries),
        copyToClipboard: (entries) => {
            if (clipboard) {
                void clipboard.copyEntries(entries);
                return;
            }
            writeLegacyLocalClipboard(deps, entries, "copy");
        },
        cutToClipboard: (entries) => {
            if (clipboard) {
                void clipboard.cutEntries(entries);
                return;
            }
            writeLegacyLocalClipboard(deps, entries, "cut");
        },
        paste: () => void (clipboard ? clipboard.pasteEntries() : fileOps.paste()),
        pasteIntoFolder: (targetDirectory) =>
            void (clipboard ? clipboard.pasteEntries(targetDirectory) : fileOps.paste(targetDirectory)),
    };
}

/**
 * Builds launch, new-window, reveal, details-drawer, and view-refresh handlers for context menus and shortcuts.
 * @param {MenuActionBuilderDeps} deps Controller services and mutation callbacks.
 * @returns {Pick<import("../views/file_browser_menus.js").MenuActionHandlers, "openContainingFolder" | "openDetailsInspector" | "openEntry" | "openEntryExternally" | "openInNewWindow" | "openTerminal" | "previewEntry" | "refreshPane" | "revealInExplorer" | "toggleShowHidden">}
 */
function buildNavigationMenuHandlers(deps) {
    const {
        adapter, fileOps, handleOpenNewWindow, notifyStatus, refreshPane, setShowHidden, state,
    } = deps;
    return {
        openContainingFolder: (entry) => openContainingFolderAction(deps, entry),
        openDetailsInspector: () => {
            state.windowShell?.setDrawerOpen?.("right", true);
            state.windowShell?.activateDrawerView?.("right", RIGHT_DRAWER_VIEW_ID);
        },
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
 * @returns {Pick<import("../views/file_browser_menus.js").MenuActionHandlers, "hidePlace" | "renamePlace" | "togglePin" | "trashPlace">}
 */
function buildPlaceMenuHandlers(deps) {
    const {
        fileOps, handleHidePlace, handleTogglePin, lifecycleSignal, persistOption, refreshPlaces,
        reprojectPlaces = null, state, syncSelectionView,
    } = deps;
    const syncPinAfterMutation = (previousPath, nextPath) =>
        syncPinnedPathMutation({
            lifecycleSignal, nextPath, persistOption, previousPath, refreshPlaces, reprojectPlaces,
            state, syncSelectionView,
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
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry | null | undefined} entry Target entry.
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
 * Restores one or more selected Trash items via the adapter and refreshes the window.
 * @param {{
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   entries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   refreshAllPanes: () => Promise<void>,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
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
 *   persistOption: (key: string, value: SettingsValue) => Promise<void>,
 *   previousPath: string,
 *   refreshPlaces: (options?: { useCachedRaw?: boolean }) => Promise<void>,
 *   reprojectPlaces?: (() => boolean) | null,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 *   syncSelectionView: () => void,
 * }} options Pin sync options.
 */
async function syncPinnedPathMutation(options) {
    const {
        lifecycleSignal, nextPath, persistOption, previousPath, refreshPlaces, reprojectPlaces = null,
        state, syncSelectionView,
    } = options;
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
    const persistPromise = persistOption(OPTION_PINNED_PATHS, updatedPins);
    const reprojected = typeof reprojectPlaces === "function" ? Boolean(reprojectPlaces()) : false;
    if (!reprojected) {
        await refreshPlaces({ useCachedRaw: true });
    }
    if (!lifecycleSignal.aborted) {
        syncSelectionView();
    }
    await persistPromise;
}

/**
 * Toggles the executable permission bit on a regular non-trashed file.
 * @param {{
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   entry: import("../adapters/fs_adapter.js").ExplorerEntry | null,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   refreshAllPanes: () => Promise<void>,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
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
 * Builds a minimal directory entry for sidebar place Rename/Trash operations using the true basename.
 * @param {SystemPlaceEntry} place Sidebar place descriptor.
 * @returns {import("../adapters/fs_adapter.js").ExplorerEntry}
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
 * Populates local `state.clipboard` when `buildMenuActionHandlers` runs without a unified clipboard controller.
 * @param {MenuActionBuilderDeps} deps Controller services and mutation callbacks.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 * @param {"copy" | "cut"} mode Clipboard mode.
 */
function writeLegacyLocalClipboard(deps, entries, mode) {
    const { notifyStatus, state, syncSelectionView } = deps;
    const isCut = mode === "cut";
    if (isCut ? !state.capabilities.canWrite : !state.capabilities.canCopy) {
        return;
    }
    const allowDir = isCut ? state.capabilities.canMoveFolder : supportsFolderCopy(state.capabilities);
    const eligible = entries.filter((item) => Boolean(item) && item.trashId === null && (!item.isDir || allowDir));
    if (eligible.length === 0) {
        return;
    }
    state.clipboard = {
        clipboardId: null,
        entries: [...eligible],
        mode,
        paths: isCut ? eligible.map((item) => item.path) : [],
    };
    const countLabel = `${eligible.length} item${eligible.length === 1 ? "" : "s"}`;
    notifyStatus(isCut ? `Cut ${countLabel}.` : `Copied ${countLabel} to clipboard.`, "info");
    syncSelectionView();
}

/**
 * @typedef {{
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   clipboard?: import("../ops/file_browser_clipboard.js").ExplorerClipboardController | null,
 *   fileOps: import("../ops/file_browser_ops.js").FileOperationsApi,
 *   handleHidePlace: (placePath: string) => Promise<void>,
 *   handleOpenNewWindow: (path?: string | null) => Promise<string | null>,
 *   handleTogglePin: (dirPath: string) => Promise<void>,
 *   lifecycleSignal: AbortSignal,
 *   navigatePane: (location: UiWorkspaceLocationInput, options?: { focusPath?: string | null }) => Promise<void>,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   persistOption: (key: string, value: SettingsValue) => Promise<void>,
 *   refreshAllPanes: () => Promise<void>,
 *   refreshPane: () => Promise<"aborted" | "error" | "ok">,
 *   refreshPlaces: (options?: { useCachedRaw?: boolean }) => Promise<void>,
 *   reprojectPlaces?: (() => boolean) | null,
 *   setShowHidden: (nextValue: boolean) => Promise<void>,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 *   syncSelectionView: () => void,
 * }} MenuActionBuilderDeps
 */
