// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Directory, expanded-tree, debounced search, inspector Open With app, and OS watch loader
 * delegated by `file_browser_controller.js`.
 */

import {
    createExplorerLocation,
    extractLocationTitle,
    formatPluginError,
    getExplorerTabState,
    getLocationPath,
    getParentPath,
    matchesSearchFilter,
    normalizePathForCompare,
    parseSearchQuery,
    resolveImmediateChildPath,
    setTabFocusPath,
    sortEntries,
} from "./file_browser_model.js";
import { scrollPaneCursorIntoView } from "./file_browser_pane_view.js";

const FS_EVENT_DEBOUNCE_MS = 50;
const MAX_SUBTREE_CONCURRENCY = 6;
const MAX_TREE_DEPTH = 8;
const REFRESH_DEBOUNCE_MS = 60;
const SEARCH_DEBOUNCE_MS = 80;

/**
 * Creates the async loading and watch coordinator bound to explorer state and FS adapter.
 * @param {PaneLoaderDeps} deps Loader dependencies.
 * @returns {PaneLoaderApi}
 */
export function createPaneLoader(deps) {
    const {
        adapter,
        getSelected,
        isActiveOwner,
        isInitialized,
        lifecycleSignal,
        logWarning,
        notifyStatus,
        renderPaneOnly,
        resolveViewMode,
        state,
        syncSelectionView,
    } = deps;
    const { clearSelection, reconcileSelection, selectSingle } = state.ui.selection;
    const { getActiveTab } = state.ui.splitWorkspace;

    const isPaneStale = (paneId, expectedEpoch) =>
        lifecycleSignal.aborted ||
        (expectedEpoch !== null && state.panes[paneId].refreshEpoch !== expectedEpoch) ||
        (paneId === "right" && !state.workspace.split);

    const cancelPaneSearchJob = (paneId) => {
        const paneState = state.panes[paneId];
        if (paneState.searchTimerId !== null) {
            clearTimeout(paneState.searchTimerId);
            paneState.searchTimerId = null;
        }
        if (paneState.activeSearchJobId !== null) {
            const jobId = paneState.activeSearchJobId;
            paneState.activeSearchJobId = null;
            void adapter.cancelJob(jobId).catch(() => {});
        }
    };

    const syncDirectoryWatch = async (paneId, location, expectedEpoch = null) => {
        const paneState = state.panes[paneId];
        const locationPath = getLocationPath(location);
        const wantsWatch =
            location.kind === "directory" &&
            state.capabilities.canWatch &&
            !isPaneStale(paneId, expectedEpoch);
        if (wantsWatch && paneState.watchId !== null && paneState.watchedPath === locationPath) {
            return;
        }
        if (paneState.watchId !== null) {
            const oldWatch = paneState.watchId;
            paneState.watchId = null;
            paneState.watchedPath = null;
            await adapter.unwatchDirectory(oldWatch).catch(() => {});
        }
        if (!wantsWatch || isPaneStale(paneId, expectedEpoch) || paneState.watchId !== null) {
            return;
        }
        const nextWatchId = await adapter.watchDirectory(locationPath).catch(() => null);
        if (!nextWatchId) {
            return;
        }
        if (!isPaneStale(paneId, expectedEpoch) && paneState.watchId === null) {
            paneState.watchId = nextWatchId;
            paneState.watchedPath = locationPath;
        } else {
            await adapter.unwatchDirectory(nextWatchId).catch(() => {});
        }
    };

    const refreshPlaces = async () => {
        if (lifecycleSignal.aborted) {
            return;
        }
        const epoch = state.placesEpoch + 1;
        state.placesEpoch = epoch;
        try {
            const rawPlaces = await adapter.listPlaces();
            if (lifecycleSignal.aborted || state.placesEpoch !== epoch) {
                return;
            }
            state.places = buildVisiblePlaces(rawPlaces, state.config, state.capabilities);
        } catch (error) {
            logWarning("files.places_failed", error);
        }
    };

    /**
     * Loads Open With apps for the single selected file and returns true when cached app state changed.
     * @param {ViewportPaneId} paneId Target pane.
     * @returns {Promise<boolean>}
     */
    const refreshInspectorApps = async (paneId) => {
        const paneState = state.panes[paneId];
        const selected = getSelected(paneId);
        if (
            selected.length !== 1 ||
            selected[0].isDir ||
            selected[0].trashId !== null ||
            !state.capabilities.canOpenWith
        ) {
            const hadState =
                paneState.openWithApps.length > 0 ||
                paneState.openWithAppsPath !== null ||
                paneState.selectedOpenWithAppId !== null;
            paneState.openWithAppsEpoch += 1;
            paneState.openWithApps = [];
            paneState.openWithAppsPath = null;
            paneState.selectedOpenWithAppId = null;
            return hadState;
        }
        const targetPath = selected[0].path;
        if (paneState.openWithAppsPath === targetPath) {
            return false;
        }
        const previousApps = paneState.openWithApps;
        const previousPath = paneState.openWithAppsPath;
        const epoch = paneState.openWithAppsEpoch + 1;
        paneState.openWithAppsEpoch = epoch;
        paneState.openWithApps = [];
        paneState.openWithAppsPath = null;
        paneState.selectedOpenWithAppId = null;
        const apps = await adapter.listOpenWithApps(targetPath).catch(() => []);
        const currentSelected = getSelected(paneId);
        if (
            lifecycleSignal.aborted ||
            paneState.openWithAppsEpoch !== epoch ||
            (paneId === "right" && !state.workspace.split) ||
            currentSelected.length !== 1 ||
            currentSelected[0].path !== targetPath
        ) {
            return false;
        }
        paneState.openWithApps = apps;
        paneState.openWithAppsPath = targetPath;
        return previousPath !== targetPath || !areAppListsEqual(previousApps, apps);
    };

    const loadSingleSubtree = async (paneId, paneState, tabState, dirPath, expectedEpoch) => {
        if (isPaneStale(paneId, expectedEpoch)) {
            return;
        }
        try {
            const sub = await adapter.listDirectory(dirPath, {
                includeHidden: state.config.showHidden,
            });
            if (isPaneStale(paneId, expectedEpoch)) {
                return;
            }
            paneState.expandedChildren.set(dirPath, sub.entries);
        } catch {
            if (!isPaneStale(paneId, expectedEpoch)) {
                tabState.expandedDirs.delete(dirPath);
            }
        }
    };

    const loadExpandedSubtrees = async (paneId, paneState, tab, expectedEpoch) => {
        paneState.expandedChildren.clear();
        const tabState = getExplorerTabState(tab);
        if (
            tab.location.kind !== "directory" ||
            tabState.searchQuery.trim().length > 0 ||
            resolveViewMode(paneId) !== "list" ||
            tabState.expandedDirs.size === 0
        ) {
            return;
        }
        const activeDirs = collectReachableExpandedDirs(tab, state.capabilities);
        for (let offset = 0; offset < activeDirs.length; offset += MAX_SUBTREE_CONCURRENCY) {
            if (isPaneStale(paneId, expectedEpoch)) {
                return;
            }
            const chunk = activeDirs.slice(offset, offset + MAX_SUBTREE_CONCURRENCY);
            await Promise.all(
                chunk.map((dirPath) => loadSingleSubtree(paneId, paneState, tabState, dirPath, expectedEpoch))
            );
        }
    };

    const rebuildVisibleRows = (paneId) => {
        const paneState = state.panes[paneId];
        const tab = getActiveTab(state.workspace, paneId);
        if (!tab) {
            paneState.visibleRows = [];
            return;
        }
        const tabState = getExplorerTabState(tab);
        const sortOptions = {
            foldersFirst: state.config.foldersFirst,
            sortBy: state.config.sortBy,
        };
        const sortedRoot = sortEntries(paneState.entries, sortOptions);
        const allowTree =
            resolveViewMode(paneId) === "list" &&
            tab.location.kind === "directory" &&
            tabState.searchQuery.trim().length === 0;
        const rows = [];
        for (const entry of sortedRoot) {
            const expanded = allowTree && entry.isDir && tabState.expandedDirs.has(entry.path);
            rows.push({ depth: 0, entry, expanded });
            if (expanded) {
                appendExpandedDescendants(
                    paneState.expandedChildren,
                    tabState.expandedDirs,
                    entry.path,
                    1,
                    sortOptions,
                    rows
                );
            }
        }
        paneState.visibleRows = rows;
        reconcileSelection(
            paneState.selection,
            rows.map((row) => row.entry.path)
        );
    };

    const rebuildAllRows = () => {
        rebuildVisibleRows("left");
        if (state.workspace.split) {
            rebuildVisibleRows("right");
        }
    };

    /**
     * Fetches and renders `paneId`, returning `"ok"`, `"error"`, or `"aborted"`.
     * @param {ViewportPaneId} paneId Target pane.
     * @returns {Promise<"aborted" | "error" | "ok">}
     */
    const refreshPane = async (paneId) => {
        if (!isInitialized() || isPaneStale(paneId, null)) {
            return "aborted";
        }
        const tab = getActiveTab(state.workspace, paneId);
        if (!tab) {
            return "aborted";
        }
        const paneState = state.panes[paneId];
        if (paneState.searchTimerId !== null) {
            clearTimeout(paneState.searchTimerId);
            paneState.searchTimerId = null;
        }
        const epoch = paneState.refreshEpoch + 1;
        paneState.refreshEpoch = epoch;
        const tabState = getExplorerTabState(tab);
        const isSearch = tab.location.kind === "directory" && tabState.searchQuery.trim().length > 0;
        const searchJobId = isSearch ? `sf-search-${paneId}-${epoch}` : null;
        if (paneState.activeSearchJobId !== null && paneState.activeSearchJobId !== searchJobId) {
            const previousJobId = paneState.activeSearchJobId;
            paneState.activeSearchJobId = null;
            void adapter.cancelJob(previousJobId).catch(() => {});
        }
        if (searchJobId !== null) {
            paneState.activeSearchJobId = searchJobId;
        }
        try {
            const fetched = await fetchTabEntries(adapter, tab, state.config.showHidden, searchJobId);
            if (isPaneStale(paneId, epoch)) {
                return "aborted";
            }
            paneState.entries = fetched.entries;
            paneState.truncated = fetched.truncated;
            await loadExpandedSubtrees(paneId, paneState, tab, epoch);
            if (isPaneStale(paneId, epoch)) {
                return "aborted";
            }
            rebuildVisibleRows(paneId);
            const focusedTarget = applyPendingFocusPath(paneState, selectSingle);
            if (focusedTarget !== null) {
                setTabFocusPath(state.ui.splitWorkspace, state.workspace, paneId, focusedTarget);
            }
            renderPaneOnly(paneId);
            if (focusedTarget !== null) {
                scrollPaneCursorIntoView(paneState.refs, focusedTarget);
            }
            const [appsChanged] = await Promise.all([
                refreshInspectorApps(paneId),
                syncDirectoryWatch(paneId, tab.location, epoch),
            ]);
            if (isPaneStale(paneId, epoch)) {
                return "aborted";
            }
            if (appsChanged) {
                syncSelectionView(paneId);
            }
            return "ok";
        } catch (error) {
            if (!isPaneStale(paneId, epoch) && !isJobCancelledError(error)) {
                notifyStatus(formatPluginError(error), "error");
                return "error";
            }
            return "aborted";
        } finally {
            if (searchJobId !== null && paneState.activeSearchJobId === searchJobId) {
                paneState.activeSearchJobId = null;
            }
        }
    };

    const refreshAllPanes = async () => {
        if (lifecycleSignal.aborted) {
            return;
        }
        await refreshPlaces();
        if (lifecycleSignal.aborted) {
            return;
        }
        const tasks = [refreshPane("left")];
        if (state.workspace.split) {
            tasks.push(refreshPane("right"));
        }
        await Promise.all(tasks);
    };

    const schedulePaneSearch = (paneId) => {
        cancelPaneSearchJob(paneId);
        if (lifecycleSignal.aborted) {
            return;
        }
        state.panes[paneId].searchTimerId = setTimeout(() => {
            state.panes[paneId].searchTimerId = null;
            void refreshPane(paneId);
        }, SEARCH_DEBOUNCE_MS);
    };

    const scheduleRefresh = () => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (!isActiveOwner()) {
            state.dirtyWhileInactive = true;
            return;
        }
        if (state.refreshTimerId !== null) {
            return;
        }
        state.refreshTimerId = setTimeout(() => {
            state.refreshTimerId = null;
            if (!isActiveOwner()) {
                state.dirtyWhileInactive = true;
                return;
            }
            void refreshAllPanes();
        }, REFRESH_DEBOUNCE_MS);
    };

    const handleFsChangedEvent = (rawEnvelope) => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (!isActiveOwner()) {
            state.dirtyWhileInactive = true;
            return;
        }
        const envelope = /** @type {{ event?: { watchId?: string } } | null} */ (rawEnvelope);
        const watchId = typeof envelope?.event?.watchId === "string" ? envelope.event.watchId : null;
        if (!watchId) {
            scheduleRefresh();
            return;
        }
        for (const paneId of /** @type {Array<ViewportPaneId>} */ (["left", "right"])) {
            const paneState = state.panes[paneId];
            if (paneState.watchId === watchId && paneState.fsRefreshTimerId === null) {
                paneState.fsRefreshTimerId = setTimeout(() => {
                    paneState.fsRefreshTimerId = null;
                    if (!isActiveOwner()) {
                        state.dirtyWhileInactive = true;
                        return;
                    }
                    void refreshPane(paneId);
                }, FS_EVENT_DEBOUNCE_MS);
            }
        }
    };

    const releaseRightPaneResources = async () => {
        const rightState = state.panes.right;
        rightState.refreshEpoch += 1;
        rightState.openWithAppsEpoch += 1;
        cancelPaneSearchJob("right");
        if (rightState.fsRefreshTimerId !== null) {
            clearTimeout(rightState.fsRefreshTimerId);
            rightState.fsRefreshTimerId = null;
        }
        rightState.editingAddress = false;
        rightState.entries = [];
        rightState.visibleRows = [];
        rightState.expandedChildren.clear();
        rightState.openWithApps = [];
        rightState.openWithAppsPath = null;
        rightState.pendingFocusPath = null;
        rightState.selectedOpenWithAppId = null;
        rightState.truncated = false;
        clearSelection(rightState.selection);
        await syncDirectoryWatch("right", createExplorerLocation({ kind: "recents" }));
    };

    const disposeWatches = async () => {
        /** @type {Array<string>} */
        const watchIds = [];
        for (const paneId of /** @type {Array<ViewportPaneId>} */ (["left", "right"])) {
            cancelPaneSearchJob(paneId);
            const paneState = state.panes[paneId];
            paneState.refreshEpoch += 1;
            paneState.openWithAppsEpoch += 1;
            if (paneState.watchId !== null) {
                watchIds.push(paneState.watchId);
                paneState.watchId = null;
                paneState.watchedPath = null;
            }
        }
        if (watchIds.length > 0) {
            await Promise.all(watchIds.map((watchId) => adapter.unwatchDirectory(watchId).catch(() => {})));
        }
    };

    return {
        cancelPaneSearchJob,
        disposeWatches,
        handleFsChangedEvent,
        rebuildAllRows,
        rebuildVisibleRows,
        refreshAllPanes,
        refreshInspectorApps,
        refreshPane,
        refreshPlaces,
        releaseRightPaneResources,
        schedulePaneSearch,
        scheduleRefresh,
    };
}

/**
 * Recursively appends sorted expanded inline folder children into `rows` up to `MAX_TREE_DEPTH`.
 * @param {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>} childrenMap Preloaded child map.
 * @param {Set<string>} expandedDirs Expanded folder paths.
 * @param {string} parentPath Parent folder path.
 * @param {number} depth Nesting depth.
 * @param {{ foldersFirst: boolean, sortBy: string }} sortOptions Active sort criteria.
 * @param {Array<import("./file_browser_pane_view.js").VisiblePaneRow>} rows Destination row list.
 */
function appendExpandedDescendants(childrenMap, expandedDirs, parentPath, depth, sortOptions, rows) {
    if (depth > MAX_TREE_DEPTH) {
        return;
    }
    const rawChildren = childrenMap.get(parentPath);
    if (!rawChildren || rawChildren.length === 0) {
        return;
    }
    const sortedChildren = sortEntries(rawChildren, sortOptions);
    for (const child of sortedChildren) {
        const expanded = child.isDir && expandedDirs.has(child.path);
        rows.push({ depth, entry: child, expanded });
        if (expanded) {
            appendExpandedDescendants(childrenMap, expandedDirs, child.path, depth + 1, sortOptions, rows);
        }
    }
}

/**
 * Consumes `paneState.pendingFocusPath` after visible rows rebuild and selects it if present.
 * @param {import("./file_browser_controller.js").PaneRuntimeState} paneState Mutable pane state.
 * @param {StratomiconUiSelectionApi["selectSingle"]} selectSingle Host selection helper.
 * @returns {string | null}
 */
function applyPendingFocusPath(paneState, selectSingle) {
    const targetPath = paneState.pendingFocusPath;
    if (targetPath === null) {
        return null;
    }
    paneState.pendingFocusPath = null;
    const matchedRow = paneState.visibleRows.find((row) => row.entry.path === targetPath);
    if (!matchedRow) {
        return null;
    }
    selectSingle(paneState.selection, matchedRow.entry.path);
    return matchedRow.entry.path;
}

/**
 * Compares two Open With app arrays by ID, display name, and default flag.
 * @param {ReadonlyArray<SystemAppInfo>} first First app list.
 * @param {ReadonlyArray<SystemAppInfo>} second Second app list.
 * @returns {boolean}
 */
function areAppListsEqual(first, second) {
    if (first.length !== second.length) {
        return false;
    }
    for (let index = 0; index < first.length; index += 1) {
        if (
            first[index].id !== second[index].id ||
            first[index].name !== second[index].name ||
            Boolean(first[index].isDefault) !== Boolean(second[index].isDefault)
        ) {
            return false;
        }
    }
    return true;
}

/**
 * Combines host places with user-pinned folders while filtering hidden places.
 * @param {ReadonlyArray<SystemPlaceEntry>} rawPlaces Places from host adapter.
 * @param {import("./file_browser_model.js").NormalizedPluginConfig} config Normalized plugin config.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {Array<SystemPlaceEntry>}
 */
function buildVisiblePlaces(rawPlaces, config, capabilities) {
    const hiddenSet = new Set(
        config.hiddenPlaces.map((item) => normalizePathForCompare(item, capabilities.mode))
    );
    const visible = rawPlaces.filter(
        (place) => place.kind === "home" || !hiddenSet.has(normalizePathForCompare(place.path, capabilities.mode))
    );
    const seenPaths = new Set(
        visible.map((place) => normalizePathForCompare(place.path, capabilities.mode))
    );
    for (const pinnedPath of config.pinnedPaths) {
        const normalizedPin = normalizePathForCompare(pinnedPath, capabilities.mode);
        if (!seenPaths.has(normalizedPin)) {
            seenPaths.add(normalizedPin);
            visible.push({
                icon: "pin",
                id: `pinned:${pinnedPath}`,
                kind: "pinned",
                label: extractLocationTitle({ path: pinnedPath }, capabilities.homeLabel),
                path: pinnedPath,
            });
        }
    }
    return visible;
}

/**
 * Prunes out-of-tree expanded paths and returns only currently reachable expanded directories.
 * @param {UiWorkspaceTab} tab Active tab.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {Array<string>}
 */
function collectReachableExpandedDirs(tab, capabilities) {
    const tabState = getExplorerTabState(tab);
    const locationPath = getLocationPath(tab.location);
    const rootNorm = normalizePathForCompare(locationPath, capabilities.mode);
    const expandedNormSet = new Set();
    const validCandidates = [];
    for (const dirPath of [...tabState.expandedDirs]) {
        const isDescendant =
            resolveImmediateChildPath(dirPath, locationPath, capabilities.mode, capabilities.pathSeparator) !==
            null;
        if (!isDescendant) {
            tabState.expandedDirs.delete(dirPath);
            continue;
        }
        expandedNormSet.add(normalizePathForCompare(dirPath, capabilities.mode));
        validCandidates.push(dirPath);
    }
    return validCandidates.filter((dirPath) =>
        isAncestryExpanded(dirPath, rootNorm, expandedNormSet, capabilities.mode)
    );
}

/**
 * Fetches entries for `tab` depending on whether it shows a directory, Recents, Trash, or Search.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {UiWorkspaceTab} tab Active tab.
 * @param {boolean} includeHidden Whether hidden entries remain visible.
 * @param {string | null} searchJobId Optional active search job identifier for cancellation.
 * @returns {Promise<{ entries: Array<import("./fs_adapter.js").ExplorerEntry>, truncated: boolean }>}
 */
async function fetchTabEntries(adapter, tab, includeHidden, searchJobId) {
    const tabState = getExplorerTabState(tab);
    const locationPath = getLocationPath(tab.location);
    const trimmedQuery = tabState.searchQuery.trim();
    if (tab.location.kind === "recents") {
        const recents = await adapter.listRecents();
        if (trimmedQuery.length === 0) {
            return { entries: recents, truncated: false };
        }
        const parsed = parseSearchQuery(trimmedQuery);
        return { entries: recents.filter((entry) => matchesSearchFilter(entry, parsed)), truncated: false };
    }
    if (tab.location.kind === "trash") {
        const trashed = await adapter.listTrash();
        if (trimmedQuery.length === 0) {
            return { entries: trashed, truncated: false };
        }
        const parsed = parseSearchQuery(trimmedQuery);
        return { entries: trashed.filter((entry) => matchesSearchFilter(entry, parsed)), truncated: false };
    }
    if (trimmedQuery.length > 0) {
        const options = searchJobId ? { includeHidden, jobId: searchJobId } : { includeHidden };
        return {
            entries: await adapter.searchDirectory(locationPath, trimmedQuery, options),
            truncated: false,
        };
    }
    const listing = await adapter.listDirectory(locationPath, { includeHidden });
    return { entries: listing.entries, truncated: Boolean(listing.truncated) };
}

/**
 * Returns true when every intermediate directory between `dirPath` and `rootNorm` is expanded.
 * @param {string} dirPath Candidate expanded directory path.
 * @param {string} rootNorm Normalized pane root directory path.
 * @param {Set<string>} expandedNormSet Normalized set of expanded directory paths.
 * @param {"system" | "vault"} mode Path mode.
 * @returns {boolean}
 */
function isAncestryExpanded(dirPath, rootNorm, expandedNormSet, mode) {
    let current = getParentPath(dirPath, mode);
    let steps = 0;
    while (current !== null && steps < MAX_TREE_DEPTH + 2) {
        const currentNorm = normalizePathForCompare(current, mode);
        if (currentNorm === rootNorm) {
            return true;
        }
        if (!expandedNormSet.has(currentNorm)) {
            return false;
        }
        current = getParentPath(current, mode);
        steps += 1;
    }
    return false;
}

/**
 * Returns true when `error` represents an expected cooperative job cancellation.
 * @param {unknown} error Caught error value.
 * @returns {boolean}
 */
function isJobCancelledError(error) {
    if (!error || typeof error !== "object") {
        return false;
    }
    const record = /** @type {Record<string, unknown>} */ (error);
    return record.code === "system_fs_job_cancelled";
}

/**
 * @typedef {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   getSelected: (paneId: ViewportPaneId) => Array<import("./fs_adapter.js").ExplorerEntry>,
 *   isActiveOwner: () => boolean,
 *   isInitialized: () => boolean,
 *   lifecycleSignal: AbortSignal,
 *   logWarning: (eventName: string, error: unknown) => void,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   renderPaneOnly: (paneId: ViewportPaneId) => void,
 *   resolveViewMode: (paneId: ViewportPaneId) => "columns" | "grid" | "list",
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 *   syncSelectionView: (paneId?: ViewportPaneId | null) => void,
 * }} PaneLoaderDeps
 */

/**
 * @typedef {{
 *   cancelPaneSearchJob: (paneId: ViewportPaneId) => void,
 *   disposeWatches: () => Promise<void>,
 *   handleFsChangedEvent: (envelope: unknown) => void,
 *   rebuildAllRows: () => void,
 *   rebuildVisibleRows: (paneId: ViewportPaneId) => void,
 *   refreshAllPanes: () => Promise<void>,
 *   refreshInspectorApps: (paneId: ViewportPaneId) => Promise<boolean>,
 *   refreshPane: (paneId: ViewportPaneId) => Promise<"aborted" | "error" | "ok">,
 *   refreshPlaces: () => Promise<void>,
 *   releaseRightPaneResources: () => Promise<void>,
 *   schedulePaneSearch: (paneId: ViewportPaneId) => void,
 *   scheduleRefresh: () => void,
 * }} PaneLoaderApi
 */
