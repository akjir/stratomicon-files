// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Reactive Core (`shell.watchVault` + non-vault Core topics), `context.settings.watch`,
 * host clipboard, link, and sibling FS mutation subscriptions plus vault-transition tracking
 * for `stratomicon-files` (`STRAT-PLUGIN 0.5.0`).
 */

import { DEFAULT_SETTINGS_BUCKET, normalizeConfigOptions } from "../domain/file_browser_config.js";
import {
    buildPluginEventTopic,
    PLUGIN_EVENT_TOPICS,
} from "../domain/file_browser_constants.js";

const SUPPLEMENTAL_CORE_TOPICS = Object.freeze([
    "core:document:created",
    "core:document:deleted",
    "core:document:moved",
    "core:document:updated",
    "core:entity:created",
    "core:entity:deleted",
    "core:entity:moved",
    "core:entity:updated",
    "core:folder:created",
    "core:fs:changed",
    "core:plugins:changed",
]);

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
 * Subscribes to `shell.watchVault`, supplemental Core topics, `context.settings.watch`,
 * session-state, clipboard, link, and sibling FS mutation events inside a mounted `files-browser` window.
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
export function subscribeToShellEvents(deps) {
    subscribeCoreTopics(deps);
    subscribeConfigAndSessionEvents(deps);
    subscribeClipboardEvents(deps);
    subscribeLinkEvents(deps);
    subscribeSiblingFsEvents(deps);
}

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

function subscribeClipboardEvents(deps) {
    const { controller, disposers, lifecycleSignal, shell } = deps;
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
    if (typeof shell?.clipboard?.onCutStateChange === "function") {
        disposers.push(
            shell.clipboard.onCutStateChange((cutState) => {
                if (!lifecycleSignal.aborted) {
                    controller.clipboard.handleCutStateChanged(cutState);
                }
            })
        );
    }
    controller.clipboard.syncFromHostCutState();
}

function areStringListsEqual(left, right) {
    if (left.length !== right.length) {
        return false;
    }
    for (let index = 0; index < left.length; index += 1) {
        if (left[index] !== right[index]) {
            return false;
        }
    }
    return true;
}

function subscribeConfigAndSessionEvents(deps) {
    const { controller, disposers, lifecycleSignal, renderChromeOnly, settings = null, shell, state } = deps;
    const applyConfigTransition = (previousConfig) => {
        if (lifecycleSignal.aborted) {
            return;
        }
        const nextConfig = state.config;
        if (!state.hasHostSessionState) {
            if (!nextConfig.restoreSession && state.sessionSaveTimerId !== null) {
                clearTimeout(state.sessionSaveTimerId);
                state.sessionSaveTimerId = null;
            } else if (!previousConfig.restoreSession && nextConfig.restoreSession) {
                controller.markSessionStateDirty();
            }
        }
        const paneChanged =
            previousConfig.foldersFirst !== nextConfig.foldersFirst ||
            previousConfig.showHidden !== nextConfig.showHidden ||
            previousConfig.sortBy !== nextConfig.sortBy ||
            previousConfig.sortDirection !== nextConfig.sortDirection ||
            previousConfig.viewMode !== nextConfig.viewMode;
        const placesChanged =
            !areStringListsEqual(previousConfig.pinnedPaths, nextConfig.pinnedPaths) ||
            !areStringListsEqual(previousConfig.hiddenPlaces, nextConfig.hiddenPlaces);
        const sessionChanged =
            previousConfig.restoreSession !== nextConfig.restoreSession ||
            previousConfig.sessionPath !== nextConfig.sessionPath;
        if (paneChanged) {
            if (!controller.isActiveOwner()) {
                state.dirtyWhileInactive = true;
                return;
            }
            void controller.refreshAllPanes();
            return;
        }
        if (placesChanged) {
            void controller.refreshPlaces().then(() => {
                if (!lifecycleSignal.aborted) {
                    renderChromeOnly();
                }
            });
            return;
        }
        if (sessionChanged) {
            renderChromeOnly();
        }
    };
    let deferredConfigReload = false;
    const applyLoadedConfig = () => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (state.pendingConfigWrites > 0) {
            deferredConfigReload = true;
            return;
        }
        deferredConfigReload = false;
        const previousConfig = state.config;
        void controller.loadConfigOptions().then(() => {
            applyConfigTransition(previousConfig);
        });
    };
    if (typeof controller.setOnConfigWritesSettled === "function") {
        controller.setOnConfigWritesSettled(() => {
            if (deferredConfigReload && !lifecycleSignal.aborted && state.pendingConfigWrites === 0) {
                applyLoadedConfig();
            }
        });
        disposers.push(() => controller.setOnConfigWritesSettled?.(null));
    }
    if (typeof settings?.watch === "function") {
        disposers.push(
            settings.watch(
                (rawEntries) => {
                    if (lifecycleSignal.aborted) {
                        return;
                    }
                    if (state.pendingConfigWrites > 0) {
                        deferredConfigReload = true;
                        return;
                    }
                    deferredConfigReload = false;
                    if (rawEntries && typeof rawEntries === "object" && !Array.isArray(rawEntries)) {
                        const previousConfig = state.config;
                        state.configEpoch += 1;
                        state.config = normalizeConfigOptions(rawEntries);
                        applyConfigTransition(previousConfig);
                        return;
                    }
                    applyLoadedConfig();
                },
                { bucket: DEFAULT_SETTINGS_BUCKET, view: DEFAULT_SETTINGS_BUCKET }
            )
        );
    }
    disposers.push(
        shell.on("session-state:changed", () => {
            if (!lifecycleSignal.aborted) {
                renderChromeOnly();
            }
        })
    );
}

function subscribeCoreTopics(deps) {
    const { controller, disposers, lifecycleSignal, renderChromeOnly, shell, state } = deps;
    let vaultTransitionEpoch = 0;
    let vaultClosedSinceLastOpen = false;

    const handleVaultClosed = () => {
        vaultTransitionEpoch += 1;
        vaultClosedSinceLastOpen = true;
        state.activeVaultPath = null;
        state.activeVaultEpoch = null;
        if (state.capabilities.mode !== "vault") {
            renderChromeOnly();
            return;
        }
        controller.resetForVaultChange({ clearPlaces: true, resetToRoot: true });
        controller.syncAllViews();
    };

    const handleVaultOpened = (rawPayload) => {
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
                    renderChromeOnly();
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
    };

    if (typeof shell?.watchVault === "function") {
        disposers.push(
            shell.watchVault({ debounceMs: 0, signal: lifecycleSignal }, (batch) => {
                if (lifecycleSignal.aborted || !batch) {
                    return;
                }
                if (batch.kind === "vault_closed") {
                    handleVaultClosed();
                    return;
                }
                if (batch.kind === "vault_opened") {
                    const firstEvent =
                        Array.isArray(batch.events) && batch.events.length > 0
                            ? batch.events[0]
                            : { vaultEpoch: batch.vaultEpoch };
                    handleVaultOpened(firstEvent);
                    return;
                }
                controller.scheduleRefresh();
            })
        );
    }

    for (const topic of SUPPLEMENTAL_CORE_TOPICS) {
        if (topic === "core:fs:changed") {
            disposers.push(shell.on(topic, (envelope) => controller.handleFsChangedEvent(envelope)));
        } else {
            disposers.push(shell.on(topic, controller.scheduleRefresh));
        }
    }
}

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

function subscribeSiblingFsEvents(deps) {
    const { controller, disposers, lifecycleSignal, pluginId, shell, state } = deps;
    disposers.push(
        shell.on(buildPluginEventTopic(pluginId, PLUGIN_EVENT_TOPICS.FS_MUTATED), (rawPayload) => {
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
}

/**
 * @typedef {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   disposers: Array<() => void>,
 *   lifecycleSignal: AbortSignal,
 *   pluginId: string,
 *   renderChromeOnly: () => void,
 *   settings?: PluginSettingsApi | null,
 *   shell: ShellPluginApi,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 * }} ShellEventDeps
 */
