// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Host-routed Command Palette (`shell.registerCommand`) and `STRAT-PLUGIN-023` Action Registry
 * (`shell.registerAction`) registrations with `routing: "focused_window" | "spawn_or_focus"`
 * and fail-closed contextual vault-file/folder navigation for `stratomicon-files`.
 */

import { WINDOW_TYPE_ID } from "../domain/file_browser_constants.js";
import { isSafeVaultRelativePath } from "../domain/file_browser_path_security.js";
import { getParentPath, resolveSystemPathFromVaultRelativePath } from "../domain/file_browser_paths.js";

const EXPLORER_COMMAND_SPECS = Object.freeze([
    Object.freeze({
        category: "Files",
        icon: "plus",
        id: "new-window",
        routing: /** @type {const} */ ("spawn_or_focus"),
        shortLabel: "New window",
        title: "New Files window",
        windowTypeId: WINDOW_TYPE_ID,
    }),
    Object.freeze({
        category: "Files",
        icon: "folder-plus",
        id: "new-folder",
        routing: /** @type {const} */ ("focused_window"),
        shortLabel: "New folder",
        shortcut: "Ctrl+Shift+N",
        title: "New folder",
        windowTypeId: WINDOW_TYPE_ID,
    }),
    Object.freeze({
        category: "Files",
        icon: "file-plus",
        id: "new-file",
        routing: /** @type {const} */ ("focused_window"),
        shortLabel: "New file",
        shortcut: "Ctrl+Alt+N",
        title: "New file",
        windowTypeId: WINDOW_TYPE_ID,
    }),
    Object.freeze({
        category: "Files",
        icon: "list",
        id: "cycle-view-mode",
        routing: /** @type {const} */ ("focused_window"),
        shortLabel: "View mode",
        title: "Cycle view mode",
        windowTypeId: WINDOW_TYPE_ID,
    }),
    Object.freeze({
        category: "Files",
        icon: "eye",
        id: "toggle-hidden",
        routing: /** @type {const} */ ("focused_window"),
        shortLabel: "Hidden",
        shortcut: "Ctrl+H",
        title: "Toggle hidden files",
        windowTypeId: WINDOW_TYPE_ID,
    }),
    Object.freeze({
        category: "Files",
        icon: "help-circle",
        id: "open-shortcuts",
        routing: /** @type {const} */ ("focused_window"),
        shortLabel: "Shortcuts",
        shortcut: "?",
        title: "Show file browser shortcuts",
        windowTypeId: WINDOW_TYPE_ID,
    }),
]);
const EXPLORER_CONTEXT_ACTION_SPECS = Object.freeze([
    Object.freeze({
        category: "Files",
        contexts: Object.freeze(["vault-file", "vault-folder", "nom-entity"]),
        description: "Show this vault file or folder in Files.",
        icon: "folder-open",
        id: "open-in-files",
        menuGroup: "navigation",
        menuOrder: 40,
        routing: /** @type {const} */ ("spawn_or_focus"),
        shortLabel: "Open in Files",
        title: "Open in Files",
        windowTypeId: WINDOW_TYPE_ID,
    }),
]);

/**
 * Registers idempotent, host-routed Command Palette commands and contextual actions for one
 * mounted `files-browser` window. Stratomicon deduplicates sibling iframe holders and routes
 * execution to the focused/MRU window (`focused_window`) or spawns a window (`spawn_or_focus`).
 * @param {ExplorerCommandManagerDeps} deps Command manager dependencies.
 * @returns {ExplorerCommandManager}
 */
export function createExplorerCommandManager(deps) {
    const { controller, shell, signal, state } = deps;
    /** @type {Array<() => void>} */
    const ownedDisposers = [];
    const actionEpochState = { value: 0 };
    let started = false;
    let disposed = false;

    const start = () => {
        if (started || disposed || signal.aborted || !state.windowMounted) {
            return;
        }
        started = true;
        if (typeof shell?.registerCommand === "function") {
            for (const spec of EXPLORER_COMMAND_SPECS) {
                try {
                    const disposeCommand = shell.registerCommand({
                        ...spec,
                        run: () => {
                            if (!disposed && !signal.aborted && state.windowMounted) {
                                executeExplorerCommand(spec.id, controller, state);
                            }
                        },
                    });
                    if (typeof disposeCommand === "function") {
                        ownedDisposers.push(disposeCommand);
                    }
                } catch {
                    // Ignore duplicate registration on minimal test doubles without host deduplication.
                }
            }
        }
        if (typeof shell?.registerAction === "function") {
            for (const spec of EXPLORER_CONTEXT_ACTION_SPECS) {
                try {
                    const disposeAction = shell.registerAction({
                        ...spec,
                        contexts: [...spec.contexts],
                        run: (actionContext) =>
                            executeContextualExplorerAction(spec.id, actionContext, {
                                actionEpochState,
                                controller,
                                shell,
                                signal,
                                state,
                            }),
                    });
                    if (typeof disposeAction === "function") {
                        ownedDisposers.push(disposeAction);
                    }
                } catch {
                    // Ignore duplicate registration on minimal test doubles without host deduplication.
                }
            }
        }
    };

    const dispose = () => {
        if (disposed) {
            return;
        }
        disposed = true;
        actionEpochState.value += 1;
        for (const disposeEntry of ownedDisposers) {
            try {
                disposeEntry();
            } catch {
                // Ignore individual command disposal failures during teardown.
            }
        }
        ownedDisposers.length = 0;
    };

    return { dispose, start };
}

/**
 * Executes one named Command Palette command against this window's controller.
 * @param {string} commandId Short command identifier.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 */
function executeExplorerCommand(commandId, controller, state) {
    if (commandId === "new-window") {
        if (!state.initialized) {
            return;
        }
        controller.actions.openNewWindow();
    } else if (commandId === "new-folder") {
        void controller.actions.menuActions.createFolder();
    } else if (commandId === "new-file") {
        void controller.actions.menuActions.createFile();
    } else if (commandId === "cycle-view-mode") {
        controller.actions.cycleViewMode();
    } else if (commandId === "toggle-hidden") {
        void controller.actions.setShowHidden(!state.config.showHidden);
    } else if (commandId === "open-shortcuts") {
        controller.actions.openShortcutsModal();
    }
}

/**
 * Validates an incoming `STRAT-PLUGIN-023` contextual action payload (`vault-file`, `vault-folder`,
 * or `nom-entity`) and resolves the safe navigation `{ directoryPath, focusPath }` for the active
 * filesystem mode (`"vault"` or `"system"`), returning `null` fail-closed on invalid or escaping paths.
 * @param {unknown} actionContext Incoming host-delivered action context.
 * @param {{
 *   activeVaultPath?: string | null,
 *   mode: "system" | "vault",
 *   pathSeparator?: "/" | "\\",
 * }} options Resolution context.
 * @returns {{ directoryPath: string, focusPath: string | null } | null}
 */
export function resolveVaultActionNavigationTarget(actionContext, options) {
    if (!actionContext || typeof actionContext !== "object" || Array.isArray(actionContext)) {
        return null;
    }
    const record = /** @type {Record<string, any>} */ (actionContext);
    const kind = typeof record.kind === "string" ? record.kind.trim() : "";
    const data = record.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        return null;
    }
    /** @type {string | null} */
    let relativeDir = null;
    /** @type {string | null} */
    let relativeFocusPath = null;
    if (kind === "vault-folder") {
        const rawFolderPath = Object.hasOwn(data, "folderPath") ? data.folderPath : null;
        if (typeof rawFolderPath !== "string") {
            return null;
        }
        if (rawFolderPath === "") {
            relativeDir = "";
        } else if (isSafeVaultRelativePath(rawFolderPath)) {
            relativeDir = rawFolderPath;
        } else {
            return null;
        }
    } else if (kind === "vault-file" || kind === "nom-entity") {
        const rawRelativePath = Object.hasOwn(data, "relativePath") ? data.relativePath : null;
        if (typeof rawRelativePath !== "string" || !isSafeVaultRelativePath(rawRelativePath)) {
            return null;
        }
        relativeDir = getParentPath(rawRelativePath, "vault") ?? "";
        relativeFocusPath = rawRelativePath;
    } else {
        return null;
    }
    const mode = options?.mode === "system" ? "system" : "vault";
    if (mode === "vault") {
        return { directoryPath: relativeDir, focusPath: relativeFocusPath };
    }
    const activeVaultPath = options?.activeVaultPath ?? null;
    const separator = options?.pathSeparator === "\\" ? "\\" : "/";
    const directoryPath = resolveSystemPathFromVaultRelativePath(relativeDir, activeVaultPath, separator);
    if (directoryPath === null) {
        return null;
    }
    if (relativeFocusPath === null) {
        return { directoryPath, focusPath: null };
    }
    const focusPath = resolveSystemPathFromVaultRelativePath(relativeFocusPath, activeVaultPath, separator);
    if (focusPath === null) {
        return null;
    }
    return { directoryPath, focusPath };
}

/**
 * Executes one registered contextual `STRAT-PLUGIN-023` action against the active Files window.
 * @param {string} actionId Short action identifier.
 * @param {unknown} actionContext Permission-filtered context payload from the host Action Registry.
 * @param {{
 *   actionEpochState: { value: number },
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   shell: ShellPluginApi,
 *   signal: AbortSignal,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 * }} deps Execution dependencies.
 * @returns {Promise<void>}
 */
async function executeContextualExplorerAction(actionId, actionContext, deps) {
    const { actionEpochState, controller, shell, signal, state } = deps;
    if (signal.aborted || !state.windowMounted || actionId !== "open-in-files") {
        return;
    }
    const callEpoch = ++actionEpochState.value;
    if (!state.initialized) {
        if (typeof controller.queuePendingVaultAction === "function") {
            controller.queuePendingVaultAction(actionContext);
        }
        return;
    }
    const startHistoryEpoch = state.historyEpoch;
    const readVaultEpoch = () => {
        if (typeof shell?.getVaultEpoch !== "function") {
            return null;
        }
        const value = shell.getVaultEpoch();
        return typeof value === "number" && Number.isFinite(value) ? value : null;
    };
    const startVaultEpoch = readVaultEpoch();
    let activeVaultPath = state.activeVaultPath;
    if (
        state.capabilities.mode === "system" &&
        (typeof activeVaultPath !== "string" || activeVaultPath.length === 0) &&
        typeof shell?.getVaultSnapshot === "function"
    ) {
        const snapshot = await Promise.resolve(shell.getVaultSnapshot()).catch(() => null);
        if (
            signal.aborted ||
            !state.windowMounted ||
            actionEpochState.value !== callEpoch ||
            state.historyEpoch !== startHistoryEpoch ||
            readVaultEpoch() !== startVaultEpoch
        ) {
            return;
        }
        if (typeof snapshot?.vaultPath === "string" && snapshot.vaultPath.length > 0) {
            activeVaultPath = snapshot.vaultPath;
            state.activeVaultPath = snapshot.vaultPath;
        }
    }
    const target = resolveVaultActionNavigationTarget(actionContext, {
        activeVaultPath,
        mode: state.capabilities.mode,
        pathSeparator: state.capabilities.pathSeparator,
    });
    if (target === null || signal.aborted || !state.windowMounted || actionEpochState.value !== callEpoch) {
        return;
    }
    await controller.actions.openVaultContextTarget?.(target);
}

/**
 * @typedef {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   shell: ShellPluginApi,
 *   signal: AbortSignal,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 * }} ExplorerCommandManagerDeps
 */

/**
 * @typedef {{
 *   dispose: () => void,
 *   start: () => void,
 * }} ExplorerCommandManager
 */
