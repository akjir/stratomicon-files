// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Reactive Core and Tile App Shell event subscriptions, config-scope filtering, and
 * vault-transition tracking for `stratomicon-files`.
 */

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
 * Same-vault startup `core:vault:opened` deliveries return `false` so restored tabs are preserved.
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
 * Subscribes to Core reactive topics, config changes, and session-state events inside a mounted window.
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
export function subscribeToShellEvents(deps) {
    subscribeCoreTopics(deps);
    subscribeConfigAndSessionEvents(deps);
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
        shell.on(`${pluginId}:config-updated`, (payload) => {
            const source = /** @type {Record<string, unknown> | null | undefined} */ (payload)?.source;
            if (source !== "window") {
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
        } else if (topic === "core:vault:opened") {
            disposers.push(
                shell.on(topic, (rawPayload) => {
                    const syncPath = readIncomingVaultPath(rawPayload, shell);
                    const vaultChanged = resolveVaultTransition(state, shell, rawPayload);
                    if (syncPath === null && typeof shell?.getVaultSnapshot === "function") {
                        void Promise.resolve(shell.getVaultSnapshot())
                            .then((snapshot) => {
                                if (!lifecycleSignal.aborted && typeof snapshot?.vaultPath === "string") {
                                    state.activeVaultPath = snapshot.vaultPath || null;
                                    deps.renderChromeOnly();
                                }
                            })
                            .catch(() => {});
                    }
                    if (vaultChanged) {
                        if (state.capabilities.mode === "vault") {
                            controller.resetForVaultChange({ clearPlaces: false, resetTabsToRoot: true });
                            controller.syncAllViews();
                        }
                        void controller.loadConfigOptions().then(() => {
                            if (!lifecycleSignal.aborted) {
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
 * @typedef {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   disposers: Array<() => void>,
 *   lifecycleSignal: AbortSignal,
 *   pluginId: string,
 *   renderChromeOnly: () => void,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} ShellEventDeps
 */
