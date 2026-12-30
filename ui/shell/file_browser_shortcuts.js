// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Folio keyboard shortcut bindings and incremental type-ahead dispatch for `stratomicon-files`,
 * enforcing active-window ownership, modal/popover/menu suspension, and native interactive-control guards.
 */

import { getExplorerViewState } from "../domain/file_browser_model.js";
import {
    createTypeaheadController,
    isPrintableTypeaheadKey,
} from "../domain/file_browser_navigation_helpers.js";
import { getLocationPath } from "../domain/file_browser_paths.js";
import {
    findVisibleEntry,
    getSelectedEntries,
    getVisibleRowIds,
    resolveCurrentFocusPath,
    resolvePaneViewMode,
} from "../domain/file_browser_state.js";
import { resolveEventElement } from "../domain/file_browser_ui_helpers.js";
import { computeGridVerticalDelta } from "../domain/file_browser_virtualizer.js";
import {
    getPaneEntryElement,
    getPaneGridColumnCount,
    getPanePageStepCount,
    getPaneScrollContainer,
    scrollPaneCursorIntoView,
} from "../views/file_browser_pane_content.js";

const CONTEXT_MENU_FALLBACK_INSET_PX = 16;
const CONTEXT_MENU_HORIZONTAL_INSET_PX = 48;
const CONTEXT_MENU_PANE_MARGIN_PX = 8;
const INTERACTIVE_CONTROL_TAGS = Object.freeze(new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA"]));

/**
 * Creates the Folio keyboard shortcut manager bound to the active plugin window.
 * @param {{
 *   contextMenu?: import("../views/file_browser_context_menu.js").ExplorerContextMenuController | null,
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject?: Document,
 *   overlays: UiOverlayService,
 *   shell: ShellPluginApi,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 * }} options Shortcut manager dependencies.
 * @returns {ExplorerShortcutManager}
 */
export function createExplorerShortcutManager(options) {
    const { contextMenu = null, controller, documentObject, overlays, shell, state } = options;
    const { isEditableTarget } = state.ui.dom;
    const { createShortcutManager } = state.ui.shortcuts;
    const { actions } = controller;
    const typeahead = createTypeaheadController();
    let activeDocument = documentObject;
    /** @type {string | null} */
    let lastTypeaheadMatch = null;
    const resetTypeaheadState = () => {
        typeahead.reset();
        lastTypeaheadMatch = null;
    };

    const isGridView = () => resolvePaneViewMode(state) === "grid";
    const isLocalOverlaySuspended = () =>
        Boolean(contextMenu?.isOpen?.()) ||
        overlays.isModalOpen() ||
        overlays.isPopoverOpen();
    const isTypeaheadSuspended = () =>
        activeDocument?.visibilityState === "hidden" ||
        Boolean(shell.isModalOpen?.()) ||
        Boolean(shell.isContextMenuOpen?.()) ||
        isLocalOverlaySuspended();

    const resolveVerticalDelta = (direction) => {
        if (!isGridView()) {
            return direction;
        }
        const paneState = state.pane;
        const visibleIds = getVisibleRowIds(paneState);
        const cursorIndex = paneState.selection.cursorId
            ? visibleIds.indexOf(paneState.selection.cursorId)
            : -1;
        const columns = getPaneGridColumnCount(paneState.refs, state.ui.dom.readBoundingRect);
        return computeGridVerticalDelta(cursorIndex, visibleIds.length, columns, direction);
    };

    const resolvePageStep = () =>
        getPanePageStepCount(
            state.pane.refs,
            resolvePaneViewMode(state),
            state.ui.dom.readBoundingRect
        );

    const isListDirectoryWithoutSearch = () =>
        resolvePaneViewMode(state) === "list" &&
        state.navigation.location.kind === "directory" &&
        getExplorerViewState(state.navigation).searchQuery.trim().length === 0;

    const bindings = buildExplorerShortcutBindings({
        actions,
        getActiveDocument: () => activeDocument,
        isEditableTarget,
        isGridView,
        isListDirectoryWithoutSearch,
        resetTypeahead: resetTypeaheadState,
        resolvePageStep,
        resolveVerticalDelta,
        state,
    });

    const baseManager = createShortcutManager({
        bindings,
        guardOverlays: true,
        ignoreWhenHidden: true,
        isActive: () => controller.isActiveOwner(),
        isSuspended: isLocalOverlaySuspended,
        shell,
    });

    const handleTypeaheadKeyDown = (event) => {
        if (
            !event ||
            event.defaultPrevented ||
            !controller.isActiveOwner() ||
            isTypeaheadSuspended() ||
            !isPrintableTypeaheadKey(event)
        ) {
            return false;
        }
        const target = resolveShortcutTarget(event, activeDocument);
        if (isEditableTarget(target) || isInteractiveControlTarget(target)) {
            return false;
        }
        const paneState = state.pane;
        const loc = state.navigation.location;
        const scopeKey = `${loc.kind}:${getLocationPath(loc)}:${paneState.refreshEpoch}`;
        if (lastTypeaheadMatch !== null && paneState.selection.cursorId !== lastTypeaheadMatch) {
            resetTypeaheadState();
        }
        const result = typeahead.handleKey(
            scopeKey,
            event.key,
            paneState.visibleRows,
            paneState.selection.cursorId
        );
        if (result.matchedPath === null) {
            return false;
        }
        lastTypeaheadMatch = result.matchedPath;
        event.preventDefault?.();
        event.stopPropagation?.();
        actions.selectByTypeahead(result.matchedPath);
        return true;
    };

    const handleKeyDown = (event) => {
        if (!event || event.defaultPrevented) {
            return false;
        }
        if (baseManager.handleKeyDown(event)) {
            resetTypeaheadState();
            return true;
        }
        return handleTypeaheadKeyDown(event);
    };

    return {
        attach(targetDocument, signal) {
            activeDocument = targetDocument ?? activeDocument;
            if (signal?.aborted) {
                lastTypeaheadMatch = null;
                typeahead.dispose();
                return;
            }
            targetDocument.addEventListener("keydown", handleKeyDown, { signal });
            signal?.addEventListener(
                "abort",
                () => {
                    lastTypeaheadMatch = null;
                    typeahead.dispose();
                },
                { once: true }
            );
        },
        getSections: () => baseManager.getSections(),
        handleKeyDown,
        resetTypeahead: resetTypeaheadState,
    };
}

/**
 * Builds the declarative Folio keyboard shortcut bindings array.
 * @param {ShortcutBindingContext} context Shortcut binding helpers and runtime references.
 * @returns {Array<UiShortcutBinding>}
 */
function buildExplorerShortcutBindings(context) {
    const {
        actions,
        getActiveDocument,
        isEditableTarget,
        isGridView,
        isListDirectoryWithoutSearch,
        resetTypeahead,
        resolvePageStep,
        resolveVerticalDelta,
        state,
    } = context;
    const selected = () => getSelectedEntries(state);
    const primarySelected = () => resolvePrimarySelectedEntry(state);
    const focusedEntry = () =>
        findVisibleEntry(state.pane, resolveCurrentFocusPath(state.pane.selection));
    const resolveContextMenuTargetEntry = () => focusedEntry() ?? primarySelected();
    const canActOnSelectedItem = (event) =>
        !isInteractiveControlTarget(resolveShortcutTarget(event, getActiveDocument())) && primarySelected() !== null;
    const canOpenKeyboardContextMenu = (event) => {
        if (
            state.pane.editingAddress ||
            isInteractiveControlTarget(resolveShortcutTarget(event, getActiveDocument()))
        ) {
            return false;
        }
        if (resolveContextMenuTargetEntry() !== null) {
            return typeof actions.openEntryContextMenu === "function";
        }
        return typeof actions.openEmptyContextMenu === "function";
    };
    const openKeyboardContextMenu = (event) => {
        const targetEntry = resolveContextMenuTargetEntry();
        if (targetEntry !== null) {
            const anchorEvent = resolveKeyboardContextMenuAnchor(state, targetEntry.path, event);
            actions.openEntryContextMenu(targetEntry.path, anchorEvent);
            return;
        }
        const anchorEvent = resolveKeyboardContextMenuAnchor(state, null, event);
        actions.openEmptyContextMenu(anchorEvent);
    };

    return [
        { action: () => actions.moveSelection(resolveVerticalDelta(-1), { extend: false }), combo: "ArrowUp", description: "Previous item", section: "MOVING AROUND" },
        { action: () => actions.moveSelection(resolveVerticalDelta(1), { extend: false }), combo: "ArrowDown", description: "Next item", section: "MOVING AROUND" },
        { action: () => actions.moveSelection(resolveVerticalDelta(-1), { extend: true }), combo: "Shift+ArrowUp", description: "Extend up", section: "SELECTING" },
        { action: () => actions.moveSelection(resolveVerticalDelta(1), { extend: true }), combo: "Shift+ArrowDown", description: "Extend down", section: "SELECTING" },
        { action: () => actions.moveSelection(-1, { extend: true }), combo: "Shift+ArrowLeft", description: "Extend left", section: "SELECTING", when: isGridView },
        { action: () => actions.moveSelection(1, { extend: true }), combo: "Shift+ArrowRight", description: "Extend right", section: "SELECTING", when: isGridView },
        { action: () => actions.collapseTreeFolderOrParent(), combo: "Shift+ArrowLeft", description: "Collapse folder", section: "MOVING AROUND", when: isListDirectoryWithoutSearch },
        { action: () => actions.expandTreeFolder(focusedEntry()), combo: "Shift+ArrowRight", description: "Expand folder", section: "MOVING AROUND", when: isListDirectoryWithoutSearch },
        { action: () => actions.moveSelection(resolveVerticalDelta(-1), { preserveSelection: true }), combo: "Ctrl+ArrowUp", description: "Move cursor up", section: "SELECTING" },
        { action: () => actions.moveSelection(resolveVerticalDelta(1), { preserveSelection: true }), combo: "Ctrl+ArrowDown", description: "Move cursor down", section: "SELECTING" },
        { action: () => actions.moveSelection(-resolvePageStep(), { extend: false }), combo: "PageUp", description: "Page up", section: "MOVING AROUND" },
        { action: () => actions.moveSelection(resolvePageStep(), { extend: false }), combo: "PageDown", description: "Page down", section: "MOVING AROUND" },
        { action: () => actions.moveSelection(-resolvePageStep(), { extend: true }), combo: "Shift+PageUp", description: "Extend page up", section: "SELECTING" },
        { action: () => actions.moveSelection(resolvePageStep(), { extend: true }), combo: "Shift+PageDown", description: "Extend page down", section: "SELECTING" },
        { action: () => actions.moveSelection(-99999, { extend: false }), combo: "Home", description: "First item", section: "MOVING AROUND" },
        { action: () => actions.moveSelection(99999, { extend: false }), combo: "End", description: "Last item", section: "MOVING AROUND" },
        {
            action: () => {
                const entry = primarySelected();
                if (entry) {
                    actions.menuActions.openEntry(entry, null);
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
                    actions.moveSelection(1, { extend: false });
                    return;
                }
                const entry = primarySelected();
                if (entry?.isDir) {
                    actions.menuActions.openEntry(entry, null);
                }
            },
            combo: "ArrowRight",
            description: "Into folder",
            section: "MOVING AROUND",
        },
        {
            action: () => {
                if (isGridView()) {
                    actions.moveSelection(-1, { extend: false });
                    return;
                }
                actions.goUp();
            },
            combo: "ArrowLeft",
            description: "Parent folder",
            section: "MOVING AROUND",
        },
        { action: () => actions.goUp(), combo: "Backspace", description: "Parent folder", section: "MOVING AROUND" },
        { action: () => actions.goBack(), combo: "Ctrl+[", description: "Back", section: "MOVING AROUND" },
        { action: () => actions.goForward(), combo: "Ctrl+]", description: "Forward", section: "MOVING AROUND" },
        { action: () => actions.goHome(), combo: "Alt+Home", description: "Go home", section: "MOVING AROUND" },
        { action: () => actions.openAddressEditor(), combo: "Ctrl+L", description: "Edit path", section: "MOVING AROUND" },
        { action: () => actions.toggleSearch(true), combo: "/", description: "Search", section: "MOVING AROUND" },
        { action: () => actions.selectAllInPane(), combo: "Ctrl+A", description: "Select all", section: "SELECTING" },
        {
            action: () => {
                const cursorId = state.pane.selection.cursorId;
                if (cursorId) {
                    actions.selectEntry(cursorId, { ctrlKey: true, shiftKey: false });
                }
            },
            combo: "Ctrl+Space",
            description: "Toggle item selection",
            section: "SELECTING",
        },
        { action: () => actions.menuActions.copyToClipboard(selected()), combo: "Ctrl+C", description: "Copy", section: "FILES" },
        { action: () => actions.menuActions.cutToClipboard(selected()), combo: "Ctrl+X", description: "Cut", section: "FILES" },
        { action: () => actions.menuActions.paste(), combo: "Ctrl+V", description: "Paste", section: "FILES" },
        {
            action: () => {
                const items = selected();
                actions.menuActions.copyPath(items.length > 1 ? items : (items[0] ?? null));
            },
            combo: "Ctrl+Shift+C",
            description: "Copy path",
            section: "FILES",
        },
        {
            action: () => {
                const items = selected();
                if (items.length === 1) {
                    actions.menuActions.renameEntry(items[0]);
                } else if (items.length > 1) {
                    actions.menuActions.renameEntries(items);
                }
            },
            combo: "F2",
            description: "Rename",
            section: "FILES",
        },
        { action: () => actions.menuActions.createFolder(), combo: "Ctrl+Shift+N", description: "New folder", section: "FILES" },
        { action: () => actions.menuActions.createFolder(), combo: "F7", description: "New folder", section: "FILES" },
        { action: () => actions.menuActions.createFile(), combo: "Ctrl+Alt+N", description: "New file", section: "FILES" },
        {
            action: () => actions.menuActions.previewEntry(primarySelected()),
            combo: "Space",
            description: "Preview",
            section: "FILES",
            when: canActOnSelectedItem,
        },
        {
            action: openKeyboardContextMenu,
            combo: "Shift+F10",
            description: "Open context menu",
            section: "FILES",
            when: canOpenKeyboardContextMenu,
        },
        {
            action: openKeyboardContextMenu,
            combo: "ContextMenu",
            description: "Open context menu",
            section: "FILES",
            when: canOpenKeyboardContextMenu,
        },
        { action: () => actions.menuActions.trashEntries(selected()), combo: "Delete", description: "Move to Trash", section: "FILES" },
        { action: () => actions.menuActions.trashEntries(selected()), combo: "F8", description: "Move to Trash", section: "FILES" },
        { action: () => actions.menuActions.deleteEntriesPermanently(selected()), combo: "Shift+Delete", description: "Delete permanently", section: "FILES" },
        { action: () => actions.undo(), combo: "Ctrl+Z", description: "Undo", section: "FILES" },
        { action: () => actions.redo(), combo: "Ctrl+Shift+Z", description: "Redo", section: "FILES" },
        {
            action: () => {
                const entry = primarySelected();
                const loc = state.navigation.location;
                if (loc.kind !== "directory") {
                    return;
                }
                const pinTarget =
                    entry?.isDir && entry.trashId === null ? entry.path : getLocationPath(loc);
                if (pinTarget) {
                    actions.menuActions.togglePin(pinTarget);
                }
            },
            combo: "Ctrl+P",
            description: "Pin folder",
            section: "FILES",
        },
        { action: () => actions.openTerminalForPane(), combo: "Ctrl+Shift+Enter", description: "Open terminal here", section: "FILES" },
        { action: () => void actions.setViewMode("list", true), combo: "Ctrl+1", description: "List view", section: "VIEW" },
        { action: () => void actions.setViewMode("grid", true), combo: "Ctrl+2", description: "Grid view", section: "VIEW" },
        { action: () => void actions.setShowHidden(!state.config.showHidden), combo: "Ctrl+H", description: "Toggle hidden", section: "VIEW" },
        { action: () => actions.menuActions.refreshPane(), combo: "Ctrl+R", description: "Refresh window", section: "VIEW" },
        { action: () => actions.openShortcutsModal(), combo: "?", description: "Keyboard shortcuts", section: "VIEW" },
        {
            action: (event) => {
                resetTypeahead();
                const target = resolveShortcutTarget(event, getActiveDocument());
                if (isEditableTarget(target)) {
                    if (state.pane.refs && target === state.pane.refs.addressInput) {
                        actions.cancelAddressEditor();
                    } else if (state.pane.refs && target === state.pane.refs.searchInput) {
                        actions.toggleSearch(false);
                    }
                    return;
                }
                if (state.pane.editingAddress) {
                    actions.cancelAddressEditor();
                } else if (actions.hasCancelableOperation?.()) {
                    actions.cancelActiveOperation?.();
                } else if (getExplorerViewState(state.navigation).searchOpen) {
                    actions.toggleSearch(false);
                } else if (state.pane.selection.selectedIds.size > 0) {
                    actions.clearSelection();
                }
            },
            allowInInput: true,
            combo: "Escape",
            description: "Cancel active operation, search, or edit",
            section: "FILES",
            when: (event) => {
                const paneState = state.pane;
                const target = resolveShortcutTarget(event, getActiveDocument());
                if (isEditableTarget(target)) {
                    return Boolean(
                        paneState.refs &&
                            (target === paneState.refs.addressInput || target === paneState.refs.searchInput)
                    );
                }
                return Boolean(
                    paneState.editingAddress ||
                        actions.hasCancelableOperation?.() ||
                        getExplorerViewState(state.navigation).searchOpen ||
                        paneState.selection.selectedIds.size > 0
                );
            },
        },
    ];
}

/**
 * Clamps `value` inclusively between `min` and `max`.
 * @param {number} value Coordinate value.
 * @param {number} min Minimum inclusive bound.
 * @param {number} max Maximum inclusive bound.
 * @returns {number}
 */
function clampCoordinate(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

/**
 * Returns true when `rect` has positive finite width and height.
 * @param {UiBoundingRect | null | undefined} rect Candidate DOM rect.
 * @returns {rect is UiBoundingRect}
 */
function hasPositiveRect(rect) {
    return Boolean(
        rect &&
            Number.isFinite(rect.left) &&
            Number.isFinite(rect.top) &&
            Number.isFinite(rect.right) &&
            Number.isFinite(rect.bottom) &&
            Number.isFinite(rect.width) &&
            Number.isFinite(rect.height) &&
            rect.width > 0 &&
            rect.height > 0
    );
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
 * Computes viewport anchor coordinates for a keyboard-triggered context menu, scrolling an
 * off-screen or virtualized focused entry into view before measuring its bounding rect.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {string | null} entryPath Target entry path, or `null` for empty-pane fallback.
 * @param {KeyboardEvent | undefined} event Triggering keyboard event.
 * @returns {{ buttons: number, clientX: number, clientY: number, preventDefault: () => void, shiftKey: boolean, source: "keyboard" }}
 */
function resolveKeyboardContextMenuAnchor(state, entryPath, event) {
    const refs = state.pane?.refs ?? null;
    const hasEntryPath = Boolean(refs && typeof entryPath === "string" && entryPath.length > 0);
    if (hasEntryPath) {
        scrollPaneCursorIntoView(refs, entryPath);
    }
    const readBoundingRect = state.ui?.dom?.readBoundingRect;
    const paneRect =
        refs && typeof readBoundingRect === "function"
            ? readBoundingRect(getPaneScrollContainer(refs))
            : null;
    const itemElement = hasEntryPath ? getPaneEntryElement(refs, entryPath) : null;
    const itemRect =
        itemElement && typeof readBoundingRect === "function"
            ? readBoundingRect(itemElement)
            : null;
    const hasPaneRect = hasPositiveRect(paneRect);
    let clientX = hasPaneRect
        ? Math.round(paneRect.left + CONTEXT_MENU_FALLBACK_INSET_PX)
        : CONTEXT_MENU_FALLBACK_INSET_PX;
    let clientY = hasPaneRect
        ? Math.round(paneRect.top + CONTEXT_MENU_FALLBACK_INSET_PX)
        : CONTEXT_MENU_FALLBACK_INSET_PX;

    if (hasPositiveRect(itemRect)) {
        const rawX = Math.round(
            itemRect.left + Math.min(CONTEXT_MENU_HORIZONTAL_INSET_PX, itemRect.width / 2)
        );
        const rawY = Math.round(itemRect.bottom);
        if (hasPaneRect) {
            const minX = Math.round(paneRect.left + CONTEXT_MENU_PANE_MARGIN_PX);
            const maxX = Math.max(minX, Math.round(paneRect.right - CONTEXT_MENU_PANE_MARGIN_PX));
            const minY = Math.round(paneRect.top + CONTEXT_MENU_PANE_MARGIN_PX);
            const maxY = Math.max(minY, Math.round(paneRect.bottom - CONTEXT_MENU_PANE_MARGIN_PX));
            clientX = clampCoordinate(rawX, minX, maxX);
            clientY = clampCoordinate(rawY, minY, maxY);
        } else {
            clientX = rawX;
            clientY = rawY;
        }
    }

    return {
        buttons: 0,
        clientX,
        clientY,
        preventDefault: () => event?.preventDefault?.(),
        shiftKey: Boolean(event?.shiftKey),
        source: "keyboard",
    };
}

/**
 * Resolves the primary selected entry in `O(1)` via the cursor index when possible.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @returns {import("../adapters/fs_adapter.js").ExplorerEntry | null}
 */
function resolvePrimarySelectedEntry(state) {
    const paneState = state.pane;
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
    const items = getSelectedEntries(state);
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

/**
 * @typedef {UiShortcutManager & { resetTypeahead: () => void }} ExplorerShortcutManager
 */

/**
 * @typedef {{
 *   actions: Record<string, any>,
 *   getActiveDocument: () => Document | undefined,
 *   isEditableTarget: StratomiconUiDomApi["isEditableTarget"],
 *   isGridView: () => boolean,
 *   isListDirectoryWithoutSearch: () => boolean,
 *   resetTypeahead: () => void,
 *   resolvePageStep: () => number,
 *   resolveVerticalDelta: (direction: number) => number,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 * }} ShortcutBindingContext
 */
