// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Indexed pane content renderers (`list`, `grid`), incremental windowed virtualization with
 * persistent `PaneThumbnailScope` reuse, `O(delta)` selection sync, and `O(1)` cursor targeting.
 */

import { EMPTY_STRING_SET } from "../domain/file_browser_ui_helpers.js";
import {
    computeGridColumnCount,
    computePageStepCount,
    createPaneVirtualizer,
    measureContainerDimensions,
    VIRTUALIZE_THRESHOLD,
} from "../domain/file_browser_virtualizer.js";
import {
    buildEmptyNote,
    buildGridTile,
    buildListColumnHeader,
    buildListRow,
} from "./file_browser_pane_items.js";
import {
    registerIndexedRowNode,
    renderVirtualWindowSlice,
    unmountAllVirtualRows,
} from "./file_browser_pane_virtual_slice.js";

/** @type {WeakMap<HTMLElement, PaneContentDomIndex>} */
const PANE_CONTENT_INDEX = new WeakMap();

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
    if (tryReuseVirtualizedView(documentObject, ui, host, "grid", model, nowMs, scrollContainer)) {
        return;
    }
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
    const index = createContentDomIndex(gridRoot, "grid", model, gridRoot, null, scrollContainer, nowMs);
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
    if (tryReuseVirtualizedView(documentObject, ui, host, "list", model, nowMs, scrollContainer)) {
        return;
    }
    disposePaneVirtualizer(host);
    const uiDom = ui.dom;
    const listRoot = uiDom.createElement(documentObject, "div", { className: "sf-list-view" });
    const listHeader = buildListColumnHeader(documentObject, uiDom, model);
    const itemsContainer = uiDom.createElement(documentObject, "div", {
        attrs: {
            "aria-label": "File list",
            "aria-multiselectable": "true",
            "data-sf-items-container": "main",
            role: "listbox",
        },
        className: "sf-list-items",
    });
    listRoot.append(listHeader, itemsContainer);
    const index = createContentDomIndex(listRoot, "list", model, itemsContainer, listHeader, scrollContainer, nowMs);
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
 * Creates a fresh monomorphic DOM index record for one rendered pane content tree.
 * @param {HTMLElement} rootChild Mounted view root element inside `contentHost`.
 * @param {"grid" | "list"} viewMode Active rendered view mode.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {PaneContentDomIndex}
 */
function createContentDomIndex(
    rootChild,
    viewMode,
    model,
    itemsContainer,
    listHeaderElement,
    scrollContainer,
    nowMs
) {
    return {
        activeModel: model,
        activeNowMs: nowMs,
        bottomSpacer: null,
        cursorNode: null,
        cutNodes: new Set(),
        globalObjectRef: model.globalObject ?? null,
        itemsContainer,
        listHeaderElement,
        liveSelection: {
            cursorId: model.cursorId ?? null,
            cutPaths: model.cutPaths ?? EMPTY_STRING_SET,
            selectedIds: model.selectedIds ?? EMPTY_STRING_SET,
        },
        rootChild,
        rowIndexByPath: new Map(),
        rowNodesByPath: new Map(),
        scrollContainer,
        selectedNodes: new Set(),
        sortSignature: `${model.sortBy ?? ""}|${model.sortDirection ?? ""}`,
        thumbnailScope: null,
        thumbnailServiceRef: model.thumbnailService ?? null,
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
    const { buildItemNode, itemsContainer, rootElement, scrollContainer } = spec;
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
            const activeModel = index.activeModel;
            const sliceContext = {
                buildItemNode,
                documentObject,
                index,
                itemsContainer,
                nowMs: index.activeNowMs,
                uiDom: ui.dom,
                visibleRows: activeModel.visibleRows,
                windowModel: { ...activeModel, ...index.liveSelection },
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
 * Reuses an active virtualized container, `PaneVirtualizerController`, and `PaneThumbnailScope`
 * (`IntersectionObserver`) in place across same-`viewMode` refreshes above `VIRTUALIZE_THRESHOLD`,
 * avoiding DOM subtree and observer teardown on sort, search, or watch refreshes.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {"grid" | "list"} viewMode Requested view mode.
 * @param {PaneRenderModel} model Fresh pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @param {HTMLElement} scrollContainer Active scroll container.
 * @returns {boolean}
 */
function tryReuseVirtualizedView(documentObject, ui, host, viewMode, model, nowMs, scrollContainer) {
    if (model.visibleRows.length <= VIRTUALIZE_THRESHOLD) {
        return false;
    }
    const existing = getValidContentIndex(host);
    if (
        !existing ||
        existing.viewMode !== viewMode ||
        existing.virtualizer === null ||
        existing.scrollContainer !== scrollContainer ||
        existing.globalObjectRef !== (model.globalObject ?? null) ||
        existing.thumbnailServiceRef !== (model.thumbnailService ?? null)
    ) {
        return false;
    }
    if (viewMode === "list" && existing.rootChild && existing.listHeaderElement) {
        const nextSortSignature = `${model.sortBy ?? ""}|${model.sortDirection ?? ""}`;
        if (existing.sortSignature !== nextSortSignature) {
            const nextHeader = buildListColumnHeader(documentObject, ui.dom, model);
            if (typeof existing.rootChild.replaceChild === "function") {
                existing.rootChild.replaceChild(nextHeader, existing.listHeaderElement);
            } else {
                existing.rootChild.replaceChildren(nextHeader, existing.itemsContainer);
            }
            existing.listHeaderElement = nextHeader;
            existing.sortSignature = nextSortSignature;
        }
    }
    unmountAllVirtualRows(existing);
    existing.virtualStartIndex = 0;
    existing.virtualEndIndex = 0;
    existing.rowIndexByPath.clear();
    existing.rowNodesByPath.clear();
    existing.selectedNodes.clear();
    existing.cutNodes.clear();
    existing.cursorNode = null;
    for (let rowIndex = 0; rowIndex < model.visibleRows.length; rowIndex += 1) {
        existing.rowIndexByPath.set(model.visibleRows[rowIndex].entry.path, rowIndex);
    }
    existing.activeModel = model;
    existing.activeNowMs = nowMs;
    existing.liveSelection = {
        cursorId: model.cursorId ?? null,
        cutPaths: model.cutPaths ?? EMPTY_STRING_SET,
        selectedIds: model.selectedIds ?? EMPTY_STRING_SET,
    };
    existing.virtualizer.setTotalCount(model.visibleRows.length);
    existing.virtualizer.updateWindow(true);
    return true;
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

/** @typedef {import("./file_browser_pane_view.js").PaneDomRefs} PaneDomRefs */
/** @typedef {import("./file_browser_pane_view.js").PaneRenderModel} PaneRenderModel */
/** @typedef {import("./file_browser_pane_view.js").PaneSelectionModel} PaneSelectionModel */
/** @typedef {import("./file_browser_pane_view.js").VisiblePaneRow} VisiblePaneRow */
/** @typedef {import("../ops/file_browser_thumbnails.js").PaneThumbnailScope} PaneThumbnailScope */
/** @typedef {import("../domain/file_browser_virtualizer.js").PaneVirtualizerController} PaneVirtualizerController */
/** @typedef {{ buildItemNode: PaneItemNodeBuilder, itemsContainer: HTMLElement, nowMs: number, rootElement: HTMLElement, scrollContainer: HTMLElement }} PaneCollectionMountSpec */
/** @typedef {(documentObject: Document, uiDom: Readonly<StratomiconUiDomApi>, row: VisiblePaneRow, model: PaneRenderModel, nowMs: number, thumbnailScope: PaneThumbnailScope | null) => HTMLElement} PaneItemNodeBuilder */
/**
 * @typedef {{
 *   activeModel: PaneRenderModel,
 *   activeNowMs: number,
 *   bottomSpacer: HTMLElement | null,
 *   cursorNode: HTMLElement | null,
 *   cutNodes: Set<HTMLElement>,
 *   globalObjectRef: Record<string, unknown> | null,
 *   itemsContainer: HTMLElement,
 *   listHeaderElement: HTMLElement | null,
 *   liveSelection: { cursorId: string | null, cutPaths: ReadonlySet<string>, selectedIds: ReadonlySet<string> },
 *   rootChild: HTMLElement | null,
 *   rowIndexByPath: Map<string, number>,
 *   rowNodesByPath: Map<string, HTMLElement>,
 *   scrollContainer: HTMLElement,
 *   selectedNodes: Set<HTMLElement>,
 *   sortSignature: string,
 *   thumbnailScope: PaneThumbnailScope | null,
 *   thumbnailServiceRef: import("../ops/file_browser_thumbnails.js").ExplorerThumbnailService | null,
 *   topSpacer: HTMLElement | null,
 *   viewMode: "grid" | "list",
 *   virtualEndIndex: number,
 *   virtualMountedByIndex: Map<number, HTMLElement>,
 *   virtualStartIndex: number,
 *   virtualizer: PaneVirtualizerController | null,
 * }} PaneContentDomIndex
 */
