// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Minimal Tile App Shell UI entrypoint for `stratomicon-files` (`window_mode multi`).
 * Validates host-provided 7-namespace `context.ui` (`stratomicon-ui`) and dynamically imports
 * either `file_browser_window_runtime.js` for mounted `files-browser` windows or
 * `file_browser_settings_surface.js` for standalone `files-settings` iframes, avoiding parsing
 * explorer runtime modules inside Settings iframes and vice versa.
 */

import {
    PLUGIN_ID,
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
 * Activates `stratomicon-files` inside Stratomicon's Tile App Shell (`STRAT-PLUGIN 0.4.0`).
 * Awaits any dynamic surface chunk whose mount begins synchronously during slot registration
 * (such as external `IframeSandbox` single-surface mounts) before resolving `activate()`.
 * @param {ShellPluginContext} context Frozen host-supplied plugin activation context.
 * @returns {Promise<{ dispose: () => void, trimMemory: () => void }>}
 */
export async function activate(context) {
    const ui = requireStratomiconUi(context?.ui);
    const documentObject = context.documentObject ?? globalThis.document;
    const globalObject = context.globalObject ?? globalThis;
    const shell = context.shell;
    const pluginId = typeof context.plugin?.id === "string" ? context.plugin.id : PLUGIN_ID;
    const lifecycleController = new AbortController();
    /** @type {Array<() => void>} */
    const disposers = [];
    /** @type {Set<() => void>} */
    const activeWindowCleanups = new Set();
    /** @type {Set<() => void>} */
    const instanceTrimHandlers = new Set();
    /** @type {Array<Promise<void>>} */
    const pendingInitialMounts = [];
    let activating = true;
    let disposed = false;

    const trimMemory = () => {
        if (disposed || lifecycleController.signal.aborted) {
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

    const dispose = () => {
        if (disposed) {
            return;
        }
        disposed = true;
        ACTIVE_TRIM_HANDLERS.delete(trimMemory);
        lifecycleController.abort();
        for (const cleanup of [...activeWindowCleanups]) {
            cleanup();
        }
        activeWindowCleanups.clear();
        instanceTrimHandlers.clear();
        for (const disposeEntry of disposers) {
            disposeEntry();
        }
        disposers.length = 0;
    };

    const hostSignal = context.signal;
    if (hostSignal?.aborted) {
        dispose();
        return { dispose, trimMemory };
    }

    const mountWindowSurface = (windowContext) => {
        if (disposed || lifecycleController.signal.aborted || windowContext.signal?.aborted) {
            return () => {};
        }
        const bootDeps = {
            activeWindowCleanups,
            context,
            documentObject,
            globalObject,
            instanceTrimHandlers,
            parentSignal: lifecycleController.signal,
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
            if (mountAborted || disposed || lifecycleController.signal.aborted || windowContext.signal?.aborted) {
                activeWindowCleanups.delete(cleanup);
                return;
            }
            mountedCleanup = runtimeModule.bootExplorerWindowRuntime(bootDeps);
            // `bootExplorerWindowRuntime` registers its own window-scoped cleanup in `activeWindowCleanups`.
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
        if (disposed || lifecycleController.signal.aborted) {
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
            if (mountAborted || disposed || lifecycleController.signal.aborted) {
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
        ACTIVE_TRIM_HANDLERS.add(trimMemory);
        if (typeof hostSignal?.addEventListener === "function") {
            hostSignal.addEventListener("abort", dispose, { once: true, signal: lifecycleController.signal });
        }

        if (typeof shell?.registerWindowType === "function") {
            disposers.push(
                shell.registerWindowType({
                    default: false,
                    icon: "folder",
                    id: WINDOW_SLOT_ID,
                    minHeight: 260,
                    minWidth: 360,
                    mount: mountWindowSurface,
                    order: 35,
                    placement: "top",
                    title: "Files",
                    windowMode: "multi",
                })
            );
        }

        if (typeof shell?.registerSettingsSection === "function") {
            disposers.push(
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
 * Safe for Stratomicon's lazy plugin runtime to invoke during idle memory pressure.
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

/**
 * Loads and caches the standalone Settings surface module on demand.
 * @returns {Promise<typeof import("./shell/file_browser_settings_surface.js")>}
 */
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

/**
 * Loads and caches the explorer window runtime module on demand.
 * @returns {Promise<typeof import("./shell/file_browser_window_runtime.js")>}
 */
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

/**
 * Validates that Stratomicon injected the complete frozen 7-namespace `context.ui` (`stratomicon-ui`).
 * @param {unknown} rawUi Candidate `context.ui` value.
 * @returns {Readonly<StratomiconUiApi>}
 */
function requireStratomiconUi(rawUi) {
    if (!rawUi || typeof rawUi !== "object") {
        throw new Error("Files requires host-provided context.ui (stratomicon-ui).");
    }
    const candidate = /** @type {Record<string, any>} */ (rawUi);
    if (
        typeof candidate.version !== "string" ||
        candidate.version.length === 0 ||
        typeof candidate.components?.createButton !== "function" ||
        typeof candidate.components?.createCard !== "function" ||
        typeof candidate.components?.createEmptyState !== "function" ||
        typeof candidate.components?.createIconButton !== "function" ||
        typeof candidate.components?.createProgressBar !== "function" ||
        typeof candidate.components?.createSelect !== "function" ||
        typeof candidate.components?.createSurface !== "function" ||
        typeof candidate.components?.createToggle !== "function" ||
        typeof candidate.dom?.createElement !== "function" ||
        typeof candidate.dom?.createSvgIcon !== "function" ||
        typeof candidate.overlays?.createOverlayService !== "function" ||
        typeof candidate.pointerDrag?.createPointerDragController !== "function" ||
        typeof candidate.selection?.createSelectionState !== "function" ||
        typeof candidate.selection?.getSelectedIds !== "function" ||
        typeof candidate.shortcuts?.createShortcutManager !== "function" ||
        typeof candidate.theme?.createStyleScope !== "function" ||
        !candidate.theme?.UI_TOKENS ||
        !candidate.theme?.UI_Z_INDEX
    ) {
        throw new Error(
            "Files received an incomplete context.ui (stratomicon-ui) host namespace."
        );
    }
    return /** @type {Readonly<StratomiconUiApi>} */ (rawUi);
}
