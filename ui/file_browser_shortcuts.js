// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Folio and Norton Commander keyboard shortcut bindings for `stratomicon-files`,
 * enforcing active-viewport ownership, modal/popover/menu suspension, and native
 * interactive-control target guards.
 */

import { getExplorerTabState, getLocationPath } from "./file_browser_model.js";
import { findVisibleEntry, getSelectedEntries, resolvePaneViewMode } from "./file_browser_state.js";
import { resolveEventElement } from "./file_browser_ui_helpers.js";

const INTERACTIVE_CONTROL_TAGS = Object.freeze(new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA"]));

/**
 * Creates the Folio + Norton Commander keyboard shortcut manager bound to the active plugin viewport.
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject?: Document,
 *   overlays: UiOverlayService,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} options Shortcut manager dependencies.
 * @returns {UiShortcutManager}
 */
export function createExplorerShortcutManager(options) {
    const { controller, documentObject, overlays, shell, state } = options;
    const { isEditableTarget } = state.ui.dom;
    const { createShortcutManager } = state.ui.shortcuts;
    const { getActiveTab } = state.ui.splitWorkspace;
    const { actions } = controller;
    const focused = () => state.workspace.focusedPaneId;
    const selected = () => getSelectedEntries(state, focused());
    const primarySelected = () => resolvePrimarySelectedEntry(state, focused());
    const isGridView = () => resolvePaneViewMode(state, focused()) === "grid";
    const canActOnSelectedItem = (event) =>
        !isInteractiveControlTarget(resolveShortcutTarget(event, documentObject)) && primarySelected() !== null;

    /** @type {Array<UiShortcutBinding>} */
    const bindings = [
        { action: () => actions.moveSelection(focused(), -1, { extend: false }), combo: "ArrowUp", description: "Previous item", section: "MOVING AROUND" },
        { action: () => actions.moveSelection(focused(), 1, { extend: false }), combo: "ArrowDown", description: "Next item", section: "MOVING AROUND" },
        { action: () => actions.moveSelection(focused(), -1, { extend: true }), combo: "Shift+ArrowUp", description: "Extend up", section: "SELECTING" },
        { action: () => actions.moveSelection(focused(), 1, { extend: true }), combo: "Shift+ArrowDown", description: "Extend down", section: "SELECTING" },
        { action: () => actions.moveSelection(focused(), -1, { extend: true }), combo: "Shift+ArrowLeft", description: "Extend left", section: "SELECTING", when: isGridView },
        { action: () => actions.moveSelection(focused(), 1, { extend: true }), combo: "Shift+ArrowRight", description: "Extend right", section: "SELECTING", when: isGridView },
        { action: () => actions.moveSelection(focused(), -1, { preserveSelection: true }), combo: "Ctrl+ArrowUp", description: "Move cursor up", section: "SELECTING" },
        { action: () => actions.moveSelection(focused(), 1, { preserveSelection: true }), combo: "Ctrl+ArrowDown", description: "Move cursor down", section: "SELECTING" },
        { action: () => actions.moveSelection(focused(), -10, { extend: false }), combo: "PageUp", description: "Page up", section: "MOVING AROUND" },
        { action: () => actions.moveSelection(focused(), 10, { extend: false }), combo: "PageDown", description: "Page down", section: "MOVING AROUND" },
        { action: () => actions.moveSelection(focused(), -99999, { extend: false }), combo: "Home", description: "First item", section: "MOVING AROUND" },
        { action: () => actions.moveSelection(focused(), 99999, { extend: false }), combo: "End", description: "Last item", section: "MOVING AROUND" },
        {
            action: () => {
                const entry = primarySelected();
                if (entry) {
                    actions.menuActions.openEntry(focused(), entry, null);
                }
            },
            combo: "Enter",
            description: "Open",
            section: "MOVING AROUND",
            when: canActOnSelectedItem,
        },
        {
            action: () => {
                if (isGridView()) {
                    actions.moveSelection(focused(), 1, { extend: false });
                    return;
                }
                const entry = primarySelected();
                if (entry?.isDir) {
                    actions.menuActions.openEntry(focused(), entry, null);
                }
            },
            combo: "ArrowRight",
            description: "Into folder",
            section: "MOVING AROUND",
        },
        {
            action: () => {
                if (isGridView()) {
                    actions.moveSelection(focused(), -1, { extend: false });
                    return;
                }
                actions.goUp(focused());
            },
            combo: "ArrowLeft",
            description: "Parent folder",
            section: "MOVING AROUND",
        },
        { action: () => actions.goUp(focused()), combo: "Backspace", description: "Parent folder", section: "MOVING AROUND" },
        { action: () => actions.goBack(focused()), combo: "Alt+ArrowLeft", description: "Back", section: "MOVING AROUND" },
        { action: () => actions.goForward(focused()), combo: "Alt+ArrowRight", description: "Forward", section: "MOVING AROUND" },
        { action: () => actions.goHome(focused()), combo: "Alt+Home", description: "Go home", section: "MOVING AROUND" },
        { action: () => actions.openAddressEditor(focused()), combo: "Ctrl+L", description: "Edit path", section: "MOVING AROUND" },
        { action: () => actions.openAddressEditor(focused()), combo: "Alt+D", description: "Edit path", section: "MOVING AROUND" },
        { action: () => actions.toggleSearch(focused(), true), combo: "/", description: "Search", section: "MOVING AROUND" },
        { action: () => actions.switchFocusedPane(), combo: "Tab", description: "Switch split pane", section: "MOVING AROUND", when: () => state.workspace.split },
        { action: () => actions.switchFocusedPane(), combo: "Shift+Tab", description: "Switch split pane", section: "MOVING AROUND", when: () => state.workspace.split },
        { action: () => actions.selectAllInPane(focused()), combo: "Ctrl+A", description: "Select all", section: "SELECTING" },
        {
            action: () => {
                const cursorId = state.panes[focused()].selection.cursorId;
                if (cursorId) {
                    actions.selectEntry(focused(), cursorId, { ctrlKey: true, shiftKey: false });
                }
            },
            combo: "Ctrl+Space",
            description: "Toggle item selection",
            section: "SELECTING",
        },
        { action: () => actions.menuActions.copyToClipboard(selected()), combo: "Ctrl+C", description: "Copy", section: "FILES" },
        { action: () => actions.menuActions.cutToClipboard(selected()), combo: "Ctrl+X", description: "Cut", section: "FILES" },
        { action: () => actions.menuActions.paste(focused()), combo: "Ctrl+V", description: "Paste", section: "FILES" },
        { action: () => actions.menuActions.copyPath(primarySelected()), combo: "Ctrl+Shift+C", description: "Copy path", section: "FILES" },
        {
            action: () => {
                const items = selected();
                if (items.length === 1) {
                    actions.menuActions.renameEntry(focused(), items[0]);
                }
            },
            combo: "F2",
            description: "Rename",
            section: "FILES",
        },
        { action: () => actions.menuActions.duplicateEntries(focused(), selected()), combo: "Ctrl+Shift+D", description: "Duplicate", section: "FILES" },
        { action: () => actions.menuActions.createFolder(focused()), combo: "Ctrl+Shift+N", description: "New folder", section: "FILES" },
        { action: () => actions.menuActions.createFolder(focused()), combo: "F7", description: "New folder", section: "FILES" },
        { action: () => actions.menuActions.copyToOppositePane(focused()), combo: "F5", description: "Copy to opposite pane", section: "FILES" },
        { action: () => actions.menuActions.moveToOppositePane(focused()), combo: "F6", description: "Move to opposite pane", section: "FILES" },
        {
            action: () => actions.menuActions.previewEntry(focused(), primarySelected()),
            combo: "Space",
            description: "Preview",
            section: "FILES",
            when: canActOnSelectedItem,
        },
        { action: () => actions.menuActions.trashEntries(focused(), selected()), combo: "Delete", description: "Move to Trash", section: "FILES" },
        { action: () => actions.menuActions.trashEntries(focused(), selected()), combo: "F8", description: "Move to Trash", section: "FILES" },
        { action: () => actions.menuActions.deleteEntriesPermanently(focused(), selected()), combo: "Shift+Delete", description: "Delete permanently", section: "FILES" },
        { action: () => actions.undo(), combo: "Ctrl+Z", description: "Undo", section: "FILES" },
        { action: () => actions.redo(), combo: "Ctrl+Shift+Z", description: "Redo", section: "FILES" },
        {
            action: () => {
                const entry = primarySelected();
                const tab = getActiveTab(state.workspace, focused());
                if (tab?.location.kind !== "directory") {
                    return;
                }
                const pinTarget =
                    entry?.isDir && entry.trashId === null ? entry.path : getLocationPath(tab.location);
                if (pinTarget) {
                    actions.menuActions.togglePin(pinTarget);
                }
            },
            combo: "Ctrl+P",
            description: "Pin folder",
            section: "FILES",
        },
        { action: () => actions.menuActions.toggleSplit(), combo: "Ctrl+\\", description: "Toggle split", section: "VIEW" },
        { action: () => actions.menuActions.newTab(focused()), combo: "Ctrl+T", description: "New tab", section: "VIEW" },
        {
            action: () => {
                const tab = getActiveTab(state.workspace, focused());
                if (tab) {
                    actions.menuActions.closeTab(focused(), tab.id);
                }
            },
            combo: "Ctrl+W",
            description: "Close tab",
            section: "VIEW",
        },
        { action: () => void actions.setViewMode("list", focused()), combo: "Ctrl+1", description: "List view", section: "VIEW" },
        { action: () => void actions.setViewMode("grid", focused()), combo: "Ctrl+2", description: "Grid view", section: "VIEW" },
        { action: () => void actions.setViewMode("columns", focused()), combo: "Ctrl+3", description: "Columns view", section: "VIEW" },
        { action: () => void actions.setShowHidden(!state.config.showHidden), combo: "Ctrl+H", description: "Toggle hidden", section: "VIEW" },
        { action: () => actions.openShortcutsModal(), combo: "?", description: "Keyboard shortcuts", section: "VIEW" },
        {
            action: () => {
                const paneId = focused();
                const tab = getActiveTab(state.workspace, paneId);
                if (state.panes[paneId].editingAddress) {
                    actions.cancelAddressEditor(paneId);
                } else if (tab && getExplorerTabState(tab).searchOpen) {
                    actions.toggleSearch(paneId, false);
                } else if (state.panes[paneId].selection.selectedIds.size > 0) {
                    actions.clearSelection(paneId);
                }
            },
            allowInInput: true,
            combo: "Escape",
            description: "Cancel search",
            section: "FILES",
            when: (event) => {
                const paneId = focused();
                const paneState = state.panes[paneId];
                const tab = getActiveTab(state.workspace, paneId);
                const target = resolveShortcutTarget(event, documentObject);
                if (isEditableTarget(target)) {
                    return Boolean(
                        paneState.refs &&
                            (target === paneState.refs.addressInput || target === paneState.refs.searchInput)
                    );
                }
                return Boolean(
                    paneState.editingAddress ||
                        (tab && getExplorerTabState(tab).searchOpen) ||
                        paneState.selection.selectedIds.size > 0
                );
            },
        },
    ];

    return createShortcutManager({
        bindings,
        isActive: () => controller.isActiveOwner(),
        isSuspended: () =>
            Boolean(shell.isModalOpen?.()) ||
            Boolean(shell.isContextMenuOpen?.()) ||
            overlays.isModalOpen() ||
            overlays.isPopoverOpen(),
    });
}

/**
 * Returns true when `rawTarget` is or resides inside a native interactive control such as a button or link.
 * @param {EventTarget | null | undefined} rawTarget Event target or active element.
 * @returns {boolean}
 */
function isInteractiveControlTarget(rawTarget) {
    const element = resolveEventElement(rawTarget ?? null);
    if (!element) {
        return false;
    }
    if (INTERACTIVE_CONTROL_TAGS.has(element.tagName)) {
        return true;
    }
    return Boolean(element.closest?.("button, a, select, input, textarea, [role='button']"));
}

/**
 * Resolves the primary selected entry for `paneId` in `O(1)` via the cursor index when possible.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Target pane.
 * @returns {import("./fs_adapter.js").ExplorerEntry | null}
 */
function resolvePrimarySelectedEntry(state, paneId) {
    const paneState = state.panes[paneId];
    if (!paneState || paneState.selection.selectedIds.size === 0) {
        return null;
    }
    const cursorId = paneState.selection.cursorId;
    if (cursorId && paneState.selection.selectedIds.has(cursorId)) {
        const cursorEntry = findVisibleEntry(paneState, cursorId);
        if (cursorEntry) {
            return cursorEntry;
        }
    }
    const items = getSelectedEntries(state, paneId);
    return items[0] ?? null;
}

/**
 * Resolves the active target for a shortcut predicate from the event or document activeElement.
 * @param {KeyboardEvent | undefined} event Keyboard event.
 * @param {Document | undefined} documentObject Document reference.
 * @returns {EventTarget | null}
 */
function resolveShortcutTarget(event, documentObject) {
    if (event?.target) {
        return event.target;
    }
    return documentObject?.activeElement ?? null;
}
