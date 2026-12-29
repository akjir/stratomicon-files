// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Navigation-with-rollback, launch-parameter location application, and multi-window spawning
 * helpers extracted from `file_browser_controller.js`.
 */

import { normalizeViewMode } from "../domain/file_browser_config.js";
import { WINDOW_TYPE_ID } from "../domain/file_browser_constants.js";
import { formatPluginError } from "../domain/file_browser_formatters.js";
import { createExplorerLocation, getExplorerViewState } from "../domain/file_browser_model.js";
import { isPathCompatibleWithMode } from "../domain/file_browser_navigation_helpers.js";
import { getLocationPath, normalizePathForCompare } from "../domain/file_browser_paths.js";
import {
    bumpEntryMenuEpoch,
    resolveCurrentFocusPath,
    resolveReturnFocusPath,
    restoreNavigationAndSelection,
    setPendingFocusPath,
    snapshotNavigationAndSelection,
} from "../domain/file_browser_state.js";
import {
    getFocusPath,
    goBack,
    goForward,
    navigateLocation,
    setFocusPath,
} from "../domain/file_browser_workspace.js";
import { applyInitialLocalPathTarget } from "../ops/file_browser_links.js";
import { scheduleSessionPersist, verifyDirectoryExists } from "../ops/file_browser_session.js";

/**
 * Applies validated `launchParams` (`path` or fallback `initialPath`, `kind`, `target`, `viewMode`) when spawned.
 * @param {import("./file_browser_controller.js").ControllerRuntime} runtime Controller runtime context.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {Record<string, unknown> | null} launchParams Spawn launch parameters.
 * @returns {Promise<{ applied: boolean, feedbackResolution: import("../ops/file_browser_links.js").LocalPathLinkResolution | null }>}
 */
export async function applyLaunchParamsLocation(runtime, adapter, launchParams) {
    const { lifecycleSignal, linkState, state } = runtime;
    if (!launchParams || typeof launchParams !== "object") {
        return { applied: false, feedbackResolution: null };
    }
    const { canRecents, canTrash, homeLabel, mode } = state.capabilities;
    if (launchParams.kind === "local_path" && typeof launchParams.target === "string") {
        return applyInitialLocalPathTarget(runtime, adapter, launchParams.target, launchParams.viewMode);
    }
    const candidatePath =
        typeof launchParams.path === "string"
            ? launchParams.path
            : typeof launchParams.initialPath === "string"
              ? launchParams.initialPath
              : null;
    let applied = false;
    if (launchParams.kind === "recents" && canRecents) {
        navigateLocation(
            state.navigation,
            createExplorerLocation({ kind: "recents", title: "Recents" }, homeLabel),
            { replaceHistory: true }
        );
        applied = true;
    } else if (launchParams.kind === "trash" && canTrash) {
        navigateLocation(
            state.navigation,
            createExplorerLocation({ kind: "trash", title: "Trash" }, homeLabel),
            { replaceHistory: true }
        );
        applied = true;
    } else if (candidatePath !== null) {
        if (mode === "vault" && candidatePath === "") {
            navigateLocation(state.navigation, state.navigation.defaultLocation, { replaceHistory: true });
            applied = true;
        } else if (isPathCompatibleWithMode(candidatePath, mode)) {
            const startRestoreEpoch = state.sessionRestoreEpoch;
            const startHistoryEpoch = state.historyEpoch;
            const exists = await verifyDirectoryExists(adapter, candidatePath, mode, lifecycleSignal);
            if (
                lifecycleSignal.aborted ||
                state.sessionRestoreEpoch !== startRestoreEpoch ||
                state.historyEpoch !== startHistoryEpoch
            ) {
                return { applied: false, feedbackResolution: null };
            }
            if (exists) {
                navigateLocation(
                    state.navigation,
                    createExplorerLocation({ kind: "directory", path: candidatePath }, homeLabel),
                    { replaceHistory: true }
                );
                applied = true;
            }
        }
    }
    if (applied && typeof launchParams.viewMode === "string") {
        getExplorerViewState(state.navigation).viewMode = normalizeViewMode(launchParams.viewMode);
    }
    if (
        applied &&
        typeof launchParams.focusPath === "string" &&
        launchParams.focusPath.length > 0 &&
        isPathCompatibleWithMode(launchParams.focusPath, mode)
    ) {
        setPendingFocusPath(state, launchParams.focusPath);
    }
    linkState.pendingLaunchLinkEcho = null;
    return { applied, feedbackResolution: null };
}

/**
 * Builds a deterministic comparison key for the active location and search query.
 * @param {UiWindowNavigationState | null | undefined} navigation Active navigation state.
 * @param {"system" | "vault"} mode Active backend mode.
 * @returns {string | null}
 */
export function buildLoadedLocationKey(navigation, mode) {
    const loc = navigation?.location;
    if (!loc) {
        return null;
    }
    const query = getExplorerViewState(navigation).searchQuery.trim();
    const pathKey = loc.kind === "directory" ? normalizePathForCompare(getLocationPath(loc), mode) : "";
    return `${mode}|${loc.kind}|${pathKey}|${query}`;
}

/**
 * Steps navigation history backward or forward with automatic rollback if directory loading fails.
 * @param {import("./file_browser_controller.js").ControllerRuntime} runtime Controller runtime context.
 * @param {"back" | "forward"} direction History direction.
 */
export async function runNavigateHistory(runtime, direction) {
    const { linkState, state } = runtime;
    linkState.openLinkEpoch += 1;
    linkState.pendingLaunchLinkEcho = null;
    const outcome = await runNavigationWithRollback(runtime, (previousLocation) => {
        const moved = direction === "back" ? goBack(state.navigation) : goForward(state.navigation);
        if (!moved) {
            return { pendingFocusPath: null, proceed: false };
        }
        const nextLocation = state.navigation.location;
        const savedFocusPath = getFocusPath(state.navigation);
        return {
            pendingFocusPath: resolveReturnFocusPath(previousLocation, nextLocation, state.capabilities, savedFocusPath),
            proceed: true,
        };
    });
    if (outcome === "ok") {
        scheduleSessionPersist(runtime);
    }
}

/**
 * Navigates the window to `nextLocation` with automatic snapshot rollback if directory loading fails.
 * @param {import("./file_browser_controller.js").ControllerRuntime} runtime Controller runtime context.
 * @param {UiWorkspaceLocationInput} nextLocation Destination location.
 * @param {{ focusPath?: string | null, fromOpenLink?: boolean }} [options] Optional navigation options.
 * @returns {Promise<"aborted" | "error" | "ok">}
 */
export async function runNavigatePane(runtime, nextLocation, options = {}) {
    const { linkState, state } = runtime;
    if (!options?.fromOpenLink) {
        linkState.openLinkEpoch += 1;
    }
    linkState.pendingLaunchLinkEcho = null;
    const explicitFocusPath =
        typeof options?.focusPath === "string" && options.focusPath.length > 0 ? options.focusPath : null;
    const outcome = await runNavigationWithRollback(runtime, (previousLocation) => {
        const targetLocation = createExplorerLocation(nextLocation, state.capabilities.homeLabel);
        const sameLocation = areLocationsEqual(previousLocation, targetLocation, state.capabilities.mode);
        const currentFocusPath = resolveCurrentFocusPath(state.pane.selection);
        navigateLocation(state.navigation, targetLocation);
        if (sameLocation) {
            const viewState = getExplorerViewState(state.navigation);
            viewState.searchQuery = "";
            viewState.searchOpen = false;
        }
        return {
            pendingFocusPath:
                explicitFocusPath ??
                (sameLocation
                    ? currentFocusPath
                    : resolveReturnFocusPath(previousLocation, targetLocation, state.capabilities, null)),
            proceed: true,
        };
    });
    if (outcome === "ok") {
        scheduleSessionPersist(runtime);
    }
    return outcome;
}

/**
 * Spawns an additional `stratomicon-files` Tile Shell window opened to `explicitPath` or the active location.
 * @param {import("./file_browser_controller.js").ControllerRuntime} runtime Controller runtime context.
 * @param {string | null} [explicitPath] Optional directory path to open in the new window.
 * @returns {Promise<string | null>}
 */
export async function spawnExplorerWindow(runtime, explicitPath = null) {
    const { notifyStatus, shell, state } = runtime;
    if (typeof shell?.spawnWindow !== "function") {
        notifyStatus("Opening additional Files windows is unavailable in this host.", "info");
        return null;
    }
    const loc = state.navigation.location;
    /** @type {Record<string, unknown>} */
    const launchParams = {};
    if (typeof explicitPath === "string") {
        launchParams.kind = "directory";
        launchParams.path = explicitPath;
    } else if (loc.kind === "directory") {
        launchParams.kind = "directory";
        launchParams.path = getLocationPath(loc);
    } else {
        launchParams.kind = loc.kind;
    }
    const viewModeOverride = getExplorerViewState(state.navigation).viewMode;
    if (viewModeOverride) {
        launchParams.viewMode = viewModeOverride;
    }
    try {
        const spawnOptions = state.windowId
            ? { launchParams, targetWindowId: state.windowId }
            : { launchParams };
        const spawnedId = await Promise.resolve(shell.spawnWindow(WINDOW_TYPE_ID, spawnOptions));
        return typeof spawnedId === "string" ? spawnedId : null;
    } catch (error) {
        notifyStatus(formatPluginError(error), "error");
        return null;
    }
}

function areLocationsEqual(previousLocation, targetLocation, mode) {
    return Boolean(
        previousLocation?.kind === targetLocation.kind &&
            normalizePathForCompare(getLocationPath(previousLocation), mode) ===
                normalizePathForCompare(getLocationPath(targetLocation), mode)
    );
}

/**
 * Captures a committed navigation rollback snapshot, runs `mutateNavigation`, refreshes, and
 * rolls back to the last committed directory on error (re-refreshing if rows or watch desynced).
 * @param {import("./file_browser_controller.js").ControllerRuntime} runtime Controller runtime context.
 * @param {(previousLocation: UiWorkspaceLocation | null) => { pendingFocusPath: string | null, proceed: boolean }} mutateNavigation Mutation callback.
 * @returns {Promise<"aborted" | "error" | "ok">}
 */
async function runNavigationWithRollback(runtime, mutateNavigation) {
    const {
        clearSelection, committedPane, lifecycleSignal, loader, renderPaneOnly, resetTypeahead, state,
    } = runtime;
    if (!state.initialized || lifecycleSignal.aborted) {
        return "aborted";
    }
    const currentKey = buildLoadedLocationKey(state.navigation, state.capabilities.mode);
    const isAtCommittedLocation =
        currentKey !== null &&
        currentKey === committedPane.locationKey &&
        state.pane.entries === committedPane.entriesRef;
    const liveSnapshot = snapshotNavigationAndSelection(state.navigation, state.pane);
    const rollbackSnapshot = isAtCommittedLocation ? liveSnapshot : (committedPane.snapshot ?? liveSnapshot);
    if (isAtCommittedLocation) {
        committedPane.snapshot = liveSnapshot;
    }
    const previousLocation = state.navigation.location;
    setFocusPath(state.navigation, resolveCurrentFocusPath(state.pane.selection));
    const mutation = mutateNavigation(previousLocation);
    if (!mutation.proceed) {
        return "aborted";
    }
    if (state.refreshTimerId !== null) {
        clearTimeout(state.refreshTimerId);
        state.refreshTimerId = null;
    }
    bumpEntryMenuEpoch(state);
    state.sessionRestoreEpoch += 1;
    resetTypeahead();
    loader.cancelPaneSearchJob();
    state.pane.editingAddress = false;
    setPendingFocusPath(state, mutation.pendingFocusPath);
    clearSelection(state.pane.selection);
    const outcome = await loader.refreshPane();
    if (outcome === "error" && !lifecycleSignal.aborted) {
        restoreNavigationAndSelection(state.navigation, state.pane, rollbackSnapshot);
        const restoredKey = buildLoadedLocationKey(state.navigation, state.capabilities.mode);
        const watchDesynced =
            state.capabilities.canWatch &&
            state.navigation.location.kind === "directory" &&
            state.pane.watchedPath !== getLocationPath(state.navigation.location);
        if (restoredKey !== committedPane.locationKey || state.pane.entries !== committedPane.entriesRef || watchDesynced) {
            await loader.refreshPane();
        } else {
            renderPaneOnly();
        }
    }
    return outcome;
}
