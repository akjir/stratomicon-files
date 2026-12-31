// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Indexed pane content renderers (`list`, `grid`), `O(1)` unchanged-row fast path, keyed
 * non-virtualized node + `PaneThumbnailScope` reuse, incremental windowed virtualization with
 * persistent `PaneThumbnailScope` reuse, `O(delta)` selection sync, and `O(1)` cursor targeting.
 */

import { getLocationPath } from "../domain/file_browser_paths.js";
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
    consumeItemThumbnailTarget,
    resolveParsedSearchQuery,
    syncListColumnHeader,
} from "./file_browser_pane_items.js";
import {
    detachExitedThumbnailSlot,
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
    existing.rowMetaByPath.clear();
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
 * @param {number} [overrideScrollTop] Optional explicit scroll offset applied before measuring virtual window.
 */
export function renderGridView(
    documentObject,
    ui,
    host,
    model,
    nowMs,
    scrollContainer = host,
    overrideScrollTop = undefined
) {
    const contextKey = buildPaneContextKey(model);
    if (
        tryReuseUnchangedRows(documentObject, ui, host, "grid", model, nowMs, scrollContainer, contextKey, overrideScrollTop) ||
        tryReuseNonVirtualizedView(documentObject, ui, host, "grid", model, nowMs, scrollContainer, contextKey, buildGridTile) ||
        tryReuseVirtualizedView(documentObject, ui, host, "grid", model, nowMs, scrollContainer, contextKey, overrideScrollTop)
    ) {
        return;
    }
    const gridRoot = documentObject.createElement("div");
    gridRoot.className = "sf-grid-view";
    gridRoot.setAttribute("aria-label", "File grid");
    gridRoot.setAttribute("aria-multiselectable", "true");
    gridRoot.setAttribute("data-sf-items-container", "main");
    gridRoot.setAttribute("role", "listbox");

    const index = createContentDomIndex(gridRoot, "grid", model, gridRoot, null, scrollContainer, nowMs, contextKey);
    const spec = {
        buildItemNode: buildGridTile,
        itemsContainer: gridRoot,
        nowMs,
        overrideScrollTop,
        rootElement: gridRoot,
        scrollContainer,
    };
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
 * @param {number} [overrideScrollTop] Optional explicit scroll offset applied before measuring virtual window.
 */
export function renderListView(
    documentObject,
    ui,
    host,
    model,
    nowMs,
    scrollContainer = host,
    overrideScrollTop = undefined
) {
    const contextKey = buildPaneContextKey(model);
    if (
        tryReuseUnchangedRows(documentObject, ui, host, "list", model, nowMs, scrollContainer, contextKey, overrideScrollTop) ||
        tryReuseNonVirtualizedView(documentObject, ui, host, "list", model, nowMs, scrollContainer, contextKey, buildListRow) ||
        tryReuseVirtualizedView(documentObject, ui, host, "list", model, nowMs, scrollContainer, contextKey, overrideScrollTop)
    ) {
        return;
    }
    const listRoot = documentObject.createElement("div");
    listRoot.className = "sf-list-view";
    const listHeader = buildListColumnHeader(documentObject, ui.dom, model);
    const itemsContainer = documentObject.createElement("div");
    itemsContainer.className = "sf-list-items";
    itemsContainer.setAttribute("aria-label", "File list");
    itemsContainer.setAttribute("aria-multiselectable", "true");
    itemsContainer.setAttribute("data-sf-items-container", "main");
    itemsContainer.setAttribute("role", "listbox");
    listRoot.append(listHeader, itemsContainer);

    const index = createContentDomIndex(
        listRoot,
        "list",
        model,
        itemsContainer,
        listHeader,
        scrollContainer,
        nowMs,
        contextKey
    );
    const spec = {
        buildItemNode: buildListRow,
        itemsContainer,
        nowMs,
        overrideScrollTop,
        rootElement: listRoot,
        scrollContainer,
    };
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
 * Builds a compact string key capturing non-row pane render context (location, search query, and
 * path display capabilities) that affects rendered row markup even when entry paths match.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {string}
 */
function buildPaneContextKey(model) {
    const locationPath = getLocationPath(model.location);
    const trimmedQuery = typeof model.searchQuery === "string" ? model.searchQuery.trim() : "";
    const caps = model.capabilities;
    return `${model.location.kind}\0${locationPath}\0${trimmedQuery}\0${caps.mode}\0${caps.homeLabel}\0${caps.homePath}\0${caps.pathSeparator}\0${caps.canTrash ? "1" : "0"}`;
}

/**
 * Creates a fresh monomorphic DOM index record for one rendered pane content tree.
 * @param {HTMLElement} rootChild Mounted view root element inside `contentHost`.
 * @param {"grid" | "list"} viewMode Active rendered view mode.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {HTMLElement} itemsContainer Listbox container holding entry nodes.
 * @param {HTMLElement | null} listHeaderElement Optional List column header element.
 * @param {HTMLElement} scrollContainer Active vertical scroll container.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @param {string} contextKey Rendered pane context discriminator.
 * @returns {PaneContentDomIndex}
 */
function createContentDomIndex(
    rootChild,
    viewMode,
    model,
    itemsContainer,
    listHeaderElement,
    scrollContainer,
    nowMs,
    contextKey
) {
    return {
        activeModel: model,
        activeNowMs: nowMs,
        bottomSpacer: null,
        cursorNode: null,
        cutNodes: new Map(),
        globalObjectRef: model.globalObject ?? null,
        itemsContainer,
        listHeaderElement,
        liveSelection: {
            cursorId: model.cursorId ?? null,
            cutPaths: model.cutPaths ?? EMPTY_STRING_SET,
            selectedIds: model.selectedIds ?? EMPTY_STRING_SET,
        },
        pendingFullReset: false,
        renderedContextKey: contextKey,
        renderedVisibleRowsLength: model.visibleRows.length,
        renderedVisibleRowsRef: model.visibleRows,
        rootChild,
        rowIndexByPath: new Map(),
        rowMetaByPath: new Map(),
        rowNodesByPath: new Map(),
        scrollContainer,
        selectedNodes: new Map(),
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
 * Returns true when `row`'s rendered metadata matches a previously cached non-virtualized row node.
 * @param {CachedRowMeta} cached Previously rendered row metadata.
 * @param {VisiblePaneRow} row Incoming visible row record.
 * @returns {boolean}
 */
function matchesCachedRowMeta(cached, row) {
    const entry = row.entry;
    return (
        cached.depth === row.depth &&
        cached.expanded === Boolean(row.expanded) &&
        cached.name === entry.name &&
        cached.isDir === Boolean(entry.isDir) &&
        cached.sizeBytes === (entry.sizeBytes ?? 0) &&
        cached.childCount === (entry.childCount ?? null) &&
        cached.modifiedAtMs === (entry.modifiedAtMs ?? null) &&
        cached.isHidden === Boolean(entry.isHidden) &&
        cached.isSymlink === Boolean(entry.isSymlink) &&
        cached.symlinkTarget === (entry.symlinkTarget ?? null) &&
        cached.isExecutable === Boolean(entry.isExecutable) &&
        cached.isReadonly === Boolean(entry.isReadonly) &&
        cached.trashId === (entry.trashId ?? null)
    );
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
        disposePaneVirtualizer(host);
        itemsContainer.appendChild(buildEmptyNote(documentObject, ui, model));
        host.replaceChildren(rootElement);
        PANE_CONTENT_INDEX.set(host, index);
        return;
    }
    if (visibleRows.length <= VIRTUALIZE_THRESHOLD) {
        disposePaneVirtualizer(host);
        const thumbnailScope = createPaneThumbnailScopeForSpec(documentObject, model, spec.scrollContainer);
        index.thumbnailScope = thumbnailScope;
        const parsedSearchQuery = resolveParsedSearchQuery(model.searchQuery);
        const fragment = documentObject.createDocumentFragment();
        for (let rowIndex = 0; rowIndex < visibleRows.length; rowIndex += 1) {
            const row = visibleRows[rowIndex];
            const itemNode = buildItemNode(
                documentObject,
                ui.dom,
                row,
                model,
                nowMs,
                thumbnailScope,
                parsedSearchQuery
            );
            index.rowIndexByPath.set(row.entry.path, rowIndex);
            index.rowMetaByPath.set(row.entry.path, snapshotRowMeta(row));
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
 * Mounts a virtualized collection in a single pass with one persistent `PaneThumbnailScope`,
 * measuring scroll container bounds BEFORE disposing/replacing existing DOM inside `host`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {PaneContentDomIndex} index Fresh pane content index.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {PaneCollectionMountSpec} spec Collection mount targets and row builder.
 */
function mountVirtualizedCollection(documentObject, ui, host, index, model, spec) {
    const { buildItemNode, itemsContainer, overrideScrollTop, rootElement, scrollContainer } = spec;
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
            if (index.pendingFullReset) {
                index.pendingFullReset = false;
                unmountAllVirtualRows(index);
                index.virtualStartIndex = 0;
                index.virtualEndIndex = 0;
                index.rowNodesByPath.clear();
                index.selectedNodes.clear();
                index.cutNodes.clear();
                index.cursorNode = null;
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
    virtualizer.updateWindow(true, overrideScrollTop);
    disposePaneVirtualizer(host);
    host.replaceChildren(rootElement);
    PANE_CONTENT_INDEX.set(host, index);
    mounted = true;
    index.thumbnailScope?.observeAll();
}

/**
 * Reconciles `container`'s child elements to match `orderedNodes` in place without detaching
 * already-aligned surviving nodes.
 * @param {HTMLElement} container Destination listbox element.
 * @param {ReadonlyArray<HTMLElement>} orderedNodes Target ordered element list.
 */
function reconcileContainerChildren(container, orderedNodes) {
    const currentChildren = container.children;
    let alreadyInOrder = currentChildren.length === orderedNodes.length;
    if (alreadyInOrder) {
        for (let index = 0; index < orderedNodes.length; index += 1) {
            if (currentChildren[index] !== orderedNodes[index]) {
                alreadyInOrder = false;
                break;
            }
        }
    }
    if (alreadyInOrder) {
        return;
    }
    if (typeof container.insertBefore === "function") {
        let cursor = container.firstChild ?? null;
        for (let index = 0; index < orderedNodes.length; index += 1) {
            const targetNode = orderedNodes[index];
            if (cursor === targetNode) {
                cursor = cursor.nextSibling ?? null;
            } else {
                container.insertBefore(targetNode, cursor);
            }
        }
        while (cursor !== null) {
            const next = cursor.nextSibling ?? null;
            cursor.remove();
            cursor = next;
        }
        return;
    }
    container.replaceChildren(...orderedNodes);
}

/**
 * Captures the rendered metadata fields of `row` for keyed non-virtualized DOM reuse checks.
 * @param {VisiblePaneRow} row Visible row record.
 * @returns {CachedRowMeta}
 */
function snapshotRowMeta(row) {
    const entry = row.entry;
    return {
        childCount: entry.childCount ?? null,
        depth: row.depth,
        expanded: Boolean(row.expanded),
        isDir: Boolean(entry.isDir),
        isExecutable: Boolean(entry.isExecutable),
        isHidden: Boolean(entry.isHidden),
        isReadonly: Boolean(entry.isReadonly),
        isSymlink: Boolean(entry.isSymlink),
        modifiedAtMs: entry.modifiedAtMs ?? null,
        name: entry.name,
        sizeBytes: entry.sizeBytes ?? 0,
        symlinkTarget: entry.symlinkTarget ?? null,
        trashId: entry.trashId ?? null,
    };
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
 * Synchronizes one path-keyed tracked DOM node map (`sf-item-selected` or `sf-item-cut`) in `O(delta)`
 * without calling `getAttribute("data-sf-entry-path")` on every selection frame.
 * @param {Map<string, HTMLElement>} trackedNodes Previously active nodes keyed by entry path.
 * @param {ReadonlySet<string>} targetPaths Next active entry paths.
 * @param {Map<string, HTMLElement>} rowNodesByPath Indexed row nodes by path.
 * @param {string} className CSS class to toggle.
 * @param {boolean} syncAriaSelected Whether to synchronize `aria-selected`.
 */
function syncIndexedClassMap(trackedNodes, targetPaths, rowNodesByPath, className, syncAriaSelected) {
    for (const [entryPath, previousNode] of trackedNodes) {
        if (targetPaths.has(entryPath) && rowNodesByPath.get(entryPath) === previousNode) {
            continue;
        }
        previousNode.classList.toggle(className, false);
        if (syncAriaSelected) {
            previousNode.setAttribute("aria-selected", "false");
        }
        trackedNodes.delete(entryPath);
    }
    const activateNode = (entryPath, node) => {
        node.classList.toggle(className, true);
        if (syncAriaSelected) {
            node.setAttribute("aria-selected", "true");
        }
        trackedNodes.set(entryPath, node);
    };
    if (targetPaths.size > rowNodesByPath.size) {
        for (const [entryPath, nextNode] of rowNodesByPath) {
            if (targetPaths.has(entryPath) && trackedNodes.get(entryPath) !== nextNode) {
                activateNode(entryPath, nextNode);
            }
        }
        return;
    }
    for (const nextPath of targetPaths) {
        const nextNode = rowNodesByPath.get(nextPath);
        if (nextNode && trackedNodes.get(nextPath) !== nextNode) {
            activateNode(nextPath, nextNode);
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

    syncIndexedClassMap(index.selectedNodes, selectedIds, index.rowNodesByPath, "sf-item-selected", true);
    syncIndexedClassMap(index.cutNodes, cutPaths, index.rowNodesByPath, "sf-item-cut", false);

    const nextCursorNode = model.cursorId !== null ? (index.rowNodesByPath.get(model.cursorId) ?? null) : null;
    if (index.cursorNode !== nextCursorNode) {
        index.cursorNode?.classList.toggle("sf-item-cursor", false);
        nextCursorNode?.classList.toggle("sf-item-cursor", true);
        index.cursorNode = nextCursorNode;
    }
}

/**
 * Updates the mounted List column header sort indicators in place, falling back to full header
 * replacement only if the header DOM structure was externally modified.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {PaneContentDomIndex} index Active pane content index.
 * @param {PaneRenderModel} model Fresh pane state snapshot.
 */
function syncListHeaderInPlace(documentObject, uiDom, index, model) {
    if (index.viewMode !== "list" || !index.rootChild || !index.listHeaderElement) {
        return;
    }
    const nextSortSignature = `${model.sortBy ?? ""}|${model.sortDirection ?? ""}`;
    if (index.sortSignature === nextSortSignature) {
        return;
    }
    if (!syncListColumnHeader(documentObject, uiDom, index.listHeaderElement, model)) {
        const nextHeader = buildListColumnHeader(documentObject, uiDom, model);
        if (typeof index.rootChild.replaceChild === "function") {
            index.rootChild.replaceChild(nextHeader, index.listHeaderElement);
        } else {
            index.rootChild.replaceChildren(nextHeader, index.itemsContainer);
        }
        index.listHeaderElement = nextHeader;
    }
    index.sortSignature = nextSortSignature;
}

/**
 * Keyed DOM node + `PaneThumbnailScope` reuse for non-virtualized (`<=200` rows) panes when
 * `viewMode` and render context match, preserving surviving nodes, thumbnails, and header focus.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {"grid" | "list"} viewMode Requested view mode.
 * @param {PaneRenderModel} model Fresh pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @param {HTMLElement} scrollContainer Active scroll container.
 * @param {string} contextKey Current render context key.
 * @param {PaneItemNodeBuilder} buildItemNode Row or tile element factory.
 * @returns {boolean}
 */
function tryReuseNonVirtualizedView(
    documentObject,
    ui,
    host,
    viewMode,
    model,
    nowMs,
    scrollContainer,
    contextKey,
    buildItemNode
) {
    const visibleRows = model.visibleRows;
    if (visibleRows.length === 0 || visibleRows.length > VIRTUALIZE_THRESHOLD) {
        return false;
    }
    const existing = getValidContentIndex(host);
    if (
        !existing ||
        existing.viewMode !== viewMode ||
        existing.virtualizer !== null ||
        existing.scrollContainer !== scrollContainer ||
        existing.globalObjectRef !== (model.globalObject ?? null) ||
        existing.thumbnailServiceRef !== (model.thumbnailService ?? null) ||
        existing.rowNodesByPath.size === 0 ||
        existing.renderedContextKey !== contextKey
    ) {
        return false;
    }

    syncListHeaderInPlace(documentObject, ui.dom, existing, model);
    const parsedSearchQuery = resolveParsedSearchQuery(model.searchQuery);
    /** @type {Map<string, HTMLElement>} */
    const nextRowNodesByPath = new Map();
    /** @type {Map<string, CachedRowMeta>} */
    const nextRowMetaByPath = new Map();
    /** @type {Map<string, number>} */
    const nextRowIndexByPath = new Map();
    /** @type {Array<HTMLElement>} */
    const orderedNodes = new Array(visibleRows.length);
    const thumbnailScope = existing.thumbnailScope;

    thumbnailScope?.beginBatch?.();
    try {
        for (let rowIndex = 0; rowIndex < visibleRows.length; rowIndex += 1) {
            const row = visibleRows[rowIndex];
            const entryPath = row.entry.path;
            const prevNode = existing.rowNodesByPath.get(entryPath);
            const prevMeta = existing.rowMetaByPath.get(entryPath);
            if (prevNode && prevMeta && matchesCachedRowMeta(prevMeta, row) && !nextRowNodesByPath.has(entryPath)) {
                existing.rowNodesByPath.delete(entryPath);
                nextRowNodesByPath.set(entryPath, prevNode);
                nextRowMetaByPath.set(entryPath, prevMeta);
                nextRowIndexByPath.set(entryPath, rowIndex);
                orderedNodes[rowIndex] = prevNode;
            } else {
                if (prevNode) {
                    existing.rowNodesByPath.delete(entryPath);
                    detachExitedThumbnailSlot(thumbnailScope, consumeItemThumbnailTarget(prevNode));
                    prevNode.remove();
                }
                const itemNode = buildItemNode(
                    documentObject,
                    ui.dom,
                    row,
                    model,
                    nowMs,
                    thumbnailScope,
                    parsedSearchQuery
                );
                nextRowNodesByPath.set(entryPath, itemNode);
                nextRowMetaByPath.set(entryPath, snapshotRowMeta(row));
                nextRowIndexByPath.set(entryPath, rowIndex);
                orderedNodes[rowIndex] = itemNode;
            }
        }
        for (const exitedNode of existing.rowNodesByPath.values()) {
            detachExitedThumbnailSlot(thumbnailScope, consumeItemThumbnailTarget(exitedNode));
            exitedNode.remove();
        }
        reconcileContainerChildren(existing.itemsContainer, orderedNodes);
    } finally {
        thumbnailScope?.flushBatch?.();
    }

    existing.rowNodesByPath = nextRowNodesByPath;
    existing.rowMetaByPath = nextRowMetaByPath;
    existing.rowIndexByPath = nextRowIndexByPath;
    existing.renderedVisibleRowsRef = visibleRows;
    existing.renderedVisibleRowsLength = visibleRows.length;
    existing.activeModel = model;
    existing.activeNowMs = nowMs;
    syncIndexedSelection(existing, model);
    return true;
}

/**
 * `O(1)` steady-state fast path when `visibleRows` reference, length, and render context are
 * unchanged across both `<=200` and `>200` row panes, syncing only List header and selection state.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {"grid" | "list"} viewMode Requested view mode.
 * @param {PaneRenderModel} model Fresh pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @param {HTMLElement} scrollContainer Active scroll container.
 * @param {string} contextKey Current render context key.
 * @param {number | undefined} overrideScrollTop Optional explicit scroll reset offset.
 * @returns {boolean}
 */
function tryReuseUnchangedRows(
    documentObject,
    ui,
    host,
    viewMode,
    model,
    nowMs,
    scrollContainer,
    contextKey,
    overrideScrollTop
) {
    if (model.visibleRows.length === 0 || overrideScrollTop !== undefined) {
        return false;
    }
    const existing = getValidContentIndex(host);
    if (
        !existing ||
        existing.viewMode !== viewMode ||
        existing.scrollContainer !== scrollContainer ||
        existing.globalObjectRef !== (model.globalObject ?? null) ||
        existing.thumbnailServiceRef !== (model.thumbnailService ?? null) ||
        existing.renderedVisibleRowsRef !== model.visibleRows ||
        existing.renderedVisibleRowsLength !== model.visibleRows.length ||
        existing.renderedContextKey !== contextKey
    ) {
        return false;
    }
    syncListHeaderInPlace(documentObject, ui.dom, existing, model);
    existing.activeModel = model;
    existing.activeNowMs = nowMs;
    syncIndexedSelection(existing, model);
    return true;
}

/**
 * Reuses an active virtualized container, `PaneVirtualizerController`, and `PaneThumbnailScope`
 * (`IntersectionObserver`) in place across same-`viewMode` refreshes above `VIRTUALIZE_THRESHOLD`,
 * deferring row unmounts and header updates until after `updateWindow` reads clean layout bounds.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {"grid" | "list"} viewMode Requested view mode.
 * @param {PaneRenderModel} model Fresh pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @param {HTMLElement} scrollContainer Active scroll container.
 * @param {string} contextKey Current render context key.
 * @param {number | undefined} overrideScrollTop Optional explicit scroll offset applied before measuring virtual window.
 * @returns {boolean}
 */
function tryReuseVirtualizedView(
    documentObject,
    ui,
    host,
    viewMode,
    model,
    nowMs,
    scrollContainer,
    contextKey,
    overrideScrollTop
) {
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
    existing.pendingFullReset = true;
    existing.rowIndexByPath.clear();
    for (let rowIndex = 0; rowIndex < model.visibleRows.length; rowIndex += 1) {
        existing.rowIndexByPath.set(model.visibleRows[rowIndex].entry.path, rowIndex);
    }
    existing.activeModel = model;
    existing.activeNowMs = nowMs;
    existing.renderedVisibleRowsRef = model.visibleRows;
    existing.renderedVisibleRowsLength = model.visibleRows.length;
    existing.renderedContextKey = contextKey;
    existing.liveSelection = {
        cursorId: model.cursorId ?? null,
        cutPaths: model.cutPaths ?? EMPTY_STRING_SET,
        selectedIds: model.selectedIds ?? EMPTY_STRING_SET,
    };
    existing.virtualizer.setTotalCount(model.visibleRows.length);
    existing.virtualizer.updateWindow(true, overrideScrollTop);
    syncListHeaderInPlace(documentObject, ui.dom, existing, model);
    return true;
}

/** @typedef {import("./file_browser_pane_view.js").PaneDomRefs} PaneDomRefs */
/** @typedef {import("./file_browser_pane_view.js").PaneRenderModel} PaneRenderModel */
/** @typedef {import("./file_browser_pane_view.js").PaneSelectionModel} PaneSelectionModel */
/** @typedef {import("./file_browser_pane_view.js").VisiblePaneRow} VisiblePaneRow */
/** @typedef {import("../ops/file_browser_thumbnails.js").PaneThumbnailScope} PaneThumbnailScope */
/** @typedef {import("../domain/file_browser_virtualizer.js").PaneVirtualizerController} PaneVirtualizerController */
/**
 * @typedef {{
 *   childCount: number | null,
 *   depth: number,
 *   expanded: boolean,
 *   isDir: boolean,
 *   isExecutable: boolean,
 *   isHidden: boolean,
 *   isReadonly: boolean,
 *   isSymlink: boolean,
 *   modifiedAtMs: number | null,
 *   name: string,
 *   sizeBytes: number,
 *   symlinkTarget: string | null,
 *   trashId: string | null,
 * }} CachedRowMeta
 */
/** @typedef {{ buildItemNode: PaneItemNodeBuilder, itemsContainer: HTMLElement, nowMs: number, overrideScrollTop?: number, rootElement: HTMLElement, scrollContainer: HTMLElement }} PaneCollectionMountSpec */
/** @typedef {(documentObject: Document, uiDom: Readonly<StratomiconUiDomApi>, row: VisiblePaneRow, model: PaneRenderModel, nowMs: number, thumbnailScope: PaneThumbnailScope | null, parsedSearchQuery?: import("../domain/file_browser_sort.js").ParsedSearchQuery | null) => HTMLElement} PaneItemNodeBuilder */
/**
 * @typedef {{
 *   activeModel: PaneRenderModel,
 *   activeNowMs: number,
 *   bottomSpacer: HTMLElement | null,
 *   cursorNode: HTMLElement | null,
 *   cutNodes: Map<string, HTMLElement>,
 *   globalObjectRef: Record<string, unknown> | null,
 *   itemsContainer: HTMLElement,
 *   listHeaderElement: HTMLElement | null,
 *   liveSelection: { cursorId: string | null, cutPaths: ReadonlySet<string>, selectedIds: ReadonlySet<string> },
 *   pendingFullReset: boolean,
 *   renderedContextKey: string,
 *   renderedVisibleRowsLength: number,
 *   renderedVisibleRowsRef: ReadonlyArray<VisiblePaneRow>,
 *   rootChild: HTMLElement | null,
 *   rowIndexByPath: Map<string, number>,
 *   rowMetaByPath: Map<string, CachedRowMeta>,
 *   rowNodesByPath: Map<string, HTMLElement>,
 *   scrollContainer: HTMLElement,
 *   selectedNodes: Map<string, HTMLElement>,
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
