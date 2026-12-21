// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Per-vault `context.state` (`STRAT-PLUGIN-020`) serialization, UTF-8 quota compaction,
 * async directory reconciliation, hydration, and reset provider for `stratomicon-files`.
 */

import {
    createExplorerLocation,
    createExplorerTabState,
    getLocationPath,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    isWithinScalarLimit,
    normalizePathCompareKey,
    VALID_VIEW_MODES,
    VIEWPORT_ID,
} from "./file_browser_model.js";
import { verifyDirectoryExists } from "./file_browser_session.js";
import { createExplorerWorkspaceOptions, resetPaneRuntimeState } from "./file_browser_state.js";

const COMPACT_HISTORY_LIMIT = 4;
const DEFAULT_HISTORY_LIMIT = 16;
const MAX_PATH_SCALARS = 512;
const MAX_SPLIT_RATIO = 0.8;
const MAX_VERIFIED_PATHS = 256;
const MAX_VERIFY_CONCURRENCY = 6;
const MIN_SPLIT_RATIO = 0.2;
const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;

export const DEFAULT_SPLIT_RATIO = 0.5;
export const EXPLORER_WORKSPACE_STATE_VERSION = 1;
export const MAX_SERIALIZED_STATE_BYTES = 56_000;

/**
 * Captures the live explorer workspace into a JSON-serializable `version: 1` snapshot
 * stripped of transient state and progressively compacted below Stratomicon's 64 KiB cap.
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 * @param {Partial<ShellPluginApi> | null | undefined} shell Shell plugin API.
 * @returns {ExplorerWorkspaceStateData}
 */
export function captureExplorerWorkspaceState(state, shell) {
    const layout = typeof shell?.getViewportLayout === "function" ? shell.getViewportLayout() : null;
    const useLiveShellRatio =
        layout?.viewportId === VIEWPORT_ID &&
        layout.split === true &&
        Number.isFinite(layout.splitRatio);
    const splitRatio = clampSplitRatio(useLiveShellRatio ? layout.splitRatio : state.splitRatio);
    const serialized = state.ui.splitWorkspace.serializeSplitWorkspace(state.workspace, {
        serializeLocationData,
        serializeTabState,
    });
    const payload = {
        mode: state.capabilities.mode,
        splitRatio,
        workspace: trimWorkspaceHistory(serialized, DEFAULT_HISTORY_LIMIT),
    };
    return compactPayloadToByteBudget(payload);
}

/**
 * Clamps a candidate viewport split ratio into `[0.2, 0.8]` rounded to 4 decimal places.
 * @param {unknown} rawRatio Candidate ratio value.
 * @returns {number}
 */
export function clampSplitRatio(rawRatio) {
    if (typeof rawRatio !== "number" || !Number.isFinite(rawRatio)) {
        return DEFAULT_SPLIT_RATIO;
    }
    const clamped = Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, rawRatio));
    return Math.round(clamped * 10_000) / 10_000;
}

/**
 * Returns true when Stratomicon provides both `context.state` and `splitWorkspace` snapshot codecs.
 * @param {Partial<ShellPluginContext> | null | undefined} context Plugin activation context.
 * @param {Readonly<StratomiconUiApi> | null | undefined} ui Host-provided `context.ui` namespace.
 * @returns {boolean}
 */
export function hasHostWorkspaceStateApi(context, ui) {
    const hostState = context?.state;
    const splitWorkspace = ui?.splitWorkspace;
    return Boolean(
        typeof hostState?.registerProvider === "function" &&
            typeof hostState?.markDirty === "function" &&
            typeof hostState?.isEnabled === "function" &&
            typeof splitWorkspace?.serializeSplitWorkspace === "function" &&
            typeof splitWorkspace?.hydrateSplitWorkspace === "function"
    );
}

/**
 * Registers the explorer `context.state` provider and returns its idempotent unregister callback.
 * @param {ShellPluginContext} context Plugin activation context.
 * @param {WorkspaceStateRuntime} runtime Controller workspace-state runtime bindings.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @returns {() => void}
 */
export function registerExplorerWorkspaceStateProvider(context, runtime, adapter) {
    if (!hasHostWorkspaceStateApi(context, runtime.state.ui) || !context.state) {
        return () => {};
    }
    return context.state.registerProvider({
        autoRestore: true,
        capture: () => captureExplorerWorkspaceState(runtime.state, runtime.shell),
        resetToDefault: () => resetExplorerWorkspaceState(runtime),
        restore: (saved) => restoreExplorerWorkspaceState(runtime, adapter, saved),
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    });
}

/**
 * Resets the explorer workspace to a single Home tab, unsplit layout, and default split ratio `0.5`.
 * @param {WorkspaceStateRuntime} runtime Controller workspace-state runtime bindings.
 * @returns {Promise<void>}
 */
export async function resetExplorerWorkspaceState(runtime) {
    const { clearSelection, isActiveOwner, lifecycleSignal, loader, renderChromeOnly, shell, state, syncShellTabs } =
        runtime;
    if (lifecycleSignal.aborted) {
        return;
    }
    state.sessionRestoreEpoch += 1;
    if (!isActiveOwner() && isWorkspaceAlreadyDefault(state)) {
        state.splitRatio = DEFAULT_SPLIT_RATIO;
        state.sessionRestoreApplied = false;
        state.startSplitApplied = false;
        return;
    }
    state.restoringSession = true;
    try {
        state.sessionRestoreApplied = false;
        state.startSplitApplied = false;
        state.splitRatio = DEFAULT_SPLIT_RATIO;
        resetBothPanes(state, loader, clearSelection);
        state.workspace = state.ui.splitWorkspace.createSplitWorkspace(
            state.workspace.defaultLocation,
            createExplorerWorkspaceOptions()
        );
        await loader.releaseRightPaneResources();
        if (lifecycleSignal.aborted) {
            return;
        }
        if (isActiveOwner()) {
            shell.setViewportSplit?.(false, { focusPane: "left" });
            syncShellTabs();
            await loader.refreshAllPanes();
        } else {
            state.dirtyWhileInactive = true;
            renderChromeOnly();
        }
    } finally {
        state.restoringSession = false;
    }
}

/**
 * Validates, asynchronously verifies directories for, and hydrates a persisted `context.state` payload.
 * Returns `false` only for invalid/incompatible/empty payloads (triggering host cleanup); returns
 * `undefined` when aborted or superseded by live user navigation.
 * @param {WorkspaceStateRuntime} runtime Controller workspace-state runtime bindings.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {{ data: unknown, version: number } | null | undefined} saved Persisted state envelope.
 * @returns {Promise<boolean | undefined>}
 */
export async function restoreExplorerWorkspaceState(runtime, adapter, saved) {
    const { clearSelection, isActiveOwner, lifecycleSignal, loader, renderChromeOnly, state } = runtime;
    if (lifecycleSignal.aborted) {
        return undefined;
    }
    const parsed = parseSavedWorkspacePayload(saved, state.capabilities.mode);
    if (parsed === null) {
        return false;
    }
    state.sessionRestoreEpoch += 1;
    const expectedEpoch = state.sessionRestoreEpoch;
    const verifiedKeys = await verifyWorkspaceDirectoryPaths(
        adapter,
        parsed.workspace,
        state.capabilities.mode,
        lifecycleSignal,
        () => state.sessionRestoreEpoch !== expectedEpoch
    );
    if (verifiedKeys === null || lifecycleSignal.aborted || state.sessionRestoreEpoch !== expectedEpoch) {
        return undefined;
    }
    const homeLocation = state.workspace.defaultLocation;
    const hydrated = state.ui.splitWorkspace.hydrateSplitWorkspace(parsed.workspace, homeLocation, {
        ...createExplorerWorkspaceOptions(),
        hydrateTabState,
        reconcileLocation: (location) =>
            reconcileRestoredLocation(location, homeLocation, state.capabilities, verifiedKeys),
    });
    if (hydrated === null) {
        return false;
    }
    state.restoringSession = true;
    try {
        resetBothPanes(state, loader, clearSelection);
        state.workspace = hydrated;
        state.splitRatio = parsed.splitRatio;
        state.sessionRestoreApplied = true;
        state.startSplitApplied = true;
        if (!hydrated.split) {
            await loader.releaseRightPaneResources();
        }
        if (lifecycleSignal.aborted || state.sessionRestoreEpoch !== expectedEpoch) {
            return undefined;
        }
        if (isActiveOwner()) {
            await syncActiveRestoredViewport(runtime);
        } else {
            state.dirtyWhileInactive = true;
            renderChromeOnly();
        }
        return true;
    } finally {
        state.restoringSession = false;
    }
}

/**
 * Adds candidate directory paths from one tab's active location and history into `pathByKey`.
 * @param {unknown} rawTab Serialized tab candidate.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {Map<string, string>} pathByKey Deduplicated compare-key to raw-path map.
 */
function addTabDirectoryPaths(rawTab, mode, pathByKey) {
    if (!isPlainRecord(rawTab)) {
        return;
    }
    recordDirectoryLocationPath(rawTab.location, mode, pathByKey);
    if (!Array.isArray(rawTab.history)) {
        return;
    }
    for (const entry of rawTab.history) {
        if (pathByKey.size >= MAX_VERIFIED_PATHS) {
            break;
        }
        recordDirectoryLocationPath(entry, mode, pathByKey);
    }
}

/**
 * Collects unique safe directory paths from one serialized pane into `pathByKey`.
 * @param {unknown} rawPane Serialized pane candidate.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {Map<string, string>} pathByKey Deduplicated compare-key to raw-path map.
 */
function collectPaneDirectoryPaths(rawPane, mode, pathByKey) {
    if (!isPlainRecord(rawPane) || !Array.isArray(rawPane.tabs)) {
        return;
    }
    for (const rawTab of rawPane.tabs) {
        if (pathByKey.size >= MAX_VERIFIED_PATHS) {
            break;
        }
        addTabDirectoryPaths(rawTab, mode, pathByKey);
    }
}

/**
 * Progressively compacts a serialized workspace snapshot until its UTF-8 JSON size fits `MAX_SERIALIZED_STATE_BYTES`.
 * @param {ExplorerWorkspaceStateData} payload Initial bounded snapshot.
 * @returns {ExplorerWorkspaceStateData}
 */
function compactPayloadToByteBudget(payload) {
    if (measureJsonUtf8Bytes(payload) <= MAX_SERIALIZED_STATE_BYTES) {
        return payload;
    }
    const compactHistory = { ...payload, workspace: trimWorkspaceHistory(payload.workspace, COMPACT_HISTORY_LIMIT) };
    if (measureJsonUtf8Bytes(compactHistory) <= MAX_SERIALIZED_STATE_BYTES) {
        return compactHistory;
    }
    const singleHistory = { ...payload, workspace: trimWorkspaceHistory(payload.workspace, 1) };
    if (measureJsonUtf8Bytes(singleHistory) <= MAX_SERIALIZED_STATE_BYTES) {
        return singleHistory;
    }
    const activeOnly = { ...payload, workspace: keepOnlyActiveTabs(singleHistory.workspace) };
    if (measureJsonUtf8Bytes(activeOnly) <= MAX_SERIALIZED_STATE_BYTES) {
        return activeOnly;
    }
    return { ...activeOnly, workspace: stripWorkspaceTooltips(activeOnly.workspace) };
}

/**
 * Hydrates persisted per-tab state, preserving only a valid `viewMode` override.
 * @param {Record<string, unknown>} rawState Persisted tab state object.
 * @returns {Record<string, unknown>}
 */
function hydrateTabState(rawState) {
    const tabState = createExplorerTabState();
    if (typeof rawState?.viewMode === "string" && VALID_VIEW_MODES.has(rawState.viewMode)) {
        tabState.viewMode = /** @type {"columns" | "grid" | "list"} */ (rawState.viewMode);
    }
    return tabState;
}

/**
 * Returns true when `value` is a non-null, non-array object record.
 * @param {unknown} value Candidate value.
 * @returns {value is Record<string, any>}
 */
function isPlainRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Returns true when `candidatePath` is a non-empty bounded path valid for `mode`.
 * @param {unknown} candidatePath Candidate path string.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {candidatePath is string}
 */
function isSafeDirectoryPathForMode(candidatePath, mode) {
    if (
        typeof candidatePath !== "string" ||
        candidatePath.length === 0 ||
        !isWithinScalarLimit(candidatePath, MAX_PATH_SCALARS)
    ) {
        return false;
    }
    return mode === "system" ? isSafeSystemPath(candidatePath) : isSafeVaultRelativePath(candidatePath);
}

/**
 * Returns true when `state.workspace` is already a clean default single Home tab.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @returns {boolean}
 */
function isWorkspaceAlreadyDefault(state) {
    const workspace = state.workspace;
    if (workspace.split || workspace.panes.left.tabs.length !== 1) {
        return false;
    }
    const tab = workspace.panes.left.tabs[0];
    const defaultPath = getLocationPath(workspace.defaultLocation);
    const tabPath = getLocationPath(tab.location);
    return (
        tab.location.kind === "directory" &&
        tab.history.length === 1 &&
        tab.state?.viewMode === null &&
        normalizePathCompareKey(tabPath, state.capabilities.mode) ===
            normalizePathCompareKey(defaultPath, state.capabilities.mode)
    );
}

/**
 * Reduces each serialized pane to its active tab only for worst-case byte-budget compaction.
 * @param {UiSerializedSplitWorkspace} workspace Serialized workspace snapshot.
 * @returns {UiSerializedSplitWorkspace}
 */
function keepOnlyActiveTabs(workspace) {
    const keepActivePane = (pane) => {
        if (!Array.isArray(pane.tabs) || pane.tabs.length === 0) {
            return { activeTabIndex: 0, tabs: [] };
        }
        const index =
            Number.isInteger(pane.activeTabIndex) && pane.activeTabIndex >= 0 && pane.activeTabIndex < pane.tabs.length
                ? pane.activeTabIndex
                : 0;
        return { activeTabIndex: 0, tabs: [pane.tabs[index]] };
    };
    return {
        ...workspace,
        panes: {
            left: keepActivePane(workspace.panes.left),
            right: workspace.split ? keepActivePane(workspace.panes.right) : { activeTabIndex: 0, tabs: [] },
        },
    };
}

/**
 * Measures the UTF-8 byte length of `JSON.stringify(value)`.
 * @param {unknown} value JSON-serializable payload.
 * @returns {number}
 */
function measureJsonUtf8Bytes(value) {
    const encoded = JSON.stringify(value);
    if (UTF8_ENCODER) {
        return UTF8_ENCODER.encode(encoded).byteLength;
    }
    return encoded.length * 3;
}

/**
 * Validates the outer `version`, `mode`, `splitRatio`, and `workspace` shape of a saved payload.
 * @param {unknown} saved Candidate persisted state envelope.
 * @param {"system" | "vault"} activeMode Current filesystem backend mode.
 * @returns {{ splitRatio: number, workspace: Record<string, any> } | null}
 */
function parseSavedWorkspacePayload(saved, activeMode) {
    if (!isPlainRecord(saved) || saved.version !== EXPLORER_WORKSPACE_STATE_VERSION) {
        return null;
    }
    const data = saved.data;
    if (!isPlainRecord(data) || data.mode !== activeMode) {
        return null;
    }
    const workspace = data.workspace;
    if (
        !isPlainRecord(workspace) ||
        workspace.version !== 1 ||
        !isPlainRecord(workspace.panes) ||
        !isPlainRecord(workspace.panes.left) ||
        !Array.isArray(workspace.panes.left.tabs)
    ) {
        return null;
    }
    return {
        splitRatio: clampSplitRatio(data.splitRatio),
        workspace,
    };
}

/**
 * Validates and normalizes one hydrated location against capabilities and verified directories.
 * @param {UiWorkspaceLocation} location Candidate location from `hydrateSplitWorkspace`.
 * @param {UiWorkspaceLocation} homeLocation Default home location.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {Set<string>} verifiedKeys Verified directory compare keys.
 * @returns {UiWorkspaceLocation | null}
 */
function reconcileRestoredLocation(location, homeLocation, capabilities, verifiedKeys) {
    if (location.kind === "recents") {
        return capabilities.canRecents
            ? createExplorerLocation({ kind: "recents", title: "Recents" }, capabilities.homeLabel)
            : null;
    }
    if (location.kind === "trash") {
        return capabilities.canTrash
            ? createExplorerLocation({ kind: "trash", title: "Trash" }, capabilities.homeLabel)
            : null;
    }
    if (location.kind !== "directory") {
        return null;
    }
    const locationPath = getLocationPath(location);
    if (capabilities.mode === "vault" && locationPath === "") {
        return homeLocation;
    }
    if (!isSafeDirectoryPathForMode(locationPath, capabilities.mode)) {
        return null;
    }
    const compareKey = normalizePathCompareKey(locationPath, capabilities.mode);
    if (!verifiedKeys.has(compareKey)) {
        return null;
    }
    const homePath = getLocationPath(homeLocation);
    if (
        homePath.length > 0 &&
        compareKey === normalizePathCompareKey(homePath, capabilities.mode)
    ) {
        return homeLocation;
    }
    return createExplorerLocation({ kind: "directory", path: locationPath }, capabilities.homeLabel);
}

/**
 * Records one safe directory location path into `pathByKey`, ignoring root `""` in vault mode.
 * @param {unknown} rawLocation Candidate location record.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {Map<string, string>} pathByKey Deduplicated compare-key to raw-path map.
 */
function recordDirectoryLocationPath(rawLocation, mode, pathByKey) {
    if (!isPlainRecord(rawLocation) || rawLocation.kind !== "directory") {
        return;
    }
    const candidatePath = getLocationPath(rawLocation);
    if (!isSafeDirectoryPathForMode(candidatePath, mode)) {
        return;
    }
    const compareKey = normalizePathCompareKey(candidatePath, mode);
    if (compareKey.length > 0 && !pathByKey.has(compareKey)) {
        pathByKey.set(compareKey, candidatePath);
    }
}

/**
 * Appends surviving directory keys from one verification batch into `verifiedKeys`.
 * @param {ReadonlyArray<{ compareKey: string, exists: boolean }>} results Batch verification results.
 * @param {Set<string>} verifiedKeys Destination set of existing directory keys.
 */
function recordVerifiedChunk(results, verifiedKeys) {
    for (const item of results) {
        if (item.exists) {
            verifiedKeys.add(item.compareKey);
        }
    }
}

/**
 * Cancels active search jobs and clears runtime caches for both `"left"` and `"right"` panes.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_loader.js").PaneLoaderApi} loader Pane loader coordinator.
 * @param {StratomiconUiSelectionApi["clearSelection"]} clearSelection Host selection helper.
 */
function resetBothPanes(state, loader, clearSelection) {
    for (const paneId of /** @type {Array<ViewportPaneId>} */ (["left", "right"])) {
        loader.cancelPaneSearchJob(paneId);
        resetPaneRuntimeState(state.panes[paneId], clearSelection);
    }
}

/**
 * Serializes location `data` strictly to `{ path }` for directories and `{ path: "" }` otherwise.
 * @param {Record<string, unknown>} data Source location data bag.
 * @param {UiWorkspaceLocation} location Owning location.
 * @returns {Record<string, unknown>}
 */
function serializeLocationData(data, location) {
    const pathValue = location.kind === "directory" && typeof data?.path === "string" ? data.path : "";
    return { path: pathValue };
}

/**
 * Serializes per-tab state strictly to `{ viewMode }` when set, stripping transient UI state.
 * @param {Record<string, unknown>} tabState Source tab state.
 * @returns {Record<string, unknown>}
 */
function serializeTabState(tabState) {
    if (typeof tabState?.viewMode === "string" && VALID_VIEW_MODES.has(tabState.viewMode)) {
        return { viewMode: tabState.viewMode };
    }
    return {};
}

/**
 * Slices a serialized tab's history to at most `maxEntries` centered on `historyIndex`.
 * @param {UiSerializedWorkspaceTab} tab Serialized tab record.
 * @param {number} maxEntries Positive history entry limit.
 * @returns {UiSerializedWorkspaceTab}
 */
function sliceSerializedTabHistory(tab, maxEntries) {
    if (maxEntries <= 1) {
        return { ...tab, history: [tab.location], historyIndex: 0 };
    }
    const entries = Array.isArray(tab.history) ? tab.history : [tab.location];
    if (entries.length <= maxEntries) {
        const clamped = Math.max(0, Math.min(entries.length - 1, Number.isInteger(tab.historyIndex) ? tab.historyIndex : 0));
        return { ...tab, history: entries, historyIndex: clamped };
    }
    const clampedIndex = Math.max(
        0,
        Math.min(entries.length - 1, Number.isInteger(tab.historyIndex) ? tab.historyIndex : entries.length - 1)
    );
    let start = Math.max(0, clampedIndex - Math.floor(maxEntries / 2));
    if (start + maxEntries > entries.length) {
        start = entries.length - maxEntries;
    }
    return {
        ...tab,
        history: entries.slice(start, start + maxEntries),
        historyIndex: clampedIndex - start,
    };
}

/**
 * Strips redundant `tooltip` fields on serialized locations as a final size-compaction fallback.
 * @param {UiSerializedSplitWorkspace} workspace Serialized workspace snapshot.
 * @returns {UiSerializedSplitWorkspace}
 */
function stripWorkspaceTooltips(workspace) {
    const stripLocation = (loc) => ({ ...loc, tooltip: "" });
    const stripTab = (tab) => ({
        ...tab,
        history: tab.history.map(stripLocation),
        location: stripLocation(tab.location),
    });
    return {
        ...workspace,
        panes: {
            left: { ...workspace.panes.left, tabs: workspace.panes.left.tabs.map(stripTab) },
            right: { ...workspace.panes.right, tabs: workspace.panes.right.tabs.map(stripTab) },
        },
    };
}

/**
 * Synchronizes Shell split state, ratio, tabs, and pane listings after restoring while active owner.
 * @param {WorkspaceStateRuntime} runtime Controller workspace-state runtime bindings.
 * @returns {Promise<void>}
 */
async function syncActiveRestoredViewport(runtime) {
    const { lifecycleSignal, loader, shell, state, syncShellTabs } = runtime;
    if (typeof shell.setViewportSplit === "function") {
        const applied = shell.setViewportSplit(state.workspace.split, {
            focusPane: state.workspace.focusedPaneId,
            ratio: state.splitRatio,
        });
        if (state.workspace.split && applied === false) {
            state.ui.splitWorkspace.closeSplit(state.workspace, "left");
            await loader.releaseRightPaneResources();
        }
    }
    if (lifecycleSignal.aborted) {
        return;
    }
    syncShellTabs();
    await loader.refreshAllPanes();
}

/**
 * Bounds every serialized tab's history across both panes to `maxHistory` entries.
 * @param {UiSerializedSplitWorkspace} workspace Serialized workspace snapshot.
 * @param {number} maxHistory Maximum history entries per tab.
 * @returns {UiSerializedSplitWorkspace}
 */
function trimWorkspaceHistory(workspace, maxHistory) {
    return {
        ...workspace,
        panes: {
            left: {
                ...workspace.panes.left,
                tabs: workspace.panes.left.tabs.map((tab) => sliceSerializedTabHistory(tab, maxHistory)),
            },
            right: {
                ...workspace.panes.right,
                tabs: workspace.panes.right.tabs.map((tab) => sliceSerializedTabHistory(tab, maxHistory)),
            },
        },
    };
}

/**
 * Verifies all deduplicated directory paths in `workspace` against `adapter` in bounded chunks.
 * Returns `null` when aborted or superseded mid-verification.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {Record<string, any>} workspace Candidate serialized workspace snapshot.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {AbortSignal} lifecycleSignal Lifecycle abort signal.
 * @param {() => boolean} isSuperseded Staleness predicate for concurrent user navigation.
 * @returns {Promise<Set<string> | null>}
 */
async function verifyWorkspaceDirectoryPaths(adapter, workspace, mode, lifecycleSignal, isSuperseded) {
    /** @type {Map<string, string>} */
    const pathByKey = new Map();
    collectPaneDirectoryPaths(workspace.panes.left, mode, pathByKey);
    if (workspace.split) {
        collectPaneDirectoryPaths(workspace.panes.right, mode, pathByKey);
    }
    const entries = [...pathByKey.entries()];
    /** @type {Set<string>} */
    const verifiedKeys = new Set();
    for (let offset = 0; offset < entries.length; offset += MAX_VERIFY_CONCURRENCY) {
        if (lifecycleSignal.aborted || isSuperseded()) {
            return null;
        }
        const chunk = entries.slice(offset, offset + MAX_VERIFY_CONCURRENCY);
        const results = await Promise.all(
            chunk.map(async ([compareKey, dirPath]) => ({
                compareKey,
                exists: await verifyDirectoryExists(adapter, dirPath, mode, lifecycleSignal),
            }))
        );
        if (lifecycleSignal.aborted || isSuperseded()) {
            return null;
        }
        recordVerifiedChunk(results, verifiedKeys);
    }
    return verifiedKeys;
}

/** @typedef {import("./file_browser_state.js").ExplorerRuntimeState} ExplorerRuntimeState */

/**
 * @typedef {{
 *   mode: "system" | "vault",
 *   splitRatio: number,
 *   workspace: UiSerializedSplitWorkspace,
 * }} ExplorerWorkspaceStateData
 */

/**
 * @typedef {{
 *   clearSelection: StratomiconUiSelectionApi["clearSelection"],
 *   isActiveOwner: () => boolean,
 *   lifecycleSignal: AbortSignal,
 *   loader: import("./file_browser_loader.js").PaneLoaderApi,
 *   renderChromeOnly: () => void,
 *   shell: ShellPluginApi,
 *   state: ExplorerRuntimeState,
 *   syncShellTabs: () => void,
 * }} WorkspaceStateRuntime
 */
