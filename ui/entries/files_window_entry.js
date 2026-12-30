// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Dedicated per-slot `files-browser` Tile Window entrypoint (`STRAT-PLUGIN 0.5.0`).
 * Statically boots `file_browser_window_runtime.js` via manifest-driven `shell.mountWindowSlot`
 * without loading Settings surface modules into explorer window iframes.
 */

import {
    PLUGIN_ID,
    requireStratomiconUi,
    WINDOW_SLOT_ID,
} from "../domain/file_browser_constants.js";
import { bootExplorerWindowRuntime } from "../shell/file_browser_window_runtime.js";

/** @type {Set<() => void>} */
const ACTIVE_TRIM_HANDLERS = new Set();

/**
 * Activates the `files-browser` Tile Window slot inside Stratomicon (`STRAT-PLUGIN 0.5.0`).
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

    try {
        if (typeof shell?.mountWindowSlot === "function") {
            scope.add(
                shell.mountWindowSlot(WINDOW_SLOT_ID, (windowContext) => {
                    if (!scope.isAlive() || windowContext.signal?.aborted) {
                        return () => {};
                    }
                    return bootExplorerWindowRuntime({
                        activeWindowCleanups,
                        context,
                        documentObject,
                        globalObject,
                        instanceTrimHandlers,
                        parentSignal: scope.signal,
                        pluginId,
                        ui,
                        windowContext,
                    });
                })
            );
        }
    } catch (error) {
        dispose();
        throw error;
    }

    return { dispose, trimMemory };
}

/**
 * Trims transient caches across all active `files-browser` window instances.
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
