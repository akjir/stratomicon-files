// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Standalone `Settings -> Files` iframe surface controller for `stratomicon-files`.
 * Operates strictly on `context.config` and `createFsAdapter` without touching `context.state`.
 */

import { resolveClipboardCapabilities } from "./file_browser_clipboard.js";
import {
    normalizeConfigOptions,
    normalizeSortField,
    normalizeViewMode,
    OPTION_FOLDERS_FIRST,
    OPTION_HIDDEN_PLACES,
    OPTION_RESTORE_SESSION,
    OPTION_SESSION_PATH,
    OPTION_SHOW_HIDDEN,
    OPTION_SORT_BY,
    OPTION_VIEW_MODE,
    WINDOW_TYPE_ID,
} from "./file_browser_model.js";
import { loadNormalizedConfigOptions, persistConfigOption } from "./file_browser_session.js";
import { buildSettingsDom, renderSettingsState } from "./file_browser_settings_view.js";
import { isRelevantConfigChange } from "./file_browser_shell_events.js";
import { hasHostWorkspaceStateApi } from "./file_browser_workspace_state.js";
import { createFsAdapter } from "./fs_adapter.js";

/**
 * Mounts the standalone `Settings -> Files` card inside its own isolated Settings iframe.
 * Reads and persists `config.nom` via `context.config`, probes backend capabilities via
 * `createFsAdapter` with monotonic `probeEpoch` staleness guarding, and never touches `context.state`.
 * @param {HTMLElement} container Host settings container.
 * @param {ShellPluginContext} context Plugin activation context.
 * @param {Readonly<StratomiconUiApi>} ui Validated host `context.ui` namespace.
 * @param {string} pluginId Active plugin identifier.
 * @returns {() => void}
 */
export function mountStandaloneSettingsSurface(container, context, ui, pluginId) {
    const documentObject = context.documentObject ?? globalThis.document;
    const viewController = new AbortController();
    const signal = viewController.signal;
    const adapter = createFsAdapter(context);
    const hasHostState = hasHostWorkspaceStateApi(context);
    const localState = {
        capabilities: createDefaultVaultCapabilities(),
        config: normalizeConfigOptions({}),
        configEpoch: 0,
    };

    const refs = buildSettingsDom(documentObject, ui);
    appendOpenFilesLauncherRow(refs.root, documentObject, context, ui, signal);
    container.replaceChildren(refs.root);

    const renderNow = () => {
        if (!signal.aborted) {
            renderSettingsState(refs, {
                capabilities: /** @type {import("./fs_adapter.js").ExplorerCapabilities} */ (localState.capabilities),
                clipboardCapabilities: resolveClipboardCapabilities(context),
                config: localState.config,
                hostSessionState: hasHostState ? { enabled: Boolean(context.state?.isEnabled?.()) } : null,
            });
        }
    };
    const logWarning = (eventName, error) => {
        if (typeof context.log?.warn === "function") {
            void context.log.warn(eventName, { reason: String(error?.message ?? error) }).catch(() => {});
        }
    };

    let probeEpoch = 0;
    const refreshFromHost = async () => {
        const currentProbeEpoch = ++probeEpoch;
        try {
            const caps = await adapter.getCapabilities();
            if (!signal.aborted && currentProbeEpoch === probeEpoch) {
                localState.capabilities = caps;
            }
        } catch {
            // Keep default vault capability summary on probe failure.
        }
        if (signal.aborted || currentProbeEpoch !== probeEpoch) {
            return;
        }
        await loadNormalizedConfigOptions(
            context.config,
            /** @type {any} */ (localState),
            pluginId,
            signal,
            logWarning
        );
        if (!signal.aborted && currentProbeEpoch === probeEpoch) {
            renderNow();
        }
    };

    const emitConfigUpdated = (key) => {
        if (signal.aborted || typeof context.shell?.emit !== "function") {
            return;
        }
        try {
            void Promise.resolve(
                context.shell.emit(`${pluginId}:config-updated`, { key, source: "settings" })
            ).catch(() => {});
        } catch {
            // Ignore host event broadcast errors when running in isolated test doubles.
        }
    };

    const updateOption = async (key, value, applyLocal) => {
        localState.configEpoch += 1;
        applyLocal();
        renderNow();
        await persistConfigOption(context.config, key, value, logWarning);
        emitConfigUpdated(key);
    };

    const updateRestoreSessionOption = async (next) => {
        const enabled = Boolean(next);
        localState.configEpoch += 1;
        const writeEpoch = localState.configEpoch;
        localState.config.restoreSession = enabled;
        renderNow();
        await persistConfigOption(context.config, OPTION_RESTORE_SESSION, enabled, logWarning);
        if (signal.aborted || localState.configEpoch !== writeEpoch || localState.config.restoreSession !== enabled) {
            return;
        }
        if (!enabled && !hasHostState) {
            await persistConfigOption(context.config, OPTION_SESSION_PATH, null, logWarning);
        }
        if (!signal.aborted && localState.configEpoch === writeEpoch) {
            emitConfigUpdated(OPTION_RESTORE_SESSION);
        }
    };

    bindSettingsControlListeners(refs, localState, updateOption, updateRestoreSessionOption, signal);
    const unsubscribers = subscribeSettingsShellEvents(context, pluginId, refreshFromHost, renderNow);

    renderNow();
    void refreshFromHost();

    return () => {
        viewController.abort();
        for (const disposeEntry of unsubscribers) {
            disposeEntry();
        }
        unsubscribers.length = 0;
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    };
}

/**
 * Appends the `Open Files` launcher row when the host exposes `shell.spawnWindow`.
 * Spawns before closing Settings so external `isAuthorizedInteractive()` stays valid.
 * @param {HTMLElement} cardRoot Settings card root element.
 * @param {Document} documentObject DOM document factory.
 * @param {ShellPluginContext} context Plugin activation context.
 * @param {Readonly<StratomiconUiApi>} ui Validated host `context.ui` namespace.
 * @param {AbortSignal} signal Surface abort signal.
 */
function appendOpenFilesLauncherRow(cardRoot, documentObject, context, ui, signal) {
    if (typeof context.shell?.spawnWindow !== "function") {
        return;
    }
    const launchRow = ui.dom.createElement(documentObject, "div", { className: "sf-settings-row" });
    launchRow.append(
        ui.dom.createElement(documentObject, "span", { textContent: "File explorer window" }),
        ui.components.createButton(documentObject, {
            attrs: { "data-sf-settings-open-files": "true" },
            className: "sf-btn",
            label: "Open Files",
            onClick: () => {
                void Promise.resolve(context.shell.spawnWindow?.(WINDOW_TYPE_ID))
                    .catch(() => null)
                    .finally(() => {
                        if (!signal.aborted) {
                            void Promise.resolve(context.shell.closeSettings?.()).catch(() => {});
                        }
                    });
            },
            signal,
        })
    );
    cardRoot.appendChild(launchRow);
}

/**
 * Wires Settings card select, toggle, and reset-hidden-places event listeners.
 * @param {import("./file_browser_settings_view.js").SettingsRefs} refs Settings DOM refs.
 * @param {{ config: import("./file_browser_model.js").NormalizedPluginConfig }} localState Local settings state.
 * @param {(key: string, value: ConfigValue | null, applyLocal: () => void) => Promise<void>} updateOption Option updater.
 * @param {(next: boolean) => Promise<void>} updateRestoreSessionOption Restore-session updater.
 * @param {AbortSignal} signal Surface abort signal.
 */
function bindSettingsControlListeners(refs, localState, updateOption, updateRestoreSessionOption, signal) {
    const listenerOptions = { signal };
    refs.sortSelect.addEventListener(
        "change",
        () => {
            const nextSort = normalizeSortField(refs.sortSelect.value);
            void updateOption(OPTION_SORT_BY, nextSort, () => {
                localState.config.sortBy = nextSort;
            });
        },
        listenerOptions
    );
    refs.viewModeSelect.addEventListener(
        "change",
        () => {
            const nextMode = normalizeViewMode(refs.viewModeSelect.value);
            void updateOption(OPTION_VIEW_MODE, nextMode, () => {
                localState.config.viewMode = nextMode;
            });
        },
        listenerOptions
    );
    refs.foldersFirstToggle.button.addEventListener(
        "click",
        () => {
            const next = refs.foldersFirstToggle.isChecked();
            void updateOption(OPTION_FOLDERS_FIRST, next, () => {
                localState.config.foldersFirst = next;
            });
        },
        listenerOptions
    );
    refs.hiddenToggle.button.addEventListener(
        "click",
        () => {
            const next = refs.hiddenToggle.isChecked();
            void updateOption(OPTION_SHOW_HIDDEN, next, () => {
                localState.config.showHidden = next;
            });
        },
        listenerOptions
    );
    refs.restoreSessionToggle.button.addEventListener(
        "click",
        () => {
            const next = refs.restoreSessionToggle.isChecked();
            void updateRestoreSessionOption(next);
        },
        listenerOptions
    );
    refs.resetHiddenButton.addEventListener(
        "click",
        () => {
            void updateOption(OPTION_HIDDEN_PLACES, [], () => {
                localState.config.hiddenPlaces = [];
            });
        },
        listenerOptions
    );
}

/**
 * Returns the conservative initial Vault capabilities before the async host probe completes.
 * @returns {import("./fs_adapter.js").ExplorerCapabilities}
 */
function createDefaultVaultCapabilities() {
    return {
        canChmod: false,
        canCompress: false,
        canCopy: false,
        canCopyFolder: false,
        canDeleteNonNom: false,
        canMoveFolder: false,
        canOpenExternally: false,
        canOpenSystemFile: false,
        canOpenTerminal: false,
        canOpenVaultFile: false,
        canOpenWith: false,
        canRecents: true,
        canReveal: false,
        canTrash: false,
        canWatch: false,
        canWrite: false,
        homeLabel: "Vault",
        homePath: "",
        mode: "vault",
        pathSeparator: "/",
        platform: "linux",
    };
}

/**
 * Subscribes the Settings card to config, plugin-permission, and host session-state events.
 * @param {ShellPluginContext} context Plugin activation context.
 * @param {string} pluginId Active plugin identifier.
 * @param {() => Promise<void>} refreshFromHost Capability and config reload callback.
 * @param {() => void} renderNow Immediate card re-render callback.
 * @returns {Array<() => void>}
 */
function subscribeSettingsShellEvents(context, pluginId, refreshFromHost, renderNow) {
    /** @type {Array<() => void>} */
    const unsubscribers = [];
    if (typeof context.shell?.on !== "function") {
        return unsubscribers;
    }
    unsubscribers.push(
        context.shell.on("core:config:changed", (envelope) => {
            if (isRelevantConfigChange(envelope, pluginId)) {
                void refreshFromHost();
            }
        })
    );
    unsubscribers.push(
        context.shell.on(`${pluginId}:config-updated`, (payload) => {
            const source = /** @type {Record<string, unknown> | null | undefined} */ (payload)?.source;
            if (source !== "settings") {
                void refreshFromHost();
            }
        })
    );
    unsubscribers.push(
        context.shell.on("core:plugins:changed", () => {
            void refreshFromHost();
        })
    );
    unsubscribers.push(context.shell.on("session-state:changed", renderNow));
    return unsubscribers;
}
