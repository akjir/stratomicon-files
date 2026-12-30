// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Combined root fallback entrypoint (`ui.entry`) for `stratomicon-files` (`STRAT-PLUGIN 0.5.0`).
 * Sandboxed external slots load `ui/entries/files_window_entry.js` and
 * `ui/entries/files_settings_entry.js` directly via `plugin.nom`; this root entry serves
 * combined in-process harnesses by lazily importing each surface on demand via
 * `shell.mountWindowSlot` and `shell.registerSettingsSection`.
 */

import {
    PLUGIN_ID,
    requireStratomiconUi,
    SETTINGS_SECTION_ID,
    WINDOW_SLOT_ID,
} from "./domain/file_browser_constants.js";

/** @type {Set<() => void>} */
const ACTIVE_TRIM_HANDLERS = new Set();

/** @type {typeof import("./shell/file_browser_settings_surface.js") | null} */
let cachedSettingsSurfaceModule = null;
/** @type {typeof import("./shell/file_browser_window_runtime.js") | null} */
let cachedWindowRuntimeModule = null;
/** @type {Promise<typeof import("./shell/file_browser_settings_surface.js")> | null} */
let pendingSettingsSurfacePromise = null;
/** @type {Promise<typeof import("./shell/file_browser_window_runtime.js")> | null} */
let pendingWindowRuntimePromise = null;

/**
 * Activates `stratomicon-files` inside Stratomicon's Tile App Shell (`STRAT-PLUGIN 0.5.0`).
 * Awaits any dynamic surface chunk whose mount starts synchronously during slot registration
 * before resolving `activate()`.
 * @param {ShellPluginContext} context Frozen host-supplied plugin activation context.
 * @returns {Promise<{ dispose: () => void, trimMemory: () => void }>}
 */
export async function activate(context) {
    const ui = requireStratomiconUi(context?.ui);
    const documentObject = context.documentObject ?? globalThis.document;
    const globalObject = context.globalObject ?? globalThis;
    const shell = context.shell;
    const pluginId = typeof context.plugin?.id === "string" ? context.plugin.id : PLUGIN_ID;
    const scope = ui.dom.createDisposableScope(context.signal ?? null);
    /** @type {Set<() => void>} */
    const activeWindowCleanups = new Set();
    /** @type {Set<() => void>} */
    const instanceTrimHandlers = new Set();
    /** @type {Array<Promise<void>>} */
    const pendingInitialMounts = [];
    let activating = true;

    const trimMemory = () => {
        if (!scope.isAlive()) {
            return;
        }
        for (const handler of [...instanceTrimHandlers]) {
            try {
                handler();
            } catch {
                // Ignore individual window trim errors so sibling handlers still run.
            }
        }
    };

    const dispose = () => scope.dispose();
    if (!scope.isAlive()) {
        return { dispose, trimMemory };
    }

    ACTIVE_TRIM_HANDLERS.add(trimMemory);
    scope.add(() => {
        ACTIVE_TRIM_HANDLERS.delete(trimMemory);
        for (const cleanup of [...activeWindowCleanups]) {
            cleanup();
        }
        activeWindowCleanups.clear();
        instanceTrimHandlers.clear();
    });

    const mountWindowSurface = (windowContext) => {
        if (!scope.isAlive() || windowContext.signal?.aborted) {
            return () => {};
        }
        const bootDeps = {
            activeWindowCleanups,
            context,
            documentObject,
            globalObject,
            instanceTrimHandlers,
            parentSignal: scope.signal,
            pluginId,
            ui,
            windowContext,
        };
        if (cachedWindowRuntimeModule !== null) {
            return cachedWindowRuntimeModule.bootExplorerWindowRuntime(bootDeps);
        }
        let mountedCleanup = null;
        let mountAborted = false;
        const cleanup = () => {
            if (mountAborted) {
                return;
            }
            mountAborted = true;
            activeWindowCleanups.delete(cleanup);
            const activeCleanup = mountedCleanup;
            mountedCleanup = null;
            activeCleanup?.();
        };
        activeWindowCleanups.add(cleanup);
        const bootPromise = loadWindowRuntimeModule().then((runtimeModule) => {
            if (mountAborted || !scope.isAlive() || windowContext.signal?.aborted) {
                activeWindowCleanups.delete(cleanup);
                return;
            }
            mountedCleanup = runtimeModule.bootExplorerWindowRuntime(bootDeps);
            activeWindowCleanups.delete(cleanup);
        });
        if (activating) {
            pendingInitialMounts.push(bootPromise);
        } else {
            void bootPromise.catch(() => {
                cleanup();
            });
        }
        return cleanup;
    };

    const mountSettingsSurface = (container) => {
        if (!scope.isAlive()) {
            return () => {};
        }
        if (cachedSettingsSurfaceModule !== null) {
            const rawCleanup = cachedSettingsSurfaceModule.mountStandaloneSettingsSurface(
                container,
                context,
                ui,
                pluginId
            );
            let cleaned = false;
            const cleanup = () => {
                if (cleaned) {
                    return;
                }
                cleaned = true;
                activeWindowCleanups.delete(cleanup);
                rawCleanup();
            };
            activeWindowCleanups.add(cleanup);
            return cleanup;
        }
        let mountedCleanup = null;
        let mountAborted = false;
        const cleanup = () => {
            if (mountAborted) {
                return;
            }
            mountAborted = true;
            activeWindowCleanups.delete(cleanup);
            const activeCleanup = mountedCleanup;
            mountedCleanup = null;
            activeCleanup?.();
        };
        activeWindowCleanups.add(cleanup);
        const mountPromise = loadSettingsSurfaceModule().then((settingsModule) => {
            if (mountAborted || !scope.isAlive()) {
                activeWindowCleanups.delete(cleanup);
                return;
            }
            mountedCleanup = settingsModule.mountStandaloneSettingsSurface(container, context, ui, pluginId);
        });
        if (activating) {
            pendingInitialMounts.push(mountPromise);
        } else {
            void mountPromise.catch(() => {
                cleanup();
            });
        }
        return cleanup;
    };

    try {
        if (typeof shell?.mountWindowSlot === "function") {
            scope.add(shell.mountWindowSlot(WINDOW_SLOT_ID, mountWindowSurface));
        }

        if (typeof shell?.registerSettingsSection === "function") {
            scope.add(
                shell.registerSettingsSection({
                    id: SETTINGS_SECTION_ID,
                    mount: mountSettingsSurface,
                    order: 40,
                    title: "Files",
                })
            );
        }

        activating = false;
        if (pendingInitialMounts.length > 0) {
            await Promise.all(pendingInitialMounts);
        }
    } catch (error) {
        activating = false;
        dispose();
        throw error;
    }

    return { dispose, trimMemory };
}

/**
 * Trims transient caches across all active `stratomicon-files` plugin instances.
 */
export function trimPluginMemory() {
    for (const handler of [...ACTIVE_TRIM_HANDLERS]) {
        try {
            handler();
        } catch {
            // Ignore individual instance trim failures so sibling instances still trim.
        }
    }
}

function loadSettingsSurfaceModule() {
    if (cachedSettingsSurfaceModule !== null) {
        return Promise.resolve(cachedSettingsSurfaceModule);
    }
    if (pendingSettingsSurfacePromise === null) {
        pendingSettingsSurfacePromise = import("./shell/file_browser_settings_surface.js")
            .then((mod) => {
                cachedSettingsSurfaceModule = mod;
                return mod;
            })
            .finally(() => {
                pendingSettingsSurfacePromise = null;
            });
    }
    return pendingSettingsSurfacePromise;
}

function loadWindowRuntimeModule() {
    if (cachedWindowRuntimeModule !== null) {
        return Promise.resolve(cachedWindowRuntimeModule);
    }
    if (pendingWindowRuntimePromise === null) {
        pendingWindowRuntimePromise = import("./shell/file_browser_window_runtime.js")
            .then((mod) => {
                cachedWindowRuntimeModule = mod;
                return mod;
            })
            .finally(() => {
                pendingWindowRuntimePromise = null;
            });
    }
    return pendingWindowRuntimePromise;
}
