// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Directory, expanded-tree, debounced search, inspector Open With app, and OS watch loader
 * delegated by `file_browser_controller.js` for a single-view `stratomicon-files` window.
 */

import { formatPluginError } from "../domain/file_browser_formatters.js";
import { getExplorerViewState } from "../domain/file_browser_model.js";
import { isPathCompatibleWithMode } from "../domain/file_browser_navigation_helpers.js";
import {
    extractLocationTitle,
    getLocationPath,
    getParentPath,
    normalizePathCompareKey,
    resolveImmediateChildPath,
} from "../domain/file_browser_paths.js";
import { matchesSearchFilter, parseSearchQuery, sortEntries } from "../domain/file_browser_sort.js";
import { clearPaneTimers, findVisibleEntry, indexVisibleRows } from "../domain/file_browser_state.js";
import { isPreviewInspectableEntry } from "../domain/file_browser_thumbnail_policy.js";
import { setFocusPath } from "../domain/file_browser_workspace.js";
import { scrollPaneCursorIntoView } from "../views/file_browser_pane_content.js";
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

    /** @type {PaneLoaderRuntime} */
    const runtime = {
        adapter,
        getSelected,
        lifecycleSignal,
        logWarning,
        reconcileSelection,
        resolveViewMode,
        state,
    };

    let paneRenderSeq = 0;
    let placesCommitSeq = 0;
    let placesRenderedSeq = 0;

    const isPaneStale = (expectedEpoch) =>
        isPaneOperationStale(state, lifecycleSignal, expectedEpoch);
    const cancelPaneSearchJob = () => cancelSearchJobForPane(adapter, state.pane);
    const syncDirectoryWatch = (location, expectedEpoch = null) =>
        syncDirectoryWatchForPane(runtime, location, expectedEpoch);
    const syncPlacesChrome = () => {
        if (typeof renderChromeOnly === "function" || typeof syncShellHeader === "function") {
            syncShellHeader?.();
            renderChromeOnly?.();
            return;
        }
        renderPaneOnly();
    };
    const refreshPlaces = async () => {
        if (await refreshPlacesList(runtime)) {
            placesCommitSeq += 1;
        }
    };
    const refreshInspectorApps = () => refreshPaneInspectorApps(runtime);
    const refreshInspectorPreview = () => refreshPaneInspectorPreview(runtime);
    const rebuildVisibleRows = () => rebuildPaneVisibleRows(runtime);

    /**
     * Fetches and renders the window pane, returning `"ok"`, `"error"`, or `"aborted"`.
     * @returns {Promise<"aborted" | "error" | "ok">}
     */
    const refreshPane = async () => {
        if (!isInitialized() || isPaneStale(null)) {
            return "aborted";
        }
        const navigation = state.navigation;
        const paneState = state.pane;
        clearPaneTimers(paneState);
        const epoch = paneState.refreshEpoch + 1;
        paneState.refreshEpoch = epoch;
        state.thumbnailService?.clearErrorCache();
        const viewState = getExplorerViewState(navigation);
        const isSearch = navigation.location.kind === "directory" && viewState.searchQuery.trim().length > 0;
        const searchJobId = isSearch ? `sf-search-${state.windowId ?? "main"}-${epoch}` : null;
        replaceActiveSearchJob(adapter, paneState, searchJobId);
        try {
            const fetched = await fetchNavigationEntries(adapter, navigation, state.config.showHidden, searchJobId);
            if (isPaneStale(epoch)) {
                return "aborted";
            }
            paneState.entries = fetched.entries;
            paneState.truncated = fetched.truncated;
            await loadPaneExpandedSubtrees(runtime, paneState, navigation, epoch);
            if (isPaneStale(epoch)) {
                return "aborted";
            }
            rebuildVisibleRows();
            const focusedTarget = applyPendingFocusPath(paneState, selectSingle);
            if (focusedTarget !== null) {
                setFocusPath(state.navigation, focusedTarget);
            }
            placesRenderedSeq = placesCommitSeq;
            paneRenderSeq += 1;
            renderPaneOnly();
            if (focusedTarget !== null) {
                scrollPaneCursorIntoView(paneState.refs, focusedTarget);
            }
            const [appsChanged, previewChanged] = await Promise.all([
                refreshInspectorApps(),
                refreshInspectorPreview(),
                syncDirectoryWatch(navigation.location, epoch),
            ]);
            if (isPaneStale(epoch)) {
                return "aborted";
            }
            if (appsChanged || previewChanged) {
                syncSelectionView();
            }
            return "ok";
        } catch (error) {
            if (!isPaneStale(epoch) && !isJobCancelledError(error)) {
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
        if (state.refreshTimerId !== null) {
            clearTimeout(state.refreshTimerId);
            state.refreshTimerId = null;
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
        disposeWatches,
        handleFsChangedEvent,
        rebuildAllRows: rebuildVisibleRows,
        rebuildVisibleRows,
        refreshAllPanes,
        refreshInspectorApps,
        refreshInspectorPreview,
        refreshPane,
        refreshPlaces,
        schedulePaneSearch,
        scheduleRefresh,
    };
}

/**
 * Recursively appends sorted expanded inline folder children into `rows` up to `MAX_TREE_DEPTH`.
 * @param {Map<string, Array<import("../adapters/fs_adapter.js").ExplorerEntry>>} childrenMap Preloaded child map.
 * @param {Set<string>} expandedDirs Expanded folder paths.
 * @param {string} parentPath Parent folder path.
 * @param {number} depth Nesting depth.
 * @param {{ foldersFirst: boolean, sortBy: string, sortDirection?: "asc" | "desc" }} sortOptions Active sort criteria.
 * @param {Array<import("../views/file_browser_pane_view.js").VisiblePaneRow>} rows Destination row list.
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
 * @param {import("../domain/file_browser_state.js").PaneRuntimeState} paneState Mutable pane state.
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
 * @param {import("../domain/file_browser_config.js").NormalizedPluginConfig} config Normalized plugin config.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {Array<SystemPlaceEntry>}
 */
function buildVisiblePlaces(rawPlaces, config, capabilities) {
    const hiddenSet = new Set(config.hiddenPlaces.map((item) => normalizePathCompareKey(item, capabilities.mode)));
    const visible = rawPlaces.filter(
        (place) => place.kind === "home" || !hiddenSet.has(normalizePathCompareKey(place.path, capabilities.mode))
    );
    const seenPinnedPaths = new Set();
    for (const pinnedPath of config.pinnedPaths) {
        if (!isPathCompatibleWithMode(pinnedPath, capabilities.mode)) {
            continue;
        }
        const normalizedPin = normalizePathCompareKey(pinnedPath, capabilities.mode);
        if (!seenPinnedPaths.has(normalizedPin)) {
            seenPinnedPaths.add(normalizedPin);
            visible.push({
                availableBytes: null,
                busType: null,
                canEject: false,
                canUnmount: false,
                deviceId: null,
                freeBytes: null,
                fsType: null,
                icon: "pin",
                id: `pinned:${pinnedPath}`,
                isReadOnly: false,
                isRemovable: false,
                kind: "pinned",
                label: extractLocationTitle({ path: pinnedPath }, capabilities.homeLabel),
                path: pinnedPath,
                totalBytes: null,
                volumeLabel: null,
            });
        }
    }
    return visible;
}

/**
 * Cancels any pending search timer and active host search job for `paneState`.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {import("../domain/file_browser_state.js").PaneRuntimeState} paneState Mutable pane runtime state.
 */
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

/**
 * Fetches entries for `navigation` depending on whether it shows a directory, Recents, Trash, or Search.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {UiWindowNavigationState} navigation Active navigation state.
 * @param {boolean} includeHidden Whether hidden entries remain visible.
 * @param {string | null} searchJobId Optional active search job identifier for cancellation.
 * @returns {Promise<{ entries: Array<import("../adapters/fs_adapter.js").ExplorerEntry>, truncated: boolean }>}
 */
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

/**
 * Filters a Recents or Trash entry list against `trimmedQuery` when non-empty.
 * @param {Array<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Raw view entries.
 * @param {string} trimmedQuery Trimmed inline search query.
 * @returns {Array<import("../adapters/fs_adapter.js").ExplorerEntry>}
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

/**
 * Returns true when an async pane load/watch operation is aborted or superseded.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {AbortSignal} lifecycleSignal Lifecycle abort signal.
 * @param {number | null} expectedEpoch Expected pane refresh epoch (`null` to skip epoch check).
 * @returns {boolean}
 */
function isPaneOperationStale(state, lifecycleSignal, expectedEpoch) {
    return (
        lifecycleSignal.aborted ||
        (expectedEpoch !== null && state.pane.refreshEpoch !== expectedEpoch)
    );
}

/**
 * Loads expanded inline-tree subtrees in bounded chunks of `MAX_SUBTREE_CONCURRENCY`.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @param {import("../domain/file_browser_state.js").PaneRuntimeState} paneState Mutable pane state.
 * @param {UiWindowNavigationState} navigation Active navigation state.
 * @param {number} expectedEpoch Active refresh epoch.
 */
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
 * Fetches children for one expanded directory node, pruning `viewState.expandedDirs` on failure.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @param {import("../domain/file_browser_state.js").PaneRuntimeState} paneState Mutable pane state.
 * @param {import("../domain/file_browser_model.js").ExplorerViewState} viewState Active view state.
 * @param {string} dirPath Directory path to fetch.
 * @param {number} expectedEpoch Active refresh epoch.
 */
async function loadSingleSubtree(runtime, paneState, viewState, dirPath, expectedEpoch) {
    const { adapter, lifecycleSignal, state } = runtime;
    if (isPaneOperationStale(state, lifecycleSignal, expectedEpoch)) {
        return;
    }
    try {
        const sub = await adapter.listDirectory(dirPath, { includeHidden: state.config.showHidden });
        if (isPaneOperationStale(state, lifecycleSignal, expectedEpoch)) {
            return;
        }
        paneState.expandedChildren.set(dirPath, sub.entries);
    } catch {
        if (!isPaneOperationStale(state, lifecycleSignal, expectedEpoch)) {
            viewState.expandedDirs.delete(dirPath);
        }
    }
}

/**
 * Sorts pane entries, flattens expanded tree rows, rebuilds `O(1)` row indexes, and reconciles selection.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 */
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

/**
 * Loads Open With apps for the single selected file and returns true when cached app state changed.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @returns {Promise<boolean>}
 */
async function refreshPaneInspectorApps(runtime) {
    const { adapter, getSelected, lifecycleSignal, state } = runtime;
    const paneState = state.pane;
    const selected = getSelected();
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
    const currentSelected = getSelected();
    if (
        lifecycleSignal.aborted ||
        paneState.openWithAppsEpoch !== epoch ||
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
 * Loads Tier B `context.previews.inspect` metadata/excerpts for the single selected entry.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @returns {Promise<boolean>}
 */
async function refreshPaneInspectorPreview(runtime) {
    const { getSelected, lifecycleSignal, state } = runtime;
    const paneState = state.pane;
    const thumbnailService = state.thumbnailService;
    const selected = getSelected();
    if (
        !thumbnailService?.hasPreviews ||
        selected.length !== 1 ||
        !isPreviewInspectableEntry(selected[0], state.capabilities.mode)
    ) {
        const hadPreview =
            paneState.inspectorPreview !== null ||
            paneState.inspectorPreviewPath !== null ||
            paneState.inspectorPreviewKey !== null;
        paneState.inspectorPreviewEpoch += 1;
        paneState.inspectorPreview = null;
        paneState.inspectorPreviewPath = null;
        paneState.inspectorPreviewKey = null;
        return hadPreview;
    }
    const entry = selected[0];
    const previewKey = `${state.capabilities.mode}|${entry.path}|${entry.sizeBytes}|${entry.modifiedAtMs ?? "na"}`;
    if (paneState.inspectorPreviewKey === previewKey && paneState.inspectorPreview !== null) {
        return false;
    }
    const previousPreview = paneState.inspectorPreview;
    const previousKey = paneState.inspectorPreviewKey;
    const epoch = paneState.inspectorPreviewEpoch + 1;
    paneState.inspectorPreviewEpoch = epoch;
    paneState.inspectorPreview = null;
    paneState.inspectorPreviewKey = null;
    paneState.inspectorPreviewPath = null;
    const loadedPreview = await thumbnailService.inspectEntryPreview(entry, state.capabilities.mode, {
        signal: lifecycleSignal,
    });
    const currentSelected = getSelected();
    if (
        lifecycleSignal.aborted ||
        paneState.inspectorPreviewEpoch !== epoch ||
        currentSelected.length !== 1 ||
        currentSelected[0].path !== entry.path
    ) {
        return false;
    }
    paneState.inspectorPreview = loadedPreview;
    paneState.inspectorPreviewKey = previewKey;
    paneState.inspectorPreviewPath = entry.path;
    return previousKey !== previewKey || previousPreview !== loadedPreview;
}

/**
 * Refreshes sidebar places guarded by `state.placesEpoch`, returning true when `state.places` updated.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @returns {Promise<boolean>}
 */
async function refreshPlacesList(runtime) {
    const { adapter, lifecycleSignal, logWarning, state } = runtime;
    if (lifecycleSignal.aborted) {
        return false;
    }
    const epoch = state.placesEpoch + 1;
    state.placesEpoch = epoch;
    try {
        const rawPlaces = await adapter.listPlaces();
        if (lifecycleSignal.aborted || state.placesEpoch !== epoch) {
            return false;
        }
        state.places = buildVisiblePlaces(rawPlaces, state.config, state.capabilities);
        return true;
    } catch (error) {
        logWarning("files.places_failed", error);
        return false;
    }
}

/**
 * Cancels any superseded search job on `paneState` and records `nextSearchJobId`.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {import("../domain/file_browser_state.js").PaneRuntimeState} paneState Mutable pane runtime state.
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
 * Reconciles the OS directory watch for this window against `location` with staleness guards.
 * @param {PaneLoaderRuntime} runtime Shared loader runtime context.
 * @param {UiWorkspaceLocation} location Target location.
 * @param {number | null} expectedEpoch Expected refresh epoch.
 */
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
 *   lifecycleSignal: AbortSignal,
 *   logWarning: (eventName: string, error: unknown) => void,
 *   reconcileSelection: StratomiconUiSelectionApi["reconcileSelection"],
 *   resolveViewMode: () => "grid" | "list",
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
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
 *   disposeWatches: () => Promise<void>,
 *   handleFsChangedEvent: (envelope: unknown) => void,
 *   rebuildAllRows: () => void,
 *   rebuildVisibleRows: () => void,
 *   refreshAllPanes: () => Promise<void>,
 *   refreshInspectorApps: () => Promise<boolean>,
 *   refreshInspectorPreview: () => Promise<boolean>,
 *   refreshPane: () => Promise<"aborted" | "error" | "ok">,
 *   refreshPlaces: () => Promise<void>,
 *   schedulePaneSearch: () => void,
 *   scheduleRefresh: () => void,
 * }} PaneLoaderApi
 */
