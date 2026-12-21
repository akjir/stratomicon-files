// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Config loading/persistence, sidebar place/pin array mutations, and debounced session
 * persistence and restoration helpers for `stratomicon-files`.
 */

import {
    createExplorerLocation,
    getLocationPath,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    isWithinScalarLimit,
    normalizeConfigOptions,
    normalizePathCompareKey,
    OPTION_HIDDEN_PLACES,
    OPTION_PINNED_PATHS,
    OPTION_RESTORE_SESSION,
    OPTION_SESSION_LEFT_PATH,
    OPTION_SESSION_RIGHT_PATH,
    OPTION_SESSION_SPLIT,
} from "./file_browser_model.js";
import {
    isPathCompatibleWithMode,
    reorderPinnedPaths,
    resolveSessionRestorePlan,
} from "./file_browser_navigation_helpers.js";

const MAX_PINNED = 64;
const MAX_SESSION_PATH_SCALARS = 512;
/** @type {WeakMap<ExplorerRuntimeState, number>} */
const SESSION_WRITE_EPOCHS = new WeakMap();

export const SESSION_SAVE_DEBOUNCE_MS = 250;

/**
 * Applies validated legacy `config.nom` session restoration when host `context.state` is unavailable.
 * @param {SessionRuntime & { isActiveOwner: () => boolean }} runtime Controller session runtime context.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {UiWorkspaceLocation} homeLocation Default home location fallback.
 * @param {(desiredSplit: boolean, focusTarget: ViewportPaneId) => boolean} syncSplit Shell split synchronizer.
 * @returns {Promise<boolean>}
 */
export async function applyLegacySessionRestore(runtime, adapter, homeLocation, syncSplit) {
    const { isActiveOwner, lifecycleSignal, state } = runtime;
    const restoredSession = await resolveValidatedSessionRestore(adapter, state, homeLocation, lifecycleSignal);
    if (lifecycleSignal.aborted) {
        return false;
    }
    state.ui.splitWorkspace.navigateTab(state.workspace, "left", restoredSession.leftLocation, { replaceHistory: true });
    if (restoredSession.shouldSplit) {
        state.ui.splitWorkspace.openSplit(state.workspace, restoredSession.rightLocation ?? homeLocation);
        state.workspace.focusedPaneId = "left";
        state.startSplitApplied = true;
        state.sessionRestoreApplied = true;
        if (isActiveOwner() && !syncSplit(true, "left")) {
            state.ui.splitWorkspace.closeSplit(state.workspace, "left");
        }
    } else if (restoredSession.restored) {
        state.sessionRestoreApplied = true;
    }
    return true;
}

/**
 * Clears pending session save timers, resets in-memory session fields, and clears persisted session keys.
 * @param {SessionRuntime} runtime Controller session runtime context.
 */
export async function clearPersistedSession(runtime) {
    const { lifecycleSignal, persistOption, state } = runtime;
    const writeEpoch = bumpSessionPersistEpoch(state);
    const historyEpoch = state.historyEpoch;
    if (state.sessionSaveTimerId !== null) {
        clearTimeout(state.sessionSaveTimerId);
        state.sessionSaveTimerId = null;
    }
    state.config.sessionLeftPath = null;
    state.config.sessionRightPath = null;
    state.config.sessionSplit = false;
    const isStale = () =>
        lifecycleSignal.aborted ||
        getSessionPersistEpoch(state) !== writeEpoch ||
        state.historyEpoch !== historyEpoch;
    if (isStale()) {
        return;
    }
    await persistOption(OPTION_SESSION_LEFT_PATH, null);
    if (isStale()) {
        return;
    }
    await persistOption(OPTION_SESSION_RIGHT_PATH, null);
    if (isStale()) {
        return;
    }
    await persistOption(OPTION_SESSION_SPLIT, false);
}

/**
 * Appends `placePath` to `hiddenPlaces` if bounded and not already present, or returns `null` when unchanged.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {string} placePath Place path to hide.
 * @returns {Array<string> | null}
 */
export function computeAddedHiddenPlaces(state, placePath) {
    if (
        typeof placePath !== "string" ||
        placePath.length === 0 ||
        !isWithinScalarLimit(placePath, MAX_SESSION_PATH_SCALARS) ||
        state.config.hiddenPlaces.length >= MAX_PINNED
    ) {
        return null;
    }
    const mode = state.capabilities.mode;
    const targetKey = normalizePathCompareKey(placePath, mode);
    if (state.config.hiddenPlaces.some((item) => normalizePathCompareKey(item, mode) === targetKey)) {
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
    if (existingPaths.length >= MAX_PINNED) {
        return null;
    }
    const seenKeys = new Set(existingPaths.map((item) => normalizePathCompareKey(item, mode)));
    const nextPaths = [...existingPaths];
    for (const candidatePath of directoryPaths) {
        if (nextPaths.length >= MAX_PINNED) {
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
export function computeReorderedPinnedPaths(state, draggedPath, targetPath, position) {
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
    if (typeof directoryPath !== "string" || directoryPath.length === 0) {
        return null;
    }
    const mode = state.capabilities.mode;
    const targetKey = normalizePathCompareKey(directoryPath, mode);
    if (targetKey.length === 0) {
        return null;
    }
    const exists = state.config.pinnedPaths.some((item) => normalizePathCompareKey(item, mode) === targetKey);
    if (exists) {
        return state.config.pinnedPaths.filter((item) => normalizePathCompareKey(item, mode) !== targetKey);
    }
    if (!isSafePinnedPath(directoryPath, mode) || state.config.pinnedPaths.length >= MAX_PINNED) {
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
 * Loads and normalizes persisted plugin options from `config.get` guarded by `state.configEpoch`.
 * @param {ShellPluginContext["config"]} config Host config client.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {string} pluginId Plugin identifier.
 * @param {AbortSignal} lifecycleSignal Lifecycle abort signal.
 * @param {(eventName: string, error: unknown) => void} logWarning Diagnostic logger.
 */
export async function loadNormalizedConfigOptions(config, state, pluginId, lifecycleSignal, logWarning) {
    if (typeof config?.get !== "function" || lifecycleSignal.aborted) {
        return;
    }
    const epoch = state.configEpoch + 1;
    state.configEpoch = epoch;
    try {
        const rawSection = await config.get({ kind: "plugin", name: pluginId });
        if (!lifecycleSignal.aborted && state.configEpoch === epoch) {
            state.config = normalizeConfigOptions(rawSection);
        }
    } catch (error) {
        logWarning("files.config_read_failed", error);
    }
}

/**
 * Persists one plugin configuration option, calling `config.removeOption` for `null` or empty array values.
 * @param {ShellPluginContext["config"]} config Host config client.
 * @param {string} key Option key.
 * @param {ConfigValue | null} value Option value or `null` to remove.
 * @param {(eventName: string, error: unknown) => void} logWarning Diagnostic logger.
 */
export async function persistConfigOption(config, key, value, logWarning) {
    if (typeof config?.setOption !== "function" && typeof config?.removeOption !== "function") {
        return;
    }
    try {
        if (value === null || (Array.isArray(value) && value.length === 0)) {
            if (typeof config.removeOption === "function") {
                await config.removeOption(key);
            }
        } else if (typeof config.setOption === "function") {
            await config.setOption(key, value);
        }
    } catch (error) {
        logWarning("files.config_write_failed", error);
    }
}

/**
 * Persists a places-related array option, refreshes sidebar places, and updates chrome.
 * @param {SessionRuntime} runtime Controller session runtime context.
 * @param {string} key Option key.
 * @param {Array<string>} values Updated path list.
 */
export async function persistPlacesOptionAndRefresh(runtime, key, values) {
    const { lifecycleSignal, loader, persistOption, syncSelectionView } = runtime;
    await persistOption(key, values);
    if (!lifecycleSignal.aborted) {
        await loader.refreshPlaces();
        if (!lifecycleSignal.aborted) {
            syncSelectionView(null);
        }
    }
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
 * Validates any persisted session directories against `adapter` and resolves initial pane locations.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {UiWorkspaceLocation} homeLocation Default home location fallback.
 * @param {AbortSignal} lifecycleSignal Lifecycle abort signal.
 * @returns {Promise<SessionRestoreResolution>}
 */
export async function resolveValidatedSessionRestore(adapter, state, homeLocation, lifecycleSignal) {
    const plan = resolveSessionRestorePlan(state.config, state.capabilities);
    if (!plan.leftPath && !plan.rightPath && !plan.shouldSplit) {
        return { leftLocation: homeLocation, restored: false, rightLocation: null, shouldSplit: false };
    }
    const mode = state.capabilities.mode;
    const [leftValid, rightValid] = await Promise.all([
        plan.leftPath
            ? verifyDirectoryExists(adapter, plan.leftPath, mode, lifecycleSignal)
            : Promise.resolve(false),
        plan.shouldSplit && plan.rightPath
            ? verifyDirectoryExists(adapter, plan.rightPath, mode, lifecycleSignal)
            : Promise.resolve(false),
    ]);
    if (lifecycleSignal.aborted) {
        return { leftLocation: homeLocation, restored: false, rightLocation: null, shouldSplit: false };
    }
    const leftLocation = resolveRestoredLocation(
        leftValid ? plan.leftPath : null,
        homeLocation,
        state.capabilities
    );
    const rightLocation = plan.shouldSplit
        ? resolveRestoredLocation(rightValid ? plan.rightPath : null, homeLocation, state.capabilities)
        : null;
    return {
        leftLocation,
        restored: true,
        rightLocation,
        shouldSplit: plan.shouldSplit,
    };
}

/**
 * Marks host workspace session state dirty (when `context.state` is available) or debounces
 * legacy `config.nom` session persistence when `restore_session` is enabled.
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
 * Persists `restore_session`, clearing saved session keys when disabled or scheduling save when enabled.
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
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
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
 * Persists only changed session keys (`session_split`, `session_left_path`, `session_right_path`) in sync with `state.config`.
 * @param {SessionRuntime} runtime Controller session runtime context.
 */
async function flushPersistedSession(runtime) {
    const { lifecycleSignal, persistOption, state } = runtime;
    if (lifecycleSignal.aborted || !state.config.restoreSession) {
        return;
    }
    const writeEpoch = bumpSessionPersistEpoch(state);
    const historyEpoch = state.historyEpoch;
    const isStale = () =>
        lifecycleSignal.aborted ||
        !state.config.restoreSession ||
        getSessionPersistEpoch(state) !== writeEpoch ||
        state.historyEpoch !== historyEpoch;
    const nextSplit = Boolean(state.workspace.split);
    const nextLeftPath = readPersistablePanePath(state, "left");
    const nextRightPath = nextSplit ? readPersistablePanePath(state, "right") : null;
    const splitChanged = state.config.sessionSplit !== nextSplit;
    const leftChanged = state.config.sessionLeftPath !== nextLeftPath;
    const rightChanged = state.config.sessionRightPath !== nextRightPath;
    state.config.sessionSplit = nextSplit;
    state.config.sessionLeftPath = nextLeftPath;
    state.config.sessionRightPath = nextRightPath;
    if (splitChanged) {
        await persistOption(OPTION_SESSION_SPLIT, nextSplit);
        if (isStale()) {
            return;
        }
    }
    if (leftChanged) {
        await persistOption(OPTION_SESSION_LEFT_PATH, nextLeftPath);
        if (isStale()) {
            return;
        }
    }
    if (rightChanged) {
        await persistOption(OPTION_SESSION_RIGHT_PATH, nextRightPath);
    }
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
 * Returns true when `candidatePath` is a non-empty bounded path passing mode-scoped safety validation.
 * @param {unknown} candidatePath Candidate folder path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {candidatePath is string}
 */
function isSafePinnedPath(candidatePath, mode) {
    if (
        typeof candidatePath !== "string" ||
        candidatePath.length === 0 ||
        !isWithinScalarLimit(candidatePath, MAX_SESSION_PATH_SCALARS)
    ) {
        return false;
    }
    return mode === "system"
        ? isSafeSystemPath(candidatePath)
        : isSafeVaultRelativePath(candidatePath);
}

/**
 * Reads a persistable directory path (`1..512` Unicode scalars, compatible with `capabilities.mode`)
 * from `paneId`'s active tab, preserving any saved directory path while viewing `Trash` or `Recents`.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {string | null}
 */
function readPersistablePanePath(state, paneId) {
    const tab = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId);
    if (!tab) {
        return null;
    }
    const mode = state.capabilities.mode;
    if (tab.location.kind !== "directory") {
        const existing = paneId === "right" ? state.config.sessionRightPath : state.config.sessionLeftPath;
        return typeof existing === "string" && isPathCompatibleWithMode(existing, mode) ? existing : null;
    }
    const locationPath = getLocationPath(tab.location);
    return isPathCompatibleWithMode(locationPath, mode) ? locationPath : null;
}

/**
 * Converts a validated restored directory path into a `UiWorkspaceLocation`, preserving `homeLocation` on match.
 * @param {string | null} validatedPath Validated restored path or `null`.
 * @param {UiWorkspaceLocation} homeLocation Default home location fallback.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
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

/** @typedef {import("./file_browser_state.js").ExplorerRuntimeState} ExplorerRuntimeState */

/**
 * @typedef {{
 *   leftLocation: UiWorkspaceLocation,
 *   restored: boolean,
 *   rightLocation: UiWorkspaceLocation | null,
 *   shouldSplit: boolean,
 * }} SessionRestoreResolution
 */

/**
 * @typedef {{
 *   lifecycleSignal: AbortSignal,
 *   loader: import("./file_browser_loader.js").PaneLoaderApi,
 *   markHostStateDirty?: () => void,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   persistOption: (key: string, value: ConfigValue | null) => Promise<void>,
 *   renderChromeOnly: () => void,
 *   state: ExplorerRuntimeState,
 *   syncSelectionView: (paneId?: ViewportPaneId | null) => void,
 * }} SessionRuntime
 */
