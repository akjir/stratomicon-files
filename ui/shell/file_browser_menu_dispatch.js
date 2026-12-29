// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Tier 4 host overlay (`shell.openContextMenu`, `STRAT-PLUGIN-023`) context-menu dispatch,
 * trigger capture, dismissal, and local in-iframe fallback routing for `stratomicon-files`.
 */

import { budgetContextMenuItems } from "../domain/file_browser_menu_policy.js";

const FALLBACK_OPEN_CONTEXT_MENU_ERROR_CODES = Object.freeze(
    new Set(["transport_unavailable", "unknown_method"])
);
/** @type {WeakSet<object>} */
const OPEN_HOST_MENU_STATES = new WeakSet();

/**
 * Captures a plain, immutable trigger descriptor synchronously from a `contextmenu` / pointer / keyboard
 * event so modifiers and button state survive asynchronous `Open with` lookups.
 * @param {unknown} event Triggering DOM event.
 * @returns {ContextMenuTriggerInfo}
 */
export function captureContextMenuTrigger(event) {
    const candidate = event && typeof event === "object" ? /** @type {Record<string, any>} */ (event) : null;
    const buttons =
        typeof candidate?.buttons === "number" && Number.isFinite(candidate.buttons) && candidate.buttons >= 0
            ? candidate.buttons
            : null;
    const source =
        candidate?.source === "keyboard" || candidate?.source === "pointer"
            ? candidate.source
            : candidate?.type === "keydown"
              ? "keyboard"
              : "contextmenu";
    return {
        altKey: Boolean(candidate?.altKey),
        buttons,
        ctrlKey: Boolean(candidate?.ctrlKey),
        metaKey: Boolean(candidate?.metaKey),
        shiftKey: Boolean(candidate?.shiftKey),
        source,
    };
}

/**
 * Closes any active local fallback menu and any previously opened host context menu for `state`
 * before starting an asynchronous `listOpenWithApps` fetch.
 * @param {import("../views/file_browser_context_menu.js").ExplorerContextMenuController | null | undefined} contextMenu Local fallback menu controller.
 * @param {Partial<ShellPluginApi> | null | undefined} shell Host Shell API.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
 */
export function dismissOpenContextMenu(contextMenu, shell, state) {
    contextMenu?.close?.();
    if (typeof shell?.openContextMenu !== "function") {
        return;
    }
    const shouldDismissHost =
        typeof shell.isContextMenuOpen === "function"
            ? Boolean(shell.isContextMenuOpen())
            : OPEN_HOST_MENU_STATES.has(state);
    if (!shouldDismissHost) {
        return;
    }
    OPEN_HOST_MENU_STATES.delete(state);
    try {
        void Promise.resolve(
            shell.openContextMenu({
                clientX: 0,
                clientY: 0,
                context: null,
                includeGlobal: false,
                items: [],
            })
        ).catch(() => {});
    } catch {
        // Ignore synchronous dismiss errors in isolated test doubles.
    }
}

/**
 * Normalizes a menu anchor coordinate to a finite number, defaulting to `0`.
 * @param {unknown} value Raw coordinate value.
 * @returns {number}
 */
export function resolveMenuCoord(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Opens a context menu through Stratomicon's Tier 4 host overlay (`shell.openContextMenu`) with
 * `plugin-bridge/1` 32-item / depth-4 budgeting, falling back cleanly to the local in-iframe
 * controller (`file_browser_context_menu.js`) only when the host lacks `shell.openContextMenu` or
 * reports `transport_unavailable` / `unknown_method`.
 * @param {{
 *   clientX: number,
 *   clientY: number,
 *   context?: ShellActionContext | null,
 *   contextMenu?: import("../views/file_browser_context_menu.js").ExplorerContextMenuController | null,
 *   isActiveOwner?: (() => boolean) | null,
 *   items: Array<ContextMenuItem>,
 *   lifecycleSignal?: AbortSignal | null,
 *   requestEpoch?: number | null,
 *   shell?: Partial<ShellPluginApi> | null,
 *   state?: import("../domain/file_browser_state.js").ExplorerRuntimeState | null,
 *   trigger?: ContextMenuTriggerInfo | null,
 * }} options Context menu invocation inputs.
 */
export function showContextMenuItems(options) {
    const {
        clientX,
        clientY,
        context = null,
        contextMenu = null,
        isActiveOwner = null,
        items,
        lifecycleSignal = null,
        requestEpoch = null,
        shell = null,
        state = null,
        trigger = null,
    } = options;
    if (!Array.isArray(items) || items.length === 0) {
        return;
    }
    const openLocalFallback = () => {
        if (
            lifecycleSignal?.aborted ||
            (typeof isActiveOwner === "function" && !isActiveOwner()) ||
            (requestEpoch !== null && state && state.entryMenuEpoch !== requestEpoch)
        ) {
            return;
        }
        if (contextMenu && typeof contextMenu.show === "function") {
            contextMenu.show({ clientX, clientY }, items);
            return;
        }
        shell?.showContextMenu?.(clientX, clientY, items);
    };
    if (typeof shell?.openContextMenu === "function") {
        contextMenu?.close?.();
        const budgetedItems = budgetContextMenuItems(items);
        if (budgetedItems.length === 0) {
            return;
        }
        const clearTrackedHostMenu = () => {
            if (state && (requestEpoch === null || state.entryMenuEpoch === requestEpoch)) {
                OPEN_HOST_MENU_STATES.delete(state);
            }
        };
        try {
            if (state) {
                OPEN_HOST_MENU_STATES.add(state);
            }
            const result = shell.openContextMenu({
                clientX,
                clientY,
                context,
                includeGlobal: false,
                items: budgetedItems,
                trigger,
            });
            if (result && typeof (/** @type {Promise<unknown>} */ (result)).then === "function") {
                void Promise.resolve(result).catch((error) => {
                    clearTrackedHostMenu();
                    const errorCode = typeof error?.code === "string" ? error.code : "";
                    if (FALLBACK_OPEN_CONTEXT_MENU_ERROR_CODES.has(errorCode)) {
                        openLocalFallback();
                    }
                });
            }
            return;
        } catch (error) {
            clearTrackedHostMenu();
            const errorCode = typeof error?.code === "string" ? error.code : "";
            if (FALLBACK_OPEN_CONTEXT_MENU_ERROR_CODES.has(errorCode)) {
                openLocalFallback();
            }
            return;
        }
    }
    openLocalFallback();
}
