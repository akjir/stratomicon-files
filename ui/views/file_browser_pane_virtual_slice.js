// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Incremental `O(delta)` virtualized window slice patching, reusable spacer management,
 * batched post-mount thumbnail observation, and slot detachment helpers extracted from
 * `file_browser_pane_content.js`.
 */

import { consumeItemThumbnailTarget, resolveParsedSearchQuery } from "./file_browser_pane_items.js";

const GRID_ROW_GAP_PX = 18;
const LIST_ROW_GAP_PX = 1;

/**
 * Detaches one exited row's thumbnail slot when the active `PaneThumbnailScope` supports `unregisterSlot`.
 * @param {import("../ops/file_browser_thumbnails.js").PaneThumbnailScope | null} thumbnailScope Active pane thumbnail scope.
 * @param {Element | null} observeTarget Registered thumbnail target element.
 */
export function detachExitedThumbnailSlot(thumbnailScope, observeTarget) {
    if (!thumbnailScope || !observeTarget) {
        return;
    }
    const detachableScope = /** @type {import("../ops/file_browser_thumbnails.js").PaneThumbnailScope & { unregisterSlot?: (target: Element) => void }} */ (
        thumbnailScope
    );
    if (typeof detachableScope.unregisterSlot === "function") {
        detachableScope.unregisterSlot(observeTarget);
    }
}

/**
 * Records a rendered entry node in `index` for `O(1)` lookup and `O(delta)` selection updates.
 * @param {import("./file_browser_pane_content.js").PaneContentDomIndex} index Target pane DOM index.
 * @param {string} entryPath Entry path identifier.
 * @param {HTMLElement} node Rendered row or tile DOM element.
 * @param {import("./file_browser_pane_view.js").PaneRenderModel} model Pane state snapshot.
 */
export function registerIndexedRowNode(index, entryPath, node, model) {
    index.rowNodesByPath.set(entryPath, node);
    if (model.selectedIds.has(entryPath)) {
        index.selectedNodes.set(entryPath, node);
    }
    if (model.cursorId === entryPath) {
        index.cursorNode = node;
    }
    if (model.cutPaths.has(entryPath)) {
        index.cutNodes.set(entryPath, node);
    }
}

/**
 * Incrementally diffs one virtualized `[startIndex, endIndex)` slice within one persistent
 * `PaneThumbnailScope`, reusing surviving rows, thumbnail slots, and spacer nodes in `O(delta)`
 * while deferring `IntersectionObserver.observe` until strictly after fragment attachment.
 * @param {VirtualSliceContext} sliceContext Active slice render context.
 * @param {import("../domain/file_browser_virtualizer.js").VirtualWindowState} windowState Active virtual window geometry.
 */
export function renderVirtualWindowSlice(sliceContext, windowState) {
    const { documentObject, index, itemsContainer, visibleRows } = sliceContext;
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
    syncVirtualSpacers(documentObject, itemsContainer, index, windowState, rowGapPx);

    const parsedSearchQuery = resolveParsedSearchQuery(sliceContext.windowModel.searchQuery);
    const bounds = { hasOverlap, nextEnd, nextStart, overlapEnd, overlapStart };
    const thumbnailScope = index.thumbnailScope;
    thumbnailScope?.beginBatch?.();
    try {
        if (typeof itemsContainer.insertBefore === "function") {
            patchVirtualSliceInPlace(sliceContext, windowState, bounds, parsedSearchQuery);
        } else {
            patchVirtualSliceFallback(sliceContext, windowState, bounds, parsedSearchQuery);
        }
    } finally {
        thumbnailScope?.flushBatch?.();
    }
    index.virtualStartIndex = nextStart;
    index.virtualEndIndex = nextEnd;
}

/**
 * Unmounts every currently mounted virtualized row node on `index` regardless of prior row-list mutations,
 * detaching all thumbnail slots and removing DOM nodes cleanly.
 * @param {import("./file_browser_pane_content.js").PaneContentDomIndex} index Active pane DOM index.
 */
export function unmountAllVirtualRows(index) {
    for (const node of index.virtualMountedByIndex.values()) {
        detachExitedThumbnailSlot(index.thumbnailScope, consumeItemThumbnailTarget(node));
        node.remove();
    }
    index.virtualMountedByIndex.clear();
}

/**
 * Builds and registers newly entered virtualized rows for `[startIndex, endIndex)`.
 * Appends created nodes into `fragment` when supplied.
 * @param {VirtualSliceContext} sliceContext Active slice render context.
 * @param {number} startIndex Inclusive start row index.
 * @param {number} endIndex Exclusive end row index.
 * @param {DocumentFragment | null} fragment Optional destination fragment.
 * @param {import("../domain/file_browser_sort.js").ParsedSearchQuery | null} parsedSearchQuery Pre-parsed search query.
 */
function buildVirtualRowRange(sliceContext, startIndex, endIndex, fragment, parsedSearchQuery) {
    const { buildItemNode, documentObject, index, nowMs, uiDom, visibleRows, windowModel } = sliceContext;
    for (let rowIndex = startIndex; rowIndex < endIndex; rowIndex += 1) {
        const row = visibleRows[rowIndex];
        const itemNode = buildItemNode(
            documentObject,
            uiDom,
            row,
            windowModel,
            nowMs,
            index.thumbnailScope,
            parsedSearchQuery
        );
        index.virtualMountedByIndex.set(rowIndex, itemNode);
        registerIndexedRowNode(index, row.entry.path, itemNode, windowModel);
        fragment?.appendChild(itemNode);
    }
}

/**
 * Creates one reusable virtual spacer element marked with `markerAttribute`.
 * @param {Document} documentObject DOM document factory.
 * @param {string} markerAttribute Spacer data attribute name.
 * @returns {HTMLElement}
 */
function createVirtualSpacer(documentObject, markerAttribute) {
    const spacer = documentObject.createElement("div");
    spacer.className = "sf-virtual-spacer";
    spacer.setAttribute("aria-hidden", "true");
    spacer.setAttribute(markerAttribute, "true");
    return spacer;
}

/**
 * Builds a fragment for `[startIndex, endIndex)` and inserts it before `anchor` when attached.
 * @param {VirtualSliceContext} sliceContext Active slice render context.
 * @param {number} startIndex Inclusive start row index.
 * @param {number} endIndex Exclusive end row index.
 * @param {Node | null} anchor Optional reference child inside `itemsContainer`.
 * @param {import("../domain/file_browser_sort.js").ParsedSearchQuery | null} parsedSearchQuery Pre-parsed search query.
 */
function insertVirtualRangeBefore(sliceContext, startIndex, endIndex, anchor, parsedSearchQuery) {
    if (startIndex >= endIndex) {
        return;
    }
    const fragment = sliceContext.documentObject.createDocumentFragment();
    buildVirtualRowRange(sliceContext, startIndex, endIndex, fragment, parsedSearchQuery);
    if (anchor && anchor.parentNode === sliceContext.itemsContainer) {
        sliceContext.itemsContainer.insertBefore(fragment, anchor);
    } else {
        sliceContext.itemsContainer.appendChild(fragment);
    }
}

/**
 * Fallback virtual slice patcher for minimal test DOMs lacking `Node.prototype.insertBefore`.
 * Reuses all surviving row DOM instances and spacer elements without recreating them.
 * @param {VirtualSliceContext} sliceContext Active slice render context.
 * @param {import("../domain/file_browser_virtualizer.js").VirtualWindowState} windowState Active virtual window geometry.
 * @param {VirtualSliceBounds} bounds Overlap and entered range bounds.
 * @param {import("../domain/file_browser_sort.js").ParsedSearchQuery | null} parsedSearchQuery Pre-parsed search query.
 */
function patchVirtualSliceFallback(sliceContext, windowState, bounds, parsedSearchQuery) {
    const { index, itemsContainer } = sliceContext;
    if (!bounds.hasOverlap) {
        buildVirtualRowRange(sliceContext, bounds.nextStart, bounds.nextEnd, null, parsedSearchQuery);
    } else {
        buildVirtualRowRange(sliceContext, bounds.nextStart, bounds.overlapStart, null, parsedSearchQuery);
        buildVirtualRowRange(sliceContext, bounds.overlapEnd, bounds.nextEnd, null, parsedSearchQuery);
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
 * @param {import("../domain/file_browser_virtualizer.js").VirtualWindowState} windowState Active virtual window geometry.
 * @param {VirtualSliceBounds} bounds Overlap and entered range bounds.
 * @param {import("../domain/file_browser_sort.js").ParsedSearchQuery | null} parsedSearchQuery Pre-parsed search query.
 */
function patchVirtualSliceInPlace(sliceContext, windowState, bounds, parsedSearchQuery) {
    const { index, itemsContainer } = sliceContext;
    if (windowState.topSpacerPx > 0 && index.topSpacer && index.topSpacer.parentNode !== itemsContainer) {
        itemsContainer.insertBefore(index.topSpacer, itemsContainer.firstChild ?? null);
    }
    const bottomAnchor =
        index.bottomSpacer && index.bottomSpacer.parentNode === itemsContainer ? index.bottomSpacer : null;
    if (!bounds.hasOverlap) {
        insertVirtualRangeBefore(sliceContext, bounds.nextStart, bounds.nextEnd, bottomAnchor, parsedSearchQuery);
    } else {
        const firstSurviving = index.virtualMountedByIndex.get(bounds.overlapStart) ?? null;
        insertVirtualRangeBefore(
            sliceContext,
            bounds.nextStart,
            bounds.overlapStart,
            firstSurviving ?? bottomAnchor,
            parsedSearchQuery
        );
        insertVirtualRangeBefore(sliceContext, bounds.overlapEnd, bounds.nextEnd, bottomAnchor, parsedSearchQuery);
    }
    if (windowState.bottomSpacerPx > 0 && index.bottomSpacer && index.bottomSpacer.parentNode !== itemsContainer) {
        itemsContainer.appendChild(index.bottomSpacer);
    }
}

/**
 * Creates, updates height in place, or detaches reusable top and bottom virtual spacers.
 * @param {Document} documentObject DOM document factory.
 * @param {HTMLElement} itemsContainer Destination listbox element.
 * @param {import("./file_browser_pane_content.js").PaneContentDomIndex} index Active pane DOM index.
 * @param {import("../domain/file_browser_virtualizer.js").VirtualWindowState} windowState Active virtual window geometry.
 * @param {number} rowGapPx CSS row gap subtracted from spacer height.
 */
function syncVirtualSpacers(documentObject, itemsContainer, index, windowState, rowGapPx) {
    if (windowState.topSpacerPx > 0) {
        index.topSpacer ??= createVirtualSpacer(documentObject, "data-sf-virtual-top");
        const nextTopHeight = `${Math.max(0, windowState.topSpacerPx - rowGapPx)}px`;
        if (index.topSpacer.style.height !== nextTopHeight) {
            index.topSpacer.style.height = nextTopHeight;
        }
    } else if (index.topSpacer && index.topSpacer.parentNode === itemsContainer) {
        index.topSpacer.remove();
    }

    if (windowState.bottomSpacerPx > 0) {
        index.bottomSpacer ??= createVirtualSpacer(documentObject, "data-sf-virtual-bottom");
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
 * @param {import("./file_browser_pane_content.js").PaneContentDomIndex} index Active pane DOM index.
 * @param {ReadonlyArray<import("./file_browser_pane_view.js").VisiblePaneRow>} visibleRows Visible row list.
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
        if (entryPath !== undefined) {
            if (index.rowNodesByPath.get(entryPath) === node) {
                index.rowNodesByPath.delete(entryPath);
            }
            if (index.selectedNodes.get(entryPath) === node) {
                index.selectedNodes.delete(entryPath);
            }
            if (index.cutNodes.get(entryPath) === node) {
                index.cutNodes.delete(entryPath);
            }
        }
        if (index.cursorNode === node) {
            index.cursorNode = null;
        }
        detachExitedThumbnailSlot(index.thumbnailScope, consumeItemThumbnailTarget(node));
        node.remove();
    }
}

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
 *   buildItemNode: import("./file_browser_pane_content.js").PaneItemNodeBuilder,
 *   documentObject: Document,
 *   index: import("./file_browser_pane_content.js").PaneContentDomIndex,
 *   itemsContainer: HTMLElement,
 *   nowMs: number,
 *   uiDom: Readonly<StratomiconUiDomApi>,
 *   visibleRows: ReadonlyArray<import("./file_browser_pane_view.js").VisiblePaneRow>,
 *   windowModel: import("./file_browser_pane_view.js").PaneRenderModel,
 * }} VirtualSliceContext
 */
