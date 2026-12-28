// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Per-vault multi-window `context.state` (`STRAT-PLUGIN-020`) serialization, sibling iframe
 * snapshot coordination, UTF-8 quota compaction, async directory reconciliation, hydration
 * (including v1 migration), and reset provider for `stratomicon-files`.
 */

import {
    createExplorerLocation, createExplorerViewState, extractLocationTitle, getLocationPath,
    normalizePathCompareKey, stripControlCharacters, VALID_VIEW_MODES,
} from "./file_browser_model.js";
import { isPathCompatibleWithMode } from "./file_browser_navigation_helpers.js";
import { verifyDirectoryExists } from "./file_browser_session.js";
import { createExplorerNavigationOptions, resetPaneRuntimeState } from "./file_browser_state.js";
import { createWindowNavigation, hydrateWindowNavigation, serializeWindowNavigation } from "./file_browser_workspace.js";

const COMPACT_HISTORY_LIMIT = 4;
const DEFAULT_HISTORY_LIMIT = 16;
const DEFAULT_MAX_HISTORY = 64;
const DEFAULT_WINDOW_KEY = "default";
const FORBIDDEN_KEYS = Object.freeze(new Set(["__proto__", "constructor", "prototype"]));
const MAX_LOCATION_ICON_CHARS = 64;
const MAX_LOCATION_TEXT_CHARS = 512;
const MAX_TRACKED_WINDOWS = 16;
const MAX_VERIFY_CONCURRENCY = 6;
/** @type {WeakMap<ExplorerRuntimeState, number>} */
const RESTORING_SESSION_DEPTHS = new WeakMap();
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
    const mode = state.capabilities.mode;
    const ownSnapshot = serializeSingleWindow(state);
    /** @type {Record<string, UiSerializedWindowNavigation>} */
    const windows = {};
    let count = 0;
    for (const [siblingId, siblingSnapshot] of state.siblingWindowStates.entries()) {
        if (count >= MAX_TRACKED_WINDOWS - 1 || !isSafeWindowId(siblingId) || siblingId === state.windowId) {
            continue;
        }
        const sanitized = sanitizeSerializedWindowSnapshot(siblingSnapshot, mode);
        if (sanitized === null) {
            continue;
        }
        windows[siblingId] = sliceSerializedHistory(sanitized, DEFAULT_HISTORY_LIMIT);
        count += 1;
    }
    const ownKey = isSafeWindowId(state.windowId) ? state.windowId : DEFAULT_WINDOW_KEY;
    windows[ownKey] = ownSnapshot;
    return compactPayloadToByteBudget({ defaultWindow: ownSnapshot, mode, windows }, ownKey);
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
 * Suppresses `autoRestore` when `launchParams` or close-undo `restoredState` already navigated this window.
 * @param {ShellPluginContext} context Plugin activation context.
 * @param {WorkspaceStateRuntime} runtime Controller workspace-state runtime bindings.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {{ autoRestore?: boolean } | null} [options] Optional provider overrides.
 * @returns {() => void}
 */
export function registerExplorerWorkspaceStateProvider(context, runtime, adapter, options = null) {
    if (!hasHostWorkspaceStateApi(context) || !context.state) {
        return () => {};
    }
    const { state } = runtime;
    const autoRestore =
        typeof options?.autoRestore === "boolean"
            ? options.autoRestore
            : !state.launchLocationApplied && !state.sessionRestoreApplied;
    return context.state.registerProvider({
        autoRestore,
        capture: () => captureExplorerWorkspaceState(state),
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
    const { isActiveOwner, lifecycleSignal, state } = runtime;
    if (lifecycleSignal.aborted) {
        return;
    }
    state.sessionRestoreEpoch += 1;
    state.launchLocationApplied = false;
    state.siblingWindowStates.clear();
    if (!isActiveOwner() && isNavigationAlreadyDefault(state)) {
        state.sessionRestoreApplied = false;
        return;
    }
    const nextNavigation = createWindowNavigation(
        state.navigation.defaultLocation,
        createExplorerNavigationOptions()
    );
    await commitSessionNavigation(runtime, nextNavigation, false, null);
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
    const { lifecycleSignal, state } = runtime;
    if (lifecycleSignal.aborted) {
        return undefined;
    }
    const parsed = parseSavedStatePayload(saved, state.capabilities.mode, state.windowId);
    if (parsed === null) {
        return false;
    }
    seedSiblingWindowStates(state, parsed.siblingEntries);
    if (state.launchLocationApplied || !parsed.targetWindow) {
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
    return commitSessionNavigation(runtime, hydrated, true, expectedEpoch);
}

/**
 * Strictly validates and projects a serialized single-window snapshot onto
 * `{ history, historyIndex, location, state, version: 1 }` with mode-compatible paths,
 * non-empty bounded history (`<= 64`), and fresh prototype-safe plain objects.
 * @param {unknown} raw Candidate persisted or sibling window snapshot.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {UiSerializedWindowNavigation | null}
 */
export function sanitizeSerializedWindowSnapshot(raw, mode) {
    if ((mode !== "system" && mode !== "vault") || !isPlainRecord(raw)) {
        return null;
    }
    const rawVersion = readOwnValue(raw, "version");
    if (rawVersion !== undefined && rawVersion !== 1) {
        return null;
    }
    const location = sanitizeSerializedLocation(readOwnValue(raw, "location"), mode);
    if (location === null) {
        return null;
    }
    const { history, historyIndex } = sanitizeSerializedHistory(
        readOwnValue(raw, "history"),
        readOwnValue(raw, "historyIndex"),
        location,
        mode
    );
    return {
        history,
        historyIndex,
        location,
        state: serializeViewState(readOwnValue(raw, "state")),
        version: 1,
    };
}

function clampHistoryIndex(rawIndex, length, fallbackIndex) {
    const candidate = typeof rawIndex === "number" && Number.isInteger(rawIndex) ? rawIndex : fallbackIndex;
    return Math.max(0, Math.min(length - 1, candidate));
}

/**
 * Collects unique safe directory paths from a serialized window or legacy v1 workspace,
 * bounding history scans to `DEFAULT_MAX_HISTORY` and inferring missing v1 tab `.location`.
 * @param {Record<string, any>} rawWindow Serialized window or legacy v1 workspace record.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {Map<string, string>}
 */
function collectWindowDirectoryPaths(rawWindow, mode) {
    /** @type {Map<string, string>} */
    const pathByKey = new Map();
    const candidate = extractLegacyV1Candidate(rawWindow);
    recordDirectoryLocationPath(candidate.location, mode, pathByKey);
    if (Array.isArray(candidate.history) && candidate.history.length > 0) {
        const clampedIndex = clampHistoryIndex(candidate.historyIndex, candidate.history.length, candidate.history.length - 1);
        const windowStart = computeHistoryWindowStart(candidate.history.length, clampedIndex, DEFAULT_MAX_HISTORY);
        const windowLength = Math.min(candidate.history.length - windowStart, DEFAULT_MAX_HISTORY);
        for (let offset = 0; offset < windowLength; offset += 1) {
            recordDirectoryLocationPath(candidate.history[windowStart + offset], mode, pathByKey);
        }
    }
    return pathByKey;
}

/**
 * Commits a reset or restored navigation state while maintaining nested `restoringSession` depth.
 * @param {WorkspaceStateRuntime} runtime Controller workspace-state runtime bindings.
 * @param {UiWindowNavigationState} nextNavigation Next navigation state to commit.
 * @param {boolean} sessionRestoreApplied Target `state.sessionRestoreApplied` value.
 * @param {number | null} expectedEpoch Optional staleness epoch guard for async restores.
 * @returns {Promise<boolean | undefined>}
 */
async function commitSessionNavigation(runtime, nextNavigation, sessionRestoreApplied, expectedEpoch) {
    const { clearSelection, isActiveOwner, lifecycleSignal, loader, renderChromeOnly, state, syncShellHeader } = runtime;
    enterRestoringSession(state);
    try {
        loader.cancelPaneSearchJob();
        resetPaneRuntimeState(state.pane, clearSelection);
        state.navigation = nextNavigation;
        state.sessionRestoreApplied = sessionRestoreApplied;
        if (lifecycleSignal.aborted || (expectedEpoch !== null && state.sessionRestoreEpoch !== expectedEpoch)) {
            return undefined;
        }
        syncShellHeader?.();
        if (isActiveOwner()) {
            await loader.refreshAllPanes();
        } else {
            state.dirtyWhileInactive = true;
            renderChromeOnly();
        }
        return true;
    } finally {
        leaveRestoringSession(state);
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

function computeHistoryWindowStart(length, clampedIndex, maxEntries) {
    return length > maxEntries ? Math.min(clampedIndex, length - maxEntries) : 0;
}

function enterRestoringSession(state) {
    const nextDepth = (RESTORING_SESSION_DEPTHS.get(state) ?? 0) + 1;
    RESTORING_SESSION_DEPTHS.set(state, nextDepth);
    state.restoringSession = true;
}

function extractLegacyV1Candidate(rawWindow) {
    if (isPlainRecord(rawWindow.location) || !isPlainRecord(rawWindow.panes)) {
        return rawWindow;
    }
    const preferredPane =
        rawWindow.focusedPaneId === "right" && isPlainRecord(rawWindow.panes.right)
            ? rawWindow.panes.right
            : rawWindow.panes.left;
    const fallbackPane =
        preferredPane === rawWindow.panes.right ? rawWindow.panes.left : rawWindow.panes.right;
    return selectLegacyV1PaneTab(preferredPane) ?? selectLegacyV1PaneTab(fallbackPane) ?? {};
}

/**
 * Hydrates persisted per-window view state, preserving only a valid `viewMode` override.
 * @param {Record<string, unknown>} rawState Persisted view state object.
 * @returns {Record<string, unknown>}
 */
function hydrateViewState(rawState) {
    const viewState = createExplorerViewState();
    const viewMode = isPlainRecord(rawState) ? readOwnValue(rawState, "viewMode") : undefined;
    if (typeof viewMode === "string" && VALID_VIEW_MODES.has(viewMode)) {
        viewState.viewMode = /** @type {"grid" | "list"} */ (viewMode);
    }
    return viewState;
}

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
 * @param {unknown} value Candidate value.
 * @returns {value is Record<string, any>}
 */
function isPlainRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} rawId Candidate window ID.
 * @returns {rawId is string}
 */
function isSafeWindowId(rawId) {
    return typeof rawId === "string" && rawId.length > 0 && rawId.length <= 128 && !FORBIDDEN_KEYS.has(rawId);
}

function isValidSnapshotDirectoryPath(candidatePath, mode) {
    if (typeof candidatePath !== "string") {
        return false;
    }
    if (mode === "vault" && candidatePath === "") {
        return true;
    }
    return isPathCompatibleWithMode(candidatePath, mode);
}

function leaveRestoringSession(state) {
    const nextDepth = Math.max(0, (RESTORING_SESSION_DEPTHS.get(state) ?? 0) - 1);
    if (nextDepth === 0) {
        RESTORING_SESSION_DEPTHS.delete(state);
    } else {
        RESTORING_SESSION_DEPTHS.set(state, nextDepth);
    }
    state.restoringSession = nextDepth > 0;
}

function mapPayloadWindows(payload, transform) {
    /** @type {Record<string, UiSerializedWindowNavigation>} */
    const nextWindows = {};
    for (const [key, win] of Object.entries(payload.windows)) {
        if (isSafeWindowId(key)) {
            nextWindows[key] = transform(win);
        }
    }
    return {
        defaultWindow: transform(payload.defaultWindow),
        mode: payload.mode,
        windows: nextWindows,
    };
}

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
    if (!isPlainRecord(saved)) {
        return null;
    }
    const data = readOwnValue(saved, "data");
    const version = readOwnValue(saved, "version");
    if (!isPlainRecord(data) || readOwnValue(data, "mode") !== activeMode) {
        return null;
    }
    if (version === 1) {
        const workspace = readOwnValue(data, "workspace");
        return isPlainRecord(workspace) && readOwnValue(workspace, "version") === 1
            ? { siblingEntries: [], targetWindow: workspace }
            : null;
    }
    if (version !== EXPLORER_WORKSPACE_STATE_VERSION) {
        return null;
    }
    const singleWindow = readOwnValue(data, "window");
    if (isPlainRecord(singleWindow) && isPlainRecord(readOwnValue(singleWindow, "location"))) {
        return { siblingEntries: [], targetWindow: singleWindow };
    }
    const rawWindows = readOwnValue(data, "windows");
    if (!isPlainRecord(rawWindows)) {
        return null;
    }
    /** @type {Array<[string, Record<string, any>]>} */
    const siblingEntries = [];
    /** @type {Record<string, any> | null} */
    let matchedOwn = null;
    for (const [key, value] of Object.entries(rawWindows)) {
        if (!isSafeWindowId(key) || !isPlainRecord(value) || !isPlainRecord(readOwnValue(value, "location"))) {
            continue;
        }
        if (windowId && key === windowId) {
            matchedOwn = value;
        } else {
            siblingEntries.push([key, value]);
        }
    }
    const rawDefault = readOwnValue(data, "defaultWindow");
    const fallbackWindow =
        isPlainRecord(rawDefault) && isPlainRecord(readOwnValue(rawDefault, "location"))
            ? rawDefault
            : siblingEntries[0]?.[1] ?? null;
    const targetWindow = matchedOwn ?? (siblingEntries.length === 0 || !windowId ? fallbackWindow : null);
    return !matchedOwn && !fallbackWindow ? null : { siblingEntries, targetWindow };
}

function readOwnLocationPath(rawLocation) {
    const rawData = readOwnValue(rawLocation, "data");
    if (isPlainRecord(rawData) && Object.hasOwn(rawData, "path")) {
        return typeof rawData.path === "string" ? rawData.path : null;
    }
    if (Object.hasOwn(rawLocation, "path")) {
        return typeof rawLocation.path === "string" ? rawLocation.path : null;
    }
    if (Object.hasOwn(rawLocation, "key")) {
        return typeof rawLocation.key === "string" ? rawLocation.key : null;
    }
    return null;
}

function readOwnValue(record, key) {
    return Object.hasOwn(record, key) ? record[key] : undefined;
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
    if (!isPathCompatibleWithMode(locationPath, capabilities.mode)) {
        return null;
    }
    const compareKey = normalizePathCompareKey(locationPath, capabilities.mode);
    if (!verifiedKeys.has(compareKey)) {
        return null;
    }
    const homePath = getLocationPath(homeLocation);
    if (homePath.length > 0 && compareKey === normalizePathCompareKey(homePath, capabilities.mode)) {
        return homeLocation;
    }
    return createExplorerLocation({ kind: "directory", path: locationPath }, capabilities.homeLabel);
}

function recordDirectoryLocationPath(rawLocation, mode, pathByKey) {
    if (!isPlainRecord(rawLocation) || rawLocation.kind !== "directory") {
        return;
    }
    const candidatePath = getLocationPath(rawLocation);
    if (!isPathCompatibleWithMode(candidatePath, mode)) {
        return;
    }
    const compareKey = normalizePathCompareKey(candidatePath, mode);
    if (compareKey.length > 0 && !pathByKey.has(compareKey)) {
        pathByKey.set(compareKey, candidatePath);
    }
}

function sanitizeSerializedHistory(rawHistory, rawHistoryIndex, fallbackLocation, mode) {
    if (!Array.isArray(rawHistory) || rawHistory.length === 0) {
        return { history: [fallbackLocation], historyIndex: 0 };
    }
    const clampedRawIndex = clampHistoryIndex(rawHistoryIndex, rawHistory.length, rawHistory.length - 1);
    const windowStart = computeHistoryWindowStart(rawHistory.length, clampedRawIndex, DEFAULT_MAX_HISTORY);
    const windowLength = Math.min(rawHistory.length - windowStart, DEFAULT_MAX_HISTORY);
    const adjustedRawIndex = clampedRawIndex - windowStart;
    /** @type {Array<UiWorkspaceLocation>} */
    const history = [];
    let resolvedIndex = -1;
    for (let offset = 0; offset < windowLength; offset += 1) {
        const sanitized = sanitizeSerializedLocation(rawHistory[windowStart + offset], mode);
        if (sanitized === null) {
            continue;
        }
        history.push(sanitized);
        if (offset <= adjustedRawIndex) {
            resolvedIndex = history.length - 1;
        }
    }
    if (history.length === 0) {
        return { history: [fallbackLocation], historyIndex: 0 };
    }
    return { history, historyIndex: clampHistoryIndex(resolvedIndex, history.length, 0) };
}

function sanitizeSerializedLocation(rawLocation, mode) {
    if (!isPlainRecord(rawLocation)) {
        return null;
    }
    const rawKind = readOwnValue(rawLocation, "kind");
    if (rawKind !== "directory" && rawKind !== "recents" && rawKind !== "trash") {
        return null;
    }
    let pathValue = "";
    if (rawKind === "directory") {
        const candidatePath = readOwnLocationPath(rawLocation);
        if (candidatePath === null || !isValidSnapshotDirectoryPath(candidatePath, mode)) {
            return null;
        }
        pathValue = candidatePath;
    }
    const defaultTitle =
        rawKind === "recents"
            ? "Recents"
            : rawKind === "trash"
              ? "Trash"
              : extractLocationTitle({ kind: "directory", path: pathValue }, mode === "system" ? "~" : "Vault");
    const rawTitle = readOwnValue(rawLocation, "title");
    const cleanTitle =
        typeof rawTitle === "string" ? stripControlCharacters(rawTitle, MAX_LOCATION_TEXT_CHARS).trim() : "";
    const title = cleanTitle.length > 0 ? cleanTitle : defaultTitle;
    const rawTooltip = readOwnValue(rawLocation, "tooltip");
    const tooltip =
        typeof rawTooltip === "string" ? stripControlCharacters(rawTooltip, MAX_LOCATION_TEXT_CHARS) : pathValue || title;
    const rawIcon = readOwnValue(rawLocation, "icon");
    const cleanIcon =
        typeof rawIcon === "string" ? stripControlCharacters(rawIcon, MAX_LOCATION_ICON_CHARS).trim() : "";
    return {
        data: { path: pathValue },
        icon: cleanIcon.length > 0 ? cleanIcon : null,
        key: rawKind === "directory" ? pathValue : rawKind,
        kind: rawKind,
        title,
        tooltip,
    };
}

function seedSiblingWindowStates(state, siblingEntries) {
    const mode = state.capabilities.mode;
    for (const [siblingId, rawSnapshot] of siblingEntries) {
        if (
            !isSafeWindowId(siblingId) ||
            siblingId === state.windowId ||
            state.siblingWindowStates.has(siblingId) ||
            state.siblingWindowStates.size >= MAX_TRACKED_WINDOWS
        ) {
            continue;
        }
        const sanitized = sanitizeSerializedWindowSnapshot(rawSnapshot, mode);
        if (sanitized !== null) {
            state.siblingWindowStates.set(siblingId, sanitized);
        }
    }
}

function selectLegacyV1PaneTab(pane) {
    if (!isPlainRecord(pane) || !Array.isArray(pane.tabs) || pane.tabs.length === 0) {
        return null;
    }
    const activeTab = pane.tabs[clampHistoryIndex(pane.activeTabIndex, pane.tabs.length, 0)];
    if (!isPlainRecord(activeTab)) {
        return null;
    }
    if (isPlainRecord(activeTab.location)) {
        return activeTab;
    }
    if (Array.isArray(activeTab.history) && activeTab.history.length > 0) {
        const inferredLocation = activeTab.history[clampHistoryIndex(activeTab.historyIndex, activeTab.history.length, activeTab.history.length - 1)];
        if (isPlainRecord(inferredLocation)) {
            return { ...activeTab, location: inferredLocation };
        }
    }
    return null;
}

function serializeLocationData(data, location) {
    return { path: location.kind === "directory" && typeof data?.path === "string" ? data.path : "" };
}

function serializeSingleWindow(state) {
    return sliceSerializedHistory(
        serializeWindowNavigation(state.navigation, { serializeLocationData, serializeViewState }),
        DEFAULT_HISTORY_LIMIT
    );
}

function serializeViewState(viewState) {
    const viewMode = isPlainRecord(viewState) ? readOwnValue(viewState, "viewMode") : undefined;
    return typeof viewMode === "string" && VALID_VIEW_MODES.has(viewMode) ? { viewMode } : {};
}

function sliceSerializedHistory(windowState, maxEntries) {
    if (maxEntries <= 1) {
        return { ...windowState, history: [windowState.location], historyIndex: 0 };
    }
    const entries = Array.isArray(windowState.history) ? windowState.history : [windowState.location];
    if (entries.length <= maxEntries) {
        return { ...windowState, history: entries, historyIndex: clampHistoryIndex(windowState.historyIndex, entries.length, 0) };
    }
    const clampedIndex = clampHistoryIndex(windowState.historyIndex, entries.length, entries.length - 1);
    let start = Math.max(0, clampedIndex - Math.floor(maxEntries / 2));
    if (start + maxEntries > entries.length) {
        start = entries.length - maxEntries;
    }
    return { ...windowState, history: entries.slice(start, start + maxEntries), historyIndex: clampedIndex - start };
}

function stripAllTooltips(payload) {
    const stripLoc = (loc) => ({ ...loc, tooltip: "" });
    return mapPayloadWindows(payload, (win) => ({
        ...win,
        history: win.history.map(stripLoc),
        location: stripLoc(win.location),
    }));
}

function trimAllWindowsHistory(payload, maxHistory) {
    return mapPayloadWindows(payload, (win) => sliceSerializedHistory(win, maxHistory));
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
