// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Per-window `windowShell.registerStateProvider` (`STRAT-PLUGIN 0.5.0`) serialization, UTF-8
 * quota compaction, async directory reconciliation, close-undo snapshot capture, hydration
 * (including legacy v2 multi-window migration), and reset provider for `stratomicon-files`.
 */

import { VALID_VIEW_MODES } from "../domain/file_browser_config.js";
import {
    DEFAULT_MAX_HISTORY,
    FORBIDDEN_KEYS,
    hasWindowStateProvider,
    readOwnValue,
} from "../domain/file_browser_constants.js";
import { createExplorerLocation, createExplorerViewState } from "../domain/file_browser_model.js";
import { isPathCompatibleWithMode } from "../domain/file_browser_navigation_helpers.js";
import { stripControlCharacters, UTF8_ENCODER } from "../domain/file_browser_path_security.js";
import {
    extractLocationTitle,
    getLocationPath,
    normalizePathCompareKey,
} from "../domain/file_browser_paths.js";
import { createExplorerNavigationOptions, resetPaneRuntimeState } from "../domain/file_browser_state.js";
import {
    createWindowNavigation,
    hydrateWindowNavigation,
    serializeWindowNavigation,
} from "../domain/file_browser_workspace.js";
import { verifyDirectoryExists } from "../ops/file_browser_session.js";

const COMPACT_HISTORY_LIMIT = 4;
const DEFAULT_HISTORY_LIMIT = 16;
const MAX_COMPACT_TITLE_CHARS = 128;
const MAX_LOCATION_ICON_CHARS = 64;
const MAX_LOCATION_TEXT_CHARS = 512;
const MAX_VERIFY_CONCURRENCY = 6;
/** @type {WeakMap<ExplorerRuntimeState, number>} */
const RESTORING_SESSION_DEPTHS = new WeakMap();

export const EXPLORER_WORKSPACE_STATE_VERSION = 2;
export const MAX_SERIALIZED_STATE_BYTES = 56_000;

/**
 * Captures this window's navigation and view-mode state into a JSON-serializable single-window
 * `version: 2` payload progressively compacted below Stratomicon's per-plugin state budget.
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 * @returns {SingleWindowCloseStateData}
 */
export function captureExplorerWindowState(state) {
    const mode = state.capabilities.mode;
    const ownSnapshot = serializeSingleWindow(state);
    return compactWindowPayloadToByteBudget({ mode, window: ownSnapshot }, state);
}

/**
 * Captures a single-window snapshot for Tile Shell close-undo (`windowShell.onCaptureCloseState`).
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 * @returns {SingleWindowCloseStateData}
 */
export function captureSingleWindowCloseState(state) {
    return captureExplorerWindowState(state);
}

/**
 * Registers the per-window `windowShell.registerStateProvider` hook and returns its callable
 * disposer + `markDirty()` handle. Suppresses `autoRestore` when `launchParams` or close-undo
 * `restoredState` already navigated this window.
 * @param {Readonly<WindowShellApi> | null | undefined} windowShell Mounted window mini-shell API.
 * @param {WorkspaceStateRuntime} runtime Controller workspace-state runtime bindings.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {{
 *   autoRestore?: boolean,
 *   resetToDefault?: () => Promise<void> | void,
 *   restore?: (saved: { data: unknown, version: number } | null | undefined) => Promise<boolean | undefined> | boolean | undefined,
 * } | null} [options] Optional provider overrides.
 * @returns {WindowStateProviderHandle}
 */
export function registerExplorerWindowStateProvider(windowShell, runtime, adapter, options = null) {
    if (!hasWindowStateProvider(windowShell) || !windowShell?.registerStateProvider) {
        return createNoopWindowStateHandle();
    }
    const { state } = runtime;
    const autoRestore =
        typeof options?.autoRestore === "boolean"
            ? options.autoRestore
            : !state.launchLocationApplied && !state.sessionRestoreApplied;
    const resetToDefault =
        typeof options?.resetToDefault === "function"
            ? options.resetToDefault
            : () => resetExplorerWindowState(runtime);
    const restore =
        typeof options?.restore === "function"
            ? options.restore
            : (saved) => restoreExplorerWindowState(runtime, adapter, saved);
    const rawHandle = windowShell.registerStateProvider({
        autoRestore,
        capture: () => captureExplorerWindowState(state),
        resetToDefault,
        restore,
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    });
    return normalizeWindowStateHandle(rawHandle);
}

/**
 * Resets this explorer window to its Home directory.
 * @param {WorkspaceStateRuntime} runtime Controller workspace-state runtime bindings.
 * @returns {Promise<void>}
 */
export async function resetExplorerWindowState(runtime) {
    const { isActiveOwner, lifecycleSignal, state } = runtime;
    if (lifecycleSignal.aborted) {
        return;
    }
    state.sessionRestoreEpoch += 1;
    const expectedEpoch = state.sessionRestoreEpoch;
    state.launchLocationApplied = false;
    if (!isActiveOwner() && isNavigationAlreadyDefault(state)) {
        state.sessionRestoreApplied = false;
        return;
    }
    const nextNavigation = createWindowNavigation(
        state.navigation.defaultLocation,
        createExplorerNavigationOptions()
    );
    await commitSessionNavigation(runtime, nextNavigation, false, expectedEpoch);
}

/**
 * Validates, asynchronously verifies directories for, and hydrates a persisted per-window
 * `version: 2`, close-undo, or legacy v2 multi-window payload.
 * Returns `false` only for invalid/incompatible/empty payloads; returns `undefined` when aborted,
 * superseded by user navigation, or preserved because explicit `launchParams` opened this window.
 * @param {WorkspaceStateRuntime} runtime Controller workspace-state runtime bindings.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {{ data: unknown, version: number } | null | undefined} saved Persisted state envelope.
 * @returns {Promise<boolean | undefined>}
 */
export async function restoreExplorerWindowState(runtime, adapter, saved) {
    const { lifecycleSignal, state } = runtime;
    if (lifecycleSignal.aborted) {
        return undefined;
    }
    const rawTargetWindow = parseSavedStatePayload(saved, state.capabilities.mode, state.windowId);
    if (rawTargetWindow === null) {
        return false;
    }
    const targetWindow = sanitizeSerializedWindowSnapshot(rawTargetWindow, state.capabilities.mode);
    if (targetWindow === null) {
        return false;
    }
    if (state.launchLocationApplied) {
        return undefined;
    }
    state.sessionRestoreEpoch += 1;
    const expectedEpoch = state.sessionRestoreEpoch;
    const verifiedKeys = await verifyWindowDirectoryPaths(
        adapter,
        targetWindow,
        state.capabilities.mode,
        lifecycleSignal,
        () => state.sessionRestoreEpoch !== expectedEpoch
    );
    if (verifiedKeys === null || lifecycleSignal.aborted || state.sessionRestoreEpoch !== expectedEpoch) {
        return undefined;
    }
    const homeLocation = state.navigation.defaultLocation;
    const hydrated = hydrateWindowNavigation(targetWindow, homeLocation, {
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
 * @param {unknown} raw Candidate persisted window snapshot.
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

function collectWindowDirectoryPaths(rawWindow, mode) {
    /** @type {Map<string, string>} */
    const pathByKey = new Map();
    recordDirectoryLocationPath(rawWindow.location, mode, pathByKey);
    if (Array.isArray(rawWindow.history) && rawWindow.history.length > 0) {
        const clampedIndex = clampHistoryIndex(
            rawWindow.historyIndex,
            rawWindow.history.length,
            rawWindow.history.length - 1
        );
        const windowStart = computeHistoryWindowStart(
            rawWindow.history.length,
            clampedIndex,
            DEFAULT_MAX_HISTORY
        );
        const windowLength = Math.min(rawWindow.history.length - windowStart, DEFAULT_MAX_HISTORY);
        for (let offset = 0; offset < windowLength; offset += 1) {
            recordDirectoryLocationPath(rawWindow.history[windowStart + offset], mode, pathByKey);
        }
    }
    return pathByKey;
}

async function commitSessionNavigation(runtime, nextNavigation, sessionRestoreApplied, expectedEpoch) {
    const {
        clearSelection, committedPane = null, isActiveOwner, lifecycleSignal, loader,
        renderChromeOnly, state, syncShellHeader,
    } = runtime;
    if (lifecycleSignal.aborted || (expectedEpoch !== null && state.sessionRestoreEpoch !== expectedEpoch)) {
        return undefined;
    }
    enterRestoringSession(state);
    try {
        loader.cancelPaneSearchJob();
        resetPaneRuntimeState(state.pane, clearSelection);
        if (committedPane) {
            committedPane.entriesRef = null;
            committedPane.locationKey = null;
            committedPane.snapshot = null;
        }
        state.navigation = nextNavigation;
        state.sessionRestoreApplied = sessionRestoreApplied;
        syncShellHeader?.();
    } finally {
        leaveRestoringSession(state);
    }
    if (isActiveOwner()) {
        await loader.refreshAllPanes();
    } else {
        state.dirtyWhileInactive = true;
        void loader.disposeWatches?.();
        renderChromeOnly();
    }
    return true;
}

function buildMinimalHomeLocation(state) {
    const mode = state.capabilities.mode;
    const defaultPath = getLocationPath(state.navigation.defaultLocation);
    const candidatePath =
        defaultPath.length > 0
            ? defaultPath
            : typeof state.capabilities.homePath === "string"
              ? state.capabilities.homePath
              : "";
    const fallbackRoot = mode === "vault" ? "" : (state.capabilities.pathSeparator === "\\" ? "C:\\" : "/");
    const safePath =
        candidatePath.length <= MAX_LOCATION_TEXT_CHARS && isValidSnapshotDirectoryPath(candidatePath, mode)
            ? candidatePath
            : fallbackRoot;
    const rawLabel = state.capabilities.homeLabel || (mode === "vault" ? "Vault" : "Home");
    const title = stripControlCharacters(rawLabel, MAX_COMPACT_TITLE_CHARS).trim() || "Files";
    return {
        data: { path: safePath },
        icon: null,
        key: safePath,
        kind: "directory",
        title,
    };
}

function compactWindowPayloadToByteBudget(payload, state) {
    if (measureJsonUtf8Bytes(payload) <= MAX_SERIALIZED_STATE_BYTES) {
        return payload;
    }
    const compactHistory = {
        mode: payload.mode,
        window: sliceSerializedHistory(payload.window, COMPACT_HISTORY_LIMIT),
    };
    if (measureJsonUtf8Bytes(compactHistory) <= MAX_SERIALIZED_STATE_BYTES) {
        return compactHistory;
    }
    const singleHistory = {
        mode: payload.mode,
        window: sliceSerializedHistory(payload.window, 1),
    };
    if (measureJsonUtf8Bytes(singleHistory) <= MAX_SERIALIZED_STATE_BYTES) {
        return singleHistory;
    }
    const clampLoc = (loc) => ({
        data: loc.data,
        icon: null,
        key: loc.key,
        kind: loc.kind,
        title: stripControlCharacters(String(loc.title ?? ""), MAX_COMPACT_TITLE_CHARS).trim() || "Files",
    });
    const clampedSingle = {
        mode: payload.mode,
        window: {
            ...singleHistory.window,
            history: singleHistory.window.history.map(clampLoc),
            location: clampLoc(singleHistory.window.location),
        },
    };
    if (measureJsonUtf8Bytes(clampedSingle) <= MAX_SERIALIZED_STATE_BYTES) {
        return clampedSingle;
    }
    const minimalHome = buildMinimalHomeLocation(state);
    return {
        mode: payload.mode,
        window: {
            history: [minimalHome],
            historyIndex: 0,
            location: minimalHome,
            state: serializeViewState(payload.window.state),
            version: /** @type {const} */ (1),
        },
    };
}

function computeHistoryWindowStart(length, clampedIndex, maxEntries) {
    return length > maxEntries ? Math.min(clampedIndex, length - maxEntries) : 0;
}

/** @returns {WindowStateProviderHandle} */
function createNoopWindowStateHandle() {
    const noop = () => {};
    /** @type {WindowStateProviderHandle} */
    const handle = Object.assign(noop, {
        dispose: noop,
        markDirty() {},
    });
    return handle;
}

function enterRestoringSession(state) {
    const nextDepth = (RESTORING_SESSION_DEPTHS.get(state) ?? 0) + 1;
    RESTORING_SESSION_DEPTHS.set(state, nextDepth);
    state.restoringSession = true;
}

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

function measureJsonUtf8Bytes(value) {
    const encoded = JSON.stringify(value);
    return UTF8_ENCODER ? UTF8_ENCODER.encode(encoded).byteLength : encoded.length * 3;
}

/**
 * Normalizes a `windowShell.registerStateProvider` return value into a full `WindowStateProviderHandle`.
 * @param {unknown} rawHandle Raw provider registration return value.
 * @returns {WindowStateProviderHandle}
 */
function normalizeWindowStateHandle(rawHandle) {
    if (typeof rawHandle === "function") {
        const candidate = /** @type {WindowStateProviderHandle} */ (rawHandle);
        if (typeof candidate.dispose === "function" && typeof candidate.markDirty === "function") {
            return candidate;
        }
        const dispose = () => {
            rawHandle();
        };
        return Object.assign(dispose, {
            dispose,
            markDirty: typeof candidate.markDirty === "function" ? () => candidate.markDirty() : () => {},
        });
    }
    if (rawHandle && typeof rawHandle === "object") {
        const record = /** @type {{ dispose?: () => void, markDirty?: () => void }} */ (rawHandle);
        const dispose = typeof record.dispose === "function" ? () => record.dispose() : () => {};
        return Object.assign(dispose, {
            dispose,
            markDirty: typeof record.markDirty === "function" ? () => record.markDirty() : () => {},
        });
    }
    return createNoopWindowStateHandle();
}

/**
 * Validates and extracts this window's serialized state from a v2 single-window payload
 * or legacy v2 multi-window payload.
 * @param {unknown} saved Candidate persisted state envelope.
 * @param {"system" | "vault"} activeMode Current filesystem backend mode.
 * @param {string | null} windowId Current Tile Window identifier.
 * @returns {Record<string, any> | null}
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
    if (version !== EXPLORER_WORKSPACE_STATE_VERSION) {
        return null;
    }
    const singleWindow = readOwnValue(data, "window");
    if (isPlainRecord(singleWindow) && isPlainRecord(readOwnValue(singleWindow, "location"))) {
        return singleWindow;
    }
    const rawWindows = readOwnValue(data, "windows");
    if (!isPlainRecord(rawWindows)) {
        return null;
    }
    if (isSafeWindowId(windowId)) {
        const matched = readOwnValue(rawWindows, windowId);
        if (isPlainRecord(matched) && isPlainRecord(readOwnValue(matched, "location"))) {
            return matched;
        }
    }
    const rawDefault = readOwnValue(data, "defaultWindow");
    if (isPlainRecord(rawDefault) && isPlainRecord(readOwnValue(rawDefault, "location"))) {
        return rawDefault;
    }
    for (const [key, value] of Object.entries(rawWindows)) {
        if (isSafeWindowId(key) && isPlainRecord(value) && isPlainRecord(readOwnValue(value, "location"))) {
            return value;
        }
    }
    return null;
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

function omitLocationTooltip(loc) {
    return {
        data: loc.data,
        icon: loc.icon,
        key: loc.key,
        kind: loc.kind,
        title: loc.title,
    };
}

function serializeLocationData(data, location) {
    return { path: location.kind === "directory" && typeof data?.path === "string" ? data.path : "" };
}

function serializeSingleWindow(state) {
    const sliced = sliceSerializedHistory(
        serializeWindowNavigation(state.navigation, { serializeLocationData, serializeViewState }),
        DEFAULT_HISTORY_LIMIT
    );
    return {
        history: sliced.history.map(omitLocationTooltip),
        historyIndex: sliced.historyIndex,
        location: omitLocationTooltip(sliced.location),
        state: sliced.state,
        version: /** @type {const} */ (1),
    };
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
        return {
            ...windowState,
            history: entries,
            historyIndex: clampHistoryIndex(windowState.historyIndex, entries.length, 0),
        };
    }
    const clampedIndex = clampHistoryIndex(windowState.historyIndex, entries.length, entries.length - 1);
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

/** @typedef {import("../domain/file_browser_state.js").ExplorerRuntimeState} ExplorerRuntimeState */

/**
 * @typedef {{
 *   data: Record<string, unknown> | null,
 *   icon: string | null,
 *   key: string,
 *   kind: string,
 *   title: string,
 *   tooltip?: string,
 * }} SerializedWorkspaceLocation
 */

/**
 * @typedef {{
 *   history: Array<SerializedWorkspaceLocation>,
 *   historyIndex: number,
 *   location: SerializedWorkspaceLocation,
 *   state: Record<string, unknown>,
 *   version: 1,
 * }} SerializedWindowPayload
 */

/**
 * @typedef {{
 *   mode: "system" | "vault",
 *   window: SerializedWindowPayload,
 * }} SingleWindowCloseStateData
 */

/**
 * @typedef {{
 *   clearSelection: StratomiconUiSelectionApi["clearSelection"],
 *   committedPane?: { entriesRef: unknown, locationKey: string | null, snapshot: unknown } | null,
 *   isActiveOwner: () => boolean,
 *   lifecycleSignal: AbortSignal,
 *   loader: import("../ops/file_browser_loader.js").PaneLoaderApi,
 *   renderChromeOnly: () => void,
 *   shell: ShellPluginApi,
 *   state: ExplorerRuntimeState,
 *   syncShellHeader: () => void,
 * }} WorkspaceStateRuntime
 */
