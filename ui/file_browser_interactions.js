// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * DOM interaction wiring for `stratomicon-files`: delegated pane clicks, inline tree toggles,
 * empty-space marquee rectangle selection, and cross-pane/sidebar/breadcrumb drop-target geometry.
 */

import {
    getLocationPath,
    getParentPath,
    isSameOrDescendantPath,
    normalizePathCompareKey,
    setTabFocusPath,
} from "./file_browser_model.js";
import { getPaneScrollContainer } from "./file_browser_pane_view.js";
import { createExplorerShortcutManager } from "./file_browser_shortcuts.js";
import { findVisibleEntry, getVisibleRowIds } from "./file_browser_state.js";
import { isPointInPositiveRect, resolveEventElement } from "./file_browser_ui_helpers.js";
import { getActiveTab } from "./file_browser_workspace.js";

const MARQUEE_THRESHOLD_PX = 5;
const MAX_PINNED_PATHS = 64;
const PIN_DROP_AFTER_CLASS = "sf-sidebar-item-drop-after";
const PIN_DROP_BEFORE_CLASS = "sf-sidebar-item-drop-before";
/** @type {WeakMap<HTMLElement, HTMLElement>} */
const PIN_REORDER_INDICATORS = new WeakMap();

export { createExplorerShortcutManager };

/**
 * Wires all delegated click, double-click, contextmenu, drag, marquee, and toolbar listeners on one pane.
 * @param {PaneInteractionOptions} options Pane binding dependencies.
 */
export function bindPaneInteractions(options) {
    const { controller, documentObject, dragController, globalObject, paneId, refs, signal, state } = options;
    const { actions } = controller;
    refs.root.addEventListener("pointerdown", () => {
        if (!controller.isInteractionBlocked()) {
            actions.focusPane(paneId);
        }
    }, { signal });
    refs.root.addEventListener("mouseup", (event) => {
        if (controller.isInteractionBlocked()) {
            return;
        }
        const mouseEvent = /** @type {MouseEvent} */ (event);
        if (mouseEvent.button === 3) {
            mouseEvent.preventDefault?.();
            actions.goBack(paneId);
        } else if (mouseEvent.button === 4) {
            mouseEvent.preventDefault?.();
            actions.goForward(paneId);
        }
    }, { signal });
    bindPaneTabBarListeners(refs, paneId, controller, signal);
    refs.backButton.addEventListener("click", () => actions.goBack(paneId), { signal });
    refs.forwardButton.addEventListener("click", () => actions.goForward(paneId), { signal });
    refs.upButton.addEventListener("click", () => actions.goUp(paneId), { signal });
    refs.searchToggleButton.addEventListener("click", () => actions.toggleSearch(paneId), { signal });
    refs.newFolderButton.addEventListener("click", () => actions.menuActions.createFolder(paneId), { signal });
    refs.splitButton.addEventListener("click", () => actions.menuActions.toggleSplit(), { signal });
    refs.emptyTrashButton.addEventListener("click", () => actions.menuActions.emptyTrash(paneId), { signal });

    bindBreadcrumbAndAddressListeners(refs, paneId, actions, signal);
    bindSearchBarListeners(refs, paneId, actions, signal);
    bindContentDelegationListeners({ controller, documentObject, dragController, globalObject, paneId, refs, signal, state });
}

/**
 * Removes any active pin-reorder drop indicator CSS classes tracked for `leftRefs`.
 * @param {import("./file_browser_chrome_view.js").LeftPanelRefs | null | undefined} leftRefs Sidebar DOM refs.
 */
export function clearPinnedReorderIndicator(leftRefs) {
    const scopeKey = leftRefs?.root ?? leftRefs?.pinnedList ?? null;
    if (!scopeKey) {
        return;
    }
    const previous = PIN_REORDER_INDICATORS.get(scopeKey);
    if (previous) {
        previous.classList.remove(PIN_DROP_BEFORE_CLASS, PIN_DROP_AFTER_CLASS);
        PIN_REORDER_INDICATORS.delete(scopeKey);
    }
}

/**
 * Resolves the active pointer drag drop target across pins, sidebar places, Trash, breadcrumbs, folders, and split panes.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {number} pointerX Viewport pointer X coordinate.
 * @param {number} pointerY Viewport pointer Y coordinate.
 * @param {UiPointerDragSnapshot} session Active drag session.
 * @returns {UiResolvedDropTarget | null}
 */
export function resolveExplorerDropTarget(state, pointerX, pointerY, session) {
    const { readBoundingRect } = state.ui.dom;
    if (session.sourceZone === "sidebar-pins") {
        const reorderTarget = resolvePinnedReorderTarget(
            state.leftRefs, pointerX, pointerY, session, state.capabilities, readBoundingRect
        );
        if (reorderTarget?.element && reorderTarget.target?.kind === "reorder-pin") {
            applyPinnedReorderIndicator(
                state.leftRefs,
                /** @type {HTMLElement} */ (reorderTarget.element),
                reorderTarget.target.position
            );
        } else {
            clearPinnedReorderIndicator(state.leftRefs);
        }
        return reorderTarget;
    }
    clearPinnedReorderIndicator(state.leftRefs);

    const canDropDirectory = canDropSessionIntoDirectory(state, session);

    // 1. Check Trash, sidebar directory targets, and drag-to-pin drop zones.
    const sidebarTarget = resolveSidebarDropTarget(state, pointerX, pointerY, session, canDropDirectory, readBoundingRect);
    if (sidebarTarget) {
        return sidebarTarget;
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
        const scrollContainer = getPaneScrollContainer(refs);
        const directoryMatch = findDropDirectoryInRoot(refs.root, pointerX, pointerY, session, state.capabilities, readBoundingRect, scrollContainer);
        if (directoryMatch) {
            return directoryMatch;
        }
        if (isPointInPositiveRect(readBoundingRect(scrollContainer), pointerX, pointerY)) {
            const tab = getActiveTab(state.workspace, paneId);
            const targetPath = tab ? getLocationPath(tab.location) : "";
            if (tab?.location.kind === "directory" && paneId !== session.sourceZone && isValidDirectoryDropTarget(targetPath, session, state.capabilities)) {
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
 * Applies the `"before"` or `"after"` pin-reorder indicator class to `targetElement`, clearing any prior marker.
 * @param {import("./file_browser_chrome_view.js").LeftPanelRefs | null | undefined} leftRefs Sidebar DOM refs.
 * @param {HTMLElement} targetElement Hovered pinned-folder button.
 * @param {"after" | "before"} position Insertion side relative to `targetElement`.
 */
function applyPinnedReorderIndicator(leftRefs, targetElement, position) {
    const scopeKey = leftRefs?.root ?? leftRefs?.pinnedList ?? null;
    if (!scopeKey) {
        return;
    }
    const previous = PIN_REORDER_INDICATORS.get(scopeKey);
    if (previous && previous !== targetElement) {
        previous.classList.remove(PIN_DROP_BEFORE_CLASS, PIN_DROP_AFTER_CLASS);
    }
    targetElement.classList.toggle(PIN_DROP_BEFORE_CLASS, position === "before");
    targetElement.classList.toggle(PIN_DROP_AFTER_CLASS, position === "after");
    PIN_REORDER_INDICATORS.set(scopeKey, targetElement);
}

/**
 * Binds breadcrumb clicks and `Ctrl+L` editable path input listeners.
 * @param {import("./file_browser_pane_view.js").PaneDomRefs} refs Pane DOM refs.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @param {Record<string, any>} actions Controller actions.
 * @param {AbortSignal} signal Cleanup abort signal.
 */
function bindBreadcrumbAndAddressListeners(refs, paneId, actions, signal) {
    refs.breadcrumbs.addEventListener("click", (event) => {
        const target = resolveEventElement(event.target);
        const crumb = target?.closest?.("[data-sf-crumb-path]");
        if (crumb) {
            actions.navigatePanePath(paneId, crumb.getAttribute("data-sf-crumb-path") ?? "");
            return;
        }
        actions.openAddressEditor(paneId);
    }, { signal });
    refs.addressInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            actions.commitAddressBar(paneId, refs.addressInput.value);
        } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            actions.cancelAddressEditor(paneId);
        } else if (event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey) {
            event.preventDefault();
            event.stopPropagation();
            void actions.completeAddressBar?.(paneId, refs.addressInput.value, { reverse: Boolean(event.shiftKey) });
        }
    }, { signal });
    refs.addressInput.addEventListener("input", () => actions.resetAddressCompletion?.(paneId), { signal });
    refs.addressInput.addEventListener("blur", () => actions.cancelAddressEditor(paneId), { signal });
}

/**
 * Binds delegated entry click, double-click, tree expand, context menu, drag start, and marquee selection.
 * @param {PaneInteractionOptions} options Content binding options.
 */
function bindContentDelegationListeners(options) {
    const { controller, documentObject, dragController, globalObject, paneId, refs, signal, state } = options;
    const { actions } = controller;
    let suppressEmptyClickUntil = 0;

    refs.contentHost.addEventListener("change", (event) => {
        const selectElement = /** @type {HTMLSelectElement | null} */ (resolveEventElement(event.target)?.closest?.("[data-sf-opens-with]"));
        if (selectElement) {
            actions.setInspectorSelectedApp(paneId, selectElement.value);
        }
    }, { signal });

    refs.contentHost.addEventListener("click", (event) => {
        if (dragController.shouldSuppressClick() || controller.isInteractionBlocked()) {
            return;
        }
        const target = resolveEventElement(event.target);
        const expandButton = target?.closest?.("[data-sf-expand-dir]");
        if (expandButton) {
            event.stopPropagation();
            actions.toggleExpandFolder(paneId, expandButton.getAttribute("data-sf-expand-dir"));
            return;
        }
        const sortHeader = target?.closest?.("[data-sf-sort-column]");
        if (sortHeader) {
            event.stopPropagation();
            void actions.toggleSortColumn?.(sortHeader.getAttribute("data-sf-sort-column"));
            return;
        }
        if (target?.closest?.(".sf-list-header")) {
            return;
        }
        const inspectOpenButton = target?.closest?.("[data-sf-inspector-open]");
        if (inspectOpenButton) {
            const entry = findVisibleEntry(state.panes[paneId], inspectOpenButton.getAttribute("data-sf-inspector-open"));
            if (entry) {
                const inspectorScope = inspectOpenButton.closest("[data-sf-columns-inspector]") ?? refs.contentHost;
                const selectElement = /** @type {HTMLSelectElement | null} */ (inspectorScope.querySelector("[data-sf-opens-with]"));
                const chosenAppId = selectElement && typeof selectElement.value === "string" && selectElement.value.length > 0 ? selectElement.value : null;
                actions.menuActions.openEntry(paneId, entry, chosenAppId);
            }
            return;
        }
        if (target?.closest?.("[data-sf-columns-inspector]")) {
            return;
        }
        const itemElement = target?.closest?.("[data-sf-entry-path]");
        if (itemElement) {
            const mouseEvent = /** @type {MouseEvent} */ (event);
            actions.selectEntry(paneId, itemElement.getAttribute("data-sf-entry-path"), {
                ctrlKey: Boolean(mouseEvent.ctrlKey || mouseEvent.metaKey),
                shiftKey: Boolean(mouseEvent.shiftKey),
            });
            return;
        }
        if (Date.now() > suppressEmptyClickUntil) {
            actions.clearSelection(paneId);
        }
    }, { signal });

    refs.contentHost.addEventListener("dblclick", (event) => {
        const mouseEvent = /** @type {MouseEvent} */ (event);
        if (dragController.shouldSuppressClick() || controller.isInteractionBlocked() || mouseEvent.ctrlKey || mouseEvent.metaKey || mouseEvent.shiftKey || mouseEvent.altKey) {
            return;
        }
        const target = resolveEventElement(event.target);
        if (!target || target.closest("[data-sf-expand-dir], [data-sf-columns-inspector], [data-sf-sort-column], .sf-list-header")) {
            return;
        }
        const itemElement = target.closest("[data-sf-entry-path]");
        const entry = itemElement ? findVisibleEntry(state.panes[paneId], itemElement.getAttribute("data-sf-entry-path")) : null;
        if (entry) {
            event.preventDefault();
            actions.focusPane(paneId);
            actions.menuActions.openEntry(paneId, entry, null);
        }
    }, { signal });

    refs.contentHost.addEventListener("contextmenu", (event) => {
        const target = resolveEventElement(event.target);
        if (target?.closest?.("[data-sf-columns-inspector], .sf-list-header")) {
            return;
        }
        const itemElement = target?.closest?.("[data-sf-entry-path]");
        if (itemElement) {
            actions.openEntryContextMenu(paneId, itemElement.getAttribute("data-sf-entry-path"), event);
            return;
        }
        actions.openEmptyContextMenu(paneId, event);
    }, { signal });

    refs.contentHost.addEventListener("pointerdown", (event) => {
        const pointerEvent = /** @type {PointerEvent} */ (event);
        if (controller.isInteractionBlocked() || pointerEvent.button !== 0) {
            return;
        }
        const target = resolveEventElement(pointerEvent.target);
        if (target?.closest?.("[data-sf-expand-dir], [data-sf-columns-inspector], .sf-list-header, [data-sf-sort-column]")) {
            return;
        }
        const itemElement = /** @type {HTMLElement | null} */ (target?.closest?.("[data-sf-entry-path]"));
        if (itemElement) {
            startEntryPointerDrag(pointerEvent, itemElement, paneId, state, dragController);
            return;
        }
        startMarqueeSelection(pointerEvent, {
            controller, documentObject, globalObject,
            onMarqueeEnd: () => { suppressEmptyClickUntil = Date.now() + 250; },
            paneId, refs, signal, state,
        });
    }, { signal });
}

/**
 * Binds inline search input and clear button listeners.
 * @param {import("./file_browser_pane_view.js").PaneDomRefs} refs Pane DOM refs.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @param {Record<string, any>} actions Controller actions.
 * @param {AbortSignal} signal Cleanup abort signal.
 */
function bindSearchBarListeners(refs, paneId, actions, signal) {
    refs.searchInput.addEventListener("input", () => actions.setSearchQuery(paneId, refs.searchInput.value), { signal });
    refs.searchClearButton.addEventListener("click", () => actions.toggleSearch(paneId, false), { signal });
}

/**
 * Checks whether the current drag session can legally drop into a directory target in `O(session.items.length)`.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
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
    let includesFolder = false;
    for (const itemPath of session.items) {
        const entry = findVisibleEntry(sourcePane, itemPath);
        if (entry?.isDir) {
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
 * Returns true when every dragged item is a live non-trashed folder, pins stay below 64, and at least one folder is unpinned.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {UiPointerDragSnapshot} session Active drag session.
 * @returns {boolean}
 */
function canSessionPinFolders(state, session) {
    if ((session.sourceZone !== "left" && session.sourceZone !== "right") || session.items.length === 0) {
        return false;
    }
    const pinnedPaths = state.config?.pinnedPaths ?? [];
    const sourcePane = state.panes[session.sourceZone];
    if (pinnedPaths.length >= MAX_PINNED_PATHS || !sourcePane) {
        return false;
    }
    const mode = state.capabilities.mode;
    const pinnedKeys = new Set(pinnedPaths.map((path) => normalizePathCompareKey(path, mode)));
    let hasUnpinnedFolder = false;
    for (const itemPath of session.items) {
        const entry = findVisibleEntry(sourcePane, itemPath);
        if (!entry || entry.isDir !== true || entry.trashId !== null) {
            return false;
        }
        if (!pinnedKeys.has(normalizePathCompareKey(entry.path, mode))) {
            hasUnpinnedFolder = true;
        }
    }
    return hasUnpinnedFolder;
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
function findDropDirectoryInRoot(root, pointerX, pointerY, session, capabilities, readBoundingRect, scrollContainer = null) {
    const candidates = root.querySelectorAll("[data-sf-drop-dir]");
    const scrollClips = Boolean(
        scrollContainer &&
            (scrollContainer.scrollHeight > scrollContainer.clientHeight ||
                scrollContainer.scrollWidth > scrollContainer.clientWidth)
    );
    const bodyRect = scrollClips ? readBoundingRect(scrollContainer) : null;
    for (const candidate of candidates) {
        const insideScrollContainer = Boolean(scrollContainer && scrollContainer.contains(candidate));
        if (insideScrollContainer && bodyRect && !isPointInPositiveRect(bodyRect, pointerX, pointerY)) {
            continue;
        }
        if (!isPointInPositiveRect(readBoundingRect(candidate), pointerX, pointerY)) {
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
 * Returns true when `leftRefs.root` vertically overflows and `(pointerX, pointerY)` lies outside its visible rect.
 * @param {import("./file_browser_chrome_view.js").LeftPanelRefs | null | undefined} leftRefs Sidebar DOM refs.
 * @param {number} pointerX Pointer viewport X coordinate.
 * @param {number} pointerY Pointer viewport Y coordinate.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Host bounding-rect helper.
 * @returns {boolean}
 */
function isPointerOutsideOverflowingSidebar(leftRefs, pointerX, pointerY, readBoundingRect) {
    const root = leftRefs?.root;
    if (!root || !(root.scrollHeight > root.clientHeight)) {
        return false;
    }
    return !isPointInPositiveRect(readBoundingRect(root), pointerX, pointerY);
}

/**
 * Returns true when `(pointerX, pointerY)` hits an existing pinned button inside `pinnedList`.
 * @param {HTMLElement | null | undefined} pinnedList Mounted sidebar pinned list container.
 * @param {number} pointerX Pointer viewport X coordinate.
 * @param {number} pointerY Pointer viewport Y coordinate.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Host bounding-rect helper.
 * @returns {boolean}
 */
function isPointOverPinnedItem(pinnedList, pointerX, pointerY, readBoundingRect) {
    if (!pinnedList || pinnedList.hidden) {
        return false;
    }
    for (const candidate of pinnedList.querySelectorAll("[data-sf-pinned-path]")) {
        if (isPointInPositiveRect(readBoundingRect(candidate), pointerX, pointerY)) {
            return true;
        }
    }
    return false;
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
    const normalizedTarget = normalizePathCompareKey(targetPath, capabilities.mode);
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
        if (normalizePathCompareKey(parentPath, capabilities.mode) !== normalizedTarget) {
            hasActionableItem = true;
        }
    }
    return hasActionableItem;
}

/**
 * Resolves a pinned-folder reorder target inside the sidebar `PINNED` list.
 * @param {import("./file_browser_chrome_view.js").LeftPanelRefs | null | undefined} leftRefs Sidebar DOM refs.
 * @param {number} pointerX Pointer viewport X coordinate.
 * @param {number} pointerY Pointer viewport Y coordinate.
 * @param {UiPointerDragSnapshot} session Active drag session.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Host bounding-rect helper.
 * @returns {UiResolvedDropTarget | null}
 */
function resolvePinnedReorderTarget(leftRefs, pointerX, pointerY, session, capabilities, readBoundingRect) {
    if (!leftRefs?.pinnedList || leftRefs.pinnedList.hidden || isPointerOutsideOverflowingSidebar(leftRefs, pointerX, pointerY, readBoundingRect)) {
        return null;
    }
    const draggedPath = typeof session.items?.[0] === "string" ? session.items[0] : "";
    if (draggedPath.length === 0) {
        return null;
    }
    const normalizedDragged = normalizePathCompareKey(draggedPath, capabilities.mode);
    for (const candidate of leftRefs.pinnedList.querySelectorAll("[data-sf-pinned-path]")) {
        const candidatePath = candidate.getAttribute("data-sf-pinned-path");
        if (!candidatePath || normalizePathCompareKey(candidatePath, capabilities.mode) === normalizedDragged) {
            continue;
        }
        const rect = readBoundingRect(candidate);
        if (isPointInPositiveRect(rect, pointerX, pointerY)) {
            const position = pointerY < rect.top + rect.height / 2 ? "before" : "after";
            return { element: candidate, label: "Reorder pin", target: { kind: "reorder-pin", path: candidatePath, position } };
        }
    }
    return null;
}

/**
 * Resolves Trash, sidebar directory targets, and drag-to-pin zones inside the Left sidebar.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {number} pointerX Viewport pointer X coordinate.
 * @param {number} pointerY Viewport pointer Y coordinate.
 * @param {UiPointerDragSnapshot} session Active drag session.
 * @param {boolean} canDropDirectory Whether `session` can legally drop into a directory.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Host bounding-rect helper.
 * @returns {UiResolvedDropTarget | null}
 */
function resolveSidebarDropTarget(state, pointerX, pointerY, session, canDropDirectory, readBoundingRect) {
    const leftRefs = state.leftRefs;
    if (!leftRefs || isPointerOutsideOverflowingSidebar(leftRefs, pointerX, pointerY, readBoundingRect)) {
        return null;
    }
    if (state.capabilities.canTrash) {
        const trashNode = leftRefs.viewsList?.querySelector("[data-sf-drop-trash]");
        if (trashNode && isPointInPositiveRect(readBoundingRect(trashNode), pointerX, pointerY)) {
            return { element: trashNode, label: "Move to Trash", target: { kind: "trash" } };
        }
    }
    if (canDropDirectory) {
        for (const container of [leftRefs.placesList, leftRefs.pinnedList, leftRefs.devicesList]) {
            if (!container || container.hidden) {
                continue;
            }
            const directoryMatch = findDropDirectoryInRoot(container, pointerX, pointerY, session, state.capabilities, readBoundingRect);
            if (directoryMatch) {
                return directoryMatch;
            }
        }
    }
    if (isPointOverPinnedItem(leftRefs.pinnedList, pointerX, pointerY, readBoundingRect)) {
        return null;
    }
    if (canSessionPinFolders(state, session)) {
        for (const pinZoneElement of [leftRefs.pinnedHeading, leftRefs.pinnedList]) {
            if (pinZoneElement && !pinZoneElement.hidden && isPointInPositiveRect(readBoundingRect(pinZoneElement), pointerX, pointerY)) {
                return { element: pinZoneElement, label: "Pin folder", target: { kind: "pin" } };
            }
        }
    }
    return null;
}

/**
 * Starts a pointer drag session for the dragged entry (or entire active multi-selection).
 * @param {PointerEvent} pointerEvent Triggering pointerdown event.
 * @param {HTMLElement} itemElement Dragged item DOM element.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {UiPointerDragController} dragController Pointer drag controller.
 */
function startEntryPointerDrag(pointerEvent, itemElement, paneId, state, dragController) {
    const entryPath = itemElement.getAttribute("data-sf-entry-path");
    if (!entryPath) {
        return;
    }
    const paneState = state.panes[paneId];
    const entry = findVisibleEntry(paneState, entryPath);
    if (!entry || entry.trashId !== null) {
        return;
    }
    /** @type {Array<string>} */
    let items;
    if (!paneState.selection.selectedIds.has(entryPath) || paneState.selection.selectedIds.size <= 1) {
        items = [entryPath];
    } else {
        const visibleIds = getVisibleRowIds(paneState);
        items = state.ui.selection.getSelectedIds(paneState.selection, visibleIds).filter((path) => {
            const candidate = findVisibleEntry(paneState, path);
            return Boolean(candidate) && candidate.trashId === null;
        });
    }
    if (items.length === 0) {
        return;
    }
    const canMutateEntries = state.capabilities.canWrite || state.capabilities.canCopy || state.capabilities.canTrash;
    if (!canMutateEntries && !canSessionPinFolders(state, { items, mode: "move", sourceZone: paneId })) {
        return;
    }
    const label = items.length === 1 ? entry.name : `${items.length} items`;

    dragController.beginDrag(pointerEvent, { items, label, sourceElement: itemElement, sourceZone: paneId });
}

/**
 * Runs an empty-space marquee rectangle drag selecting intersecting rows or tiles live.
 * @param {PointerEvent} startEvent Starting pointerdown event.
 * @param {MarqueeSelectionOptions} options Marquee session dependencies.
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

    const scrollContainer = getPaneScrollContainer(refs);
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

    documentObject.addEventListener("pointermove", (moveEvent) => {
        if (activePointerId !== undefined && moveEvent.pointerId !== activePointerId) {
            return;
        }
        if (controller.isInteractionBlocked()) {
            cleanup();
            return;
        }
        const clientX = Number.isFinite(moveEvent.clientX) ? moveEvent.clientX : startX;
        const clientY = Number.isFinite(moveEvent.clientY) ? moveEvent.clientY : startY;
        if (!active && Math.hypot(clientX - startX, clientY - startY) < MARQUEE_THRESHOLD_PX) {
            return;
        }
        if (!active) {
            active = true;
            state.entryMenuEpoch += 1;
        }

        // Batch layout reads before writing marquee overlay styles.
        const containerScrollTop = Number.isFinite(scrollContainer.scrollTop) ? scrollContainer.scrollTop : 0;
        const containerScrollLeft = Number.isFinite(scrollContainer.scrollLeft) ? scrollContainer.scrollLeft : 0;
        const bodyScrollTop = Number.isFinite(refs.body.scrollTop) ? refs.body.scrollTop : 0;
        const bodyScrollLeft = Number.isFinite(refs.body.scrollLeft) ? refs.body.scrollLeft : 0;
        if (containerScrollTop !== cachedScrollTop || containerScrollLeft !== cachedScrollLeft) {
            cachedScrollTop = containerScrollTop;
            cachedScrollLeft = containerScrollLeft;
            cachedItemRects = collectVisibleItemRects(refs.contentHost, scrollClipRect, readBoundingRect);
        }
        const rawBox = computeNormalizedRect(startX, startY, clientX, clientY);
        const clippedBox = clampRectToViewport(rawBox, scrollClipRect);

        refs.marqueeBox.hidden = false;
        refs.marqueeBox.style.left = `${Math.round(rawBox.left - bodyRect.left + bodyScrollLeft)}px`;
        refs.marqueeBox.style.top = `${Math.round(rawBox.top - bodyRect.top + bodyScrollTop)}px`;
        refs.marqueeBox.style.width = `${Math.round(rawBox.width)}px`;
        refs.marqueeBox.style.height = `${Math.round(rawBox.height)}px`;

        state.panes[paneId].pendingFocusPath = null;
        const hitBox = clippedBox ?? { bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0 };
        selectByMarqueeRect(state.panes[paneId].selection, cachedItemRects, hitBox, { additive, baseSelectedIds });
        setTabFocusPath(state.workspace, paneId, state.panes[paneId].selection.cursorId);
        controller.syncSelectionView(paneId);
    }, { signal: marqueeAbort.signal });

    const handleEndEvent = (endEvent) => {
        if (activePointerId !== undefined && endEvent.pointerId !== activePointerId) {
            return;
        }
        cleanup();
    };
    documentObject.addEventListener("pointerup", handleEndEvent, { signal: marqueeAbort.signal });
    documentObject.addEventListener("pointercancel", handleEndEvent, { signal: marqueeAbort.signal });
    documentObject.addEventListener("keydown", (keyEvent) => {
        if (keyEvent.key === "Escape") {
            keyEvent.preventDefault?.();
            keyEvent.stopPropagation?.();
            cleanup();
        }
    }, { capture: true, signal: marqueeAbort.signal });
    const windowTarget = /** @type {{ addEventListener?: Function } | undefined} */ (globalObject);
    if (typeof windowTarget?.addEventListener === "function") {
        windowTarget.addEventListener("blur", cleanup, { signal: marqueeAbort.signal });
    }
}

/**
 * Wires delegated click, middle-click close, contextmenu, and new-tab handlers on one pane tab bar.
 * @param {import("./file_browser_pane_view.js").PaneDomRefs} refs Mounted pane refs.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {AbortSignal} signal Cleanup abort signal.
 */
function bindPaneTabBarListeners(refs, paneId, controller, signal) {
    const { actions } = controller;
    refs.newTabButton?.addEventListener("click", () => {
        if (!controller.isInteractionBlocked()) {
            actions.menuActions.newTab(paneId);
        }
    }, { signal });
    refs.tabList?.addEventListener("click", (event) => {
        if (controller.isInteractionBlocked()) {
            return;
        }
        const target = resolveEventElement(event.target);
        const closeButton = target?.closest?.("[data-sf-tab-close]");
        if (closeButton) {
            event.stopPropagation?.();
            actions.menuActions.closeTab(paneId, closeButton.getAttribute("data-sf-tab-close") ?? "");
            return;
        }
        const tabElement = target?.closest?.("[data-sf-tab-id]");
        const tabId = tabElement?.getAttribute("data-sf-tab-id");
        if (tabId) {
            actions.activateTab(paneId, tabId);
        }
    }, { signal });
    refs.tabList?.addEventListener("auxclick", (event) => {
        const mouseEvent = /** @type {MouseEvent} */ (event);
        if (mouseEvent.button !== 1 || controller.isInteractionBlocked()) {
            return;
        }
        const tabElement = resolveEventElement(event.target)?.closest?.("[data-sf-tab-id]");
        const tabId = tabElement?.getAttribute("data-sf-tab-id");
        if (tabId) {
            mouseEvent.preventDefault?.();
            actions.menuActions.closeTab(paneId, tabId);
        }
    }, { signal });
    refs.tabList?.addEventListener("contextmenu", (event) => {
        const tabElement = resolveEventElement(event.target)?.closest?.("[data-sf-tab-id]");
        const tabId = tabElement?.getAttribute("data-sf-tab-id");
        if (tabId) {
            actions.openTabContextMenu(paneId, tabId, event);
        }
    }, { signal });
}

/** @typedef {{ controller: import("./file_browser_controller.js").FileExplorerController, documentObject: Document, dragController: UiPointerDragController, globalObject?: Record<string, unknown>, paneId: ViewportPaneId, refs: import("./file_browser_pane_view.js").PaneDomRefs, signal: AbortSignal, state: import("./file_browser_state.js").ExplorerRuntimeState }} PaneInteractionOptions */
/** @typedef {{ controller: import("./file_browser_controller.js").FileExplorerController, documentObject: Document, globalObject?: Record<string, unknown>, onMarqueeEnd?: () => void, paneId: ViewportPaneId, refs: import("./file_browser_pane_view.js").PaneDomRefs, signal: AbortSignal, state: import("./file_browser_state.js").ExplorerRuntimeState }} MarqueeSelectionOptions */
