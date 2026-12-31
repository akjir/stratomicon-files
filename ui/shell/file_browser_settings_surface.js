// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Standalone `Settings -> Files` iframe surface controller for `stratomicon-files`.
 * Operates strictly on `context.settings` and `probeExplorerCapabilities` without touching
 * `context.state` or importing explorer runtime modules.
 */

import { probeExplorerCapabilities } from "../adapters/fs_adapter_capabilities.js";
import {
    DEFAULT_SETTINGS_BUCKET,
    loadNormalizedConfigOptions,
    normalizeConfigOptions,
    normalizeViewMode,
    persistConfigOption,
} from "../domain/file_browser_config.js";
import {
    createDefaultVaultCapabilities,
    hasHostWorkspaceStateApi,
    OPTION_FOLDERS_FIRST,
    OPTION_HIDDEN_PLACES,
    OPTION_RESTORE_SESSION,
    OPTION_SESSION_PATH,
    OPTION_SHOW_HIDDEN,
    OPTION_SORT_BY,
    OPTION_VIEW_MODE,
    resolveClipboardCapabilities,
    WINDOW_TYPE_ID,
} from "../domain/file_browser_constants.js";
import { normalizeSortField } from "../domain/file_browser_sort.js";
import { buildSettingsDom, renderSettingsState } from "../views/file_browser_settings_view.js";

const NO_DEFERRED_RAW_ENTRIES = Symbol("no-deferred-raw-entries");

/**
 * Mounts the standalone `Settings -> Files` card inside its own isolated Settings iframe.
 * Reads and persists device-scoped plugin preferences via `context.settings`, probes backend
 * capabilities via `probeExplorerCapabilities` with monotonic `probeEpoch` staleness guarding,
 * and never touches `context.state`.
 * @param {HTMLElement} container Host settings container.
 * @param {ShellPluginContext} context Plugin activation context.
 * @param {Readonly<StratomiconUiApi>} ui Validated host `context.ui` namespace.
 * @returns {() => void}
 */
export function mountStandaloneSettingsSurface(container, context, ui) {
    const documentObject = context.documentObject ?? globalThis.document;
    const scope = ui.dom.createDisposableScope(context.signal ?? null);
    const signal = scope.signal;
    const hasHostState = hasHostWorkspaceStateApi(context);
    const localState = {
        capabilities: createDefaultVaultCapabilities(),
        config: normalizeConfigOptions({}),
        configEpoch: 0,
        pendingConfigWrites: 0,
    };

    const refs = buildSettingsDom(documentObject, ui);
    appendOpenFilesLauncherRow(refs.root, documentObject, context, ui, signal);
    container.replaceChildren(refs.root);
    scope.add(() => {
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    });

    const renderNow = () => {
        if (scope.isAlive()) {
            renderSettingsState(refs, {
                capabilities: /** @type {import("../adapters/fs_adapter.js").ExplorerCapabilities} */ (localState.capabilities),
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
        const [caps] = await Promise.all([
            probeExplorerCapabilities(context).catch(() => null),
            loadNormalizedConfigOptions(
                context.settings,
                /** @type {any} */ (localState),
                signal,
                logWarning
            ),
        ]);
        if (!scope.isAlive() || currentProbeEpoch !== probeEpoch) {
            return;
        }
        if (caps !== null) {
            localState.capabilities = caps;
        }
        renderNow();
    };

    let deferredConfigWatch = false;
    /** @type {unknown} */
    let deferredRawEntries = NO_DEFERRED_RAW_ENTRIES;
    const flushDeferredConfigWatch = () => {
        if (deferredConfigWatch && localState.pendingConfigWrites === 0 && scope.isAlive()) {
            const captured = deferredRawEntries;
            deferredConfigWatch = false;
            deferredRawEntries = NO_DEFERRED_RAW_ENTRIES;
            applyWatchedConfig(captured === NO_DEFERRED_RAW_ENTRIES ? undefined : captured);
        }
    };

    const updateOption = async (key, value, applyLocal) => {
        localState.configEpoch += 1;
        localState.pendingConfigWrites += 1;
        applyLocal();
        renderNow();
        try {
            await persistConfigOption(context.settings, key, value, logWarning);
        } finally {
            localState.pendingConfigWrites = Math.max(0, localState.pendingConfigWrites - 1);
            flushDeferredConfigWatch();
        }
    };

    const updateRestoreSessionOption = async (next) => {
        const enabled = Boolean(next);
        localState.configEpoch += 1;
        localState.pendingConfigWrites += 1;
        const writeEpoch = localState.configEpoch;
        localState.config.restoreSession = enabled;
        renderNow();
        try {
            await persistConfigOption(context.settings, OPTION_RESTORE_SESSION, enabled, logWarning);
            if (!scope.isAlive() || localState.configEpoch !== writeEpoch || localState.config.restoreSession !== enabled) {
                return;
            }
            if (!enabled && !hasHostState) {
                await persistConfigOption(context.settings, OPTION_SESSION_PATH, null, logWarning);
            }
        } finally {
            localState.pendingConfigWrites = Math.max(0, localState.pendingConfigWrites - 1);
            flushDeferredConfigWatch();
        }
    };

    const applyWatchedConfig = (rawEntries) => {
        if (!scope.isAlive()) {
            return;
        }
        if (localState.pendingConfigWrites > 0) {
            deferredConfigWatch = true;
            deferredRawEntries =
                rawEntries && typeof rawEntries === "object" && !Array.isArray(rawEntries)
                    ? rawEntries
                    : NO_DEFERRED_RAW_ENTRIES;
            return;
        }
        deferredConfigWatch = false;
        deferredRawEntries = NO_DEFERRED_RAW_ENTRIES;
        if (rawEntries && typeof rawEntries === "object" && !Array.isArray(rawEntries)) {
            localState.configEpoch += 1;
            localState.config = normalizeConfigOptions(rawEntries);
            renderNow();
            return;
        }
        void loadNormalizedConfigOptions(
            context.settings,
            /** @type {any} */ (localState),
            signal,
            logWarning
        ).then(() => {
            renderNow();
        });
    };

    bindSettingsControlListeners(refs, localState, updateOption, updateRestoreSessionOption, scope);
    subscribeSettingsShellEvents(context, applyWatchedConfig, refreshFromHost, renderNow, scope);

    renderNow();
    void refreshFromHost();

    return () => scope.dispose();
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
 * @param {import("../views/file_browser_settings_view.js").SettingsRefs} refs Settings DOM refs.
 * @param {{ config: import("../domain/file_browser_config.js").NormalizedPluginConfig }} localState Local settings state.
 * @param {(key: string, value: SettingsValue | null, applyLocal: () => void) => Promise<void>} updateOption Option updater.
 * @param {(next: boolean) => Promise<void>} updateRestoreSessionOption Restore-session updater.
 * @param {Readonly<UiDisposableScope>} scope Surface disposable scope.
 */
function bindSettingsControlListeners(refs, localState, updateOption, updateRestoreSessionOption, scope) {
    scope.on(refs.sortSelect, "change", () => {
        const nextSort = normalizeSortField(refs.sortSelect.value);
        void updateOption(OPTION_SORT_BY, nextSort, () => {
            localState.config.sortBy = nextSort;
        });
    });
    scope.on(refs.viewModeSelect, "change", () => {
        const nextMode = normalizeViewMode(refs.viewModeSelect.value);
        void updateOption(OPTION_VIEW_MODE, nextMode, () => {
            localState.config.viewMode = nextMode;
        });
    });
    scope.on(refs.foldersFirstToggle.button, "click", () => {
        const next = refs.foldersFirstToggle.isChecked();
        void updateOption(OPTION_FOLDERS_FIRST, next, () => {
            localState.config.foldersFirst = next;
        });
    });
    scope.on(refs.hiddenToggle.button, "click", () => {
        const next = refs.hiddenToggle.isChecked();
        void updateOption(OPTION_SHOW_HIDDEN, next, () => {
            localState.config.showHidden = next;
        });
    });
    scope.on(refs.restoreSessionToggle.button, "click", () => {
        const next = refs.restoreSessionToggle.isChecked();
        void updateRestoreSessionOption(next);
    });
    scope.on(refs.resetHiddenButton, "click", () => {
        void updateOption(OPTION_HIDDEN_PLACES, [], () => {
            localState.config.hiddenPlaces = [];
        });
    });
}

/**
 * Subscribes the Settings card to `context.settings.watch`, plugin-permission, and host session-state events.
 * @param {ShellPluginContext} context Plugin activation context.
 * @param {(rawEntries?: unknown) => void} applyWatchedConfig Settings update handler.
 * @param {() => Promise<void>} refreshFromHost Capability and settings reload callback.
 * @param {() => void} renderNow Immediate card re-render callback.
 * @param {Readonly<UiDisposableScope>} scope Surface disposable scope.
 */
function subscribeSettingsShellEvents(context, applyWatchedConfig, refreshFromHost, renderNow, scope) {
    if (typeof context.settings?.watch === "function") {
        scope.add(
            context.settings.watch(
                (rawEntries) => {
                    if (scope.isAlive()) {
                        applyWatchedConfig(rawEntries);
                    }
                },
                { bucket: DEFAULT_SETTINGS_BUCKET, view: DEFAULT_SETTINGS_BUCKET }
            )
        );
    }
    if (typeof context.shell?.on === "function") {
        scope.add(
            context.shell.on("core:plugins:changed", () => {
                if (scope.isAlive()) {
                    void refreshFromHost();
                }
            })
        );
        scope.add(
            context.shell.on("session-state:changed", () => {
                if (scope.isAlive()) {
                    renderNow();
                }
            })
        );
    }
}
