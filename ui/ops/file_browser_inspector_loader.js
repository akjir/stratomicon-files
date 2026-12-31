// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Sidebar places projection with raw host-places caching and Details Inspector metadata loaders
 * (Open With apps and canonical-key Tier B previews) extracted from `file_browser_loader.js`.
 */

import { isPathCompatibleWithMode } from "../domain/file_browser_navigation_helpers.js";
import { extractLocationTitle, normalizePathCompareKey } from "../domain/file_browser_paths.js";
import {
    buildPreviewCacheKey,
    isPreviewInspectableEntry,
    resolveThumbnailTarget,
} from "../domain/file_browser_thumbnail_policy.js";

/**
 * Combines host places with user-pinned folders while filtering hidden places.
 * @param {ReadonlyArray<SystemPlaceEntry>} rawPlaces Places from host adapter.
 * @param {import("../domain/file_browser_config.js").NormalizedPluginConfig} config Normalized plugin config.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {Array<SystemPlaceEntry>}
 */
export function buildVisiblePlaces(rawPlaces, config, capabilities) {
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
 * Creates a per-window sidebar places loader that caches the latest raw host places snapshot
 * keyed by `(historyEpoch, capabilities.mode)` so pin/hide mutations re-project in 0 RPCs.
 * @param {InspectorLoaderRuntime} runtime Shared loader runtime context.
 * @returns {PlacesLoaderApi}
 */
export function createPlacesLoader(runtime) {
    const { adapter, lifecycleSignal, logWarning, state } = runtime;
    /** @type {Array<SystemPlaceEntry> | null} */
    let cachedRawPlaces = null;
    let cachedHistoryEpoch = -1;
    /** @type {"system" | "vault" | null} */
    let cachedMode = null;

    const isCacheValid = () =>
        cachedRawPlaces !== null &&
        cachedHistoryEpoch === state.historyEpoch &&
        cachedMode === state.capabilities.mode;

    const reprojectPlaces = () => {
        if (lifecycleSignal.aborted || !isCacheValid()) {
            return false;
        }
        state.placesEpoch += 1;
        state.places = buildVisiblePlaces(
            /** @type {Array<SystemPlaceEntry>} */ (cachedRawPlaces),
            state.config,
            state.capabilities
        );
        return true;
    };

    const refreshPlaces = async (options = {}) => {
        if (lifecycleSignal.aborted) {
            return false;
        }
        if (options?.useCachedRaw === true && reprojectPlaces()) {
            return true;
        }
        const epoch = state.placesEpoch + 1;
        const startHistoryEpoch = state.historyEpoch;
        const startMode = state.capabilities.mode;
        state.placesEpoch = epoch;
        try {
            const rawPlaces = await adapter.listPlaces();
            if (
                lifecycleSignal.aborted ||
                state.placesEpoch !== epoch ||
                state.historyEpoch !== startHistoryEpoch
            ) {
                return false;
            }
            cachedRawPlaces = Array.isArray(rawPlaces) ? rawPlaces : [];
            cachedHistoryEpoch = startHistoryEpoch;
            cachedMode = startMode;
            state.places = buildVisiblePlaces(cachedRawPlaces, state.config, state.capabilities);
            return true;
        } catch (error) {
            logWarning("files.places_failed", error);
            return false;
        }
    };

    return {
        refreshPlaces,
        reprojectPlaces,
    };
}

/**
 * Loads Open With apps for the single selected file and returns true when cached app state changed.
 * @param {InspectorLoaderRuntime} runtime Shared loader runtime context.
 * @returns {Promise<boolean>}
 */
export async function refreshPaneInspectorApps(runtime) {
    const { adapter, getSelected, lifecycleSignal, state } = runtime;
    const paneState = state.pane;
    const selected = getSelected();
    if (selected.length !== 1 || selected[0].isDir || selected[0].trashId !== null || !state.capabilities.canOpenWith) {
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
 * Loads Tier B `context.previews.inspect` metadata/excerpts for the single selected entry using
 * the canonical `buildPreviewCacheKey(target, entry)` so file/directory changes invalidate cleanly.
 * @param {InspectorLoaderRuntime} runtime Shared loader runtime context.
 * @returns {Promise<boolean>}
 */
export async function refreshPaneInspectorPreview(runtime) {
    const { getSelected, lifecycleSignal, state } = runtime;
    const paneState = state.pane;
    const thumbnailService = state.thumbnailService;
    const selected = getSelected();
    if (
        !thumbnailService?.hasPreviews ||
        selected.length !== 1 ||
        !isPreviewInspectableEntry(selected[0], state.capabilities.mode)
    ) {
        return clearPaneInspectorPreview(paneState);
    }
    const entry = selected[0];
    const target = resolveThumbnailTarget(entry, state.capabilities.mode);
    if (target === null) {
        return clearPaneInspectorPreview(paneState);
    }
    const previewKey = buildPreviewCacheKey(target, entry);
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
 * Clears cached Tier B inspector preview state on `paneState`, bumping its async epoch.
 * @param {import("../domain/file_browser_state.js").PaneRuntimeState} paneState Mutable pane state.
 * @returns {boolean}
 */
function clearPaneInspectorPreview(paneState) {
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

/**
 * @typedef {{
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   getSelected: () => Array<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   lifecycleSignal: AbortSignal,
 *   logWarning: (eventName: string, error: unknown) => void,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 * }} InspectorLoaderRuntime
 */

/**
 * @typedef {{
 *   refreshPlaces: (options?: { useCachedRaw?: boolean }) => Promise<boolean>,
 *   reprojectPlaces: () => boolean,
 * }} PlacesLoaderApi
 */
