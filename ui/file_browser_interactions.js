// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * DOM interaction wiring for `stratomicon-files`: delegated pane clicks, inline tree toggles,
 * empty-space marquee rectangle selection, cross-pane/sidebar/breadcrumb drop-target geometry,
 * and Folio + Norton Commander keyboard shortcut registration.
 */

import { getSelectedEntries } from "./file_browser_controller.js";
import { readBoundingRect } from "./kit/dom_helpers.js";
import { computeNormalizedRect, selectByMarqueeRect } from "./kit/selection_engine.js";
import { createShortcutManager } from "./kit/shortcut_manager.js";
import { getActiveTab } from "./kit/split_workspace.js";

const MARQUEE_THRESHOLD_PX = 5;

/**
 * Wires all delegated click, double-click, contextmenu, drag, marquee, and toolbar listeners on one pane.
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject: Document,
 *   dragController: import("./kit/pointer_drag.js").PointerDragController,
 *   paneId: ViewportPaneId,
 *   refs: import("./file_browser_pane_view.js").PaneDomRefs,
 *   signal: AbortSignal,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 * }} options Pane binding dependencies.
 */
export function bindPaneInteractions(options) {
    const { controller, documentObject, dragController, paneId, refs, signal, state } = options;
    const { actions } = controller;

    refs.root.addEventListener("pointerdown", () => actions.focusPane(paneId), { signal });
    refs.backButton.addEventListener("click", () => actions.goBack(paneId), { signal });
    refs.forwardButton.addEventListener("click", () => actions.goForward(paneId), { signal });
    refs.upButton.addEventListener("click", () => actions.goUp(paneId), { signal });
    refs.searchToggleButton.addEventListener("click", () => actions.toggleSearch(paneId), { signal });
    refs.newFolderButton.addEventListener("click", () => actions.menuActions.createFolder(paneId), { signal });
    refs.splitButton.addEventListener("click", () => actions.menuActions.toggleSplit(), { signal });
    refs.emptyTrashButton.addEventListener("click", () => actions.menuActions.emptyTrash(paneId), { signal });

    bindBreadcrumbAndAddressListeners(refs, paneId, actions, signal);
    bindSearchBarListeners(refs, paneId, actions, signal);
    bindContentDelegationListeners({ controller, documentObject, dragController, paneId, refs, signal, state });
}

/**
 * Creates the Folio + Norton Commander keyboard shortcut manager bound to the active plugin viewport.
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   overlays: import("./kit/overlay_service.js").OverlayService,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 * }} options Shortcut manager dependencies.
 * @returns {import("./kit/shortcut_manager.js").ShortcutManager}
 */
export function createExplorerShortcutManager(options) {
    const { controller, overlays, shell, state } = options;
    const { actions } = controller;
    const focused = () => state.workspace.focusedPaneId;
    const selected = () => getSelectedEntries(state, focused());
    const primarySelected = () => selected()[0] ?? null;

    /** @type {Array<import("./kit/shortcut_manager.js").ShortcutBinding>} */
    const bindings = [
        { action: () => actions.moveSelection(focused(), -1, { extend: false }), combo: "ArrowUp", description: "Previous item", section: "MOVING AROUND" },
        { action: () => actions.moveSelection(focused(), 1, { extend: false }), combo: "ArrowDown", description: "Next item", section: "MOVING AROUND" },
        { action: () => actions.moveSelection(focused(), -1, { extend: true }), combo: "Shift+ArrowUp", description: "Extend up", section: "SELECTING" },
        { action: () => actions.moveSelection(focused(), 1, { extend: true }), combo: "Shift+ArrowDown", description: "Extend down", section: "SELECTING" },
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
        },
        {
            action: () => {
                const entry = primarySelected();
                if (entry?.isDir) {
                    actions.menuActions.openEntry(focused(), entry, null);
                }
            },
            combo: "ArrowRight",
            description: "Into folder",
            section: "MOVING AROUND",
        },
        { action: () => actions.goUp(focused()), combo: "ArrowLeft", description: "Parent folder", section: "MOVING AROUND" },
        { action: () => actions.goUp(focused()), combo: "Backspace", description: "Parent folder", section: "MOVING AROUND" },
        { action: () => actions.goBack(focused()), combo: "Alt+ArrowLeft", description: "Back", section: "MOVING AROUND" },
        { action: () => actions.goForward(focused()), combo: "Alt+ArrowRight", description: "Forward", section: "MOVING AROUND" },
        { action: () => actions.goHome(focused()), combo: "Alt+Home", description: "Go home", section: "MOVING AROUND" },
        { action: () => actions.openAddressEditor(focused()), combo: "Ctrl+L", description: "Edit path", section: "MOVING AROUND" },
        { action: () => actions.openAddressEditor(focused()), combo: "Alt+D", description: "Edit path", section: "MOVING AROUND" },
        { action: () => actions.toggleSearch(focused(), true), combo: "/", description: "Search", section: "MOVING AROUND" },
        { action: () => actions.switchFocusedPane(), combo: "Tab", description: "Switch split pane", section: "MOVING AROUND" },
        { action: () => actions.switchFocusedPane(), combo: "Shift+Tab", description: "Switch split pane", section: "MOVING AROUND" },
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
        { action: () => actions.menuActions.renameEntry(focused(), primarySelected()), combo: "F2", description: "Rename", section: "FILES" },
        { action: () => actions.menuActions.duplicateEntries(focused(), selected()), combo: "Ctrl+Shift+D", description: "Duplicate", section: "FILES" },
        { action: () => actions.menuActions.createFolder(focused()), combo: "Ctrl+Shift+N", description: "New folder", section: "FILES" },
        { action: () => actions.menuActions.createFolder(focused()), combo: "F7", description: "New folder", section: "FILES" },
        { action: () => actions.menuActions.copyToOppositePane(focused()), combo: "F5", description: "Copy to opposite pane", section: "FILES" },
        { action: () => actions.menuActions.moveToOppositePane(focused()), combo: "F6", description: "Move to opposite pane", section: "FILES" },
        { action: () => actions.menuActions.previewEntry(focused(), primarySelected()), combo: "Space", description: "Preview", section: "FILES" },
        { action: () => actions.menuActions.trashEntries(focused(), selected()), combo: "Delete", description: "Move to Trash", section: "FILES" },
        { action: () => actions.menuActions.trashEntries(focused(), selected()), combo: "F8", description: "Move to Trash", section: "FILES" },
        { action: () => actions.menuActions.deleteEntriesPermanently(focused(), selected()), combo: "Shift+Delete", description: "Delete permanently", section: "FILES" },
        { action: () => actions.undo(), combo: "Ctrl+Z", description: "Undo", section: "FILES" },
        { action: () => actions.redo(), combo: "Ctrl+Shift+Z", description: "Redo", section: "FILES" },
        {
            action: () => {
                const entry = primarySelected();
                const tab = getActiveTab(state.workspace, focused());
                const pinTarget = entry?.isDir ? entry.path : tab?.location.path;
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
                if (tab?.searchOpen) {
                    actions.toggleSearch(paneId, false);
                }
            },
            allowInInput: true,
            combo: "Escape",
            description: "Cancel search",
            section: "FILES",
        },
    ];

    return createShortcutManager({
        bindings,
        isActive: () => controller.isActiveOwner(),
        isSuspended: () => Boolean(shell.isModalOpen?.()) || overlays.isModalOpen(),
    });
}

/**
 * Resolves the active pointer drag drop target across folders, breadcrumbs, sidebar places, Trash, and split panes.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @param {number} pointerX Viewport pointer X coordinate.
 * @param {number} pointerY Viewport pointer Y coordinate.
 * @param {import("./kit/pointer_drag.js").PointerDragSnapshot} session Active drag session.
 * @returns {import("./kit/pointer_drag.js").ResolvedDropTarget | null}
 */
export function resolveExplorerDropTarget(state, pointerX, pointerY, session) {
    // 1. Check Trash drop target in sidebar.
    if (state.leftRefs) {
        const trashNode = state.leftRefs.viewsList.querySelector("[data-sf-drop-trash]");
        if (trashNode && isPointInside(readBoundingRect(trashNode), pointerX, pointerY)) {
            return {
                element: trashNode,
                label: "Move to Trash",
                target: { kind: "trash" },
            };
        }
        const sidebarMatch = findDropDirectoryInRoot(state.leftRefs.placesList, pointerX, pointerY, session);
        if (sidebarMatch) {
            return sidebarMatch;
        }
    }

    // 2. Check mounted left and right panes (folder rows/tiles, breadcrumbs, then empty pane body).
    for (const paneId of /** @type {Array<ViewportPaneId>} */ (["left", "right"])) {
        if (paneId === "right" && !state.workspace.split) {
            continue;
        }
        const refs = state.panes[paneId].refs;
        if (!refs) {
            continue;
        }
        const dirMatch = findDropDirectoryInRoot(refs.root, pointerX, pointerY, session, refs.body);
        if (dirMatch) {
            return dirMatch;
        }
        if (isPointInside(readBoundingRect(refs.body), pointerX, pointerY)) {
            const tab = getActiveTab(state.workspace, paneId);
            if (tab?.location.kind === "directory" && paneId !== session.sourcePaneId) {
                return {
                    element: refs.body,
                    label: session.mode === "copy" ? `Copy to ${tab.location.title}` : `Move to ${tab.location.title}`,
                    scrollContainer: refs.body,
                    target: { kind: "directory", path: tab.location.path },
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
                actions.commitAddressBar(paneId, refs.addressInput.value);
            } else if (event.key === "Escape") {
                event.preventDefault();
                actions.cancelAddressEditor(paneId);
            }
        },
        { signal }
    );
    refs.addressInput.addEventListener(
        "blur",
        () => {
            actions.commitAddressBar(paneId, refs.addressInput.value);
        },
        { signal }
    );
}

/**
 * Binds delegated entry click, double-click, tree expand, context menu, drag start, and marquee selection.
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject: Document,
 *   dragController: import("./kit/pointer_drag.js").PointerDragController,
 *   paneId: ViewportPaneId,
 *   refs: import("./file_browser_pane_view.js").PaneDomRefs,
 *   signal: AbortSignal,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 * }} options Content binding options.
 */
function bindContentDelegationListeners(options) {
    const { controller, documentObject, dragController, paneId, refs, signal, state } = options;
    const { actions } = controller;

    refs.contentHost.addEventListener(
        "click",
        (event) => {
            if (dragController.shouldSuppressClick()) {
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
            const itemEl = target?.closest?.("[data-sf-entry-path]");
            if (itemEl) {
                const entryPath = itemEl.getAttribute("data-sf-entry-path");
                actions.selectEntry(paneId, entryPath, {
                    ctrlKey: Boolean(/** @type {MouseEvent} */ (event).ctrlKey || /** @type {MouseEvent} */ (event).metaKey),
                    shiftKey: Boolean(/** @type {MouseEvent} */ (event).shiftKey),
                });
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
            startMarqueeSelection(pointerEvent, { controller, documentObject, paneId, refs, signal, state });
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
 * Searches `[data-sf-drop-dir]` elements under `root` for a valid folder drop target at `(pointerX, pointerY)`.
 * @param {Element} root Container root to search.
 * @param {number} pointerX Pointer viewport X coordinate.
 * @param {number} pointerY Pointer viewport Y coordinate.
 * @param {import("./kit/pointer_drag.js").PointerDragSnapshot} session Active drag session.
 * @param {HTMLElement | null} [scrollContainer] Optional scroll container for edge auto-scroll.
 * @returns {import("./kit/pointer_drag.js").ResolvedDropTarget | null}
 */
function findDropDirectoryInRoot(root, pointerX, pointerY, session, scrollContainer = null) {
    const candidates = root.querySelectorAll("[data-sf-drop-dir]");
    for (const candidate of candidates) {
        if (!isPointInside(readBoundingRect(candidate), pointerX, pointerY)) {
            continue;
        }
        const targetPath = candidate.getAttribute("data-sf-drop-dir");
        if (targetPath === null || session.items.includes(targetPath)) {
            continue;
        }
        return {
            element: candidate,
            label: session.mode === "copy" ? "Copy into folder" : "Move into folder",
            scrollContainer,
            target: { kind: "directory", path: targetPath },
        };
    }
    return null;
}

/**
 * Checks whether `(x, y)` lies inside `rect`.
 * @param {{ bottom: number, left: number, right: number, top: number } | null} rect Bounding rect.
 * @param {number} x Viewport X coordinate.
 * @param {number} y Viewport Y coordinate.
 * @returns {boolean}
 */
function isPointInside(rect, x, y) {
    return Boolean(rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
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
 * Starts a pointer drag session for the dragged entry (or entire active multi-selection).
 * @param {PointerEvent} pointerEvent Triggering pointerdown event.
 * @param {HTMLElement} itemEl Dragged item DOM element.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./kit/pointer_drag.js").PointerDragController} dragController Pointer drag controller.
 */
function startEntryPointerDrag(pointerEvent, itemEl, paneId, state, dragController) {
    const entryPath = itemEl.getAttribute("data-sf-entry-path");
    if (!entryPath) {
        return;
    }
    const paneState = state.panes[paneId];
    const items = paneState.selection.selectedIds.has(entryPath)
        ? [...paneState.selection.selectedIds]
        : [entryPath];
    const row = paneState.visibleRows.find((candidate) => candidate.entry.path === entryPath);
    const label = items.length === 1 ? row?.entry.name ?? entryPath : `${items.length} items`;

    dragController.beginDrag(pointerEvent, {
        items,
        label,
        sourceElement: itemEl,
        sourcePaneId: paneId,
    });
}

/**
 * Runs an empty-space marquee rectangle drag selecting intersecting rows or tiles live.
 * @param {PointerEvent} startEvent Starting pointerdown event.
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject: Document,
 *   paneId: ViewportPaneId,
 *   refs: import("./file_browser_pane_view.js").PaneDomRefs,
 *   signal: AbortSignal,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 * }} options Marquee session dependencies.
 */
function startMarqueeSelection(startEvent, options) {
    const { controller, documentObject, paneId, refs, signal, state } = options;
    const startX = Number.isFinite(startEvent.clientX) ? startEvent.clientX : 0;
    const startY = Number.isFinite(startEvent.clientY) ? startEvent.clientY : 0;
    const additive = Boolean(startEvent.ctrlKey || startEvent.shiftKey);
    const bodyRect = readBoundingRect(refs.body);
    if (!bodyRect) {
        return;
    }

    const marqueeAbort = new AbortController();
    let active = false;

    const cleanup = () => {
        marqueeAbort.abort();
        refs.marqueeBox.hidden = true;
    };
    signal.addEventListener("abort", cleanup, { once: true });

    documentObject.addEventListener(
        "pointermove",
        (moveEvent) => {
            const clientX = Number.isFinite(moveEvent.clientX) ? moveEvent.clientX : startX;
            const clientY = Number.isFinite(moveEvent.clientY) ? moveEvent.clientY : startY;
            if (!active && Math.hypot(clientX - startX, clientY - startY) < MARQUEE_THRESHOLD_PX) {
                return;
            }
            active = true;
            const box = computeNormalizedRect(startX, startY, clientX, clientY);
            refs.marqueeBox.hidden = false;
            refs.marqueeBox.style.left = `${Math.round(box.left - bodyRect.left)}px`;
            refs.marqueeBox.style.top = `${Math.round(box.top - bodyRect.top + refs.body.scrollTop)}px`;
            refs.marqueeBox.style.width = `${Math.round(box.width)}px`;
            refs.marqueeBox.style.height = `${Math.round(box.height)}px`;

            const itemRects = collectVisibleItemRects(refs.contentHost);
            selectByMarqueeRect(state.panes[paneId].selection, itemRects, box, additive);
            controller.syncSelectionView(paneId);
        },
        { signal: marqueeAbort.signal }
    );

    documentObject.addEventListener("pointerup", cleanup, { once: true, signal: marqueeAbort.signal });
    documentObject.addEventListener("pointercancel", cleanup, { once: true, signal: marqueeAbort.signal });
}

/**
 * Collects bounding rectangles for all rendered `[data-sf-entry-path]` elements in `container`.
 * @param {HTMLElement} container Pane content host.
 * @returns {Array<{ id: string, rect: { bottom: number, left: number, right: number, top: number } }>}
 */
function collectVisibleItemRects(container) {
    const rects = [];
    for (const node of container.querySelectorAll("[data-sf-entry-path]")) {
        const id = node.getAttribute("data-sf-entry-path");
        const rect = readBoundingRect(node);
        if (id && rect) {
            rects.push({ id, rect });
        }
    }
    return rects;
}
