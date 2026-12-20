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
    createExplorerLocation,
    expandHomeShorthand,
    extractLocationTitle,
    formatPluginError,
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
    OPTION_PINNED_PATHS,
    OPTION_SHOW_HIDDEN,
    OPTION_SORT_BY,
    OPTION_START_SPLIT,
    OPTION_VIEW_MODE,
    resolveImmediateChildPath,
    setTabFocusPath,
} from "./file_browser_model.js";
import { scrollPaneCursorIntoView } from "./file_browser_pane_view.js";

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
        renderPaneOnly,
        resolveViewMode,
        schedulePaneSearch,
        shell,
        state,
        syncAllViews,
        syncSelectionView,
    } = deps;
    const ui = state.ui;
    const uiDom = ui.dom;
    const { clearSelection, moveCursor, selectAll, selectRange, selectSingle, toggleItem } =
        ui.selection;
    const { getActiveTab, getOppositePaneId, getPane } = ui.splitWorkspace;

    const syncSelectionAndInspector = (paneId) => {
        syncSelectionView(paneId);
        void refreshInspectorApps(paneId).then((changed) => {
            if (changed && !lifecycleSignal.aborted) {
                syncSelectionView(paneId);
            }
        });
    };

    const syncPinnedPathMutation = async (previousPath, nextPath) => {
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
    };

    const syncAddressBarDom = (paneId, editing) => {
        const refs = state.panes[paneId].refs;
        if (!refs) {
            return;
        }
        refs.breadcrumbs.hidden = editing;
        refs.addressInput.hidden = !editing;
    };

    const refreshExpandedListsIfNeeded = (paneId) => {
        const targets = paneId ? [paneId] : /** @type {Array<ViewportPaneId>} */ (["left", "right"]);
        for (const targetPaneId of targets) {
            if (targetPaneId === "right" && !state.workspace.split) {
                continue;
            }
            const tab = getActiveTab(state.workspace, targetPaneId);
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
    };

    /** @type {import("./file_browser_menus.js").MenuActionHandlers} */
    const menuActions = {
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
            const loc = createExplorerLocation(
                { kind: "directory", path },
                state.capabilities.homeLabel
            );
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
                        return syncPinnedPathMutation(place.path, renamedPath);
                    }
                    return undefined;
                });
        },
        restoreTrashEntries: (_paneId, entries) => {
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
                .catch(async (err) => {
                    if (!lifecycleSignal.aborted) {
                        notifyStatus(formatPluginError(err), "error");
                        await refreshAllPanes();
                    }
                });
        },
        revealInExplorer: (entry) =>
            void adapter.revealInExplorer(entry).catch((err) => notifyStatus(formatPluginError(err), "error")),
        splitFromTab: (paneId, tabId) => {
            const tab = getPane(state.workspace, paneId)?.tabs.find((item) => item.id === tabId);
            void handleToggleSplit(tab?.location ?? null);
        },
        toggleExecutable: (_paneId, entry) => {
            if (
                !state.capabilities.canChmod ||
                !entry ||
                entry.isDir ||
                entry.isSymlink ||
                entry.trashId !== null
            ) {
                return;
            }
            void adapter
                .setExecutable(entry.path, !entry.isExecutable)
                .then(() => {
                    if (!lifecycleSignal.aborted) {
                        return refreshAllPanes();
                    }
                    return undefined;
                })
                .catch((err) => {
                    if (!lifecycleSignal.aborted) {
                        notifyStatus(formatPluginError(err), "error");
                    }
                });
        },
        togglePin: (path) => void handleTogglePin(path),
        toggleShowHidden: () => void actions.setShowHidden(!state.config.showHidden),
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
                        return syncPinnedPathMutation(place.path, null);
                    }
                    return undefined;
                });
        },
    };

    const openTabContextMenu = (paneId, tabId, event) => {
        if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
            return;
        }
        event?.preventDefault?.();
        state.entryMenuEpoch += 1;
        const pane = getPane(state.workspace, paneId);
        shell.showContextMenu(
            event?.clientX ?? 0,
            event?.clientY ?? 0,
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
            syncAddressBarDom(paneId, false);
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
        commitAddressBar(paneId, rawValue) {
            if (!state.panes[paneId].editingAddress) {
                return;
            }
            state.panes[paneId].editingAddress = false;
            const tab = getActiveTab(state.workspace, paneId);
            const trimmed = String(rawValue ?? "").trim();
            if (trimmed.length === 0 && tab && tab.location.kind !== "directory") {
                syncAddressBarDom(paneId, false);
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
                syncAddressBarDom(paneId, false);
                return;
            }
            if (
                tab?.location.kind === "directory" &&
                normalizePathForCompare(getLocationPath(tab.location), state.capabilities.mode) ===
                    normalizePathForCompare(resolvedPath, state.capabilities.mode)
            ) {
                syncAddressBarDom(paneId, false);
                return;
            }
            syncAddressBarDom(paneId, false);
            void navigatePane(
                paneId,
                createExplorerLocation({ kind: "directory", path: resolvedPath }, state.capabilities.homeLabel)
            );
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
            const parent = getParentPath(getLocationPath(tab.location), state.capabilities.mode);
            if (parent !== null) {
                void navigatePane(
                    paneId,
                    createExplorerLocation({ kind: "directory", path: parent }, state.capabilities.homeLabel)
                );
            }
        },
        handleDrop(dropPayload) {
            const { items, mode, sourceZone, target } = dropPayload;
            const sourcePaneId =
                sourceZone === "right" ? "right" : sourceZone === "left" ? "left" : null;
            if (!sourcePaneId) {
                return;
            }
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
                uiDom.readBoundingRect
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
            syncAddressBarDom(paneId, true);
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
        openEmptyContextMenu(paneId, event) {
            if (!isActiveOwner() || shell.isModalOpen?.() || overlays.isModalOpen()) {
                return;
            }
            state.entryMenuEpoch += 1;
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
                    capabilities: state.capabilities,
                    clipboard: state.clipboard,
                    currentDirPath:
                        tab?.location.kind === "directory" ? getLocationPath(tab.location) : null,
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
            if (typeof entryPath !== "string" || entryPath.length === 0) {
                return;
            }
            event.preventDefault();
            focusPane(paneId);
            const paneState = state.panes[paneId];
            const row = paneState.visibleRows.find((item) => item.entry.path === entryPath);
            if (!row) {
                return;
            }
            const requestEpoch = state.entryMenuEpoch + 1;
            state.entryMenuEpoch = requestEpoch;
            if (!paneState.selection.selectedIds.has(entryPath)) {
                paneState.pendingFocusPath = null;
                selectSingle(paneState.selection, entryPath);
                setTabFocusPath(ui.splitWorkspace, state.workspace, paneId, entryPath);
                syncSelectionView(paneId);
            }
            const tab = getActiveTab(state.workspace, paneId);
            const clientX = event.clientX ?? 0;
            const clientY = event.clientY ?? 0;
            const openMenuNow = () => {
                const currentRow = paneState.visibleRows.find((item) => item.entry.path === entryPath);
                const selectedEntries = getSelected(paneId);
                if (!currentRow || selectedEntries.length === 0) {
                    return;
                }
                const currentTab = getActiveTab(state.workspace, paneId);
                shell.showContextMenu(
                    clientX,
                    clientY,
                    buildEntryContextMenu(currentRow.entry, {
                        actions: menuActions,
                        canPaste: state.clipboard.entries.length > 0,
                        capabilities: state.capabilities,
                        clipboard: state.clipboard,
                        isPinned: hasNormalizedPath(state.config.pinnedPaths, currentRow.entry.path, state.capabilities.mode),
                        isSplit: state.workspace.split,
                        isTrashView: currentTab?.location.kind === "trash",
                        openWithApps:
                            paneState.openWithAppsPath === currentRow.entry.path ? paneState.openWithApps : [],
                        paneId,
                        selectedEntries,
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
        },
        openPlaceContextMenu(placePath, event) {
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
                    renderSortPopoverContent(documentObject, ui, container, {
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
            paneState.pendingFocusPath = null;
            selectAll(paneState.selection, paneState.visibleRows.map((row) => row.entry.path));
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
            const visibleIds = paneState.visibleRows.map((row) => row.entry.path);
            if (modifiers.shiftKey) {
                selectRange(paneState.selection, visibleIds, entryPath, Boolean(modifiers.ctrlKey));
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
            if (lifecycleSignal.aborted) {
                return;
            }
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
                getExplorerTabState(tab).searchQuery = String(nextQuery ?? "");
                schedulePaneSearch(paneId);
            }
        },
        setShowHidden: async (nextValue) => {
            state.config.showHidden = Boolean(nextValue);
            await persistOption(OPTION_SHOW_HIDDEN, state.config.showHidden);
            if (!lifecycleSignal.aborted) {
                await refreshAllPanes();
            }
        },
        setSortBy: async (nextSort) => {
            state.config.sortBy = normalizeSortField(nextSort);
            await persistOption(OPTION_SORT_BY, state.config.sortBy);
            if (lifecycleSignal.aborted) {
                return;
            }
            rebuildAllRows();
            syncAllViews();
        },
        setStartSplit: async (nextValue) => {
            state.config.startSplit = Boolean(nextValue);
            await persistOption(OPTION_START_SPLIT, state.config.startSplit);
            if (!lifecycleSignal.aborted) {
                syncSelectionView(null);
            }
        },
        setViewMode: async (nextMode, paneId = null) => {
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
            refreshExpandedListsIfNeeded(paneId);
        },
        switchFocusedPane() {
            if (state.workspace.split) {
                focusPane(getOppositePaneId(state.workspace.focusedPaneId));
            }
        },
        toggleExpandFolder(paneId, dirPath) {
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
        },
        toggleSearch(paneId, forceOpen = null) {
            const tab = getActiveTab(state.workspace, paneId);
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
        },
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
 * Checks whether `(x, y)` lies inside a positive-area bounding rect.
 * @param {{ bottom: number, height: number, left: number, right: number, top: number, width: number } | null} rect Rect.
 * @param {number} x Viewport X coordinate.
 * @param {number} y Viewport Y coordinate.
 * @returns {boolean}
 */
function isPointInPositiveRect(rect, x, y) {
    return Boolean(
        rect &&
            rect.width > 0 &&
            rect.height > 0 &&
            x >= rect.left &&
            x <= rect.right &&
            y >= rect.top &&
            y <= rect.bottom
    );
}

/**
 * Resolves a hovered `[data-sf-drop-dir]` path inside `refs` for external OS file drops,
 * clipping scrollable body items to the visible scroll container rect.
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
    const columnsList = /** @type {HTMLElement | null} */ (
        refs.contentHost?.querySelector?.(".sf-columns-list") ?? null
    );
    const clipContainer = columnsList ?? refs.body ?? null;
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
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 *   syncAllViews: () => void,
 *   syncSelectionView: (paneId?: ViewportPaneId | null) => void,
 * }} ControllerActionsDeps
 */
