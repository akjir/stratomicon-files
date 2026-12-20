// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Context-menu command handler builder and entry/empty-pane/sidebar-place/tab
 * context-menu openers delegated by `file_browser_actions.js`.
 */

import {
    buildEmptyPaneContextMenu,
    buildEntryContextMenu,
    buildSidebarPlaceContextMenu,
    buildTabContextMenu,
} from "./file_browser_menus.js";
import {
    createExplorerLocation,
    extractLocationTitle,
    formatPluginError,
    getLocationPath,
    normalizePathForCompare,
    OPTION_PINNED_PATHS,
    setTabFocusPath,
} from "./file_browser_model.js";
import { findVisibleEntry } from "./file_browser_state.js";

/**
 * Builds the `MenuActionHandlers` dispatch table shared across entry, empty-pane, sidebar-place,
 * and tab context menus as well as keyboard shortcuts.
 * @param {MenuActionBuilderDeps} deps Controller services and mutation callbacks.
 * @returns {import("./file_browser_menus.js").MenuActionHandlers}
 */
export function buildMenuActionHandlers(deps) {
    const {
        adapter,
        fileOps,
        handleCloseOtherTabs,
        handleCloseSplitPane,
        handleCloseTab,
        handleHidePlace,
        handleMoveTab,
        handleNewTab,
        handleTogglePin,
        handleToggleSplit,
        lifecycleSignal,
        navigatePane,
        notifyStatus,
        persistOption,
        refreshAllPanes,
        refreshPane,
        refreshPlaces,
        setShowHidden,
        state,
        syncSelectionView,
    } = deps;
    const { getOppositePaneId, getPane } = state.ui.splitWorkspace;

    const syncPinAfterMutation = (previousPath, nextPath) =>
        syncPinnedPathMutation({
            lifecycleSignal,
            nextPath,
            persistOption,
            previousPath,
            refreshPlaces,
            state,
            syncSelectionView,
        });

    return {
        closeOtherTabs: (paneId, tabId) => void handleCloseOtherTabs(paneId, tabId),
        closeSplitPane: (paneId) => void handleCloseSplitPane(paneId),
        closeTab: (paneId, tabId) => void handleCloseTab(paneId, tabId),
        compressEntries: (paneId, entries) => void fileOps.compressEntries(paneId, entries),
        copyPath: (entry) => void fileOps.copyPath(entry),
        copyToClipboard: (entries) => {
            if (!state.capabilities.canCopy) {
                return;
            }
            const copyable = entries.filter(
                (item) =>
                    Boolean(item) &&
                    item.trashId === null &&
                    !(state.capabilities.mode === "vault" && item.isDir)
            );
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
            const cuttable = entries.filter(
                (item) =>
                    Boolean(item) &&
                    item.trashId === null &&
                    (!item.isDir || state.capabilities.canMoveFolder)
            );
            if (cuttable.length === 0) {
                return;
            }
            state.clipboard = { entries: [...cuttable], mode: "cut" };
            notifyStatus(`Cut ${cuttable.length} item${cuttable.length === 1 ? "" : "s"}.`, "info");
            syncSelectionView(null);
        },
        deleteEntriesPermanently: (paneId, entries) => {
            const deletable = entries.filter((item) => Boolean(item) && item.trashId === null);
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
            void handleNewTab(
                state.workspace.focusedPaneId,
                createExplorerLocation({ kind: "directory", path }, state.capabilities.homeLabel)
            ),
        openInOppositePane: (path) => {
            const loc = createExplorerLocation({ kind: "directory", path }, state.capabilities.homeLabel);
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
        renamePlace: (place) => {
            void fileOps
                .renameEntry(state.workspace.focusedPaneId, toPlaceFolderEntry(place))
                .then((renamedPath) => {
                    if (renamedPath && !lifecycleSignal.aborted) {
                        return syncPinAfterMutation(place.path, renamedPath);
                    }
                    return undefined;
                });
        },
        restoreTrashEntries: (_paneId, entries) => {
            restoreSelectedTrashEntries({ adapter, entries, lifecycleSignal, notifyStatus, refreshAllPanes, state });
        },
        revealInExplorer: (entry) =>
            void adapter.revealInExplorer(entry).catch((err) => notifyStatus(formatPluginError(err), "error")),
        splitFromTab: (paneId, tabId) => {
            const tab = getPane(state.workspace, paneId)?.tabs.find((item) => item.id === tabId);
            void handleToggleSplit(tab?.location ?? null);
        },
        toggleExecutable: (_paneId, entry) => {
            toggleEntryExecutableFlag({ adapter, entry, lifecycleSignal, notifyStatus, refreshAllPanes, state });
        },
        togglePin: (path) => void handleTogglePin(path),
        toggleShowHidden: () => void setShowHidden(!state.config.showHidden),
        toggleSplit: () => void handleToggleSplit(),
        trashEntries: (paneId, entries) => {
            const trashable = entries.filter((item) => Boolean(item) && item.trashId === null);
            if (trashable.length > 0) {
                void fileOps.trashEntries(paneId, trashable);
            }
        },
        trashPlace: (place) => {
            void fileOps
                .trashEntries(state.workspace.focusedPaneId, [toPlaceFolderEntry(place)], {
                    preserveSelection: true,
                })
                .then((trashed) => {
                    if (trashed && !lifecycleSignal.aborted) {
                        return syncPinAfterMutation(place.path, null);
                    }
                    return undefined;
                });
        },
    };
}

/**
 * Opens the empty-pane background context menu after checking owner and modal guards.
 * @param {import("./file_browser_actions.js").ControllerActionsDeps} deps Controller action dependencies.
 * @param {import("./file_browser_menus.js").MenuActionHandlers} menuActions Bound menu handlers.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {MouseEvent} event Triggering contextmenu event.
 */
export function openEmptyContextMenuAction(deps, menuActions, paneId, event) {
    const { focusPane, isActiveOwner, overlays, shell, state } = deps;
    if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
        return;
    }
    state.entryMenuEpoch += 1;
    event.preventDefault();
    focusPane(paneId);
    const tab = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId);
    shell.showContextMenu(
        event.clientX ?? 0,
        event.clientY ?? 0,
        buildEmptyPaneContextMenu({
            actions: menuActions,
            canOpenTerminal: state.capabilities.canOpenTerminal,
            canPaste: state.clipboard.entries.length > 0,
            canWrite: state.capabilities.canWrite,
            capabilities: state.capabilities,
            clipboard: state.clipboard,
            currentDirPath: tab?.location.kind === "directory" ? getLocationPath(tab.location) : null,
            isSplit: state.workspace.split,
            paneId,
            showHidden: state.config.showHidden,
        })
    );
}

/**
 * Opens the entry context menu, preloading Open With apps asynchronously when required and epoch-guarded.
 * @param {import("./file_browser_actions.js").ControllerActionsDeps} deps Controller action dependencies.
 * @param {import("./file_browser_menus.js").MenuActionHandlers} menuActions Bound menu handlers.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {string | null} entryPath Clicked entry path.
 * @param {MouseEvent} event Triggering contextmenu event.
 */
export function openEntryContextMenuAction(deps, menuActions, paneId, entryPath, event) {
    const { focusPane, getSelected, isActiveOwner, lifecycleSignal, overlays, refreshInspectorApps, shell, state, syncSelectionView } =
        deps;
    if (
        !isActiveOwner() ||
        shell.isModalOpen?.() ||
        overlays.isModalOpen() ||
        typeof entryPath !== "string" ||
        entryPath.length === 0
    ) {
        return;
    }
    event.preventDefault();
    focusPane(paneId);
    const paneState = state.panes[paneId];
    const entry = findVisibleEntry(paneState, entryPath);
    if (!entry) {
        return;
    }
    const requestEpoch = state.entryMenuEpoch + 1;
    state.entryMenuEpoch = requestEpoch;
    if (!paneState.selection.selectedIds.has(entryPath)) {
        paneState.pendingFocusPath = null;
        state.ui.selection.selectSingle(paneState.selection, entryPath);
        setTabFocusPath(state.ui.splitWorkspace, state.workspace, paneId, entryPath);
        syncSelectionView(paneId);
    }
    const tab = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId);
    const clientX = event.clientX ?? 0;
    const clientY = event.clientY ?? 0;
    const openMenuNow = () => {
        const currentEntry = findVisibleEntry(paneState, entryPath);
        const selectedEntries = getSelected(paneId);
        if (!currentEntry || selectedEntries.length === 0) {
            return;
        }
        const currentTab = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId);
        shell.showContextMenu(
            clientX,
            clientY,
            buildEntryContextMenu(currentEntry, {
                actions: menuActions,
                canPaste: state.clipboard.entries.length > 0,
                capabilities: state.capabilities,
                clipboard: state.clipboard,
                isPinned: hasNormalizedPath(state.config.pinnedPaths, currentEntry.path, state.capabilities.mode),
                isSplit: state.workspace.split,
                isTrashView: currentTab?.location.kind === "trash",
                openWithApps: paneState.openWithAppsPath === currentEntry.path ? paneState.openWithApps : [],
                paneId,
                selectedEntries,
            })
        );
    };

    const needsAppsRefresh =
        !entry.isDir &&
        tab?.location.kind !== "trash" &&
        state.capabilities.canOpenWith &&
        paneState.openWithAppsPath !== entryPath;
    if (!needsAppsRefresh) {
        openMenuNow();
        return;
    }
    void refreshInspectorApps(paneId).then((changed) => {
        if (
            lifecycleSignal.aborted ||
            state.entryMenuEpoch !== requestEpoch ||
            !isActiveOwner() ||
            shell.isModalOpen?.() ||
            overlays.isModalOpen()
        ) {
            return;
        }
        if (changed) {
            syncSelectionView(paneId);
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
    const { isActiveOwner, overlays, shell, state } = deps;
    if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
        return;
    }
    const place = state.places.find((item) => item.path === placePath);
    if (!place) {
        return;
    }
    state.entryMenuEpoch += 1;
    event.preventDefault();
    shell.showContextMenu(
        event.clientX ?? 0,
        event.clientY ?? 0,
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
 * Opens the context menu for a workspace tab after checking active-owner and modal guards.
 * @param {{
 *   event: MouseEvent,
 *   isActiveOwner: () => boolean,
 *   menuActions: import("./file_browser_menus.js").MenuActionHandlers,
 *   overlays: UiOverlayService,
 *   paneId: ViewportPaneId,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 *   tabId: string,
 * }} options Tab menu trigger options.
 */
export function openTabContextMenuAction(options) {
    const { event, isActiveOwner, menuActions, overlays, paneId, shell, state, tabId } = options;
    if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
        return;
    }
    event?.preventDefault?.();
    state.entryMenuEpoch += 1;
    const pane = state.ui.splitWorkspace.getPane(state.workspace, paneId);
    shell.showContextMenu(
        event?.clientX ?? 0,
        event?.clientY ?? 0,
        buildTabContextMenu(paneId, tabId, {
            actions: menuActions,
            isSplit: state.workspace.split,
            tabCount: pane?.tabs.length ?? 0,
        })
    );
}

/**
 * Returns true when `paths` contains an entry matching `targetPath` under normalized comparison.
 * @param {ReadonlyArray<string>} paths Candidate path list.
 * @param {string} targetPath Path to match.
 * @param {"system" | "vault"} mode Path mode.
 * @returns {boolean}
 */
function hasNormalizedPath(paths, targetPath, mode) {
    const targetNorm = normalizePathForCompare(targetPath, mode);
    for (const candidate of paths) {
        if (normalizePathForCompare(candidate, mode) === targetNorm) {
            return true;
        }
    }
    return false;
}

/**
 * Restores one or more selected Trash items via the adapter and refreshes panes.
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
 *   syncSelectionView: (paneId?: ViewportPaneId | null) => void,
 * }} options Pin sync options.
 */
async function syncPinnedPathMutation(options) {
    const { lifecycleSignal, nextPath, persistOption, previousPath, refreshPlaces, state, syncSelectionView } =
        options;
    const mode = state.capabilities.mode;
    const targetNorm = normalizePathForCompare(previousPath, mode);
    let changed = false;
    /** @type {Array<string>} */
    const updatedPins = [];
    for (const pin of state.config.pinnedPaths) {
        if (normalizePathForCompare(pin, mode) === targetNorm) {
            changed = true;
            if (typeof nextPath === "string" && nextPath.length > 0) {
                updatedPins.push(nextPath);
            }
        } else {
            updatedPins.push(pin);
        }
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
        syncSelectionView(null);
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
 *   fileOps: import("./file_browser_ops.js").FileOperationsApi,
 *   handleCloseOtherTabs: (paneId: ViewportPaneId, keepTabId: string) => Promise<void>,
 *   handleCloseSplitPane: (paneId: ViewportPaneId) => Promise<void>,
 *   handleCloseTab: (paneId: ViewportPaneId, tabId: string) => Promise<void>,
 *   handleHidePlace: (placePath: string) => Promise<void>,
 *   handleMoveTab: (moveRequest: ShellTabMoveRequest) => Promise<void>,
 *   handleNewTab: (paneId: ViewportPaneId, location?: UiWorkspaceLocationInput | null) => Promise<void>,
 *   handleTogglePin: (dirPath: string) => Promise<void>,
 *   handleToggleSplit: (optionalRightLocation?: UiWorkspaceLocationInput | null) => Promise<void>,
 *   lifecycleSignal: AbortSignal,
 *   navigatePane: (paneId: ViewportPaneId, location: UiWorkspaceLocationInput) => Promise<void>,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   persistOption: (key: string, value: ConfigValue) => Promise<void>,
 *   refreshAllPanes: () => Promise<void>,
 *   refreshPane: (paneId: ViewportPaneId) => Promise<"aborted" | "error" | "ok">,
 *   refreshPlaces: () => Promise<void>,
 *   setShowHidden: (nextValue: boolean) => Promise<void>,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 *   syncSelectionView: (paneId?: ViewportPaneId | null) => void,
 * }} MenuActionBuilderDeps
 */
