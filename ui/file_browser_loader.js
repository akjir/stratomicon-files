// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Directory, expanded-tree, debounced search, inspector Open With app, and OS watch loader
 * delegated by `file_browser_controller.js`.
 */

import {
    createExplorerLocation, extractLocationTitle, formatPluginError, getExplorerTabState,
    getLocationPath, getParentPath, matchesSearchFilter, normalizePathForCompare,
    parseSearchQuery, resolveImmediateChildPath, setTabFocusPath, sortEntries,
} from "./file_browser_model.js";
import { isPathCompatibleWithMode } from "./file_browser_navigation_helpers.js";
import { scrollPaneCursorIntoView } from "./file_browser_pane_view.js";
import { findVisibleEntry, indexVisibleRows, resetPaneRuntimeState } from "./file_browser_state.js";

const FS_EVENT_DEBOUNCE_MS = 50;
const MAX_SUBTREE_CONCURRENCY = 6;
const MAX_TREE_DEPTH = 8;
const REFRESH_DEBOUNCE_MS = 60;
const SEARCH_DEBOUNCE_MS = 80;
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:\//;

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

    /** @type {PaneLoaderRuntime} */
    const runtime = {
        adapter,
        getActiveTab,
        getSelected,
        lifecycleSignal,
        logWarning,
        reconcileSelection,
        resolveViewMode,
        state,
    };

    const isPaneStale = (paneId, expectedEpoch) =>
        isPaneOperationStale(state, lifecycleSignal, paneId, expectedEpoch);
    const cancelPaneSearchJob = (paneId) => cancelSearchJobForPane(adapter, state.panes[paneId]);
    const syncDirectoryWatch = (paneId, location, expectedEpoch = null) =>
        syncDirectoryWatchForPane(runtime, paneId, location, expectedEpoch);
    const refreshPlaces = () => refreshPlacesList(runtime);
    const refreshInspectorApps = (paneId) => refreshPaneInspectorApps(runtime, paneId);
    const rebuildVisibleRows = (paneId) => rebuildPaneVisibleRows(runtime, paneId);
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
        clearPaneSearchTimer(paneState);
        const epoch = paneState.refreshEpoch + 1;
        paneState.refreshEpoch = epoch;
        const tabState = getExplorerTabState(tab);
        const isSearch = tab.location.kind === "directory" && tabState.searchQuery.trim().length > 0;
        const searchJobId = isSearch ? `sf-search-${paneId}-${epoch}` : null;
        replaceActiveSearchJob(adapter, paneState, searchJobId);
        try {
            const fetched = await fetchTabEntries(adapter, tab, state.config.showHidden, searchJobId);
            if (isPaneStale(paneId, epoch)) {
                return "aborted";
            }
            paneState.entries = fetched.entries;
            paneState.truncated = fetched.truncated;
            await loadPaneExpandedSubtrees(runtime, paneId, paneState, tab, epoch);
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
                refreshInspectorApps(paneId), syncDirectoryWatch(paneId, tab.location, epoch),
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

    const runScheduledPaneRefresh = (paneId) => {
        state.panes[paneId].fsRefreshTimerId = null;
        if (!isActiveOwner()) {
            state.dirtyWhileInactive = true;
            return;
        }
        void refreshPane(paneId);
    };

    const schedulePaneFsRefresh = (paneState, paneId) => {
        if (paneState.fsRefreshTimerId === null) {
            paneState.fsRefreshTimerId = setTimeout(() => runScheduledPaneRefresh(paneId), FS_EVENT_DEBOUNCE_MS);
        }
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
        if (state.panes.left.watchId === watchId) {
            schedulePaneFsRefresh(state.panes.left, "left");
        }
        if (state.panes.right.watchId === watchId) {
            schedulePaneFsRefresh(state.panes.right, "right");
        }
    };

    const releaseRightPaneResources = async () => {
        const rightState = state.panes.right;
        cancelPaneSearchJob("right");
        resetPaneRuntimeState(rightState, clearSelection);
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
 * @param {{ foldersFirst: boolean, sortBy: string, sortDirection?: "asc" | "desc" }} sortOptions Active sort criteria.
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
        const expanded = depth < MAX_TREE_DEPTH && child.isDir && expandedDirs.has(child.path);
        rows.push({ depth, entry: child, expanded });
        if (expanded) {
            appendExpandedDescendants(childrenMap, expandedDirs, child.path, depth + 1, sortOptions, rows);
        }
    }
}

/**
 * Consumes `paneState.pendingFocusPath` after visible rows rebuild and selects it in `O(1)` if present.
 * @param {import("./file_browser_state.js").PaneRuntimeState} paneState Mutable pane state.
 * @param {StratomiconUiSelectionApi["selectSingle"]} selectSingle Host selection helper.
 * @returns {string | null}
 */
function applyPendingFocusPath(paneState, selectSingle) {
    const targetPath = paneState.pendingFocusPath;
    if (targetPath === null) {
        return null;
    }
    paneState.pendingFocusPath = null;
    const matchedEntry = findVisibleEntry(paneState, targetPath);
    if (!matchedEntry) {
        return null;
    }
    selectSingle(paneState.selection, matchedEntry.path);
    return matchedEntry.path;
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
    const hiddenSet = new Set(config.hiddenPlaces.map((item) => normalizeCompareKey(item, capabilities.mode)));
    const visible = rawPlaces.filter(
        (place) => place.kind === "home" || !hiddenSet.has(normalizeCompareKey(place.path, capabilities.mode))
    );
    const seenPinnedPaths = new Set();
    for (const pinnedPath of config.pinnedPaths) {
        if (!isPathCompatibleWithMode(pinnedPath, capabilities.mode)) {
            continue;
        }
        const normalizedPin = normalizeCompareKey(pinnedPath, capabilities.mode);
        if (!seenPinnedPaths.has(normalizedPin)) {
            seenPinnedPaths.add(normalizedPin);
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
 * Cancels any pending search timer and active host search job for `paneState`.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {import("./file_browser_state.js").PaneRuntimeState} paneState Mutable pane runtime state.
 */
function cancelSearchJobForPane(adapter, paneState) {
    clearPaneSearchTimer(paneState);
    if (paneState.activeSearchJobId !== null) {
        const jobId = paneState.activeSearchJobId;
        paneState.activeSearchJobId = null;
        void adapter.cancelJob(jobId).catch(() => {});
    }
}

/**
 * Clears any pending search debounce timer on `paneState`.
 * @param {import("./file_browser_state.js").PaneRuntimeState} paneState Mutable pane runtime state.
 */
function clearPaneSearchTimer(paneState) {
    if (paneState.searchTimerId !== null) {
        clearTimeout(paneState.searchTimerId);
        paneState.searchTimerId = null;
    }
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
    const rootNorm = normalizeCompareKey(locationPath, capabilities.mode);
    const expandedNormSet = new Set();
    const validCandidates = [];
    for (const dirPath of [...tabState.expandedDirs]) {
        const isDescendant =
            resolveImmediateChildPath(dirPath, locationPath, capabilities.mode, capabilities.pathSeparator) !== null;
        if (!isDescendant) {
            tabState.expandedDirs.delete(dirPath);
            continue;
        }
        expandedNormSet.add(normalizeCompareKey(dirPath, capabilities.mode));
        validCandidates.push(dirPath);
    }
    return validCandidates.filter((dirPath) => isAncestryExpanded(dirPath, rootNorm, expandedNormSet, capabilities.mode));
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
        return { entries: filterSpecialViewEntries(await adapter.listRecents(), trimmedQuery), truncated: false };
    }
    if (tab.location.kind === "trash") {
        return { entries: filterSpecialViewEntries(await adapter.listTrash(), trimmedQuery), truncated: false };
    }
    if (trimmedQuery.length > 0) {
        const options = searchJobId ? { includeHidden, jobId: searchJobId } : { includeHidden };
        return { entries: await adapter.searchDirectory(locationPath, trimmedQuery, options), truncated: false };
    }
    const listing = await adapter.listDirectory(locationPath, { includeHidden });
    return { entries: listing.entries, truncated: Boolean(listing.truncated) };
}

/**
 * Filters a Recents or Trash entry list against `trimmedQuery` when non-empty.
 * @param {Array<import("./fs_adapter.js").ExplorerEntry>} entries Raw view entries.
 * @param {string} trimmedQuery Trimmed inline search query.
 * @returns {Array<import("./fs_adapter.js").ExplorerEntry>}
 */
function filterSpecialViewEntries(entries, trimmedQuery) {
    if (trimmedQuery.length === 0) {
        return entries;
    }
    const parsed = parseSearchQuery(trimmedQuery);
    return entries.filter((entry) => matchesSearchFilter(entry, parsed));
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
    while (current !== null && steps < MAX_TREE_DEPTH) {
        const currentNorm = normalizeCompareKey(current, mode);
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
 * Returns true when an async pane load/watch operation is aborted, superseded, or targets a closed right pane.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {AbortSignal} lifecycleSignal Lifecycle abort signal.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {number | null} expectedEpoch Expected pane refresh epoch (`null` to skip epoch check).
 * @returns {boolean}
 */
function isPaneOperationStale(state, lifecycleSignal, paneId, expectedEpoch) {
    return (
        lifecycleSignal.aborted ||
        (expectedEpoch !== null && state.panes[paneId].refreshEpoch !== expectedEpoch) ||
        (paneId === "right" && !state.workspace.split)
    );
}

/**
 * Loads expanded inline-tree subtrees in bounded chunks of `MAX_SUBTREE_CONCURRENCY`.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {import("./file_browser_state.js").PaneRuntimeState} paneState Mutable pane state.
 * @param {UiWorkspaceTab} tab Active tab.
 * @param {number} expectedEpoch Active refresh epoch.
 */
async function loadPaneExpandedSubtrees(runtime, paneId, paneState, tab, expectedEpoch) {
    const { lifecycleSignal, resolveViewMode, state } = runtime;
    paneState.expandedChildren.clear();
    const tabState = getExplorerTabState(tab);
    if (
        tab.location.kind !== "directory" || tabState.searchQuery.trim().length > 0 ||
        resolveViewMode(paneId) !== "list" || tabState.expandedDirs.size === 0
    ) {
        return;
    }
    const activeDirs = collectReachableExpandedDirs(tab, state.capabilities);
    for (let offset = 0; offset < activeDirs.length; offset += MAX_SUBTREE_CONCURRENCY) {
        if (isPaneOperationStale(state, lifecycleSignal, paneId, expectedEpoch)) {
            return;
        }
        const chunk = activeDirs.slice(offset, offset + MAX_SUBTREE_CONCURRENCY);
        await Promise.all(chunk.map((dirPath) => loadSingleSubtree(runtime, paneId, paneState, tabState, dirPath, expectedEpoch)));
    }
}

/**
 * Fetches children for one expanded directory node, pruning `tabState.expandedDirs` on failure.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {import("./file_browser_state.js").PaneRuntimeState} paneState Mutable pane state.
 * @param {import("./file_browser_model.js").ExplorerTabState} tabState Active tab state.
 * @param {string} dirPath Directory path to fetch.
 * @param {number} expectedEpoch Active refresh epoch.
 */
async function loadSingleSubtree(runtime, paneId, paneState, tabState, dirPath, expectedEpoch) {
    const { adapter, lifecycleSignal, state } = runtime;
    if (isPaneOperationStale(state, lifecycleSignal, paneId, expectedEpoch)) {
        return;
    }
    try {
        const sub = await adapter.listDirectory(dirPath, { includeHidden: state.config.showHidden });
        if (isPaneOperationStale(state, lifecycleSignal, paneId, expectedEpoch)) {
            return;
        }
        paneState.expandedChildren.set(dirPath, sub.entries);
    } catch {
        if (!isPaneOperationStale(state, lifecycleSignal, paneId, expectedEpoch)) {
            tabState.expandedDirs.delete(dirPath);
        }
    }
}

/**
 * Normalizes a path for equality checks, folding Windows drive paths case-insensitively.
 * @param {string} rawPath Candidate path.
 * @param {"system" | "vault"} mode Path mode.
 * @returns {string}
 */
function normalizeCompareKey(rawPath, mode) {
    const normalized = normalizePathForCompare(rawPath, mode);
    return mode === "system" && WINDOWS_DRIVE_PREFIX_PATTERN.test(normalized)
        ? normalized.toLowerCase()
        : normalized;
}

/**
 * Sorts pane entries, flattens expanded tree rows, rebuilds `O(1)` row indexes, and reconciles selection.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 */
function rebuildPaneVisibleRows(runtime, paneId) {
    const { getActiveTab, reconcileSelection, resolveViewMode, state } = runtime;
    const paneState = state.panes[paneId];
    const tab = getActiveTab(state.workspace, paneId);
    if (!tab) {
        indexVisibleRows(paneState, []);
        return;
    }
    const tabState = getExplorerTabState(tab);
    const sortOptions = {
        foldersFirst: state.config.foldersFirst, sortBy: state.config.sortBy, sortDirection: state.config.sortDirection,
    };
    const sortedRoot = sortEntries(paneState.entries, sortOptions);
    const allowTree =
        resolveViewMode(paneId) === "list" && tab.location.kind === "directory" && tabState.searchQuery.trim().length === 0;
    const rows = [];
    for (const entry of sortedRoot) {
        const expanded = allowTree && entry.isDir && tabState.expandedDirs.has(entry.path);
        rows.push({ depth: 0, entry, expanded });
        if (expanded) {
            appendExpandedDescendants(paneState.expandedChildren, tabState.expandedDirs, entry.path, 1, sortOptions, rows);
        }
    }
    const rowIds = indexVisibleRows(paneState, rows);
    reconcileSelection(paneState.selection, rowIds);
}

/**
 * Loads Open With apps for the single selected file and returns true when cached app state changed.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @returns {Promise<boolean>}
 */
async function refreshPaneInspectorApps(runtime, paneId) {
    const { adapter, getSelected, lifecycleSignal, state } = runtime;
    const paneState = state.panes[paneId];
    const selected = getSelected(paneId);
    if (selected.length !== 1 || selected[0].isDir || selected[0].trashId !== null || !state.capabilities.canOpenWith) {
        const hadState =
            paneState.openWithApps.length > 0 || paneState.openWithAppsPath !== null || paneState.selectedOpenWithAppId !== null;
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
}

/**
 * Refreshes sidebar places guarded by `state.placesEpoch`.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 */
async function refreshPlacesList(runtime) {
    const { adapter, lifecycleSignal, logWarning, state } = runtime;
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
}

/**
 * Cancels any superseded search job on `paneState` and records `nextSearchJobId`.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {import("./file_browser_state.js").PaneRuntimeState} paneState Mutable pane runtime state.
 * @param {string | null} nextSearchJobId New search job ID or `null`.
 */
function replaceActiveSearchJob(adapter, paneState, nextSearchJobId) {
    if (paneState.activeSearchJobId !== null && paneState.activeSearchJobId !== nextSearchJobId) {
        const previousJobId = paneState.activeSearchJobId;
        paneState.activeSearchJobId = null;
        void adapter.cancelJob(previousJobId).catch(() => {});
    }
    if (nextSearchJobId !== null) {
        paneState.activeSearchJobId = nextSearchJobId;
    }
}

/**
 * Reconciles the OS directory watch for `paneId` against `location` with staleness guards.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {UiWorkspaceLocation} location Target location.
 * @param {number | null} expectedEpoch Expected refresh epoch.
 */
async function syncDirectoryWatchForPane(runtime, paneId, location, expectedEpoch) {
    const { adapter, lifecycleSignal, state } = runtime;
    const paneState = state.panes[paneId];
    const locationPath = getLocationPath(location);
    const wantsWatch =
        location.kind === "directory" &&
        state.capabilities.canWatch &&
        !isPaneOperationStale(state, lifecycleSignal, paneId, expectedEpoch);
    if (wantsWatch && paneState.watchId !== null && paneState.watchedPath === locationPath) {
        return;
    }
    if (paneState.watchId !== null) {
        const oldWatch = paneState.watchId;
        paneState.watchId = null;
        paneState.watchedPath = null;
        await adapter.unwatchDirectory(oldWatch).catch(() => {});
    }
    if (!wantsWatch || isPaneOperationStale(state, lifecycleSignal, paneId, expectedEpoch) || paneState.watchId !== null) {
        return;
    }
    const nextWatchId = await adapter.watchDirectory(locationPath).catch(() => null);
    if (!nextWatchId) {
        return;
    }
    if (!isPaneOperationStale(state, lifecycleSignal, paneId, expectedEpoch) && paneState.watchId === null) {
        paneState.watchId = nextWatchId;
        paneState.watchedPath = locationPath;
    } else {
        await adapter.unwatchDirectory(nextWatchId).catch(() => {});
    }
}

/**
 * @typedef {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   getActiveTab: StratomiconUiSplitWorkspaceApi["getActiveTab"],
 *   getSelected: (paneId: ViewportPaneId) => Array<import("./fs_adapter.js").ExplorerEntry>,
 *   lifecycleSignal: AbortSignal,
 *   logWarning: (eventName: string, error: unknown) => void,
 *   reconcileSelection: StratomiconUiSelectionApi["reconcileSelection"],
 *   resolveViewMode: (paneId: ViewportPaneId) => "columns" | "grid" | "list",
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} PaneLoaderRuntime
 */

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
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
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
