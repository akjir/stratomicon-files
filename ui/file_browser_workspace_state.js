// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Per-vault multi-window `context.state` (`STRAT-PLUGIN-020`) serialization, sibling iframe
 * snapshot coordination, UTF-8 quota compaction, async directory reconciliation, hydration
 * (including v1 migration), and reset provider for `stratomicon-files`.
 */

import {
    createExplorerLocation,
    createExplorerViewState,
    getLocationPath,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    isWithinScalarLimit,
    normalizePathCompareKey,
    VALID_VIEW_MODES,
} from "./file_browser_model.js";
import { verifyDirectoryExists } from "./file_browser_session.js";
import { createExplorerNavigationOptions, resetPaneRuntimeState } from "./file_browser_state.js";
import {
    createWindowNavigation,
    hydrateWindowNavigation,
    serializeWindowNavigation,
} from "./file_browser_workspace.js";

const COMPACT_HISTORY_LIMIT = 4;
const DEFAULT_HISTORY_LIMIT = 16;
const DEFAULT_WINDOW_KEY = "default";
const FORBIDDEN_KEYS = Object.freeze(new Set(["__proto__", "constructor", "prototype"]));
const MAX_PATH_SCALARS = 512;
const MAX_TRACKED_WINDOWS = 16;
const MAX_VERIFIED_PATHS = 256;
const MAX_VERIFY_CONCURRENCY = 6;
const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;

export const EXPLORER_WORKSPACE_STATE_VERSION = 2;
export const MAX_SERIALIZED_STATE_BYTES = 56_000;

/**
 * Broadcasts this window's current navigation snapshot to sibling `stratomicon-files` iframes
 * so any sibling's `context.state` capture preserves every open window's folder and history.
 * @param {Partial<ShellPluginApi> | null | undefined} shell Host Shell API.
 * @param {string} pluginId Plugin identifier.
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 */
export function broadcastWindowStateSnapshot(shell, pluginId, state) {
    if (!state.windowId || typeof shell?.emit !== "function") {
        return;
    }
    try {
        void Promise.resolve(
            shell.emit(`${pluginId}:window-state`, {
                mode: state.capabilities.mode,
                snapshot: serializeSingleWindow(state),
                windowId: state.windowId,
            })
        ).catch(() => {});
    } catch {
        // Ignore broadcast errors in isolated test doubles.
    }
}

/**
 * Captures this window and known open sibling windows into a JSON-serializable `version: 2` snapshot
 * stripped of transient state and progressively compacted below Stratomicon's 64 KiB cap.
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 * @returns {ExplorerWorkspaceStateData}
 */
export function captureExplorerWorkspaceState(state) {
    const ownSnapshot = serializeSingleWindow(state);
    /** @type {Record<string, UiSerializedWindowNavigation>} */
    const windows = {};
    let count = 0;
    for (const [siblingId, siblingSnapshot] of state.siblingWindowStates.entries()) {
        if (
            count >= MAX_TRACKED_WINDOWS - 1 ||
            !isSafeWindowId(siblingId) ||
            siblingId === state.windowId ||
            !isPlainRecord(siblingSnapshot)
        ) {
            continue;
        }
        windows[siblingId] = sliceSerializedHistory(siblingSnapshot, DEFAULT_HISTORY_LIMIT);
        count += 1;
    }
    const ownKey = isSafeWindowId(state.windowId) ? state.windowId : DEFAULT_WINDOW_KEY;
    windows[ownKey] = ownSnapshot;
    const payload = {
        defaultWindow: ownSnapshot,
        mode: state.capabilities.mode,
        windows,
    };
    return compactPayloadToByteBudget(payload, ownKey);
}

/**
 * Captures a single-window snapshot for Tile Shell close-undo (`windowShell.onCaptureCloseState`).
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 * @returns {SingleWindowCloseStateData}
 */
export function captureSingleWindowCloseState(state) {
    return {
        mode: state.capabilities.mode,
        window: serializeSingleWindow(state),
    };
}

/**
 * Returns true when Stratomicon provides `context.state` session persistence APIs.
 * @param {Partial<ShellPluginContext> | null | undefined} context Plugin activation context.
 * @returns {boolean}
 */
export function hasHostWorkspaceStateApi(context) {
    const hostState = context?.state;
    return Boolean(
        typeof hostState?.registerProvider === "function" &&
            typeof hostState?.markDirty === "function" &&
            typeof hostState?.isEnabled === "function"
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
    if (!hasHostWorkspaceStateApi(context) || !context.state) {
        return () => {};
    }
    return context.state.registerProvider({
        autoRestore: true,
        capture: () => captureExplorerWorkspaceState(runtime.state),
        resetToDefault: () => resetExplorerWorkspaceState(runtime),
        restore: (saved) => restoreExplorerWorkspaceState(runtime, adapter, saved),
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    });
}

/**
 * Resets this explorer window to its Home directory and clears cached sibling snapshots.
 * @param {WorkspaceStateRuntime} runtime Controller workspace-state runtime bindings.
 * @returns {Promise<void>}
 */
export async function resetExplorerWorkspaceState(runtime) {
    const { clearSelection, isActiveOwner, lifecycleSignal, loader, renderChromeOnly, state, syncShellHeader } = runtime;
    if (lifecycleSignal.aborted) {
        return;
    }
    state.sessionRestoreEpoch += 1;
    state.siblingWindowStates.clear();
    if (!isActiveOwner() && isNavigationAlreadyDefault(state)) {
        state.sessionRestoreApplied = false;
        return;
    }
    state.restoringSession = true;
    try {
        state.sessionRestoreApplied = false;
        loader.cancelPaneSearchJob();
        resetPaneRuntimeState(state.pane, clearSelection);
        state.navigation = createWindowNavigation(
            state.navigation.defaultLocation,
            createExplorerNavigationOptions()
        );
        if (isActiveOwner()) {
            syncShellHeader();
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
 * Validates, asynchronously verifies directories for, and hydrates a persisted `context.state`
 * (`version: 2` multi-window, single-window close-restore, or legacy `version: 1`) payload.
 * Returns `false` only for invalid/incompatible/empty payloads; returns `undefined` when aborted,
 * superseded by user navigation, or preserved because explicit `launchParams` opened this window.
 * @param {WorkspaceStateRuntime} runtime Controller workspace-state runtime bindings.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {{ data: unknown, version: number } | null | undefined} saved Persisted state envelope.
 * @returns {Promise<boolean | undefined>}
 */
export async function restoreExplorerWorkspaceState(runtime, adapter, saved) {
    const { clearSelection, isActiveOwner, lifecycleSignal, loader, renderChromeOnly, state, syncShellHeader } = runtime;
    if (lifecycleSignal.aborted) {
        return undefined;
    }
    const parsed = parseSavedStatePayload(saved, state.capabilities.mode, state.windowId);
    if (parsed === null) {
        return false;
    }
    seedSiblingWindowStates(state, parsed.siblingEntries);
    if (state.launchLocationApplied) {
        return undefined;
    }
    if (!parsed.targetWindow) {
        return undefined;
    }
    state.sessionRestoreEpoch += 1;
    const expectedEpoch = state.sessionRestoreEpoch;
    const verifiedKeys = await verifyWindowDirectoryPaths(
        adapter,
        parsed.targetWindow,
        state.capabilities.mode,
        lifecycleSignal,
        () => state.sessionRestoreEpoch !== expectedEpoch
    );
    if (verifiedKeys === null || lifecycleSignal.aborted || state.sessionRestoreEpoch !== expectedEpoch) {
        return undefined;
    }
    const homeLocation = state.navigation.defaultLocation;
    const hydrated = hydrateWindowNavigation(parsed.targetWindow, homeLocation, {
        ...createExplorerNavigationOptions(),
        hydrateViewState,
        reconcileLocation: (location) =>
            reconcileRestoredLocation(location, homeLocation, state.capabilities, verifiedKeys),
    });
    if (hydrated === null) {
        return false;
    }
    state.restoringSession = true;
    try {
        loader.cancelPaneSearchJob();
        resetPaneRuntimeState(state.pane, clearSelection);
        state.navigation = hydrated;
        state.sessionRestoreApplied = true;
        if (lifecycleSignal.aborted || state.sessionRestoreEpoch !== expectedEpoch) {
            return undefined;
        }
        if (isActiveOwner()) {
            syncShellHeader();
            await loader.refreshAllPanes();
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
 * Progressively compacts a serialized multi-window snapshot until its UTF-8 JSON size fits `MAX_SERIALIZED_STATE_BYTES`.
 * @param {ExplorerWorkspaceStateData} payload Initial bounded snapshot.
 * @param {string} ownKey Window key of the active capturing window.
 * @returns {ExplorerWorkspaceStateData}
 */
function compactPayloadToByteBudget(payload, ownKey) {
    if (measureJsonUtf8Bytes(payload) <= MAX_SERIALIZED_STATE_BYTES) {
        return payload;
    }
    const compactHistory = trimAllWindowsHistory(payload, COMPACT_HISTORY_LIMIT);
    if (measureJsonUtf8Bytes(compactHistory) <= MAX_SERIALIZED_STATE_BYTES) {
        return compactHistory;
    }
    const singleHistory = trimAllWindowsHistory(payload, 1);
    if (measureJsonUtf8Bytes(singleHistory) <= MAX_SERIALIZED_STATE_BYTES) {
        return singleHistory;
    }
    const strippedTooltips = stripAllTooltips(singleHistory);
    if (measureJsonUtf8Bytes(strippedTooltips) <= MAX_SERIALIZED_STATE_BYTES) {
        return strippedTooltips;
    }
    const ownOnly = strippedTooltips.windows[ownKey] ?? strippedTooltips.defaultWindow;
    return {
        defaultWindow: ownOnly,
        mode: payload.mode,
        windows: { [ownKey]: ownOnly },
    };
}

/**
 * Hydrates persisted per-window view state, preserving only a valid `viewMode` override.
 * @param {Record<string, unknown>} rawState Persisted view state object.
 * @returns {Record<string, unknown>}
 */
function hydrateViewState(rawState) {
    const viewState = createExplorerViewState();
    if (typeof rawState?.viewMode === "string" && VALID_VIEW_MODES.has(rawState.viewMode)) {
        viewState.viewMode = /** @type {"columns" | "grid" | "list"} */ (rawState.viewMode);
    }
    return viewState;
}

/**
 * Returns true when `state.navigation` is already a clean default Home view.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @returns {boolean}
 */
function isNavigationAlreadyDefault(state) {
    const nav = state.navigation;
    const defaultPath = getLocationPath(nav.defaultLocation);
    const activePath = getLocationPath(nav.location);
    return (
        nav.location.kind === "directory" &&
        nav.history.length === 1 &&
        nav.state?.viewMode === null &&
        normalizePathCompareKey(activePath, state.capabilities.mode) ===
            normalizePathCompareKey(defaultPath, state.capabilities.mode)
    );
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
 * Returns true when `rawId` is a safe non-empty, prototype-safe window identifier string.
 * @param {unknown} rawId Candidate window ID.
 * @returns {rawId is string}
 */
function isSafeWindowId(rawId) {
    return (
        typeof rawId === "string" &&
        rawId.length > 0 &&
        rawId.length <= 128 &&
        !FORBIDDEN_KEYS.has(rawId)
    );
}

/**
 * Measures the UTF-8 byte length of `JSON.stringify(value)`.
 * @param {unknown} value JSON-serializable payload.
 * @returns {number}
 */
function measureJsonUtf8Bytes(value) {
    const encoded = JSON.stringify(value);
    return UTF8_ENCODER ? UTF8_ENCODER.encode(encoded).byteLength : encoded.length * 3;
}

/**
 * Validates and extracts target window + sibling entries from v2 multi-window, single-window
 * close-restore, or legacy v1 split-workspace state payloads.
 * @param {unknown} saved Candidate persisted state envelope.
 * @param {"system" | "vault"} activeMode Current filesystem backend mode.
 * @param {string | null} windowId Current Tile Window identifier.
 * @returns {{ siblingEntries: Array<[string, Record<string, any>]>, targetWindow: Record<string, any> | null } | null}
 */
function parseSavedStatePayload(saved, activeMode, windowId) {
    if (!isPlainRecord(saved) || !isPlainRecord(saved.data) || saved.data.mode !== activeMode) {
        return null;
    }
    const data = saved.data;
    if (saved.version === 1) {
        if (!isPlainRecord(data.workspace) || data.workspace.version !== 1) {
            return null;
        }
        return { siblingEntries: [], targetWindow: data.workspace };
    }
    if (saved.version !== EXPLORER_WORKSPACE_STATE_VERSION) {
        return null;
    }
    if (isPlainRecord(data.window) && isPlainRecord(data.window.location)) {
        return { siblingEntries: [], targetWindow: data.window };
    }
    if (!isPlainRecord(data.windows)) {
        return null;
    }
    /** @type {Array<[string, Record<string, any>]>} */
    const siblingEntries = [];
    /** @type {Record<string, any> | null} */
    let matchedOwn = null;
    for (const [key, value] of Object.entries(data.windows)) {
        if (!isSafeWindowId(key) || !isPlainRecord(value) || !isPlainRecord(value.location)) {
            continue;
        }
        if (windowId && key === windowId) {
            matchedOwn = value;
        } else {
            siblingEntries.push([key, value]);
        }
    }
    const fallbackWindow =
        isPlainRecord(data.defaultWindow) && isPlainRecord(data.defaultWindow.location)
            ? data.defaultWindow
            : siblingEntries[0]?.[1] ?? null;
    const targetWindow = matchedOwn ?? (siblingEntries.length === 0 || !windowId ? fallbackWindow : null);
    if (!matchedOwn && !fallbackWindow) {
        return null;
    }
    return { siblingEntries, targetWindow };
}

/**
 * Validates and normalizes one hydrated location against capabilities and verified directories.
 * @param {UiWorkspaceLocation} location Candidate location from `hydrateWindowNavigation`.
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
 * Seeds `state.siblingWindowStates` with persisted sibling entries without overwriting live snapshots.
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 * @param {ReadonlyArray<[string, Record<string, any>]>} siblingEntries Saved sibling entries.
 */
function seedSiblingWindowStates(state, siblingEntries) {
    for (const [siblingId, snapshot] of siblingEntries) {
        if (!state.siblingWindowStates.has(siblingId) && state.siblingWindowStates.size < MAX_TRACKED_WINDOWS) {
            state.siblingWindowStates.set(siblingId, /** @type {UiSerializedWindowNavigation} */ (snapshot));
        }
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
 * Serializes this window's navigation state bounded to `DEFAULT_HISTORY_LIMIT` entries.
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 * @returns {UiSerializedWindowNavigation}
 */
function serializeSingleWindow(state) {
    const serialized = serializeWindowNavigation(state.navigation, {
        serializeLocationData,
        serializeViewState,
    });
    return sliceSerializedHistory(serialized, DEFAULT_HISTORY_LIMIT);
}

/**
 * Serializes per-window view state strictly to `{ viewMode }` when set, stripping transient UI state.
 * @param {Record<string, unknown>} viewState Source view state.
 * @returns {Record<string, unknown>}
 */
function serializeViewState(viewState) {
    if (typeof viewState?.viewMode === "string" && VALID_VIEW_MODES.has(viewState.viewMode)) {
        return { viewMode: viewState.viewMode };
    }
    return {};
}

/**
 * Slices a serialized window navigation history to at most `maxEntries` centered on `historyIndex`.
 * @param {UiSerializedWindowNavigation} windowState Serialized window navigation record.
 * @param {number} maxEntries Positive history entry limit.
 * @returns {UiSerializedWindowNavigation}
 */
function sliceSerializedHistory(windowState, maxEntries) {
    if (maxEntries <= 1) {
        return { ...windowState, history: [windowState.location], historyIndex: 0 };
    }
    const entries = Array.isArray(windowState.history) ? windowState.history : [windowState.location];
    if (entries.length <= maxEntries) {
        const clamped = Math.max(
            0,
            Math.min(entries.length - 1, Number.isInteger(windowState.historyIndex) ? windowState.historyIndex : 0)
        );
        return { ...windowState, history: entries, historyIndex: clamped };
    }
    const clampedIndex = Math.max(
        0,
        Math.min(entries.length - 1, Number.isInteger(windowState.historyIndex) ? windowState.historyIndex : entries.length - 1)
    );
    let start = Math.max(0, clampedIndex - Math.floor(maxEntries / 2));
    if (start + maxEntries > entries.length) {
        start = entries.length - maxEntries;
    }
    return {
        ...windowState,
        history: entries.slice(start, start + maxEntries),
        historyIndex: clampedIndex - start,
    };
}

/**
 * Strips redundant `tooltip` fields across all serialized windows as a final size-compaction step.
 * @param {ExplorerWorkspaceStateData} payload Serialized multi-window payload.
 * @returns {ExplorerWorkspaceStateData}
 */
function stripAllTooltips(payload) {
    const stripLoc = (loc) => ({ ...loc, tooltip: "" });
    const stripWin = (win) => ({
        ...win,
        history: win.history.map(stripLoc),
        location: stripLoc(win.location),
    });
    /** @type {Record<string, UiSerializedWindowNavigation>} */
    const nextWindows = {};
    for (const [key, win] of Object.entries(payload.windows)) {
        nextWindows[key] = stripWin(win);
    }
    return {
        defaultWindow: stripWin(payload.defaultWindow),
        mode: payload.mode,
        windows: nextWindows,
    };
}

/**
 * Bounds every serialized window's history in `payload` to `maxHistory` entries.
 * @param {ExplorerWorkspaceStateData} payload Serialized multi-window payload.
 * @param {number} maxHistory Maximum history entries per window.
 * @returns {ExplorerWorkspaceStateData}
 */
function trimAllWindowsHistory(payload, maxHistory) {
    /** @type {Record<string, UiSerializedWindowNavigation>} */
    const nextWindows = {};
    for (const [key, win] of Object.entries(payload.windows)) {
        nextWindows[key] = sliceSerializedHistory(win, maxHistory);
    }
    return {
        defaultWindow: sliceSerializedHistory(payload.defaultWindow, maxHistory),
        mode: payload.mode,
        windows: nextWindows,
    };
}

/**
 * Collects unique safe directory paths from a single serialized window (or legacy v1 workspace) record.
 * @param {Record<string, any>} rawWindow Serialized window or legacy v1 workspace record.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {Map<string, string>}
 */
function collectWindowDirectoryPaths(rawWindow, mode) {
    /** @type {Map<string, string>} */
    const pathByKey = new Map();
    let candidate = rawWindow;
    if (!isPlainRecord(candidate.location) && isPlainRecord(candidate.panes)) {
        const preferredPane =
            candidate.focusedPaneId === "right" && isPlainRecord(candidate.panes.right)
                ? candidate.panes.right
                : candidate.panes.left;
        const activePane =
            isPlainRecord(preferredPane) && Array.isArray(preferredPane.tabs) && preferredPane.tabs.length > 0
                ? preferredPane
                : candidate.panes.left;
        if (isPlainRecord(activePane) && Array.isArray(activePane.tabs) && activePane.tabs.length > 0) {
            const idx = Number.isInteger(activePane.activeTabIndex) ? activePane.activeTabIndex : 0;
            candidate = activePane.tabs[Math.max(0, Math.min(activePane.tabs.length - 1, idx))] ?? {};
        }
    }
    recordDirectoryLocationPath(candidate.location, mode, pathByKey);
    if (Array.isArray(candidate.history)) {
        for (const entry of candidate.history) {
            if (pathByKey.size >= MAX_VERIFIED_PATHS) {
                break;
            }
            recordDirectoryLocationPath(entry, mode, pathByKey);
        }
    }
    return pathByKey;
}

/**
 * Verifies all deduplicated directory paths in `rawWindow` against `adapter` in bounded chunks.
 * Returns `null` when aborted or superseded mid-verification.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {Record<string, any>} rawWindow Candidate serialized window snapshot.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {AbortSignal} lifecycleSignal Lifecycle abort signal.
 * @param {() => boolean} isSuperseded Staleness predicate for concurrent user navigation.
 * @returns {Promise<Set<string> | null>}
 */
async function verifyWindowDirectoryPaths(adapter, rawWindow, mode, lifecycleSignal, isSuperseded) {
    const pathByKey = collectWindowDirectoryPaths(rawWindow, mode);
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
        for (const item of results) {
            if (item.exists) {
                verifiedKeys.add(item.compareKey);
            }
        }
    }
    return verifiedKeys;
}

/** @typedef {import("./file_browser_state.js").ExplorerRuntimeState} ExplorerRuntimeState */

/**
 * @typedef {{
 *   defaultWindow: UiSerializedWindowNavigation,
 *   mode: "system" | "vault",
 *   windows: Record<string, UiSerializedWindowNavigation>,
 * }} ExplorerWorkspaceStateData
 */

/**
 * @typedef {{
 *   mode: "system" | "vault",
 *   window: UiSerializedWindowNavigation,
 * }} SingleWindowCloseStateData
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
 *   syncShellHeader: () => void,
 * }} WorkspaceStateRuntime
 */
