// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Dedicated per-slot `files-settings` Settings entrypoint (`STRAT-PLUGIN 0.5.0`).
 * Mounts only `file_browser_settings_surface.js` without parsing explorer runtime modules
 * or touching window state.
 */

import {
    PLUGIN_ID,
    requireStratomiconUi,
    SETTINGS_SECTION_ID,
} from "../domain/file_browser_constants.js";
import { mountStandaloneSettingsSurface } from "../shell/file_browser_settings_surface.js";

/**
 * Activates the standalone `files-settings` slot inside Stratomicon (`STRAT-PLUGIN 0.5.0`).
 * @param {ShellPluginContext} context Frozen host-supplied plugin activation context.
 * @returns {Promise<{ dispose: () => void, trimMemory: () => void }>}
 */
export async function activate(context) {
    const ui = requireStratomiconUi(context?.ui);
    const shell = context.shell;
    const pluginId = typeof context.plugin?.id === "string" ? context.plugin.id : PLUGIN_ID;
    const scope = ui.dom.createDisposableScope(context.signal ?? null);
    /** @type {Set<() => void>} */
    const activeCleanups = new Set();
    const trimMemory = () => {};
    const dispose = () => scope.dispose();

    if (!scope.isAlive()) {
        return { dispose, trimMemory };
    }

    scope.add(() => {
        for (const cleanup of [...activeCleanups]) {
            cleanup();
        }
        activeCleanups.clear();
    });

    try {
        if (typeof shell?.registerSettingsSection === "function") {
            scope.add(
                shell.registerSettingsSection({
                    id: SETTINGS_SECTION_ID,
                    mount: (container) => {
                        if (!scope.isAlive()) {
                            return () => {};
                        }
                        const rawCleanup = mountStandaloneSettingsSurface(container, context, ui, pluginId);
                        let cleaned = false;
                        const cleanup = () => {
                            if (cleaned) {
                                return;
                            }
                            cleaned = true;
                            activeCleanups.delete(cleanup);
                            rawCleanup();
                        };
                        activeCleanups.add(cleanup);
                        return cleanup;
                    },
                    order: 40,
                    title: "Files",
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
 * No-op memory trim export for runtime parity with `files_window_entry.js`.
 */
export function trimPluginMemory() {}
