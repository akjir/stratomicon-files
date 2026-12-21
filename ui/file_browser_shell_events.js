// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Reactive Core and App Shell event subscriptions, config-scope filtering, vault-transition
 * tracking, and split/ratio/focus/session-state synchronization for `stratomicon-files`.
 */

import { VIEWPORT_ID } from "./file_browser_model.js";

const CORE_REFRESH_TOPICS = Object.freeze([
    "core:document:created",
    "core:document:deleted",
    "core:document:moved",
    "core:document:updated",
    "core:entity:created",
    "core:entity:deleted",
    "core:entity:moved",
    "core:entity:updated",
    "core:file:changed",
    "core:file:moved",
    "core:folder:created",
    "core:folder:deleted",
    "core:folder:renamed",
    "core:fs:changed",
    "core:plugins:changed",
    "core:resync",
    "core:vault:closed",
    "core:vault:opened",
    "vault:opened",
]);

/**
 * Returns true when a `core:config:changed` envelope could affect `pluginId` (matching plugin
 * scope, empty key list indicating raw `config.nom` save, or unscoped legacy payload).
 * @param {unknown} rawEnvelope Core event envelope or payload.
 * @param {string} pluginId Plugin identifier.
 * @returns {boolean}
 */
export function isRelevantConfigChange(rawEnvelope, pluginId) {
    if (!rawEnvelope || typeof rawEnvelope !== "object") {
        return true;
    }
    const envelopeRecord = /** @type {Record<string, any>} */ (rawEnvelope);
    const event =
        envelopeRecord.event && typeof envelopeRecord.event === "object"
            ? envelopeRecord.event
            : envelopeRecord;
    const keys = Array.isArray(event.keys) ? event.keys : null;
    if (!keys || keys.length === 0) {
        return true;
    }
    const scope = event.scope;
    if (!scope || typeof scope !== "object") {
        return true;
    }
    return scope.kind === "plugin" && scope.name === pluginId;
}

/**
 * Updates tracked vault path and epoch on `state` and reports whether the active vault changed.
 * Same-vault startup `vault:opened` deliveries return `false` so restored tabs are preserved.
 * @param {{ activeVaultEpoch: number | null, activeVaultPath: string | null }} state Tracked vault identity.
 * @param {Partial<ShellPluginApi> | null | undefined} shell Shell plugin API.
 * @param {unknown} rawPayload Optional `vault:opened` or `core:vault:opened` event payload.
 * @returns {boolean}
 */
export function resolveVaultTransition(state, shell, rawPayload) {
    const incomingPath = readIncomingVaultPath(rawPayload, shell);
    const incomingEpoch = readIncomingVaultEpoch(rawPayload, shell);
    const pathChanged =
        incomingPath !== null &&
        (state.activeVaultPath === null || incomingPath !== state.activeVaultPath);
    const epochAdvanced =
        incomingEpoch !== null &&
        state.activeVaultEpoch !== null &&
        incomingEpoch > state.activeVaultEpoch;
    if (incomingPath !== null) {
        state.activeVaultPath = incomingPath;
    }
    if (incomingEpoch !== null) {
        state.activeVaultEpoch = incomingEpoch;
    }
    return pathChanged || epochAdvanced;
}

/**
 * Subscribes to Core reactive topics and Shell split, ratio, focus, session-state, and viewport events.
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
export function subscribeToShellEvents(deps) {
    subscribeCoreTopics(deps);
    subscribeConfigAndSessionEvents(deps);
    subscribeViewportEvents(deps);
}

/**
 * Handles `viewport:changed` activation, split/ratio restoration, start-split preference, and refresh.
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
function handleViewportChanged(deps) {
    const { controller, dragController, onViewportLeave, overlays, recentlyMountedPanes, shell, state } = deps;
    if (!controller.isActiveOwner()) {
        dragController.cancel();
        overlays.closeAll();
        onViewportLeave?.();
        return;
    }
    const needsDirtyFlush = state.dirtyWhileInactive;
    state.dirtyWhileInactive = false;
    if (state.workspace.split && typeof shell.setViewportSplit === "function" && !shell.isViewportSplit?.()) {
        const restored = shell.setViewportSplit(true, {
            focusPane: state.workspace.focusedPaneId,
            ratio: state.splitRatio,
        });
        if (!restored) {
            state.ui.splitWorkspace.closeSplit(state.workspace, "left");
            void controller.releaseRightPaneResources();
        }
        controller.syncShellTabs();
        if (needsDirtyFlush || !recentlyMountedPanes.has("left")) {
            void controller.refreshAllPanes();
        }
        return;
    }
    if (
        state.config.startSplit &&
        !state.startSplitApplied &&
        !state.sessionRestoreApplied &&
        !state.workspace.split
    ) {
        state.startSplitApplied = true;
        void controller.actions.menuActions.toggleSplit();
        return;
    }
    controller.syncShellTabs();
    if (needsDirtyFlush || !recentlyMountedPanes.has("left")) {
        void controller.refreshAllPanes();
    } else if (state.workspace.split && !recentlyMountedPanes.has("right")) {
        void controller.refreshPane("right");
    }
}

/**
 * Handles `viewport:split-changed` events emitted by App Shell while owning the active Viewport.
 * @param {ShellEventDeps} deps Subscription dependencies.
 * @param {unknown} rawPayload Shell split change payload.
 */
function handleViewportSplitChanged(deps, rawPayload) {
    const { controller, recentlyMountedPanes, renderChromeOnly, state } = deps;
    if (!controller.isActiveOwner()) {
        return;
    }
    const payload = /** @type {{ focusedPaneId?: ViewportPaneId, split?: boolean } | null} */ (rawPayload);
    if (payload?.split === true) {
        const openedSplit = !state.workspace.split;
        if (openedSplit) {
            state.ui.splitWorkspace.openSplit(state.workspace);
            controller.markSessionStateDirty();
        }
        if (payload.focusedPaneId === "left" || payload.focusedPaneId === "right") {
            state.workspace.focusedPaneId = payload.focusedPaneId;
        }
        if (openedSplit || !recentlyMountedPanes.has("right")) {
            controller.syncShellTabs();
            void controller.refreshPane("right");
        }
        renderChromeOnly();
    } else if (payload?.split === false && state.workspace.split) {
        state.ui.splitWorkspace.closeSplit(state.workspace, "left");
        void controller.releaseRightPaneResources();
        controller.syncAllViews();
        controller.markSessionStateDirty();
    }
}

/**
 * Extracts a numeric vault epoch from a reactive event envelope or `shell.getVaultEpoch()`.
 * @param {unknown} rawPayload Event payload.
 * @param {Partial<ShellPluginApi> | null | undefined} shell Shell plugin API.
 * @returns {number | null}
 */
function readIncomingVaultEpoch(rawPayload, shell) {
    if (rawPayload && typeof rawPayload === "object") {
        const record = /** @type {Record<string, any>} */ (rawPayload);
        if (typeof record.vaultEpoch === "number" && Number.isFinite(record.vaultEpoch)) {
            return record.vaultEpoch;
        }
    }
    if (typeof shell?.getVaultEpoch === "function") {
        const epoch = shell.getVaultEpoch();
        if (typeof epoch === "number" && Number.isFinite(epoch)) {
            return epoch;
        }
    }
    return null;
}

/**
 * Extracts a vault path string from a `vault:opened` / `core:vault:opened` payload or Shell snapshot.
 * @param {unknown} rawPayload Event payload.
 * @param {Partial<ShellPluginApi> | null | undefined} shell Shell plugin API.
 * @returns {string | null}
 */
function readIncomingVaultPath(rawPayload, shell) {
    if (rawPayload && typeof rawPayload === "object") {
        const record = /** @type {Record<string, any>} */ (rawPayload);
        const direct = typeof record.vaultPath === "string" && record.vaultPath.length > 0 ? record.vaultPath : null;
        if (direct !== null) {
            return direct;
        }
        const nested =
            typeof record.event?.vaultPath === "string" && record.event.vaultPath.length > 0
                ? record.event.vaultPath
                : null;
        if (nested !== null) {
            return nested;
        }
    }
    const snapshotPath = shell?.getVaultSnapshot?.()?.vaultPath;
    return typeof snapshotPath === "string" && snapshotPath.length > 0 ? snapshotPath : null;
}

/**
 * Subscribes to `core:config:changed` (scope-filtered) and Shell `session-state:changed`.
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
function subscribeConfigAndSessionEvents(deps) {
    const { controller, disposers, lifecycleSignal, pluginId, renderChromeOnly, shell, state } = deps;
    disposers.push(
        shell.on("core:config:changed", (rawEnvelope) => {
            if (!isRelevantConfigChange(rawEnvelope, pluginId)) {
                return;
            }
            void controller.loadConfigOptions().then(() => {
                if (lifecycleSignal.aborted) {
                    return;
                }
                if (!controller.isActiveOwner()) {
                    state.dirtyWhileInactive = true;
                    return;
                }
                void controller.refreshAllPanes();
            });
        })
    );
    disposers.push(
        shell.on("session-state:changed", () => {
            if (!lifecycleSignal.aborted) {
                renderChromeOnly();
            }
        })
    );
}

/**
 * Subscribes to Core vault, filesystem, document, entity, and resync reactive topics.
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
function subscribeCoreTopics(deps) {
    const { controller, disposers, shell, state } = deps;
    for (const topic of CORE_REFRESH_TOPICS) {
        if (topic === "core:vault:closed") {
            disposers.push(
                shell.on(topic, () => {
                    state.activeVaultPath = null;
                    state.activeVaultEpoch = null;
                    if (state.capabilities.mode !== "vault") {
                        return;
                    }
                    controller.resetForVaultChange({ clearPlaces: true, resetTabsToRoot: true });
                    controller.syncAllViews();
                })
            );
        } else if (topic === "core:vault:opened" || topic === "vault:opened") {
            disposers.push(
                shell.on(topic, (rawPayload) => {
                    const vaultChanged = resolveVaultTransition(state, shell, rawPayload);
                    if (vaultChanged) {
                        if (state.capabilities.mode === "vault") {
                            controller.resetForVaultChange({ clearPlaces: false, resetTabsToRoot: true });
                            controller.syncAllViews();
                        }
                        void controller.loadConfigOptions().then(() => {
                            if (!deps.lifecycleSignal.aborted) {
                                controller.scheduleRefresh();
                            }
                        });
                        return;
                    }
                    controller.scheduleRefresh();
                })
            );
        } else if (topic === "core:fs:changed") {
            disposers.push(shell.on(topic, (envelope) => controller.handleFsChangedEvent(envelope)));
        } else {
            disposers.push(shell.on(topic, controller.scheduleRefresh));
        }
    }
}

/**
 * Subscribes to Shell viewport activation, split, split-ratio, and pane-focus events.
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
function subscribeViewportEvents(deps) {
    const { controller, disposers, renderChromeOnly, shell, state } = deps;
    disposers.push(shell.on("viewport:changed", () => handleViewportChanged(deps)));
    disposers.push(shell.on("viewport:split-changed", (rawPayload) => handleViewportSplitChanged(deps, rawPayload)));
    disposers.push(
        shell.on("viewport:split-ratio-changed", (rawPayload) => {
            if (!controller.isActiveOwner()) {
                return;
            }
            const payload = /** @type {{ ratio?: number, viewportId?: string } | null} */ (rawPayload);
            if (payload?.viewportId && payload.viewportId !== VIEWPORT_ID) {
                return;
            }
            if (typeof payload?.ratio === "number" && Number.isFinite(payload.ratio)) {
                controller.setSplitRatio(payload.ratio);
            }
        })
    );
    disposers.push(
        shell.on("viewport:focus-changed", (rawPayload) => {
            if (!controller.isActiveOwner()) {
                return;
            }
            const payload = /** @type {{ paneId?: ViewportPaneId } | null} */ (rawPayload);
            if (payload?.paneId === "left" || payload?.paneId === "right") {
                const changed = state.workspace.focusedPaneId !== payload.paneId;
                state.workspace.focusedPaneId = payload.paneId;
                if (changed) {
                    controller.markSessionStateDirty();
                }
                renderChromeOnly();
            }
        })
    );
}

/**
 * @typedef {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   disposers: Array<() => void>,
 *   dragController: UiPointerDragController,
 *   lifecycleSignal: AbortSignal,
 *   onViewportLeave?: () => void,
 *   overlays: UiOverlayService,
 *   pluginId: string,
 *   recentlyMountedPanes: Set<ViewportPaneId>,
 *   renderChromeOnly: () => void,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} ShellEventDeps
 */
