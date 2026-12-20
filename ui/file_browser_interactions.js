// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * DOM interaction wiring for `stratomicon-files`: delegated pane clicks, inline tree toggles,
 * empty-space marquee rectangle selection, cross-pane/sidebar/breadcrumb drop-target geometry,
 * and Folio + Norton Commander keyboard shortcut registration.
 */

import { getSelectedEntries, resolvePaneViewMode } from "./file_browser_controller.js";
import {
    getExplorerTabState,
    getLocationPath,
    getParentPath,
    isSameOrDescendantPath,
    normalizePathForCompare,
    setTabFocusPath,
} from "./file_browser_model.js";

const INTERACTIVE_CONTROL_TAGS = Object.freeze(new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA"]));
const MARQUEE_THRESHOLD_PX = 5;

/**
 * Wires all delegated click, double-click, contextmenu, drag, marquee, and toolbar listeners on one pane.
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject: Document,
 *   dragController: UiPointerDragController,
 *   globalObject?: Record<string, unknown>,
 *   paneId: ViewportPaneId,
 *   refs: import("./file_browser_pane_view.js").PaneDomRefs,
 *   signal: AbortSignal,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 * }} options Pane binding dependencies.
 */
export function bindPaneInteractions(options) {
    const { controller, documentObject, dragController, globalObject, paneId, refs, signal, state } = options;
    const { actions } = controller;

    refs.root.addEventListener(
        "pointerdown",
        () => {
            if (!controller.isInteractionBlocked()) {
                actions.focusPane(paneId);
            }
        },
        { signal }
    );
    refs.backButton.addEventListener("click", () => actions.goBack(paneId), { signal });
    refs.forwardButton.addEventListener("click", () => actions.goForward(paneId), { signal });
    refs.upButton.addEventListener("click", () => actions.goUp(paneId), { signal });
    refs.searchToggleButton.addEventListener("click", () => actions.toggleSearch(paneId), { signal });
    refs.newFolderButton.addEventListener("click", () => actions.menuActions.createFolder(paneId), { signal });
    refs.splitButton.addEventListener("click", () => actions.menuActions.toggleSplit(), { signal });
    refs.emptyTrashButton.addEventListener("click", () => actions.menuActions.emptyTrash(paneId), { signal });

    bindBreadcrumbAndAddressListeners(refs, paneId, actions, signal);
    bindSearchBarListeners(refs, paneId, actions, signal);
    bindContentDelegationListeners({
        controller,
        documentObject,
        dragController,
        globalObject,
        paneId,
        refs,
        signal,
        state,
    });
}

/**
 * Creates the Folio + Norton Commander keyboard shortcut manager bound to the active plugin viewport.
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject?: Document,
 *   overlays: UiOverlayService,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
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
    const primarySelected = () => {
        const items = selected();
        if (items.length === 0) {
            return null;
        }
        const cursorId = state.panes[focused()].selection.cursorId;
        return (cursorId ? items.find((item) => item.path === cursorId) : null) ?? items[0];
    };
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
 * Resolves the active pointer drag drop target across folders, breadcrumbs, sidebar places, Trash, and split panes.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @param {number} pointerX Viewport pointer X coordinate.
 * @param {number} pointerY Viewport pointer Y coordinate.
 * @param {UiPointerDragSnapshot} session Active drag session.
 * @returns {UiResolvedDropTarget | null}
 */
export function resolveExplorerDropTarget(state, pointerX, pointerY, session) {
    const { readBoundingRect } = state.ui.dom;
    const { getActiveTab } = state.ui.splitWorkspace;
    const canDropDirectory = canDropSessionIntoDirectory(state, session);

    // 1. Check Trash and Places drop targets in sidebar.
    if (state.leftRefs) {
        if (state.capabilities.canTrash) {
            const trashNode = state.leftRefs.viewsList.querySelector("[data-sf-drop-trash]");
            if (trashNode && isPointInside(readBoundingRect(trashNode), pointerX, pointerY)) {
                return {
                    element: trashNode,
                    label: "Move to Trash",
                    target: { kind: "trash" },
                };
            }
        }
        if (canDropDirectory) {
            const sidebarMatch = findDropDirectoryInRoot(
                state.leftRefs.placesList,
                pointerX,
                pointerY,
                session,
                state.capabilities,
                readBoundingRect
            );
            if (sidebarMatch) {
                return sidebarMatch;
            }
        }
    }

    if (!canDropDirectory) {
        return null;
    }

    // 2. Check mounted left and right panes (breadcrumbs, visible folder rows/tiles, then opposite pane body).
    for (const paneId of /** @type {Array<ViewportPaneId>} */ (["left", "right"])) {
        if (paneId === "right" && !state.workspace.split) {
            continue;
        }
        const refs = state.panes[paneId].refs;
        if (!refs) {
            continue;
        }
        const scrollContainer = resolvePaneScrollContainer(refs);
        const dirMatch = findDropDirectoryInRoot(
            refs.root,
            pointerX,
            pointerY,
            session,
            state.capabilities,
            readBoundingRect,
            scrollContainer
        );
        if (dirMatch) {
            return dirMatch;
        }
        if (isPointInside(readBoundingRect(scrollContainer), pointerX, pointerY)) {
            const tab = getActiveTab(state.workspace, paneId);
            const targetPath = tab ? getLocationPath(tab.location) : "";
            if (
                tab?.location.kind === "directory" &&
                paneId !== session.sourceZone &&
                isValidDirectoryDropTarget(targetPath, session, state.capabilities)
            ) {
                return {
                    element: refs.body,
                    label: session.mode === "copy" ? `Copy to ${tab.location.title}` : `Move to ${tab.location.title}`,
                    scrollContainer,
                    target: { kind: "directory", path: targetPath },
                };
            }
        }
    }
    return null;
}

/**
 * Binds breadcrumb clicks and `Ctrl+L` editable path input listeners.
 * @param {import("./file_browser_pane_view.js").PaneDomRefs} refs Pane DOM refs.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @param {Record<string, any>} actions Controller actions.
 * @param {AbortSignal} signal Cleanup abort signal.
 */
function bindBreadcrumbAndAddressListeners(refs, paneId, actions, signal) {
    refs.breadcrumbs.addEventListener(
        "click",
        (event) => {
            const target = /** @type {Element | null} */ (event.target);
            const crumb = target?.closest?.("[data-sf-crumb-path]");
            if (crumb) {
                const nextPath = crumb.getAttribute("data-sf-crumb-path") ?? "";
                actions.navigatePanePath(paneId, nextPath);
                return;
            }
            actions.openAddressEditor(paneId);
        },
        { signal }
    );
    refs.addressInput.addEventListener(
        "keydown",
        (event) => {
            if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                actions.commitAddressBar(paneId, refs.addressInput.value);
            } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                actions.cancelAddressEditor(paneId);
            }
        },
        { signal }
    );
    refs.addressInput.addEventListener(
        "blur",
        () => {
            actions.cancelAddressEditor(paneId);
        },
        { signal }
    );
}

/**
 * Binds delegated entry click, double-click, tree expand, context menu, drag start, and marquee selection.
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject: Document,
 *   dragController: UiPointerDragController,
 *   globalObject?: Record<string, unknown>,
 *   paneId: ViewportPaneId,
 *   refs: import("./file_browser_pane_view.js").PaneDomRefs,
 *   signal: AbortSignal,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 * }} options Content binding options.
 */
function bindContentDelegationListeners(options) {
    const { controller, documentObject, dragController, globalObject, paneId, refs, signal, state } = options;
    const { actions } = controller;

    let suppressEmptyClickUntil = 0;

    refs.contentHost.addEventListener(
        "change",
        (event) => {
            const target = resolveEventElement(event.target);
            const selectEl = /** @type {HTMLSelectElement | null} */ (target?.closest?.("[data-sf-opens-with]"));
            if (selectEl) {
                actions.setInspectorSelectedApp(paneId, selectEl.value);
            }
        },
        { signal }
    );

    refs.contentHost.addEventListener(
        "click",
        (event) => {
            if (dragController.shouldSuppressClick() || controller.isInteractionBlocked()) {
                return;
            }
            const target = resolveEventElement(event.target);
            const expandBtn = target?.closest?.("[data-sf-expand-dir]");
            if (expandBtn) {
                event.stopPropagation();
                actions.toggleExpandFolder(paneId, expandBtn.getAttribute("data-sf-expand-dir"));
                return;
            }
            const inspectOpenBtn = target?.closest?.("[data-sf-inspector-open]");
            if (inspectOpenBtn) {
                const path = inspectOpenBtn.getAttribute("data-sf-inspector-open");
                const row = state.panes[paneId].visibleRows.find((item) => item.entry.path === path);
                if (row) {
                    const inspectorScope = inspectOpenBtn.closest("[data-sf-columns-inspector]") ?? refs.contentHost;
                    const selectEl = /** @type {HTMLSelectElement | null} */ (
                        inspectorScope.querySelector("[data-sf-opens-with]")
                    );
                    const chosenAppId =
                        selectEl && typeof selectEl.value === "string" && selectEl.value.length > 0
                            ? selectEl.value
                            : null;
                    actions.menuActions.openEntry(paneId, row.entry, chosenAppId);
                }
                return;
            }
            if (target?.closest?.("[data-sf-columns-inspector]")) {
                return;
            }
            const itemEl = target?.closest?.("[data-sf-entry-path]");
            if (itemEl) {
                const entryPath = itemEl.getAttribute("data-sf-entry-path");
                actions.selectEntry(paneId, entryPath, {
                    ctrlKey: Boolean(/** @type {MouseEvent} */ (event).ctrlKey || /** @type {MouseEvent} */ (event).metaKey),
                    shiftKey: Boolean(/** @type {MouseEvent} */ (event).shiftKey),
                });
                return;
            }
            if (Date.now() > suppressEmptyClickUntil) {
                actions.clearSelection(paneId);
            }
        },
        { signal }
    );

    refs.contentHost.addEventListener(
        "dblclick",
        (event) => {
            if (dragController.shouldSuppressClick() || controller.isInteractionBlocked()) {
                return;
            }
            const mouseEvent = /** @type {MouseEvent} */ (event);
            if (mouseEvent.ctrlKey || mouseEvent.metaKey || mouseEvent.shiftKey || mouseEvent.altKey) {
                return;
            }
            const target = resolveEventElement(event.target);
            if (!target || target.closest("[data-sf-expand-dir]") || target.closest("[data-sf-columns-inspector]")) {
                return;
            }
            const itemEl = target.closest("[data-sf-entry-path]");
            if (!itemEl) {
                return;
            }
            const entryPath = itemEl.getAttribute("data-sf-entry-path");
            const row = state.panes[paneId].visibleRows.find((item) => item.entry.path === entryPath);
            if (row) {
                event.preventDefault();
                actions.focusPane(paneId);
                actions.menuActions.openEntry(paneId, row.entry, null);
            }
        },
        { signal }
    );

    refs.contentHost.addEventListener(
        "contextmenu",
        (event) => {
            const target = resolveEventElement(event.target);
            if (target?.closest?.("[data-sf-columns-inspector]")) {
                return;
            }
            const itemEl = target?.closest?.("[data-sf-entry-path]");
            if (itemEl) {
                actions.openEntryContextMenu(paneId, itemEl.getAttribute("data-sf-entry-path"), event);
                return;
            }
            actions.openEmptyContextMenu(paneId, event);
        },
        { signal }
    );

    refs.contentHost.addEventListener(
        "pointerdown",
        (event) => {
            if (controller.isInteractionBlocked()) {
                return;
            }
            const pointerEvent = /** @type {PointerEvent} */ (event);
            if (pointerEvent.button !== 0) {
                return;
            }
            const target = resolveEventElement(pointerEvent.target);
            if (target?.closest?.("[data-sf-expand-dir]") || target?.closest?.("[data-sf-columns-inspector]")) {
                return;
            }
            const itemEl = /** @type {HTMLElement | null} */ (target?.closest?.("[data-sf-entry-path]"));
            if (itemEl) {
                startEntryPointerDrag(pointerEvent, itemEl, paneId, state, dragController);
                return;
            }
            startMarqueeSelection(pointerEvent, {
                controller,
                documentObject,
                globalObject,
                onMarqueeEnd: () => {
                    suppressEmptyClickUntil = Date.now() + 250;
                },
                paneId,
                refs,
                signal,
                state,
            });
        },
        { signal }
    );
}

/**
 * Binds inline search input and clear button listeners.
 * @param {import("./file_browser_pane_view.js").PaneDomRefs} refs Pane DOM refs.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @param {Record<string, any>} actions Controller actions.
 * @param {AbortSignal} signal Cleanup abort signal.
 */
function bindSearchBarListeners(refs, paneId, actions, signal) {
    refs.searchInput.addEventListener(
        "input",
        () => actions.setSearchQuery(paneId, refs.searchInput.value),
        { signal }
    );
    refs.searchClearButton.addEventListener(
        "click",
        () => actions.toggleSearch(paneId, false),
        { signal }
    );
}

/**
 * Checks whether the current drag session can legally drop into a directory target.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @param {UiPointerDragSnapshot} session Active drag session.
 * @returns {boolean}
 */
function canDropSessionIntoDirectory(state, session) {
    const canDropBase = session.mode === "copy" ? state.capabilities.canCopy : state.capabilities.canWrite;
    if (!canDropBase) {
        return false;
    }
    const sourcePane =
        session.sourceZone === "left" || session.sourceZone === "right"
            ? state.panes[session.sourceZone]
            : null;
    if (!sourcePane) {
        return canDropBase;
    }
    const draggedSet = new Set(session.items);
    let includesFolder = false;
    for (const row of sourcePane.visibleRows) {
        if (row.entry.isDir && draggedSet.has(row.entry.path)) {
            includesFolder = true;
            break;
        }
    }
    if (!includesFolder) {
        return true;
    }
    if (session.mode === "copy") {
        return state.capabilities.mode !== "vault" && state.capabilities.canCopy;
    }
    return state.capabilities.canMoveFolder;
}

/**
 * Clamps `rect` to the visible bounds of `clipRect`, returning null when outside.
 * @param {{ bottom: number, left: number, right: number, top: number }} rect Candidate rect.
 * @param {{ bottom: number, left: number, right: number, top: number }} clipRect Visible scroll rect.
 * @returns {{ bottom: number, height: number, left: number, right: number, top: number, width: number } | null}
 */
function clampRectToViewport(rect, clipRect) {
    const left = Math.max(rect.left, clipRect.left);
    const top = Math.max(rect.top, clipRect.top);
    const right = Math.min(rect.right, clipRect.right);
    const bottom = Math.min(rect.bottom, clipRect.bottom);
    if (right <= left || bottom <= top) {
        return null;
    }
    return { bottom, height: bottom - top, left, right, top, width: right - left };
}

/**
 * Collects visible bounding rectangles for `[data-sf-entry-path]` elements clipped to `clipRect`.
 * @param {HTMLElement} container Pane content host.
 * @param {{ bottom: number, left: number, right: number, top: number } | null} clipRect Visible viewport rect.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Host bounding-rect helper.
 * @returns {Array<{ id: string, rect: { bottom: number, left: number, right: number, top: number } }>}
 */
function collectVisibleItemRects(container, clipRect, readBoundingRect) {
    const rects = [];
    for (const node of container.querySelectorAll("[data-sf-entry-path]")) {
        const id = node.getAttribute("data-sf-entry-path");
        const rawRect = readBoundingRect(node);
        if (!id || !rawRect || rawRect.width <= 0 || rawRect.height <= 0) {
            continue;
        }
        const visibleRect = clipRect ? clampRectToViewport(rawRect, clipRect) : rawRect;
        if (visibleRect) {
            rects.push({ id, rect: visibleRect });
        }
    }
    return rects;
}

/**
 * Searches `[data-sf-drop-dir]` elements under `root` for a valid folder drop target at `(pointerX, pointerY)`.
 * @param {Element} root Container root to search.
 * @param {number} pointerX Pointer viewport X coordinate.
 * @param {number} pointerY Pointer viewport Y coordinate.
 * @param {UiPointerDragSnapshot} session Active drag session.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Host bounding-rect helper.
 * @param {HTMLElement | null} [scrollContainer] Optional scroll container for edge auto-scroll.
 * @returns {UiResolvedDropTarget | null}
 */
function findDropDirectoryInRoot(
    root,
    pointerX,
    pointerY,
    session,
    capabilities,
    readBoundingRect,
    scrollContainer = null
) {
    const candidates = root.querySelectorAll("[data-sf-drop-dir]");
    const scrollClips = Boolean(
        scrollContainer &&
            (scrollContainer.scrollHeight > scrollContainer.clientHeight ||
                scrollContainer.scrollWidth > scrollContainer.clientWidth)
    );
    const bodyRect = scrollClips ? readBoundingRect(scrollContainer) : null;
    for (const candidate of candidates) {
        const insideScrollContainer = Boolean(scrollContainer && scrollContainer.contains(candidate));
        if (insideScrollContainer && bodyRect && !isPointInside(bodyRect, pointerX, pointerY)) {
            continue;
        }
        if (!isPointInside(readBoundingRect(candidate), pointerX, pointerY)) {
            continue;
        }
        const targetPath = candidate.getAttribute("data-sf-drop-dir");
        if (targetPath === null || !isValidDirectoryDropTarget(targetPath, session, capabilities)) {
            continue;
        }
        return {
            element: candidate,
            label: session.mode === "copy" ? "Copy into folder" : "Move into folder",
            scrollContainer: insideScrollContainer ? scrollContainer : null,
            target: { kind: "directory", path: targetPath },
        };
    }
    return null;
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
 * Checks whether `(x, y)` lies inside a positive-area bounding rect.
 * @param {{ bottom: number, height: number, left: number, right: number, top: number, width: number } | null} rect Bounding rect.
 * @param {number} x Viewport X coordinate.
 * @param {number} y Viewport Y coordinate.
 * @returns {boolean}
 */
function isPointInside(rect, x, y) {
    return Boolean(
        rect &&
            rect.width > 0 &&
            rect.height > 0 &&
            x >= rect.left &&
            x <= rect.right &&
            y >= rect.top &&
            y <= rect.bottom
    );
}

/**
 * Returns true when `targetPath` is a valid drop target for at least one dragged item in `session`.
 * Blocks dropping onto self/descendant folders and no-op move drops onto the items' current parent.
 * @param {string} targetPath Candidate drop directory path.
 * @param {UiPointerDragSnapshot} session Active drag session.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {boolean}
 */
function isValidDirectoryDropTarget(targetPath, session, capabilities) {
    const normalizedTarget = normalizePathForCompare(targetPath, capabilities.mode);
    let hasActionableItem = false;
    for (const sourcePath of session.items) {
        if (isSameOrDescendantPath(sourcePath, targetPath, capabilities.mode, capabilities.pathSeparator)) {
            return false;
        }
        if (session.mode === "copy") {
            hasActionableItem = true;
            continue;
        }
        const parentPath = getParentPath(sourcePath, capabilities.mode) ?? "";
        if (normalizePathForCompare(parentPath, capabilities.mode) !== normalizedTarget) {
            hasActionableItem = true;
        }
    }
    return hasActionableItem;
}

/**
 * Resolves an event target to its nearest DOM `Element` (unwrapping `Text` nodes safely).
 * @param {EventTarget | null} rawTarget Incoming event target.
 * @returns {Element | null}
 */
function resolveEventElement(rawTarget) {
    if (!rawTarget || typeof rawTarget !== "object") {
        return null;
    }
    const node = /** @type {Node} */ (rawTarget);
    if (node.nodeType === 1) {
        return /** @type {Element} */ (node);
    }
    const parent = node.parentNode;
    return parent && parent.nodeType === 1 ? /** @type {Element} */ (parent) : null;
}

/**
 * Resolves the real scrollable element for one pane (`.sf-columns-list` in Columns mode, otherwise `refs.body`).
 * @param {import("./file_browser_pane_view.js").PaneDomRefs} refs Pane DOM refs.
 * @returns {HTMLElement}
 */
function resolvePaneScrollContainer(refs) {
    const columnsList = /** @type {HTMLElement | null} */ (
        refs.contentHost?.querySelector?.(".sf-columns-list") ?? null
    );
    return columnsList ?? refs.body;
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
 * Starts a pointer drag session for the dragged entry (or entire active multi-selection).
 * @param {PointerEvent} pointerEvent Triggering pointerdown event.
 * @param {HTMLElement} itemEl Dragged item DOM element.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @param {UiPointerDragController} dragController Pointer drag controller.
 */
function startEntryPointerDrag(pointerEvent, itemEl, paneId, state, dragController) {
    const entryPath = itemEl.getAttribute("data-sf-entry-path");
    if (!entryPath) {
        return;
    }
    if (!state.capabilities.canWrite && !state.capabilities.canCopy && !state.capabilities.canTrash) {
        return;
    }
    const paneState = state.panes[paneId];
    const row = paneState.visibleRows.find((candidate) => candidate.entry.path === entryPath);
    if (!row || row.entry.trashId !== null) {
        return;
    }
    /** @type {Array<string>} */
    let items;
    if (!paneState.selection.selectedIds.has(entryPath) || paneState.selection.selectedIds.size <= 1) {
        items = [entryPath];
    } else {
        /** @type {Array<string>} */
        const visibleIds = [];
        const rowByPath = new Map();
        for (const candidate of paneState.visibleRows) {
            visibleIds.push(candidate.entry.path);
            rowByPath.set(candidate.entry.path, candidate.entry);
        }
        items = state.ui.selection.getSelectedIds(paneState.selection, visibleIds).filter((path) => {
            const entry = rowByPath.get(path);
            return Boolean(entry) && entry.trashId === null;
        });
    }
    if (items.length === 0) {
        return;
    }
    const label = items.length === 1 ? row.entry.name : `${items.length} items`;

    dragController.beginDrag(pointerEvent, {
        items,
        label,
        sourceElement: itemEl,
        sourceZone: paneId,
    });
}

/**
 * Runs an empty-space marquee rectangle drag selecting intersecting rows or tiles live.
 * @param {PointerEvent} startEvent Starting pointerdown event.
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject: Document,
 *   globalObject?: Record<string, unknown>,
 *   onMarqueeEnd?: () => void,
 *   paneId: ViewportPaneId,
 *   refs: import("./file_browser_pane_view.js").PaneDomRefs,
 *   signal: AbortSignal,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 * }} options Marquee session dependencies.
 */
function startMarqueeSelection(startEvent, options) {
    const { controller, documentObject, globalObject, onMarqueeEnd, paneId, refs, signal, state } = options;
    const { readBoundingRect } = state.ui.dom;
    const { computeNormalizedRect, selectByMarqueeRect } = state.ui.selection;
    const startX = Number.isFinite(startEvent.clientX) ? startEvent.clientX : 0;
    const startY = Number.isFinite(startEvent.clientY) ? startEvent.clientY : 0;
    const activePointerId = startEvent.pointerId;
    const additive = Boolean(startEvent.ctrlKey || startEvent.shiftKey);
    const bodyRect = readBoundingRect(refs.body);
    if (!bodyRect) {
        return;
    }

    const scrollContainer = resolvePaneScrollContainer(refs);
    const scrollClipRect = readBoundingRect(scrollContainer) ?? bodyRect;
    const baseSelectedIds = additive ? new Set(state.panes[paneId].selection.selectedIds) : null;
    const marqueeAbort = new AbortController();
    let active = false;
    let cachedScrollTop = NaN;
    let cachedScrollLeft = NaN;
    /** @type {Array<{ id: string, rect: { bottom: number, left: number, right: number, top: number } }>} */
    let cachedItemRects = [];

    const cleanup = () => {
        const wasActive = active;
        active = false;
        marqueeAbort.abort();
        refs.marqueeBox.hidden = true;
        if (wasActive && !signal.aborted) {
            onMarqueeEnd?.();
            void controller.refreshInspectorApps(paneId).then((changed) => {
                if (changed && !signal.aborted) {
                    controller.syncSelectionView(paneId);
                }
            });
        }
    };
    signal.addEventListener("abort", cleanup, { once: true, signal: marqueeAbort.signal });

    documentObject.addEventListener(
        "pointermove",
        (moveEvent) => {
            if (activePointerId !== undefined && moveEvent.pointerId !== activePointerId) {
                return;
            }
            const clientX = Number.isFinite(moveEvent.clientX) ? moveEvent.clientX : startX;
            const clientY = Number.isFinite(moveEvent.clientY) ? moveEvent.clientY : startY;
            if (!active && Math.hypot(clientX - startX, clientY - startY) < MARQUEE_THRESHOLD_PX) {
                return;
            }
            active = true;

            // Batch layout reads before writing marquee overlay styles.
            const scrollTop = Number.isFinite(refs.body.scrollTop) ? refs.body.scrollTop : 0;
            const scrollLeft = Number.isFinite(refs.body.scrollLeft) ? refs.body.scrollLeft : 0;
            if (scrollTop !== cachedScrollTop || scrollLeft !== cachedScrollLeft) {
                cachedScrollTop = scrollTop;
                cachedScrollLeft = scrollLeft;
                cachedItemRects = collectVisibleItemRects(refs.contentHost, scrollClipRect, readBoundingRect);
            }
            const rawBox = computeNormalizedRect(startX, startY, clientX, clientY);
            const clippedBox = clampRectToViewport(rawBox, scrollClipRect);

            refs.marqueeBox.hidden = false;
            refs.marqueeBox.style.left = `${Math.round(rawBox.left - bodyRect.left + scrollLeft)}px`;
            refs.marqueeBox.style.top = `${Math.round(rawBox.top - bodyRect.top + scrollTop)}px`;
            refs.marqueeBox.style.width = `${Math.round(rawBox.width)}px`;
            refs.marqueeBox.style.height = `${Math.round(rawBox.height)}px`;

            state.panes[paneId].pendingFocusPath = null;
            const hitBox = clippedBox ?? { bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0 };
            selectByMarqueeRect(state.panes[paneId].selection, cachedItemRects, hitBox, {
                additive,
                baseSelectedIds,
            });
            setTabFocusPath(
                state.ui.splitWorkspace,
                state.workspace,
                paneId,
                state.panes[paneId].selection.cursorId
            );
            controller.syncSelectionView(paneId);
        },
        { signal: marqueeAbort.signal }
    );

    const handleEndEvent = (endEvent) => {
        if (activePointerId !== undefined && endEvent.pointerId !== activePointerId) {
            return;
        }
        cleanup();
    };
    documentObject.addEventListener("pointerup", handleEndEvent, { signal: marqueeAbort.signal });
    documentObject.addEventListener("pointercancel", handleEndEvent, { signal: marqueeAbort.signal });
    documentObject.addEventListener(
        "keydown",
        (keyEvent) => {
            if (keyEvent.key === "Escape") {
                keyEvent.preventDefault?.();
                keyEvent.stopPropagation?.();
                cleanup();
            }
        },
        { capture: true, signal: marqueeAbort.signal }
    );
    const windowTarget = /** @type {{ addEventListener?: Function } | undefined} */ (globalObject);
    if (typeof windowTarget?.addEventListener === "function") {
        windowTarget.addEventListener("blur", cleanup, { signal: marqueeAbort.signal });
    }
}
