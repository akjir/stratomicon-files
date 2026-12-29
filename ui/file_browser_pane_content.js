// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Indexed pane content renderers (`list`, `grid`), incremental windowed virtualization with
 * persistent `PaneThumbnailScope` reuse, `O(delta)` selection sync, and `O(1)` cursor targeting.
 */

import {
    buildEmptyNote,
    buildGridTile,
    buildListColumnHeader,
    buildListRow,
    consumeItemThumbnailTarget,
    hasActiveSearchQuery,
} from "./file_browser_pane_items.js";
import { EMPTY_STRING_SET } from "./file_browser_ui_helpers.js";
import {
    computeGridColumnCount,
    computePageStepCount,
    createPaneVirtualizer,
    measureContainerDimensions,
    VIRTUALIZE_THRESHOLD,
} from "./file_browser_virtualizer.js";

const GRID_ROW_GAP_PX = 18;
const LIST_ROW_GAP_PX = 1;

/** @type {WeakMap<HTMLElement, PaneContentDomIndex>} */
const PANE_CONTENT_INDEX = new WeakMap();

export { hasActiveSearchQuery };

/**
 * Disposes any active pane virtualizer associated with `host` and clears its DOM index entry.
 * @param {HTMLElement | null | undefined} host Pane content host element.
 */
export function disposePaneVirtualizer(host) {
    const existing = host ? PANE_CONTENT_INDEX.get(host) : null;
    if (!existing) {
        return;
    }
    existing.virtualizer?.dispose();
    existing.virtualizer = null;
    existing.thumbnailScope?.dispose();
    existing.thumbnailScope = null;
    existing.virtualMountedByIndex.clear();
    existing.topSpacer = null;
    existing.bottomSpacer = null;
    PANE_CONTENT_INDEX.delete(host);
}

/**
 * Resolves the mounted row or tile element matching `entryPath` in `O(1)` when indexed,
 * falling back to strict attribute equality when unindexed.
 * @param {PaneDomRefs | null | undefined} refs Mounted pane DOM refs.
 * @param {string | null | undefined} entryPath Entry path identifier.
 * @returns {HTMLElement | null}
 */
export function getPaneEntryElement(refs, entryPath) {
    if (!refs?.contentHost || typeof entryPath !== "string" || entryPath.length === 0) {
        return null;
    }
    const index = getValidContentIndex(refs.contentHost);
    if (index) {
        return index.rowNodesByPath.get(entryPath) ?? null;
    }
    for (const item of refs.contentHost.querySelectorAll("[data-sf-entry-path]")) {
        if (item.getAttribute("data-sf-entry-path") === entryPath) {
            return /** @type {HTMLElement} */ (item);
        }
    }
    return null;
}

/**
 * Resolves the active Grid column count for `refs`, preferring a live Grid virtualizer when mounted.
 * @param {PaneDomRefs | null | undefined} refs Mounted pane DOM refs.
 * @param {StratomiconUiDomApi["readBoundingRect"] | null | undefined} readBoundingRect Bounding-rect helper.
 * @returns {number}
 */
export function getPaneGridColumnCount(refs, readBoundingRect) {
    const index = refs?.contentHost ? getValidContentIndex(refs.contentHost) : null;
    if (index?.virtualizer && index.viewMode === "grid") {
        return index.virtualizer.getColumnsPerRow();
    }
    const dimensions = measureContainerDimensions(refs ? getPaneScrollContainer(refs) : null, readBoundingRect);
    return computeGridColumnCount(dimensions.width);
}

/**
 * Resolves the viewport-scaled `PageUp`/`PageDown` item step count for `refs`.
 * @param {PaneDomRefs | null | undefined} refs Mounted pane DOM refs.
 * @param {"grid" | "list"} viewMode Active pane view mode.
 * @param {StratomiconUiDomApi["readBoundingRect"] | null | undefined} readBoundingRect Bounding-rect helper.
 * @returns {number}
 */
export function getPanePageStepCount(refs, viewMode, readBoundingRect) {
    const index = refs?.contentHost ? getValidContentIndex(refs.contentHost) : null;
    if (index?.virtualizer && (!viewMode || index.viewMode === viewMode)) {
        return index.virtualizer.getPageStepCount();
    }
    const dimensions = measureContainerDimensions(refs ? getPaneScrollContainer(refs) : null, readBoundingRect);
    const columnsPerRow = viewMode === "grid" ? computeGridColumnCount(dimensions.width) : 1;
    return computePageStepCount({ columnsPerRow, viewMode, viewportHeight: dimensions.height });
}

/**
 * Resolves the active vertical scroll container for `refs` in `O(1)`.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @returns {HTMLElement}
 */
export function getPaneScrollContainer(refs) {
    return refs.body;
}

/**
 * Renders the responsive Folio Grid view with SVG folder silhouettes and badged file cards.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @param {HTMLElement} [scrollContainer] Vertical scroll container owning `host`.
 */
export function renderGridView(documentObject, ui, host, model, nowMs, scrollContainer = host) {
    disposePaneVirtualizer(host);
    const gridRoot = ui.dom.createElement(documentObject, "div", {
        attrs: {
            "aria-label": "File grid",
            "aria-multiselectable": "true",
            "data-sf-items-container": "main",
            role: "listbox",
        },
        className: "sf-grid-view",
    });
    const index = createContentDomIndex(gridRoot, "grid", model);
    const spec = { buildItemNode: buildGridTile, itemsContainer: gridRoot, nowMs, rootElement: gridRoot, scrollContainer };
    mountCollectionItems(documentObject, ui, host, index, model, spec);
}

/**
 * Renders the Folio List / Expandable-Tree view with a sticky sortable column header.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @param {HTMLElement} [scrollContainer] Vertical scroll container owning `host`.
 */
export function renderListView(documentObject, ui, host, model, nowMs, scrollContainer = host) {
    disposePaneVirtualizer(host);
    const uiDom = ui.dom;
    const listRoot = uiDom.createElement(documentObject, "div", { className: "sf-list-view" });
    const itemsContainer = uiDom.createElement(documentObject, "div", {
        attrs: {
            "aria-label": "File list",
            "aria-multiselectable": "true",
            "data-sf-items-container": "main",
            role: "listbox",
        },
        className: "sf-list-items",
    });
    listRoot.append(buildListColumnHeader(documentObject, uiDom, model), itemsContainer);
    const index = createContentDomIndex(listRoot, "list", model);
    const spec = { buildItemNode: buildListRow, itemsContainer, nowMs, rootElement: listRoot, scrollContainer };
    mountCollectionItems(documentObject, ui, host, index, model, spec);
}

/**
 * Scrolls the entry matching `cursorId` into view in `O(1)` when indexed, mounting virtualized rows first.
 * @param {PaneDomRefs | null} refs Mounted pane DOM refs.
 * @param {string | null} cursorId Active cursor entry path.
 */
export function scrollPaneCursorIntoView(refs, cursorId) {
    if (!refs || !cursorId) {
        return;
    }
    const index = getValidContentIndex(refs.contentHost);
    if (index) {
        const rowIndex = index.virtualizer ? index.rowIndexByPath.get(cursorId) : undefined;
        if (typeof rowIndex === "number") {
            index.virtualizer?.ensureIndexVisible(rowIndex);
            return;
        }
        const target = index.rowNodesByPath.get(cursorId);
        target?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        return;
    }
    for (const item of refs.contentHost.querySelectorAll("[data-sf-entry-path]")) {
        if (item.getAttribute("data-sf-entry-path") === cursorId) {
            item.scrollIntoView?.({ block: "nearest", inline: "nearest" });
            return;
        }
    }
}

/**
 * Synchronizes selection, cursor, and cut state in place in `O(delta)`.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneSelectionModel} model Selection state snapshot.
 */
export function syncPaneSelectionDom(refs, model) {
    const index = getValidContentIndex(refs.contentHost);
    if (index) {
        syncIndexedSelection(index, model);
    } else {
        syncFallbackSelection(refs.contentHost, model);
    }
}

/**
 * Builds and registers newly entered virtualized rows for `[startIndex, endIndex)`.
 * Appends created nodes into `fragment` when supplied.
 * @param {VirtualSliceContext} sliceContext Active slice render context.
 * @param {number} startIndex Inclusive start row index.
 * @param {number} endIndex Exclusive end row index.
 * @param {DocumentFragment | null} fragment Optional destination fragment.
 */
function buildVirtualRowRange(sliceContext, startIndex, endIndex, fragment) {
    const { buildItemNode, documentObject, index, nowMs, uiDom, visibleRows, windowModel } = sliceContext;
    for (let rowIndex = startIndex; rowIndex < endIndex; rowIndex += 1) {
        const row = visibleRows[rowIndex];
        const itemNode = buildItemNode(documentObject, uiDom, row, windowModel, nowMs, index.thumbnailScope);
        index.virtualMountedByIndex.set(rowIndex, itemNode);
        registerIndexedRowNode(index, row.entry.path, itemNode, windowModel);
        fragment?.appendChild(itemNode);
    }
}

/**
 * Creates a fresh monomorphic DOM index record for one rendered pane content tree.
 * @param {HTMLElement} rootChild Mounted view root element inside `contentHost`.
 * @param {"grid" | "list"} viewMode Active rendered view mode.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {PaneContentDomIndex}
 */
function createContentDomIndex(rootChild, viewMode, model) {
    return {
        bottomSpacer: null,
        cursorNode: null,
        cutNodes: new Set(),
        liveSelection: {
            cursorId: model.cursorId ?? null,
            cutPaths: model.cutPaths ?? EMPTY_STRING_SET,
            selectedIds: model.selectedIds ?? EMPTY_STRING_SET,
        },
        rootChild,
        rowIndexByPath: new Map(),
        rowNodesByPath: new Map(),
        selectedNodes: new Set(),
        thumbnailScope: null,
        topSpacer: null,
        viewMode,
        virtualEndIndex: 0,
        virtualMountedByIndex: new Map(),
        virtualStartIndex: 0,
        virtualizer: null,
    };
}

/**
 * Creates a fresh `PaneThumbnailScope` when `model.thumbnailService` supports thumbnails.
 * @param {Document} documentObject DOM document factory.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {HTMLElement | null} scrollContainer Active vertical scroll container.
 * @returns {PaneThumbnailScope | null}
 */
function createPaneThumbnailScopeForSpec(documentObject, model, scrollContainer) {
    if (!model.thumbnailService?.hasThumbnails) {
        return null;
    }
    return model.thumbnailService.createPaneScope({
        documentObject,
        globalObject: model.globalObject,
        scrollContainer,
    });
}

/**
 * Creates one reusable virtual spacer element marked with `markerAttribute`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {string} markerAttribute Spacer data attribute name.
 * @returns {HTMLElement}
 */
function createVirtualSpacer(documentObject, uiDom, markerAttribute) {
    return uiDom.createElement(documentObject, "div", {
        attrs: { "aria-hidden": "true", [markerAttribute]: "true" },
        className: "sf-virtual-spacer",
    });
}

/**
 * Detaches one exited row's thumbnail slot when the active `PaneThumbnailScope` supports `unregisterSlot`.
 * @param {PaneThumbnailScope | null} thumbnailScope Active pane thumbnail scope.
 * @param {Element | null} observeTarget Registered thumbnail target element.
 */
function detachExitedThumbnailSlot(thumbnailScope, observeTarget) {
    if (!thumbnailScope || !observeTarget) {
        return;
    }
    const detachableScope = /** @type {PaneThumbnailScope & { unregisterSlot?: (target: Element) => void }} */ (
        thumbnailScope
    );
    if (typeof detachableScope.unregisterSlot === "function") {
        detachableScope.unregisterSlot(observeTarget);
    }
}

/**
 * Returns the cached `PaneContentDomIndex` for `host` if attached, disposing orphaned virtualizers.
 * @param {HTMLElement} host Pane content host element.
 * @returns {PaneContentDomIndex | null}
 */
function getValidContentIndex(host) {
    const index = PANE_CONTENT_INDEX.get(host);
    if (!index) {
        return null;
    }
    if (index.rootChild === null || index.rootChild.parentNode !== host) {
        disposePaneVirtualizer(host);
        return null;
    }
    return index;
}

/**
 * Builds a fragment for `[startIndex, endIndex)` and inserts it before `anchor` when attached.
 * @param {VirtualSliceContext} sliceContext Active slice render context.
 * @param {number} startIndex Inclusive start row index.
 * @param {number} endIndex Exclusive end row index.
 * @param {Node | null} anchor Optional reference child inside `itemsContainer`.
 */
function insertVirtualRangeBefore(sliceContext, startIndex, endIndex, anchor) {
    if (startIndex >= endIndex) {
        return;
    }
    const fragment = sliceContext.documentObject.createDocumentFragment();
    buildVirtualRowRange(sliceContext, startIndex, endIndex, fragment);
    if (anchor && anchor.parentNode === sliceContext.itemsContainer) {
        sliceContext.itemsContainer.insertBefore(fragment, anchor);
    } else {
        sliceContext.itemsContainer.appendChild(fragment);
    }
}

/**
 * Mounts `spec.rootElement` into `host`, rendering directly below `VIRTUALIZE_THRESHOLD` or virtualizing above it.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {PaneContentDomIndex} index Fresh pane content index.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {PaneCollectionMountSpec} spec Collection mount targets and row builder.
 */
function mountCollectionItems(documentObject, ui, host, index, model, spec) {
    const { buildItemNode, itemsContainer, nowMs, rootElement } = spec;
    const visibleRows = model.visibleRows;
    if (visibleRows.length === 0) {
        itemsContainer.appendChild(buildEmptyNote(documentObject, ui, model));
        host.replaceChildren(rootElement);
        PANE_CONTENT_INDEX.set(host, index);
        return;
    }
    if (visibleRows.length <= VIRTUALIZE_THRESHOLD) {
        const thumbnailScope = createPaneThumbnailScopeForSpec(documentObject, model, spec.scrollContainer);
        index.thumbnailScope = thumbnailScope;
        const fragment = documentObject.createDocumentFragment();
        for (let rowIndex = 0; rowIndex < visibleRows.length; rowIndex += 1) {
            const row = visibleRows[rowIndex];
            const itemNode = buildItemNode(documentObject, ui.dom, row, model, nowMs, thumbnailScope);
            index.rowIndexByPath.set(row.entry.path, rowIndex);
            registerIndexedRowNode(index, row.entry.path, itemNode, model);
            fragment.appendChild(itemNode);
        }
        itemsContainer.appendChild(fragment);
        host.replaceChildren(rootElement);
        PANE_CONTENT_INDEX.set(host, index);
        thumbnailScope?.observeAll();
        return;
    }
    mountVirtualizedCollection(documentObject, ui, host, index, model, spec);
}

/**
 * Mounts a virtualized collection in a single pass with one persistent `PaneThumbnailScope`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {PaneContentDomIndex} index Fresh pane content index.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {PaneCollectionMountSpec} spec Collection mount targets and row builder.
 */
function mountVirtualizedCollection(documentObject, ui, host, index, model, spec) {
    const { buildItemNode, itemsContainer, nowMs, rootElement, scrollContainer } = spec;
    const visibleRows = model.visibleRows;
    for (let rowIndex = 0; rowIndex < visibleRows.length; rowIndex += 1) {
        index.rowIndexByPath.set(visibleRows[rowIndex].entry.path, rowIndex);
    }
    index.thumbnailScope = createPaneThumbnailScopeForSpec(documentObject, model, scrollContainer);
    let mounted = false;
    const virtualizer = createPaneVirtualizer({
        globalObject: model.globalObject,
        onRenderWindow(windowState) {
            if (mounted && getValidContentIndex(host) !== index) {
                virtualizer.dispose();
                return;
            }
            const sliceContext = {
                buildItemNode,
                documentObject,
                index,
                itemsContainer,
                nowMs,
                uiDom: ui.dom,
                visibleRows,
                windowModel: { ...model, ...index.liveSelection },
            };
            renderVirtualWindowSlice(sliceContext, windowState);
        },
        readBoundingRect: ui.dom.readBoundingRect,
        scrollContainer,
        totalCount: visibleRows.length,
        viewMode: index.viewMode,
    });
    index.virtualizer = virtualizer;
    virtualizer.updateWindow(true);
    host.replaceChildren(rootElement);
    PANE_CONTENT_INDEX.set(host, index);
    mounted = true;
    index.thumbnailScope?.observeAll();
}

/**
 * Fallback virtual slice patcher for minimal test DOMs lacking `Node.prototype.insertBefore`.
 * Reuses all surviving row DOM instances and spacer elements without recreating them.
 * @param {VirtualSliceContext} sliceContext Active slice render context.
 * @param {VirtualWindowState} windowState Active virtual window geometry.
 * @param {VirtualSliceBounds} bounds Overlap and entered range bounds.
 */
function patchVirtualSliceFallback(sliceContext, windowState, bounds) {
    const { index, itemsContainer } = sliceContext;
    if (!bounds.hasOverlap) {
        buildVirtualRowRange(sliceContext, bounds.nextStart, bounds.nextEnd, null);
    } else {
        buildVirtualRowRange(sliceContext, bounds.nextStart, bounds.overlapStart, null);
        buildVirtualRowRange(sliceContext, bounds.overlapEnd, bounds.nextEnd, null);
    }
    /** @type {Array<HTMLElement>} */
    const orderedNodes = [];
    if (windowState.topSpacerPx > 0 && index.topSpacer) {
        orderedNodes.push(index.topSpacer);
    }
    for (let rowIndex = bounds.nextStart; rowIndex < bounds.nextEnd; rowIndex += 1) {
        const node = index.virtualMountedByIndex.get(rowIndex);
        if (node) {
            orderedNodes.push(node);
        }
    }
    if (windowState.bottomSpacerPx > 0 && index.bottomSpacer) {
        orderedNodes.push(index.bottomSpacer);
    }
    itemsContainer.replaceChildren(...orderedNodes);
}

/**
 * Applies an incremental virtual window diff in place using `insertBefore` / `remove` / `appendChild`.
 * Never disconnects surviving DOM nodes across overlapping slices.
 * @param {VirtualSliceContext} sliceContext Active slice render context.
 * @param {VirtualWindowState} windowState Active virtual window geometry.
 * @param {VirtualSliceBounds} bounds Overlap and entered range bounds.
 */
function patchVirtualSliceInPlace(sliceContext, windowState, bounds) {
    const { index, itemsContainer } = sliceContext;
    if (windowState.topSpacerPx > 0 && index.topSpacer && index.topSpacer.parentNode !== itemsContainer) {
        itemsContainer.insertBefore(index.topSpacer, itemsContainer.firstChild ?? null);
    }
    const bottomAnchor =
        index.bottomSpacer && index.bottomSpacer.parentNode === itemsContainer ? index.bottomSpacer : null;
    if (!bounds.hasOverlap) {
        insertVirtualRangeBefore(sliceContext, bounds.nextStart, bounds.nextEnd, bottomAnchor);
    } else {
        const firstSurviving = index.virtualMountedByIndex.get(bounds.overlapStart) ?? null;
        insertVirtualRangeBefore(sliceContext, bounds.nextStart, bounds.overlapStart, firstSurviving ?? bottomAnchor);
        insertVirtualRangeBefore(sliceContext, bounds.overlapEnd, bounds.nextEnd, bottomAnchor);
    }
    if (windowState.bottomSpacerPx > 0 && index.bottomSpacer && index.bottomSpacer.parentNode !== itemsContainer) {
        itemsContainer.appendChild(index.bottomSpacer);
    }
}

/**
 * Records a rendered entry node in `index` for `O(1)` lookup and `O(delta)` selection updates.
 * @param {PaneContentDomIndex} index Target pane DOM index.
 * @param {string} entryPath Entry path identifier.
 * @param {HTMLElement} node Rendered row or tile DOM element.
 * @param {PaneRenderModel} model Pane state snapshot.
 */
function registerIndexedRowNode(index, entryPath, node, model) {
    index.rowNodesByPath.set(entryPath, node);
    if (model.selectedIds.has(entryPath)) {
        index.selectedNodes.add(node);
    }
    if (model.cursorId === entryPath) {
        index.cursorNode = node;
    }
    if (model.cutPaths.has(entryPath)) {
        index.cutNodes.add(node);
    }
}

/**
 * Incrementally diffs one virtualized `[startIndex, endIndex)` slice within one persistent
 * `PaneThumbnailScope`, reusing surviving rows, thumbnail slots, and spacer nodes in `O(delta)`.
 * @param {VirtualSliceContext} sliceContext Active slice render context.
 * @param {VirtualWindowState} windowState Active virtual window geometry.
 */
function renderVirtualWindowSlice(sliceContext, windowState) {
    const { documentObject, index, itemsContainer, uiDom, visibleRows } = sliceContext;
    const nextEnd = Math.min(visibleRows.length, windowState.endIndex);
    const nextStart = Math.min(nextEnd, windowState.startIndex);
    const prevStart = index.virtualStartIndex;
    const prevEnd = index.virtualEndIndex;
    const overlapStart = Math.max(prevStart, nextStart);
    const overlapEnd = Math.min(prevEnd, nextEnd);
    const hasOverlap = overlapStart < overlapEnd;

    if (!hasOverlap) {
        unmountVirtualRowRange(index, visibleRows, prevStart, prevEnd);
    } else {
        unmountVirtualRowRange(index, visibleRows, prevStart, overlapStart);
        unmountVirtualRowRange(index, visibleRows, overlapEnd, prevEnd);
    }

    const rowGapPx = index.viewMode === "grid" ? GRID_ROW_GAP_PX : LIST_ROW_GAP_PX;
    syncVirtualSpacers(documentObject, uiDom, itemsContainer, index, windowState, rowGapPx);

    const bounds = { hasOverlap, nextEnd, nextStart, overlapEnd, overlapStart };
    if (typeof itemsContainer.insertBefore === "function") {
        patchVirtualSliceInPlace(sliceContext, windowState, bounds);
    } else {
        patchVirtualSliceFallback(sliceContext, windowState, bounds);
    }
    index.virtualStartIndex = nextStart;
    index.virtualEndIndex = nextEnd;
}

/**
 * Fallback full scan for externally populated `contentHost` trees without a `WeakMap` index.
 * @param {HTMLElement} host Pane content host element.
 * @param {PaneSelectionModel} model Selection state snapshot.
 */
function syncFallbackSelection(host, model) {
    const selectedIds = model.selectedIds ?? EMPTY_STRING_SET;
    const cutPaths = model.cutPaths ?? EMPTY_STRING_SET;
    for (const item of host.querySelectorAll("[data-sf-entry-path]")) {
        const entryPath = item.getAttribute("data-sf-entry-path");
        const isSelected = entryPath !== null && selectedIds.has(entryPath);
        item.classList.toggle("sf-item-selected", isSelected);
        item.classList.toggle("sf-item-cursor", entryPath !== null && model.cursorId === entryPath);
        item.classList.toggle("sf-item-cut", entryPath !== null && cutPaths.has(entryPath));
        item.setAttribute("aria-selected", String(isSelected));
    }
}

/**
 * Synchronizes one tracked DOM node set (`sf-item-selected` or `sf-item-cut`) in `O(delta)`.
 * @param {Set<HTMLElement>} trackedNodes Previously active nodes.
 * @param {ReadonlySet<string>} targetPaths Next active entry paths.
 * @param {Map<string, HTMLElement>} rowNodesByPath Indexed row nodes by path.
 * @param {string} className CSS class to toggle.
 * @param {boolean} syncAriaSelected Whether to synchronize `aria-selected`.
 */
function syncIndexedClassSet(trackedNodes, targetPaths, rowNodesByPath, className, syncAriaSelected) {
    for (const previousNode of trackedNodes) {
        const entryPath = previousNode.getAttribute("data-sf-entry-path");
        if (entryPath !== null && targetPaths.has(entryPath)) {
            continue;
        }
        previousNode.classList.toggle(className, false);
        if (syncAriaSelected) {
            previousNode.setAttribute("aria-selected", "false");
        }
        trackedNodes.delete(previousNode);
    }
    const activateNode = (node) => {
        node.classList.toggle(className, true);
        if (syncAriaSelected) {
            node.setAttribute("aria-selected", "true");
        }
        trackedNodes.add(node);
    };
    if (targetPaths.size > rowNodesByPath.size) {
        for (const [entryPath, nextNode] of rowNodesByPath) {
            if (targetPaths.has(entryPath) && !trackedNodes.has(nextNode)) {
                activateNode(nextNode);
            }
        }
        return;
    }
    for (const nextPath of targetPaths) {
        const nextNode = rowNodesByPath.get(nextPath);
        if (nextNode && !trackedNodes.has(nextNode)) {
            activateNode(nextNode);
        }
    }
}

/**
 * Updates live selection state and mounted selection/cut/cursor DOM classes incrementally via `WeakMap` index.
 * @param {PaneContentDomIndex} index Cached pane content index.
 * @param {PaneSelectionModel} model Selection state snapshot.
 */
function syncIndexedSelection(index, model) {
    const selectedIds = model.selectedIds ?? EMPTY_STRING_SET;
    const cutPaths = model.cutPaths ?? EMPTY_STRING_SET;
    index.liveSelection.cursorId = model.cursorId ?? null;
    index.liveSelection.cutPaths = cutPaths;
    index.liveSelection.selectedIds = selectedIds;

    syncIndexedClassSet(index.selectedNodes, selectedIds, index.rowNodesByPath, "sf-item-selected", true);
    syncIndexedClassSet(index.cutNodes, cutPaths, index.rowNodesByPath, "sf-item-cut", false);

    const nextCursorNode = model.cursorId !== null ? (index.rowNodesByPath.get(model.cursorId) ?? null) : null;
    if (index.cursorNode !== nextCursorNode) {
        index.cursorNode?.classList.toggle("sf-item-cursor", false);
        nextCursorNode?.classList.toggle("sf-item-cursor", true);
        index.cursorNode = nextCursorNode;
    }
}

/**
 * Creates, updates height in place, or detaches reusable top and bottom virtual spacers.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLElement} itemsContainer Destination listbox element.
 * @param {PaneContentDomIndex} index Active pane DOM index.
 * @param {VirtualWindowState} windowState Active virtual window geometry.
 * @param {number} rowGapPx CSS row gap subtracted from spacer height.
 */
function syncVirtualSpacers(documentObject, uiDom, itemsContainer, index, windowState, rowGapPx) {
    if (windowState.topSpacerPx > 0) {
        index.topSpacer ??= createVirtualSpacer(documentObject, uiDom, "data-sf-virtual-top");
        const nextTopHeight = `${Math.max(0, windowState.topSpacerPx - rowGapPx)}px`;
        if (index.topSpacer.style.height !== nextTopHeight) {
            index.topSpacer.style.height = nextTopHeight;
        }
    } else if (index.topSpacer && index.topSpacer.parentNode === itemsContainer) {
        index.topSpacer.remove();
    }

    if (windowState.bottomSpacerPx > 0) {
        index.bottomSpacer ??= createVirtualSpacer(documentObject, uiDom, "data-sf-virtual-bottom");
        const nextBottomHeight = `${Math.max(0, windowState.bottomSpacerPx - rowGapPx)}px`;
        if (index.bottomSpacer.style.height !== nextBottomHeight) {
            index.bottomSpacer.style.height = nextBottomHeight;
        }
    } else if (index.bottomSpacer && index.bottomSpacer.parentNode === itemsContainer) {
        index.bottomSpacer.remove();
    }
}

/**
 * Unmounts exited virtualized rows in `[startIndex, endIndex)` and synchronizes index maps and thumbnail slots.
 * @param {PaneContentDomIndex} index Active pane DOM index.
 * @param {ReadonlyArray<VisiblePaneRow>} visibleRows Visible row list.
 * @param {number} startIndex Inclusive exited start index.
 * @param {number} endIndex Exclusive exited end index.
 */
function unmountVirtualRowRange(index, visibleRows, startIndex, endIndex) {
    for (let rowIndex = startIndex; rowIndex < endIndex; rowIndex += 1) {
        const node = index.virtualMountedByIndex.get(rowIndex);
        if (!node) {
            continue;
        }
        index.virtualMountedByIndex.delete(rowIndex);
        const entryPath = visibleRows[rowIndex]?.entry.path;
        if (entryPath !== undefined && index.rowNodesByPath.get(entryPath) === node) {
            index.rowNodesByPath.delete(entryPath);
        }
        index.selectedNodes.delete(node);
        index.cutNodes.delete(node);
        if (index.cursorNode === node) {
            index.cursorNode = null;
        }
        detachExitedThumbnailSlot(index.thumbnailScope, consumeItemThumbnailTarget(node));
        node.remove();
    }
}

/** @typedef {import("./file_browser_pane_view.js").PaneDomRefs} PaneDomRefs */
/** @typedef {import("./file_browser_pane_view.js").PaneRenderModel} PaneRenderModel */
/** @typedef {import("./file_browser_pane_view.js").PaneSelectionModel} PaneSelectionModel */
/** @typedef {import("./file_browser_pane_view.js").VisiblePaneRow} VisiblePaneRow */
/** @typedef {import("./file_browser_thumbnails.js").PaneThumbnailScope} PaneThumbnailScope */
/** @typedef {import("./file_browser_virtualizer.js").PaneVirtualizerController} PaneVirtualizerController */
/** @typedef {import("./file_browser_virtualizer.js").VirtualWindowState} VirtualWindowState */
/** @typedef {{ buildItemNode: PaneItemNodeBuilder, itemsContainer: HTMLElement, nowMs: number, rootElement: HTMLElement, scrollContainer: HTMLElement }} PaneCollectionMountSpec */
/** @typedef {(documentObject: Document, uiDom: Readonly<StratomiconUiDomApi>, row: VisiblePaneRow, model: PaneRenderModel, nowMs: number, thumbnailScope: PaneThumbnailScope | null) => HTMLElement} PaneItemNodeBuilder */
/**
 * @typedef {{
 *   hasOverlap: boolean,
 *   nextEnd: number,
 *   nextStart: number,
 *   overlapEnd: number,
 *   overlapStart: number,
 * }} VirtualSliceBounds
 */
/**
 * @typedef {{
 *   buildItemNode: PaneItemNodeBuilder,
 *   documentObject: Document,
 *   index: PaneContentDomIndex,
 *   itemsContainer: HTMLElement,
 *   nowMs: number,
 *   uiDom: Readonly<StratomiconUiDomApi>,
 *   visibleRows: ReadonlyArray<VisiblePaneRow>,
 *   windowModel: PaneRenderModel,
 * }} VirtualSliceContext
 */
/**
 * @typedef {{
 *   bottomSpacer: HTMLElement | null,
 *   cursorNode: HTMLElement | null,
 *   cutNodes: Set<HTMLElement>,
 *   liveSelection: { cursorId: string | null, cutPaths: ReadonlySet<string>, selectedIds: ReadonlySet<string> },
 *   rootChild: HTMLElement | null,
 *   rowIndexByPath: Map<string, number>,
 *   rowNodesByPath: Map<string, HTMLElement>,
 *   selectedNodes: Set<HTMLElement>,
 *   thumbnailScope: PaneThumbnailScope | null,
 *   topSpacer: HTMLElement | null,
 *   viewMode: "grid" | "list",
 *   virtualEndIndex: number,
 *   virtualMountedByIndex: Map<number, HTMLElement>,
 *   virtualStartIndex: number,
 *   virtualizer: PaneVirtualizerController | null,
 * }} PaneContentDomIndex
 */
