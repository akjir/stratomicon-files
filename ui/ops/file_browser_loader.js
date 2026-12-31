// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Directory, expanded-tree (with targeted 0-RPC collapse / 1-RPC expand), debounced search,
 * and OS watch loader delegated by `file_browser_controller.js` for a single-view
 * `stratomicon-files` window.
 */

import { formatPluginError } from "../domain/file_browser_formatters.js";
import { getExplorerViewState } from "../domain/file_browser_model.js";
import {
    getLocationPath,
    getParentPath,
    isSameOrDescendantPath,
    normalizePathCompareKey,
    resolveImmediateChildPath,
} from "../domain/file_browser_paths.js";
import { matchesSearchFilter, parseSearchQuery, sortEntries } from "../domain/file_browser_sort.js";
import { clearPaneTimers, findVisibleEntry, indexVisibleRows } from "../domain/file_browser_state.js";
import { setFocusPath } from "../domain/file_browser_workspace.js";
import { scrollPaneCursorIntoView } from "../views/file_browser_pane_content.js";
import {
    createPlacesLoader,
    refreshPaneInspectorApps,
    refreshPaneInspectorPreview,
} from "./file_browser_inspector_loader.js";
import { isJobCancelledError } from "./file_browser_jobs.js";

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
        adapter, getSelected, isActiveOwner, isInitialized, lifecycleSignal, logWarning,
        notifyStatus, renderChromeOnly, renderPaneOnly, resolveViewMode, state,
        syncSelectionView, syncShellHeader,
    } = deps;
    const { reconcileSelection, selectSingle } = state.ui.selection;

    let paneRenderSeq = 0;
    let placesCommitSeq = 0;
    let placesRenderedSeq = 0;

    /** @type {PaneLoaderRuntime} */
    const runtime = {
        adapter,
        getSelected,
        isInitialized,
        lifecycleSignal,
        logWarning,
        markPaneRendered(syncPlacesSeq) {
            if (syncPlacesSeq) {
                placesRenderedSeq = placesCommitSeq;
            }
            paneRenderSeq += 1;
        },
        notifyStatus,
        reconcileSelection,
        renderPaneOnly,
        resolveViewMode,
        selectSingle,
        state,
        syncSelectionView,
    };

    const placesLoader = createPlacesLoader(runtime);
    const cancelPaneSearchJob = () => cancelSearchJobForPane(adapter, state.pane);
    const syncPlacesChrome = () => {
        if (typeof renderChromeOnly === "function" || typeof syncShellHeader === "function") {
            syncShellHeader?.();
            renderChromeOnly?.();
            return;
        }
        renderPaneOnly();
    };
    const refreshPlaces = async (options = {}) => {
        if (await placesLoader.refreshPlaces(options)) {
            placesCommitSeq += 1;
        }
    };
    const reprojectPlaces = () => {
        if (placesLoader.reprojectPlaces()) {
            placesCommitSeq += 1;
            placesRenderedSeq = placesCommitSeq;
            return true;
        }
        return false;
    };
    const refreshInspectorApps = () => refreshPaneInspectorApps(runtime);
    const refreshInspectorPreview = () => refreshPaneInspectorPreview(runtime);
    const rebuildVisibleRows = () => rebuildPaneVisibleRows(runtime);
    const collapseSubtree = (dirPath) => runCollapseSubtree(runtime, dirPath);
    const expandSubtree = (dirPath) => runExpandSubtree(runtime, dirPath);
    const refreshPane = () => runRefreshPane(runtime);

    const refreshAllPanes = async (options = {}) => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (state.refreshTimerId !== null) {
            clearTimeout(state.refreshTimerId);
            state.refreshTimerId = null;
        }
        if (options?.includePlaces === false) {
            await refreshPane();
            return;
        }
        const placesBefore = placesCommitSeq;
        const rendersBefore = paneRenderSeq;
        const syncIfPlacesUpdated = () => {
            if (!lifecycleSignal.aborted && placesCommitSeq > placesBefore && placesRenderedSeq < placesCommitSeq) {
                placesRenderedSeq = placesCommitSeq;
                syncPlacesChrome();
            }
        };
        const placesTask = refreshPlaces().then(() => {
            if (paneRenderSeq > rendersBefore) {
                syncIfPlacesUpdated();
            }
        });
        await Promise.all([placesTask, refreshPane()]);
        syncIfPlacesUpdated();
    };

    const schedulePaneSearch = () => {
        cancelPaneSearchJob();
        if (lifecycleSignal.aborted) {
            return;
        }
        state.pane.searchTimerId = setTimeout(() => {
            state.pane.searchTimerId = null;
            void refreshPane();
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
        if (state.pane.watchId === watchId && state.pane.fsRefreshTimerId === null) {
            state.pane.fsRefreshTimerId = setTimeout(() => {
                state.pane.fsRefreshTimerId = null;
                if (!isActiveOwner()) {
                    state.dirtyWhileInactive = true;
                    return;
                }
                void refreshPane();
            }, FS_EVENT_DEBOUNCE_MS);
        }
    };

    const disposeWatches = async () => {
        cancelPaneSearchJob();
        const paneState = state.pane;
        paneState.refreshEpoch += 1;
        paneState.openWithAppsEpoch += 1;
        paneState.inspectorPreviewEpoch += 1;
        if (paneState.watchId !== null) {
            const watchId = paneState.watchId;
            paneState.watchId = null;
            paneState.watchedPath = null;
            await adapter.unwatchDirectory(watchId).catch(() => {});
        }
    };

    return {
        cancelPaneSearchJob,
        collapseSubtree,
        disposeWatches,
        expandSubtree,
        handleFsChangedEvent,
        rebuildAllRows: rebuildVisibleRows,
        rebuildVisibleRows,
        refreshAllPanes,
        refreshInspectorApps,
        refreshInspectorPreview,
        refreshPane,
        refreshPlaces,
        reprojectPlaces,
        schedulePaneSearch,
        scheduleRefresh,
    };
}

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

function cancelSearchJobForPane(adapter, paneState) {
    if (paneState.searchTimerId !== null) {
        clearTimeout(paneState.searchTimerId);
        paneState.searchTimerId = null;
    }
    if (paneState.activeSearchJobId !== null) {
        const jobId = paneState.activeSearchJobId;
        paneState.activeSearchJobId = null;
        void adapter.cancelJob(jobId).catch(() => {});
    }
}

/**
 * Prunes out-of-tree expanded paths and returns only currently reachable expanded directories.
 * @param {UiWindowNavigationState} navigation Active window navigation state.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {Array<string>}
 */
function collectReachableExpandedDirs(navigation, capabilities) {
    const viewState = getExplorerViewState(navigation);
    const locationPath = getLocationPath(navigation.location);
    const rootNorm = normalizePathCompareKey(locationPath, capabilities.mode);
    const expandedNormSet = new Set();
    const validCandidates = [];
    for (const dirPath of [...viewState.expandedDirs]) {
        const isDescendant =
            resolveImmediateChildPath(dirPath, locationPath, capabilities.mode, capabilities.pathSeparator) !== null;
        if (!isDescendant) {
            viewState.expandedDirs.delete(dirPath);
            continue;
        }
        expandedNormSet.add(normalizePathCompareKey(dirPath, capabilities.mode));
        validCandidates.push(dirPath);
    }
    return validCandidates.filter((dirPath) => isAncestryExpanded(dirPath, rootNorm, expandedNormSet, capabilities.mode));
}

function commitPaneRender(runtime, options = {}) {
    const { applyFocus = true, syncPlacesSeq = false } = options;
    const { markPaneRendered, renderPaneOnly, selectSingle, state } = runtime;
    const paneState = state.pane;
    rebuildPaneVisibleRows(runtime);
    const focusedTarget = applyFocus ? applyPendingFocusPath(paneState, selectSingle) : null;
    if (focusedTarget !== null) {
        setFocusPath(state.navigation, focusedTarget);
    }
    markPaneRendered(syncPlacesSeq);
    renderPaneOnly();
    if (focusedTarget !== null) {
        scrollPaneCursorIntoView(paneState.refs, focusedTarget);
    }
    return focusedTarget;
}

async function fetchNavigationEntries(adapter, navigation, includeHidden, searchJobId) {
    const viewState = getExplorerViewState(navigation);
    const locationPath = getLocationPath(navigation.location);
    const trimmedQuery = viewState.searchQuery.trim();
    if (navigation.location.kind === "recents") {
        return { entries: filterSpecialViewEntries(await adapter.listRecents(), trimmedQuery), truncated: false };
    }
    if (navigation.location.kind === "trash") {
        return { entries: filterSpecialViewEntries(await adapter.listTrash(), trimmedQuery), truncated: false };
    }
    if (trimmedQuery.length > 0) {
        const options = searchJobId ? { includeHidden, jobId: searchJobId } : { includeHidden };
        return { entries: await adapter.searchDirectory(locationPath, trimmedQuery, options), truncated: false };
    }
    const listing = await adapter.listDirectory(locationPath, { includeHidden });
    return { entries: listing.entries, truncated: Boolean(listing.truncated) };
}

function filterSpecialViewEntries(entries, trimmedQuery) {
    if (trimmedQuery.length === 0) {
        return entries;
    }
    const parsed = parseSearchQuery(trimmedQuery);
    return entries.filter((entry) => matchesSearchFilter(entry, parsed));
}

function hasSelectionInsideDirectory(selection, dirPath, capabilities) {
    const { mode, pathSeparator } = capabilities;
    if (
        selection.cursorId !== null &&
        resolveImmediateChildPath(selection.cursorId, dirPath, mode, pathSeparator) !== null
    ) {
        return true;
    }
    for (const selectedPath of selection.selectedIds) {
        if (resolveImmediateChildPath(selectedPath, dirPath, mode, pathSeparator) !== null) {
            return true;
        }
    }
    return false;
}

function isAncestryExpanded(dirPath, rootNorm, expandedNormSet, mode) {
    let current = getParentPath(dirPath, mode);
    let steps = 0;
    while (current !== null && steps < MAX_TREE_DEPTH) {
        const currentNorm = normalizePathCompareKey(current, mode);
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

function isPaneOperationStale(state, lifecycleSignal, expectedEpoch) {
    return (
        lifecycleSignal.aborted ||
        (expectedEpoch !== null && state.pane.refreshEpoch !== expectedEpoch)
    );
}

function isReachableExpandedDir(dirPath, navigation, capabilities) {
    const locationPath = getLocationPath(navigation.location);
    if (resolveImmediateChildPath(dirPath, locationPath, capabilities.mode, capabilities.pathSeparator) === null) {
        return false;
    }
    const rootNorm = normalizePathCompareKey(locationPath, capabilities.mode);
    const expandedNormSet = new Set();
    for (const candidate of getExplorerViewState(navigation).expandedDirs) {
        expandedNormSet.add(normalizePathCompareKey(candidate, capabilities.mode));
    }
    return isAncestryExpanded(dirPath, rootNorm, expandedNormSet, capabilities.mode);
}

async function loadPaneExpandedSubtrees(runtime, paneState, navigation, expectedEpoch) {
    const { lifecycleSignal, resolveViewMode, state } = runtime;
    paneState.expandedChildren.clear();
    const viewState = getExplorerViewState(navigation);
    if (
        navigation.location.kind !== "directory" ||
        viewState.searchQuery.trim().length > 0 ||
        resolveViewMode() !== "list" ||
        viewState.expandedDirs.size === 0
    ) {
        return;
    }
    const activeDirs = collectReachableExpandedDirs(navigation, state.capabilities);
    for (let offset = 0; offset < activeDirs.length; offset += MAX_SUBTREE_CONCURRENCY) {
        if (isPaneOperationStale(state, lifecycleSignal, expectedEpoch)) {
            return;
        }
        const chunk = activeDirs.slice(offset, offset + MAX_SUBTREE_CONCURRENCY);
        await Promise.all(chunk.map((dirPath) => loadSingleSubtree(runtime, paneState, viewState, dirPath, expectedEpoch)));
    }
}

/**
 * Fetches children for one expanded directory node, pruning `viewState.expandedDirs` on failure
 * and aborting cleanly if collapsed or superseded mid-flight.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @param {import("../domain/file_browser_state.js").PaneRuntimeState} paneState Mutable pane state.
 * @param {import("../domain/file_browser_model.js").ExplorerViewState} viewState Active view state.
 * @param {string} dirPath Directory path to fetch.
 * @param {number} expectedEpoch Active refresh epoch.
 * @returns {Promise<"aborted" | "error" | "ok">}
 */
async function loadSingleSubtree(runtime, paneState, viewState, dirPath, expectedEpoch) {
    const { adapter, lifecycleSignal, state } = runtime;
    if (isPaneOperationStale(state, lifecycleSignal, expectedEpoch) || !viewState.expandedDirs.has(dirPath)) {
        return "aborted";
    }
    try {
        const sub = await adapter.listDirectory(dirPath, { includeHidden: state.config.showHidden });
        if (isPaneOperationStale(state, lifecycleSignal, expectedEpoch) || !viewState.expandedDirs.has(dirPath)) {
            return "aborted";
        }
        paneState.expandedChildren.set(dirPath, sub.entries);
        return "ok";
    } catch {
        if (isPaneOperationStale(state, lifecycleSignal, expectedEpoch)) {
            return "aborted";
        }
        viewState.expandedDirs.delete(dirPath);
        return "error";
    }
}

function rebuildPaneVisibleRows(runtime) {
    const { reconcileSelection, resolveViewMode, state } = runtime;
    const paneState = state.pane;
    const navigation = state.navigation;
    const viewState = getExplorerViewState(navigation);
    const sortOptions = {
        foldersFirst: state.config.foldersFirst,
        sortBy: state.config.sortBy,
        sortDirection: state.config.sortDirection,
    };
    const sortedRoot = sortEntries(paneState.entries, sortOptions);
    const allowTree =
        resolveViewMode() === "list" &&
        navigation.location.kind === "directory" &&
        viewState.searchQuery.trim().length === 0;
    const rows = [];
    for (const entry of sortedRoot) {
        const expanded = allowTree && entry.isDir && viewState.expandedDirs.has(entry.path);
        rows.push({ depth: 0, entry, expanded });
        if (expanded) {
            appendExpandedDescendants(paneState.expandedChildren, viewState.expandedDirs, entry.path, 1, sortOptions, rows);
        }
    }
    const rowIds = indexVisibleRows(paneState, rows);
    reconcileSelection(paneState.selection, rowIds);
}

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
 * Collapses `dirPath` and prunes descendant subtree caches in 0 host RPCs, focusing `dirPath` if
 * the active selection was inside the collapsed subtree.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @param {string} dirPath Directory path to collapse.
 * @returns {boolean}
 */
function runCollapseSubtree(runtime, dirPath) {
    const { isInitialized, lifecycleSignal, state, syncSelectionView } = runtime;
    if (
        !isInitialized() ||
        isPaneOperationStale(state, lifecycleSignal, null) ||
        typeof dirPath !== "string" ||
        dirPath.length === 0 ||
        state.navigation.location.kind !== "directory"
    ) {
        return false;
    }
    const paneState = state.pane;
    const viewState = getExplorerViewState(state.navigation);
    const mode = state.capabilities.mode;
    const expectedEpoch = paneState.refreshEpoch;
    const hadSelectionInside = hasSelectionInsideDirectory(paneState.selection, dirPath, state.capabilities);
    for (const expandedPath of [...viewState.expandedDirs]) {
        if (isSameOrDescendantPath(dirPath, expandedPath, mode)) {
            viewState.expandedDirs.delete(expandedPath);
        }
    }
    for (const cachedPath of [...paneState.expandedChildren.keys()]) {
        if (isSameOrDescendantPath(dirPath, cachedPath, mode)) {
            paneState.expandedChildren.delete(cachedPath);
        }
    }
    if (hadSelectionInside) {
        paneState.pendingFocusPath = dirPath;
    }
    const focusedTarget = commitPaneRender(runtime);
    if (hadSelectionInside || focusedTarget !== null) {
        void Promise.all([
            refreshPaneInspectorApps(runtime),
            refreshPaneInspectorPreview(runtime),
        ]).then(([appsChanged, previewChanged]) => {
            if (!isPaneOperationStale(state, lifecycleSignal, expectedEpoch) && (appsChanged || previewChanged)) {
                syncSelectionView();
            }
        });
    }
    return true;
}

/**
 * Expands a single inline folder subtree via `loadSingleSubtree` (1 RPC instead of `1 + K` RPCs).
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @param {string} dirPath Directory path to expand.
 * @returns {Promise<"aborted" | "error" | "ok">}
 */
async function runExpandSubtree(runtime, dirPath) {
    const { isInitialized, lifecycleSignal, resolveViewMode, state } = runtime;
    if (
        !isInitialized() ||
        isPaneOperationStale(state, lifecycleSignal, null) ||
        typeof dirPath !== "string" ||
        dirPath.length === 0
    ) {
        return "aborted";
    }
    const navigation = state.navigation;
    const viewState = getExplorerViewState(navigation);
    if (
        navigation.location.kind !== "directory" ||
        viewState.searchQuery.trim().length > 0 ||
        resolveViewMode() !== "list"
    ) {
        return "aborted";
    }
    viewState.expandedDirs.add(dirPath);
    if (!isReachableExpandedDir(dirPath, navigation, state.capabilities)) {
        viewState.expandedDirs.delete(dirPath);
        return "aborted";
    }
    const outcome = await loadSingleSubtree(runtime, state.pane, viewState, dirPath, state.pane.refreshEpoch);
    if (outcome === "aborted") {
        return "aborted";
    }
    commitPaneRender(runtime, { applyFocus: outcome === "ok" });
    return outcome;
}

/**
 * Fetches and renders the window pane, returning `"ok"`, `"error"`, or `"aborted"`.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @returns {Promise<"aborted" | "error" | "ok">}
 */
async function runRefreshPane(runtime) {
    const { adapter, isInitialized, lifecycleSignal, notifyStatus, state, syncSelectionView } = runtime;
    if (!isInitialized() || isPaneOperationStale(state, lifecycleSignal, null)) {
        return "aborted";
    }
    const navigation = state.navigation;
    const paneState = state.pane;
    clearPaneTimers(paneState);
    const epoch = paneState.refreshEpoch + 1;
    paneState.refreshEpoch = epoch;
    state.thumbnailService?.clearErrorCache({ retryMounted: false });
    const viewState = getExplorerViewState(navigation);
    const isSearch = navigation.location.kind === "directory" && viewState.searchQuery.trim().length > 0;
    const searchJobId = isSearch ? `sf-search-${state.windowId ?? "main"}-${epoch}` : null;
    replaceActiveSearchJob(adapter, paneState, searchJobId);
    try {
        const fetched = await fetchNavigationEntries(adapter, navigation, state.config.showHidden, searchJobId);
        if (isPaneOperationStale(state, lifecycleSignal, epoch)) {
            return "aborted";
        }
        paneState.entries = fetched.entries;
        paneState.truncated = fetched.truncated;
        await loadPaneExpandedSubtrees(runtime, paneState, navigation, epoch);
        if (isPaneOperationStale(state, lifecycleSignal, epoch)) {
            return "aborted";
        }
        commitPaneRender(runtime, { syncPlacesSeq: true });
        if (!isPaneOperationStale(state, lifecycleSignal, epoch)) {
            state.thumbnailService?.retryErroredSlots?.();
        }
        const [appsChanged, previewChanged] = await Promise.all([
            refreshPaneInspectorApps(runtime),
            refreshPaneInspectorPreview(runtime),
            syncDirectoryWatchForPane(runtime, navigation.location, epoch),
        ]);
        if (isPaneOperationStale(state, lifecycleSignal, epoch)) {
            return "aborted";
        }
        if (appsChanged || previewChanged) {
            syncSelectionView();
        }
        return "ok";
    } catch (error) {
        if (!isPaneOperationStale(state, lifecycleSignal, epoch) && !isJobCancelledError(error)) {
            notifyStatus(formatPluginError(error), "error");
            return "error";
        }
        return "aborted";
    } finally {
        if (searchJobId !== null && paneState.activeSearchJobId === searchJobId) {
            paneState.activeSearchJobId = null;
        }
    }
}

async function syncDirectoryWatchForPane(runtime, location, expectedEpoch) {
    const { adapter, lifecycleSignal, state } = runtime;
    const paneState = state.pane;
    const locationPath = getLocationPath(location);
    const wantsWatch =
        location.kind === "directory" &&
        state.capabilities.canWatch &&
        !isPaneOperationStale(state, lifecycleSignal, expectedEpoch);
    if (wantsWatch && paneState.watchId !== null && paneState.watchedPath === locationPath) {
        return;
    }
    if (paneState.watchId !== null) {
        const oldWatch = paneState.watchId;
        paneState.watchId = null;
        paneState.watchedPath = null;
        await adapter.unwatchDirectory(oldWatch).catch(() => {});
    }
    if (!wantsWatch || isPaneOperationStale(state, lifecycleSignal, expectedEpoch) || paneState.watchId !== null) {
        return;
    }
    const nextWatchId = await adapter.watchDirectory(locationPath).catch(() => null);
    if (!nextWatchId) {
        return;
    }
    if (!isPaneOperationStale(state, lifecycleSignal, expectedEpoch) && paneState.watchId === null) {
        paneState.watchId = nextWatchId;
        paneState.watchedPath = locationPath;
    } else {
        await adapter.unwatchDirectory(nextWatchId).catch(() => {});
    }
}

/**
 * @typedef {{
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   getSelected: () => Array<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   isInitialized: () => boolean,
 *   lifecycleSignal: AbortSignal,
 *   logWarning: (eventName: string, error: unknown) => void,
 *   markPaneRendered: (syncPlacesSeq: boolean) => void,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   reconcileSelection: StratomiconUiSelectionApi["reconcileSelection"],
 *   renderPaneOnly: () => void,
 *   resolveViewMode: () => "grid" | "list",
 *   selectSingle: StratomiconUiSelectionApi["selectSingle"],
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 *   syncSelectionView: () => void,
 * }} PaneLoaderRuntime
 */

/**
 * @typedef {{
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   getSelected: () => Array<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   isActiveOwner: () => boolean,
 *   isInitialized: () => boolean,
 *   lifecycleSignal: AbortSignal,
 *   logWarning: (eventName: string, error: unknown) => void,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   renderChromeOnly?: () => void,
 *   renderPaneOnly: () => void,
 *   resolveViewMode: () => "grid" | "list",
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 *   syncSelectionView: () => void,
 *   syncShellHeader?: () => void,
 * }} PaneLoaderDeps
 */

/**
 * @typedef {{
 *   cancelPaneSearchJob: () => void,
 *   collapseSubtree: (dirPath: string) => boolean,
 *   disposeWatches: () => Promise<void>,
 *   expandSubtree: (dirPath: string) => Promise<"aborted" | "error" | "ok">,
 *   handleFsChangedEvent: (envelope: unknown) => void,
 *   rebuildAllRows: () => void,
 *   rebuildVisibleRows: () => void,
 *   refreshAllPanes: (options?: { includePlaces?: boolean }) => Promise<void>,
 *   refreshInspectorApps: () => Promise<boolean>,
 *   refreshInspectorPreview: () => Promise<boolean>,
 *   refreshPane: () => Promise<"aborted" | "error" | "ok">,
 *   refreshPlaces: (options?: { useCachedRaw?: boolean }) => Promise<void>,
 *   reprojectPlaces: () => boolean,
 *   schedulePaneSearch: () => void,
 *   scheduleRefresh: () => void,
 * }} PaneLoaderApi
 */
