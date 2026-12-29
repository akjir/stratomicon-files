// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Reactive Core, Tile App Shell, and multi-window sibling coordination event subscriptions,
 * config-scope filtering, and vault-transition tracking for `stratomicon-files`.
 */

import {
    broadcastWindowStateSnapshot,
    sanitizeSerializedWindowSnapshot,
} from "./file_browser_workspace_state.js";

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
    "core:index:rebuilt",
    "core:plugins:changed",
    "core:resync",
    "core:vault:closed",
    "core:vault:opened",
]);
const FORBIDDEN_KEYS = Object.freeze(new Set(["__proto__", "constructor", "prototype"]));
const MAX_SIBLING_STATES = 16;
const MAX_WINDOW_ID_LENGTH = 128;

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
 * Same-vault startup `core:vault:opened` deliveries return `false` so restored folders are preserved.
 * @param {{ activeVaultEpoch: number | null, activeVaultPath: string | null }} state Tracked vault identity.
 * @param {Partial<ShellPluginApi> | null | undefined} shell Shell plugin API.
 * @param {unknown} rawPayload Optional `core:vault:opened` event payload.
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
 * Subscribes to Core reactive topics, config changes, session-state events, and multi-window
 * sibling coordination events inside a mounted `files-browser` window.
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
export function subscribeToShellEvents(deps) {
    subscribeCoreTopics(deps);
    subscribeConfigAndSessionEvents(deps);
    subscribeClipboardEvents(deps);
    subscribeLinkEvents(deps);
    subscribeSiblingWindowEvents(deps);
}

/**
 * Extracts a numeric vault epoch from a reactive event envelope or synchronous `shell.getVaultEpoch()`.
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
 * Extracts a vault path string from a `core:vault:opened` payload or synchronous snapshot when available.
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
    const maybeSnapshot = shell?.getVaultSnapshot?.();
    if (maybeSnapshot && typeof maybeSnapshot === "object" && !("then" in maybeSnapshot)) {
        const snapshotPath = /** @type {VaultSnapshot} */ (maybeSnapshot).vaultPath;
        if (typeof snapshotPath === "string" && snapshotPath.length > 0) {
            return snapshotPath;
        }
    }
    return null;
}

/**
 * Subscribes to host `STRAT-PLUGIN-025` clipboard events (`clipboard:changed`, `clipboard:consumed`)
 * and plugin-scoped sibling cut-dimming synchronization (`${pluginId}:clipboard-cut`).
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
function subscribeClipboardEvents(deps) {
    const { controller, disposers, lifecycleSignal, pluginId, shell } = deps;
    if (!controller?.clipboard) {
        return;
    }
    disposers.push(
        shell.on("clipboard:changed", (info) => {
            if (!lifecycleSignal.aborted) {
                controller.clipboard.handleClipboardChanged(info);
            }
        })
    );
    disposers.push(
        shell.on("clipboard:consumed", (event) => {
            if (!lifecycleSignal.aborted) {
                controller.clipboard.handleClipboardConsumed(event);
            }
        })
    );
    disposers.push(
        shell.on(`${pluginId}:clipboard-cut`, (payload) => {
            if (!lifecycleSignal.aborted) {
                controller.clipboard.handleSiblingCutSync(payload);
            }
        })
    );
}

/**
 * Subscribes to `core:config:changed` (scope-filtered), sibling-iframe config notifications,
 * and Shell `session-state:changed`.
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
function subscribeConfigAndSessionEvents(deps) {
    const { controller, disposers, lifecycleSignal, pluginId, renderChromeOnly, shell, state } = deps;
    const reloadConfig = () => {
        const wasRestoreSession = state.config.restoreSession;
        void controller.loadConfigOptions().then(() => {
            if (lifecycleSignal.aborted) {
                return;
            }
            if (!state.hasHostSessionState) {
                if (!state.config.restoreSession && state.sessionSaveTimerId !== null) {
                    clearTimeout(state.sessionSaveTimerId);
                    state.sessionSaveTimerId = null;
                } else if (!wasRestoreSession && state.config.restoreSession) {
                    controller.markSessionStateDirty();
                }
            }
            if (!controller.isActiveOwner()) {
                state.dirtyWhileInactive = true;
                return;
            }
            void controller.refreshAllPanes();
        });
    };
    disposers.push(
        shell.on("core:config:changed", (rawEnvelope) => {
            if (isRelevantConfigChange(rawEnvelope, pluginId)) {
                reloadConfig();
            }
        })
    );
    disposers.push(
        shell.on(`${pluginId}:config-updated`, (rawPayload) => {
            const payload = /** @type {Record<string, unknown> | null | undefined} */ (rawPayload);
            const isOwnEcho =
                payload?.source === "window" &&
                (payload?.sourceWindowId === undefined ||
                    (state.windowId !== null && payload?.sourceWindowId === state.windowId));
            if (!isOwnEcho) {
                reloadConfig();
            }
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
 * Subscribes to Core vault, filesystem, document, entity, plugin, and resync reactive topics.
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
function subscribeCoreTopics(deps) {
    const { controller, disposers, lifecycleSignal, shell, state } = deps;
    let vaultTransitionEpoch = 0;
    let vaultClosedSinceLastOpen = false;
    for (const topic of CORE_REFRESH_TOPICS) {
        if (topic === "core:vault:closed") {
            disposers.push(
                shell.on(topic, () => {
                    vaultTransitionEpoch += 1;
                    vaultClosedSinceLastOpen = true;
                    state.activeVaultPath = null;
                    state.activeVaultEpoch = null;
                    if (state.capabilities.mode !== "vault") {
                        deps.renderChromeOnly();
                        return;
                    }
                    controller.resetForVaultChange({ clearPlaces: true, resetToRoot: true });
                    controller.syncAllViews();
                })
            );
        } else if (topic === "core:vault:opened") {
            disposers.push(
                shell.on(topic, (rawPayload) => {
                    vaultTransitionEpoch += 1;
                    const transitionEpoch = vaultTransitionEpoch;
                    const previousVaultPath = state.activeVaultPath;
                    const reopenedAfterClose = vaultClosedSinceLastOpen;
                    vaultClosedSinceLastOpen = false;
                    const syncPath = readIncomingVaultPath(rawPayload, shell);
                    const vaultChanged = resolveVaultTransition(state, shell, rawPayload) || reopenedAfterClose;
                    if (vaultChanged && syncPath === null) {
                        state.activeVaultPath = null;
                    }
                    const applyVaultChangedReload = () => {
                        if (state.capabilities.mode === "vault") {
                            controller.resetForVaultChange({ clearPlaces: false, resetToRoot: true });
                            controller.syncAllViews();
                        }
                        void controller.loadConfigOptions().then(() => {
                            if (!lifecycleSignal.aborted && transitionEpoch === vaultTransitionEpoch) {
                                controller.scheduleRefresh();
                            }
                        });
                    };
                    if (syncPath === null && typeof shell?.getVaultSnapshot === "function") {
                        void Promise.resolve(shell.getVaultSnapshot())
                            .then((snapshot) => {
                                if (lifecycleSignal.aborted || transitionEpoch !== vaultTransitionEpoch) {
                                    return;
                                }
                                const resolvedPath =
                                    typeof snapshot?.vaultPath === "string" && snapshot.vaultPath.length > 0
                                        ? snapshot.vaultPath
                                        : null;
                                state.activeVaultPath = resolvedPath;
                                deps.renderChromeOnly();
                                if (!vaultChanged && resolvedPath !== null && resolvedPath !== previousVaultPath) {
                                    applyVaultChangedReload();
                                }
                            })
                            .catch(() => {});
                    }
                    if (vaultChanged) {
                        applyVaultChangedReload();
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
 * Subscribes to host-only `"shell:open-link"` deliveries routing validated `local_path` links into
 * this mounted `files-browser` window.
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
function subscribeLinkEvents(deps) {
    const { controller, disposers, lifecycleSignal, shell } = deps;
    if (typeof controller?.openLocalPathLink !== "function") {
        return;
    }
    disposers.push(
        shell.on("shell:open-link", (payload) => {
            if (!lifecycleSignal.aborted) {
                void controller.openLocalPathLink(payload);
            }
        })
    );
}

/**
 * Subscribes to cross-window sibling synchronization topics (`fs-mutated`, `window-state`,
 * `window-state-request`, `window-closed`, and `run-command`).
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
function subscribeSiblingWindowEvents(deps) {
    const {
        controller, disposers, lifecycleSignal, onRunForwardedCommand, onSiblingWindowClosed,
        pluginId, shell, state,
    } = deps;
    disposers.push(
        shell.on(`${pluginId}:fs-mutated`, (rawPayload) => {
            if (lifecycleSignal.aborted) {
                return;
            }
            const payload = /** @type {Record<string, unknown> | null | undefined} */ (rawPayload);
            if (state.windowId !== null && payload?.sourceWindowId === state.windowId) {
                return;
            }
            controller.scheduleRefresh();
        })
    );
    disposers.push(
        shell.on(`${pluginId}:window-state`, (rawPayload) => {
            if (lifecycleSignal.aborted) {
                return;
            }
            const payload = /** @type {Record<string, any> | null | undefined} */ (rawPayload);
            const siblingId = payload?.windowId;
            if (
                typeof siblingId !== "string" ||
                siblingId.length === 0 ||
                siblingId.length > MAX_WINDOW_ID_LENGTH ||
                FORBIDDEN_KEYS.has(siblingId) ||
                siblingId === state.windowId ||
                payload?.mode !== state.capabilities.mode ||
                !payload?.snapshot ||
                typeof payload.snapshot !== "object" ||
                Array.isArray(payload.snapshot)
            ) {
                return;
            }
            const sanitized = sanitizeSerializedWindowSnapshot(payload.snapshot, state.capabilities.mode);
            if (sanitized === null) {
                return;
            }
            if (state.siblingWindowStates.has(siblingId) || state.siblingWindowStates.size < MAX_SIBLING_STATES) {
                state.siblingWindowStates.set(siblingId, sanitized);
            }
        })
    );
    disposers.push(
        shell.on(`${pluginId}:window-state-request`, (rawPayload) => {
            if (lifecycleSignal.aborted || !state.windowId) {
                return;
            }
            const payload = /** @type {Record<string, unknown> | null | undefined} */ (rawPayload);
            if (payload?.requesterWindowId !== state.windowId) {
                broadcastWindowStateSnapshot(shell, pluginId, state);
                controller.clipboard?.broadcastCutStateIfOwned();
            }
        })
    );
    disposers.push(
        shell.on(`${pluginId}:window-closed`, (rawPayload) => {
            if (lifecycleSignal.aborted) {
                return;
            }
            const payload = /** @type {Record<string, unknown> | null | undefined} */ (rawPayload);
            const closedId = payload?.windowId;
            if (typeof closedId === "string" && closedId !== state.windowId) {
                const removed = state.siblingWindowStates.delete(closedId);
                onSiblingWindowClosed?.(closedId);
                if (removed && state.hasHostSessionState) {
                    controller.markSessionStateDirty();
                }
            }
        })
    );
    disposers.push(
        shell.on(`${pluginId}:run-command`, (rawPayload) => {
            if (lifecycleSignal.aborted || !state.windowId) {
                return;
            }
            const payload = /** @type {Record<string, unknown> | null | undefined} */ (rawPayload);
            if (payload?.targetWindowId === state.windowId && typeof payload?.commandId === "string") {
                onRunForwardedCommand?.(payload.commandId);
            }
        })
    );
}

/**
 * @typedef {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   disposers: Array<() => void>,
 *   lifecycleSignal: AbortSignal,
 *   onRunForwardedCommand?: (commandId: string) => void,
 *   onSiblingWindowClosed?: (closedWindowId?: string | null) => void,
 *   pluginId: string,
 *   renderChromeOnly: () => void,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} ShellEventDeps
 */
