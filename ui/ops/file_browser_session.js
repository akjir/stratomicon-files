// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Config loading/persistence, sidebar place/pin array mutations, and debounced legacy session
 * persistence and restoration helpers for `stratomicon-files`.
 */

import {
    MAX_PINNED_PATHS,
    OPTION_HIDDEN_PLACES,
    OPTION_PINNED_PATHS,
    OPTION_RESTORE_SESSION,
    OPTION_SESSION_PATH,
} from "../domain/file_browser_constants.js";
import { createExplorerLocation } from "../domain/file_browser_model.js";
import {
    isPathCompatibleWithMode,
    reorderPinnedPaths,
    resolveSessionRestorePlan,
} from "../domain/file_browser_navigation_helpers.js";
import { getLocationPath, normalizePathCompareKey } from "../domain/file_browser_paths.js";
import { navigateLocation } from "../domain/file_browser_workspace.js";

/** @type {WeakMap<ExplorerRuntimeState, number>} */
const SESSION_WRITE_EPOCHS = new WeakMap();

const SESSION_SAVE_DEBOUNCE_MS = 250;

/**
 * Applies validated legacy plugin-settings session restoration when host `context.state` is unavailable.
 * @param {SessionRuntime} runtime Controller session runtime context.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {UiWorkspaceLocation} homeLocation Default home location fallback.
 * @returns {Promise<boolean>}
 */
export async function applyLegacySessionRestore(runtime, adapter, homeLocation) {
    const { lifecycleSignal, state } = runtime;
    if (lifecycleSignal.aborted) {
        return false;
    }
    state.sessionRestoreEpoch += 1;
    const expectedRestoreEpoch = state.sessionRestoreEpoch;
    const expectedHistoryEpoch = state.historyEpoch;
    const restoredSession = await resolveValidatedSessionRestore(adapter, state, homeLocation, lifecycleSignal);
    if (
        lifecycleSignal.aborted ||
        state.sessionRestoreEpoch !== expectedRestoreEpoch ||
        state.historyEpoch !== expectedHistoryEpoch
    ) {
        return false;
    }
    navigateLocation(state.navigation, restoredSession.location, { replaceHistory: true });
    if (restoredSession.restored) {
        state.sessionRestoreApplied = true;
    }
    return true;
}

/**
 * Clears pending session save timers, resets in-memory session path, and clears persisted `session_path`.
 * @param {SessionRuntime} runtime Controller session runtime context.
 */
async function clearPersistedSession(runtime) {
    const { lifecycleSignal, persistOption, state } = runtime;
    const writeEpoch = bumpSessionPersistEpoch(state);
    const historyEpoch = state.historyEpoch;
    if (state.sessionSaveTimerId !== null) {
        clearTimeout(state.sessionSaveTimerId);
        state.sessionSaveTimerId = null;
    }
    state.config.sessionPath = null;
    if (
        lifecycleSignal.aborted ||
        getSessionPersistEpoch(state) !== writeEpoch ||
        state.historyEpoch !== historyEpoch
    ) {
        return;
    }
    await persistOption(OPTION_SESSION_PATH, null);
}

/**
 * Appends `placePath` to `hiddenPlaces` if mode-compatible, bounded, and not already present, or returns `null`.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {string} placePath Place path to hide.
 * @returns {Array<string> | null}
 */
export function computeAddedHiddenPlaces(state, placePath) {
    const mode = state.capabilities.mode;
    if (!isSafePinnedPath(placePath, mode) || state.config.hiddenPlaces.length >= MAX_PINNED_PATHS) {
        return null;
    }
    const targetKey = normalizePathCompareKey(placePath, mode);
    if (
        targetKey.length === 0 ||
        state.config.hiddenPlaces.some((item) => normalizePathCompareKey(item, mode) === targetKey)
    ) {
        return null;
    }
    return [...state.config.hiddenPlaces, placePath];
}

/**
 * Appends each safe, non-duplicate directory path up to `MAX_PINNED`, returning the updated array or `null` if unchanged.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {ReadonlyArray<string>} directoryPaths Candidate folder paths to pin.
 * @returns {Array<string> | null}
 */
export function computeAddedPinnedPaths(state, directoryPaths) {
    if (!Array.isArray(directoryPaths) || directoryPaths.length === 0) {
        return null;
    }
    const mode = state.capabilities.mode;
    const existingPaths = state.config.pinnedPaths;
    if (existingPaths.length >= MAX_PINNED_PATHS) {
        return null;
    }
    const seenKeys = new Set(existingPaths.map((item) => normalizePathCompareKey(item, mode)));
    const nextPaths = [...existingPaths];
    for (const candidatePath of directoryPaths) {
        if (nextPaths.length >= MAX_PINNED_PATHS) {
            break;
        }
        if (!isSafePinnedPath(candidatePath, mode)) {
            continue;
        }
        const candidateKey = normalizePathCompareKey(candidatePath, mode);
        if (candidateKey.length === 0 || seenKeys.has(candidateKey)) {
            continue;
        }
        seenKeys.add(candidateKey);
        nextPaths.push(candidatePath);
    }
    return nextPaths.length > existingPaths.length ? nextPaths : null;
}

/**
 * Reorders `state.config.pinnedPaths` by moving `draggedPath` before or after `targetPath`.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {string} draggedPath Dragged pinned folder path.
 * @param {string} targetPath Drop target pinned folder path.
 * @param {"after" | "before"} position Drop placement relative to `targetPath`.
 * @returns {Array<string> | null}
 */
function computeReorderedPinnedPaths(state, draggedPath, targetPath, position) {
    return reorderPinnedPaths(
        state.config.pinnedPaths,
        draggedPath,
        targetPath,
        position,
        state.capabilities.mode
    );
}

/**
 * Toggles `directoryPath` inside `pinnedPaths`, returning the updated array or `null` when unchanged or invalid.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {string} directoryPath Directory path to toggle.
 * @returns {Array<string> | null}
 */
export function computeToggledPinnedPaths(state, directoryPath) {
    const mode = state.capabilities.mode;
    if (!isSafePinnedPath(directoryPath, mode)) {
        return null;
    }
    const targetKey = normalizePathCompareKey(directoryPath, mode);
    if (targetKey.length === 0) {
        return null;
    }
    const exists = state.config.pinnedPaths.some((item) => normalizePathCompareKey(item, mode) === targetKey);
    if (exists) {
        return state.config.pinnedPaths.filter((item) => normalizePathCompareKey(item, mode) !== targetKey);
    }
    if (state.config.pinnedPaths.length >= MAX_PINNED_PATHS) {
        return null;
    }
    return [...state.config.pinnedPaths, directoryPath];
}

/**
 * Hides a sidebar place path, persists `hidden_places`, and refreshes sidebar places.
 * @param {SessionRuntime} runtime Controller session runtime context.
 * @param {string} placePath Place path to hide.
 */
export async function hideSidebarPlace(runtime, placePath) {
    const nextHidden = computeAddedHiddenPlaces(runtime.state, placePath);
    if (nextHidden !== null) {
        runtime.state.config.hiddenPlaces = nextHidden;
        await persistPlacesOptionAndRefresh(runtime, OPTION_HIDDEN_PLACES, nextHidden);
    }
}

/**
 * Invalidates any in-flight session config writes (for example on vault switch or reset).
 * @param {ExplorerRuntimeState} state Explorer state.
 */
export function invalidateSessionPersistEpoch(state) {
    bumpSessionPersistEpoch(state);
}

/**
 * Persists a places-related array option, refreshes sidebar places, and updates chrome.
 * @param {SessionRuntime} runtime Controller session runtime context.
 * @param {string} key Option key.
 * @param {Array<string>} values Updated path list.
 */
async function persistPlacesOptionAndRefresh(runtime, key, values) {
    const { lifecycleSignal, loader, persistOption, syncSelectionView } = runtime;
    const persistPromise = persistOption(key, values);
    const reprojected =
        typeof loader?.reprojectPlaces === "function" ? Boolean(loader.reprojectPlaces()) : false;
    if (!reprojected) {
        await loader.refreshPlaces({ useCachedRaw: true });
    }
    if (!lifecycleSignal.aborted) {
        syncSelectionView();
    }
    await persistPromise;
}

/**
 * Appends dragged directory paths to `pinned_paths`, refreshes places, and emits a status toast.
 * @param {SessionRuntime} runtime Controller session runtime context.
 * @param {ReadonlyArray<string>} directoryPaths Candidate folder paths to pin.
 */
export async function pinSidebarFolders(runtime, directoryPaths) {
    const previousCount = runtime.state.config.pinnedPaths.length;
    const nextPins = computeAddedPinnedPaths(runtime.state, directoryPaths);
    if (nextPins === null) {
        return;
    }
    const addedCount = nextPins.length - previousCount;
    runtime.state.config.pinnedPaths = nextPins;
    await persistPlacesOptionAndRefresh(runtime, OPTION_PINNED_PATHS, nextPins);
    if (!runtime.lifecycleSignal.aborted && addedCount > 0) {
        runtime.notifyStatus(
            `Pinned ${addedCount} folder${addedCount === 1 ? "" : "s"}.`,
            "success"
        );
    }
}

/**
 * Reorders one pinned sidebar folder relative to another, persists `pinned_paths`, and refreshes places.
 * @param {SessionRuntime} runtime Controller session runtime context.
 * @param {string} draggedPath Dragged pinned folder path.
 * @param {string} targetPath Target pinned folder path.
 * @param {"after" | "before"} position Drop placement relative to `targetPath`.
 */
export async function reorderSidebarPinnedPath(runtime, draggedPath, targetPath, position) {
    const nextPins = computeReorderedPinnedPaths(runtime.state, draggedPath, targetPath, position);
    if (nextPins === null) {
        return;
    }
    runtime.state.config.pinnedPaths = nextPins;
    await persistPlacesOptionAndRefresh(runtime, OPTION_PINNED_PATHS, nextPins);
}

/**
 * Validates any persisted legacy session directory against `adapter` and resolves the initial location.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {UiWorkspaceLocation} homeLocation Default home location fallback.
 * @param {AbortSignal} lifecycleSignal Lifecycle abort signal.
 * @returns {Promise<SessionRestoreResolution>}
 */
async function resolveValidatedSessionRestore(adapter, state, homeLocation, lifecycleSignal) {
    const plan = resolveSessionRestorePlan(state.config, state.capabilities);
    if (!plan.path) {
        return { location: homeLocation, restored: false };
    }
    const valid = await verifyDirectoryExists(adapter, plan.path, state.capabilities.mode, lifecycleSignal);
    if (lifecycleSignal.aborted) {
        return { location: homeLocation, restored: false };
    }
    return {
        location: resolveRestoredLocation(valid ? plan.path : null, homeLocation, state.capabilities),
        restored: valid,
    };
}

/**
 * Marks host workspace session state dirty (when `context.state` is available) or debounces
 * legacy plugin-settings session persistence when `restore_session` is enabled.
 * @param {SessionRuntime} runtime Controller session runtime context.
 */
export function scheduleSessionPersist(runtime) {
    const { lifecycleSignal, markHostStateDirty, state } = runtime;
    if (lifecycleSignal.aborted || state.restoringSession) {
        return;
    }
    if (state.hasHostSessionState) {
        markHostStateDirty?.();
        return;
    }
    if (!state.config.restoreSession) {
        return;
    }
    if (state.sessionSaveTimerId !== null) {
        clearTimeout(state.sessionSaveTimerId);
    }
    state.sessionSaveTimerId = setTimeout(() => {
        state.sessionSaveTimerId = null;
        void flushPersistedSession(runtime);
    }, SESSION_SAVE_DEBOUNCE_MS);
}

/**
 * Persists `restore_session`, clearing saved session path when disabled or scheduling save when enabled.
 * @param {SessionRuntime} runtime Controller session runtime context.
 * @param {boolean} nextValue Desired restore-session flag.
 */
export async function setRestoreSessionPreference(runtime, nextValue) {
    const { lifecycleSignal, persistOption, renderChromeOnly, state } = runtime;
    const enabled = Boolean(nextValue);
    const writeEpoch = bumpSessionPersistEpoch(state);
    const historyEpoch = state.historyEpoch;
    state.config.restoreSession = enabled;
    if (!enabled && state.sessionSaveTimerId !== null) {
        clearTimeout(state.sessionSaveTimerId);
        state.sessionSaveTimerId = null;
    }
    await persistOption(OPTION_RESTORE_SESSION, enabled);
    if (
        lifecycleSignal.aborted ||
        getSessionPersistEpoch(state) !== writeEpoch ||
        state.historyEpoch !== historyEpoch ||
        state.config.restoreSession !== enabled
    ) {
        return;
    }
    if (!enabled) {
        await clearPersistedSession(runtime);
    } else {
        scheduleSessionPersist(runtime);
    }
    if (!lifecycleSignal.aborted && state.historyEpoch === historyEpoch && state.config.restoreSession === enabled) {
        renderChromeOnly();
    }
}

/**
 * Pins or unpins a directory path in `pinned_paths`, persists it, and refreshes sidebar places.
 * @param {SessionRuntime} runtime Controller session runtime context.
 * @param {string} directoryPath Directory path to toggle.
 */
export async function toggleSidebarPin(runtime, directoryPath) {
    const nextPins = computeToggledPinnedPaths(runtime.state, directoryPath);
    if (nextPins !== null) {
        runtime.state.config.pinnedPaths = nextPins;
        await persistPlacesOptionAndRefresh(runtime, OPTION_PINNED_PATHS, nextPins);
    }
}

/**
 * Verifies that `directoryPath` exists as a directory via `adapter.statPath`, falling back to `adapter.listDirectory`.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {string} directoryPath Candidate restored directory path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {AbortSignal} lifecycleSignal Lifecycle abort signal.
 * @returns {Promise<boolean>}
 */
export async function verifyDirectoryExists(adapter, directoryPath, mode, lifecycleSignal) {
    if (lifecycleSignal.aborted || typeof directoryPath !== "string" || directoryPath.length === 0) {
        return false;
    }
    if (typeof adapter?.statPath === "function") {
        try {
            const statted = await adapter.statPath(directoryPath);
            if (lifecycleSignal.aborted) {
                return false;
            }
            if (statted !== null && statted !== undefined) {
                return statted.isDir === true;
            }
            if (mode === "vault") {
                return false;
            }
        } catch {
            if (lifecycleSignal.aborted || mode === "vault") {
                return false;
            }
        }
    }
    if (typeof adapter?.listDirectory !== "function") {
        return false;
    }
    try {
        await adapter.listDirectory(directoryPath);
        return !lifecycleSignal.aborted;
    } catch {
        return false;
    }
}

/**
 * Increments and returns the monotonic session-persistence epoch for `state`.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @returns {number}
 */
function bumpSessionPersistEpoch(state) {
    const nextEpoch = getSessionPersistEpoch(state) + 1;
    SESSION_WRITE_EPOCHS.set(state, nextEpoch);
    return nextEpoch;
}

/**
 * Persists `session_path` when changed in sync with `state.config`.
 * @param {SessionRuntime} runtime Controller session runtime context.
 */
async function flushPersistedSession(runtime) {
    const { lifecycleSignal, persistOption, state } = runtime;
    if (lifecycleSignal.aborted || !state.config.restoreSession) {
        return;
    }
    const writeEpoch = bumpSessionPersistEpoch(state);
    const historyEpoch = state.historyEpoch;
    const nextPath = readPersistablePath(state);
    const changed = state.config.sessionPath !== nextPath;
    state.config.sessionPath = nextPath;
    if (
        !changed ||
        lifecycleSignal.aborted ||
        !state.config.restoreSession ||
        getSessionPersistEpoch(state) !== writeEpoch ||
        state.historyEpoch !== historyEpoch
    ) {
        return;
    }
    await persistOption(OPTION_SESSION_PATH, nextPath);
}

/**
 * Reads the current monotonic session-persistence epoch for `state`.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @returns {number}
 */
function getSessionPersistEpoch(state) {
    return SESSION_WRITE_EPOCHS.get(state) ?? 0;
}

/**
 * Returns true when `candidatePath` is a non-empty bounded path strictly compatible with `mode`.
 * @param {unknown} candidatePath Candidate folder path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {candidatePath is string}
 */
function isSafePinnedPath(candidatePath, mode) {
    return typeof candidatePath === "string" && isPathCompatibleWithMode(candidatePath, mode);
}

/**
 * Reads a persistable directory path (`1..512` Unicode scalars, compatible with `capabilities.mode`)
 * from `state.navigation`, preserving any saved directory path while viewing `Trash` or `Recents`.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @returns {string | null}
 */
function readPersistablePath(state) {
    const loc = state.navigation.location;
    const mode = state.capabilities.mode;
    if (loc.kind !== "directory") {
        const existing = state.config.sessionPath;
        return typeof existing === "string" && isPathCompatibleWithMode(existing, mode) ? existing : null;
    }
    const locationPath = getLocationPath(loc);
    return isPathCompatibleWithMode(locationPath, mode) ? locationPath : null;
}

/**
 * Converts a validated restored directory path into a `UiWorkspaceLocation`, preserving `homeLocation` on match.
 * @param {string | null} validatedPath Validated restored path or `null`.
 * @param {UiWorkspaceLocation} homeLocation Default home location fallback.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {UiWorkspaceLocation}
 */
function resolveRestoredLocation(validatedPath, homeLocation, capabilities) {
    if (!validatedPath) {
        return homeLocation;
    }
    const homePath = getLocationPath(homeLocation);
    if (
        homePath.length > 0 &&
        normalizePathCompareKey(validatedPath, capabilities.mode) ===
            normalizePathCompareKey(homePath, capabilities.mode)
    ) {
        return homeLocation;
    }
    return createExplorerLocation({ kind: "directory", path: validatedPath }, capabilities.homeLabel);
}

/** @typedef {import("../domain/file_browser_state.js").ExplorerRuntimeState} ExplorerRuntimeState */

/**
 * @typedef {{
 *   location: UiWorkspaceLocation,
 *   restored: boolean,
 * }} SessionRestoreResolution
 */

/**
 * @typedef {{
 *   lifecycleSignal: AbortSignal,
 *   loader: import("./file_browser_loader.js").PaneLoaderApi,
 *   markHostStateDirty?: () => void,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   persistOption: (key: string, value: SettingsValue | null) => Promise<void>,
 *   renderChromeOnly: () => void,
 *   state: ExplorerRuntimeState,
 *   syncSelectionView: () => void,
 * }} SessionRuntime
 */
