// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Host `link_handler` (`local_path`) resolution, reveal-only navigation, spawn-echo deduplication,
 * pre-init coalescing, and status feedback for `stratomicon-files`.
 */

import { normalizeViewMode } from "../domain/file_browser_config.js";
import { createExplorerLocation, getExplorerViewState } from "../domain/file_browser_model.js";
import { resolveLocalPathLinkCandidate } from "../domain/file_browser_navigation_helpers.js";
import {
    isSafeVaultRelativePath,
    isStrictAbsoluteSystemPath,
    stripControlCharacters,
} from "../domain/file_browser_path_security.js";
import { extractBasename, getParentPath } from "../domain/file_browser_paths.js";
import { navigateLocation } from "../domain/file_browser_workspace.js";

const MAX_FEEDBACK_LABEL_CHARS = 120;
const MAX_PRE_INIT_LINK_DRAINS = 16;

/**
 * Resolves and applies an initial `local_path` target during window initialization, draining any
 * newer pre-init `"shell:open-link"` target that arrived while awaiting `statPath`.
 * @param {OpenLinkSessionRuntime} runtime Controller link session runtime context.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {string} initialTarget Raw initial target path.
 * @param {unknown} [viewMode] Optional launch view mode override.
 * @returns {Promise<{ applied: boolean, feedbackResolution: LocalPathLinkResolution | null }>}
 */
export async function applyInitialLocalPathTarget(runtime, adapter, initialTarget, viewMode) {
    const { lifecycleSignal, linkState, state } = runtime;
    const { homeLabel } = state.capabilities;
    let target = initialTarget;
    linkState.initializingLaunchLink = true;
    try {
        for (let drain = 0; drain < MAX_PRE_INIT_LINK_DRAINS; drain += 1) {
            const startRestoreEpoch = state.sessionRestoreEpoch;
            const startHistoryEpoch = state.historyEpoch;
            const resolution = await resolveLocalPathLinkNavigation(adapter, state, target, lifecycleSignal);
            if (
                lifecycleSignal.aborted ||
                state.sessionRestoreEpoch !== startRestoreEpoch ||
                state.historyEpoch !== startHistoryEpoch
            ) {
                return { applied: false, feedbackResolution: null };
            }
            if (linkState.pendingOpenLinkTarget !== null) {
                target = linkState.pendingOpenLinkTarget;
                linkState.pendingOpenLinkTarget = null;
                continue;
            }
            if (resolution.status === "directory" || resolution.status === "file") {
                navigateLocation(
                    state.navigation,
                    createExplorerLocation({ kind: "directory", path: resolution.directoryPath }, homeLabel),
                    { replaceHistory: true }
                );
                state.pane.pendingFocusPath = resolution.focusPath;
                if (linkState.pendingLaunchLinkEcho !== null) {
                    linkState.pendingLaunchLinkEcho = {
                        focusPath: resolution.focusPath,
                        isHidden: Boolean(resolution.isHidden),
                        target: linkState.pendingLaunchLinkEcho.target,
                    };
                }
                if (typeof viewMode === "string") {
                    getExplorerViewState(state.navigation).viewMode = normalizeViewMode(viewMode);
                }
                return { applied: true, feedbackResolution: resolution };
            }
            return { applied: false, feedbackResolution: resolution };
        }
        return { applied: false, feedbackResolution: null };
    } finally {
        linkState.initializingLaunchLink = false;
    }
}

/**
 * Creates the monomorphic per-window `local_path` link coordination state bag.
 * @returns {OpenLinkCoordinationState}
 */
export function createOpenLinkCoordinationState() {
    return {
        initializingLaunchLink: false,
        openLinkEpoch: 0,
        pendingLaunchLinkEcho: null,
        pendingOpenLinkTarget: null,
    };
}

/**
 * Emits a concise Sentence-case status notification for non-navigable `local_path` link results or
 * hidden files revealed while `showHidden` is off.
 * @param {(message: string, tone?: string) => void} notifyStatus Status notification callback.
 * @param {LocalPathLinkResolution} resolution Resolved local path navigation outcome.
 * @param {{ homeLabel?: string, showHidden?: boolean }} [options] Display context.
 */
export function notifyLocalPathLinkFeedback(notifyStatus, resolution, options = {}) {
    if (resolution.status === "invalid") {
        notifyStatus("Cannot open invalid local path.", "error");
        return;
    }
    if (resolution.status === "outside_vault") {
        notifyStatus("Approve System filesystem read in Settings -> Plugins to open paths outside the vault.", "warn");
        return;
    }
    if (resolution.status === "not_found") {
        notifyStatus("Local path was not found or is inaccessible.", "warn");
        return;
    }
    if (resolution.status === "file" && resolution.isHidden && !options.showHidden) {
        const rawParent = extractBasename(resolution.directoryPath) || options.homeLabel || "folder";
        const parentLabel = stripControlCharacters(rawParent, MAX_FEEDBACK_LABEL_CHARS).trim() || "folder";
        const safeName = stripControlCharacters(resolution.name, MAX_FEEDBACK_LABEL_CHARS).trim() || "file";
        notifyStatus(`Opened ${parentLabel}; enable Show hidden files to select ${safeName}.`, "info");
    }
}

/**
 * Records the initial `local_path` launch target for immediate post-mount spawn-echo deduplication.
 * @param {OpenLinkCoordinationState} linkState Mutable link coordination state.
 * @param {Record<string, unknown> | null | undefined} launchParams Spawn launch parameters.
 */
export function recordPendingLaunchLinkEcho(linkState, launchParams) {
    if (
        launchParams &&
        typeof launchParams === "object" &&
        launchParams.kind === "local_path" &&
        typeof launchParams.target === "string"
    ) {
        const trimmedTarget = launchParams.target.trim();
        if (trimmedTarget.length > 0) {
            linkState.pendingLaunchLinkEcho = { focusPath: null, isHidden: false, target: trimmedTarget };
        }
    }
}

/**
 * Resolves a validated `local_path` link target against `adapter` into either a directory target
 * or a reveal-only parent directory + file focus target (never launching or executing files).
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
 * @param {unknown} rawTarget Raw link target string.
 * @param {AbortSignal} lifecycleSignal Lifecycle abort signal.
 * @returns {Promise<LocalPathLinkResolution>}
 */
export async function resolveLocalPathLinkNavigation(adapter, state, rawTarget, lifecycleSignal) {
    if (lifecycleSignal.aborted) {
        return { status: "aborted" };
    }
    const candidate = resolveLocalPathLinkCandidate(rawTarget, state.capabilities, state.activeVaultPath);
    if (candidate.kind === "invalid") {
        return { status: "invalid" };
    }
    if (candidate.kind === "outside_vault") {
        return { status: "outside_vault" };
    }
    if (candidate.kind === "vault" && candidate.path === "") {
        return { directoryPath: "", focusPath: null, isHidden: false, status: "directory" };
    }
    const targetPath = /** @type {string} */ (candidate.path);
    const mode = candidate.kind;
    let statted = null;
    if (typeof adapter?.statPath === "function") {
        try {
            statted = await adapter.statPath(targetPath);
        } catch {
            statted = null;
        }
        if (lifecycleSignal.aborted) {
            return { status: "aborted" };
        }
    }
    if (statted) {
        const hasSafeStattedPath =
            mode === "system"
                ? isStrictAbsoluteSystemPath(statted.path)
                : isSafeVaultRelativePath(statted.path);
        const canonicalPath = hasSafeStattedPath ? statted.path : targetPath;
        if (statted.isDir === true) {
            return { directoryPath: canonicalPath, focusPath: null, isHidden: false, status: "directory" };
        }
        const parentDir = getParentPath(canonicalPath, mode);
        if (parentDir === null) {
            return { status: "not_found" };
        }
        const rawName =
            typeof statted.name === "string" && statted.name.length > 0
                ? statted.name
                : extractBasename(canonicalPath);
        const entryName = stripControlCharacters(rawName, MAX_FEEDBACK_LABEL_CHARS).trim() || extractBasename(canonicalPath);
        return {
            directoryPath: parentDir,
            focusPath: canonicalPath,
            isHidden: Boolean(statted.isHidden || entryName.startsWith(".")),
            name: entryName,
            status: "file",
        };
    }
    if (mode === "system" && typeof adapter?.listDirectory === "function") {
        try {
            await adapter.listDirectory(targetPath);
            if (lifecycleSignal.aborted) {
                return { status: "aborted" };
            }
            return { directoryPath: targetPath, focusPath: null, isHidden: false, status: "directory" };
        } catch {
            if (lifecycleSignal.aborted) {
                return { status: "aborted" };
            }
        }
    }
    return { status: "not_found" };
}

/**
 * Handles an incoming host `"shell:open-link"` event targeting this window (`kind === "local_path"`),
 * deduplicating immediate spawn echoes, coalescing pre-init events, and revealing files without launching them.
 * @param {OpenLinkSessionRuntime} runtime Controller link session runtime context.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {unknown} rawPayload Host `"shell:open-link"` payload.
 * @param {(nextLocation: UiWorkspaceLocationInput, options?: { focusPath?: string | null, fromOpenLink?: boolean }) => Promise<"aborted" | "error" | "ok">} navigatePane Window navigation callback.
 */
export async function runOpenLocalPathLink(runtime, adapter, rawPayload, navigatePane) {
    const { lifecycleSignal, linkState, notifyStatus, state } = runtime;
    if (lifecycleSignal.aborted || !rawPayload || typeof rawPayload !== "object") {
        return;
    }
    const payload = /** @type {Record<string, unknown>} */ (rawPayload);
    if (payload.kind !== "local_path" || typeof payload.target !== "string") {
        return;
    }
    if (
        typeof payload.windowId === "string" &&
        payload.windowId.length > 0 &&
        state.windowId !== null &&
        payload.windowId !== state.windowId
    ) {
        return;
    }
    const trimmedTarget = payload.target.trim();
    if (isMatchingPendingSpawnEcho(linkState, state, trimmedTarget)) {
        linkState.pendingLaunchLinkEcho = null;
        return;
    }
    linkState.pendingLaunchLinkEcho = null;
    if (!state.initialized || linkState.initializingLaunchLink) {
        linkState.pendingOpenLinkTarget = trimmedTarget;
        return;
    }
    linkState.openLinkEpoch += 1;
    const requestEpoch = linkState.openLinkEpoch;
    const startHistoryEpoch = state.historyEpoch;
    const resolution = await resolveLocalPathLinkNavigation(adapter, state, trimmedTarget, lifecycleSignal);
    if (
        lifecycleSignal.aborted ||
        requestEpoch !== linkState.openLinkEpoch ||
        state.historyEpoch !== startHistoryEpoch ||
        resolution.status === "aborted"
    ) {
        return;
    }
    if (resolution.status !== "directory" && resolution.status !== "file") {
        notifyLocalPathLinkFeedback(notifyStatus, resolution);
        return;
    }
    const outcome = await navigatePane(
        createExplorerLocation({ kind: "directory", path: resolution.directoryPath }, state.capabilities.homeLabel),
        { focusPath: resolution.focusPath, fromOpenLink: true }
    );
    if (
        outcome === "ok" &&
        !lifecycleSignal.aborted &&
        requestEpoch === linkState.openLinkEpoch &&
        state.historyEpoch === startHistoryEpoch
    ) {
        notifyLocalPathLinkFeedback(notifyStatus, resolution, {
            homeLabel: state.capabilities.homeLabel,
            showHidden: state.config.showHidden,
        });
    }
}

/**
 * Returns true when `trimmedTarget` matches the pending spawn echo and the user has not moved
 * selection away from a revealed launch file.
 * @param {OpenLinkCoordinationState} linkState Mutable link coordination state.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
 * @param {string} trimmedTarget Trimmed incoming `"shell:open-link"` target.
 * @returns {boolean}
 */
function isMatchingPendingSpawnEcho(linkState, state, trimmedTarget) {
    const echo = linkState.pendingLaunchLinkEcho;
    if (echo === null || echo.target !== trimmedTarget) {
        return false;
    }
    if (!state.initialized || linkState.initializingLaunchLink) {
        return true;
    }
    return (
        echo.focusPath === null ||
        state.pane.selection.cursorId === echo.focusPath ||
        state.pane.pendingFocusPath === echo.focusPath ||
        (echo.isHidden && !state.config.showHidden && state.pane.selection.cursorId === null)
    );
}

/**
 * @typedef {
 *   | { status: "aborted" | "invalid" | "not_found" | "outside_vault" }
 *   | { directoryPath: string, focusPath: null, isHidden: false, status: "directory" }
 *   | { directoryPath: string, focusPath: string, isHidden: boolean, name: string, status: "file" }
 * } LocalPathLinkResolution
 */

/**
 * @typedef {{
 *   initializingLaunchLink: boolean,
 *   openLinkEpoch: number,
 *   pendingLaunchLinkEcho: { focusPath: string | null, isHidden: boolean, target: string } | null,
 *   pendingOpenLinkTarget: string | null,
 * }} OpenLinkCoordinationState
 */

/**
 * @typedef {{
 *   lifecycleSignal: AbortSignal,
 *   linkState: OpenLinkCoordinationState,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 * }} OpenLinkSessionRuntime
 */
