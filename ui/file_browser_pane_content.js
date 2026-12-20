// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Indexed pane content renderers (`list`, `grid`, and `columns` modes), incremental
 * `O(delta)` selection DOM synchronization, and `O(1)` cursor scroll targeting.
 */

import { renderDetailsInspector } from "./file_browser_inspector_view.js";
import { formatEntryTimestamp, formatFileSize, formatFolderItemCount } from "./file_browser_model.js";
import { EMPTY_STRING_SET } from "./file_browser_ui_helpers.js";
import { createEntryRowIcon, createPreviewPlaceholderSvg, createUiIcon } from "./file_icons.js";

/** @type {WeakMap<HTMLElement, PaneContentDomIndex>} */
const PANE_CONTENT_INDEX = new WeakMap();

/**
 * Resolves the active vertical scroll container for `refs` in `O(1)` when indexed (falling back to DOM query).
 * @param {import("./file_browser_pane_view.js").PaneDomRefs} refs Mounted pane DOM refs.
 * @returns {HTMLElement}
 */
export function getPaneScrollContainer(refs) {
    const index = refs.contentHost ? getValidContentIndex(refs.contentHost) : null;
    if (index) {
        return index.columnsListNode ?? refs.body;
    }
    const columnsList = /** @type {HTMLElement | null} */ (
        refs.contentHost?.querySelector?.(".sf-columns-list") ?? null
    );
    return columnsList ?? refs.body;
}

/**
 * Returns true when `searchQuery` contains at least one non-whitespace character.
 * @param {unknown} searchQuery Raw search query string.
 * @returns {boolean}
 */
export function hasActiveSearchQuery(searchQuery) {
    return typeof searchQuery === "string" && searchQuery.trim().length > 0;
}

/**
 * Captures existing Columns view list and detail `scrollTop` values before DOM writes.
 * @param {HTMLElement} host Pane content host element.
 * @returns {{ detailScrollTop: number, listScrollTop: number }}
 */
export function readColumnsScrollOffsets(host) {
    const index = getValidContentIndex(host);
    const listCol = index ? index.columnsListNode : host.querySelector(".sf-columns-list");
    const detailCol = index ? index.columnsDetailNode : host.querySelector(".sf-columns-detail");
    return {
        detailScrollTop:
            detailCol && Number.isFinite(detailCol.scrollTop) && detailCol.scrollTop > 0
                ? detailCol.scrollTop
                : 0,
        listScrollTop:
            listCol && Number.isFinite(listCol.scrollTop) && listCol.scrollTop > 0 ? listCol.scrollTop : 0,
    };
}

/**
 * Renders the 3rd Folio view mode (`columns`): compact list left + SVG placeholder details right.
 * Restores preserved `scrollTop` values on same-location re-renders.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {import("./file_browser_pane_view.js").PaneRenderModel} model Pane state snapshot.
 * @param {{ detailScrollTop: number, listScrollTop: number }} savedScroll Captured scroll offsets.
 */
export function renderColumnsView(documentObject, ui, host, model, savedScroll) {
    const uiDom = ui.dom;
    const splitRoot = uiDom.createElement(documentObject, "div", { className: "sf-columns-view" });
    const listCol = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-items-container": model.paneId, role: "listbox" },
        className: "sf-columns-list",
    });
    const detailCol = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-columns-inspector": model.paneId },
        className: "sf-columns-detail",
    });
    const index = createContentDomIndex(splitRoot, listCol, detailCol);

    if (model.visibleRows.length === 0) {
        listCol.appendChild(buildEmptyNote(documentObject, ui, model));
    } else {
        const fragment = documentObject.createDocumentFragment();
        for (const row of model.visibleRows) {
            const rowElement = buildCompactColumnRow(documentObject, uiDom, row, model);
            registerIndexedRowNode(index, row.entry.path, rowElement, model);
            fragment.appendChild(rowElement);
        }
        listCol.appendChild(fragment);
    }

    renderDetailsInspector(documentObject, ui, detailCol, {
        capabilities: model.capabilities,
        openWithApps: model.openWithApps,
        selectedAppId: model.selectedAppId ?? null,
        selectedEntries: model.selectedEntries,
    });

    splitRoot.append(listCol, detailCol);
    host.replaceChildren(splitRoot);
    listCol.scrollTop = savedScroll.listScrollTop;
    detailCol.scrollTop = savedScroll.detailScrollTop;
    PANE_CONTENT_INDEX.set(host, index);
}

/**
 * Renders the responsive Folio Grid view with large SVG folder silhouettes and badged file cards.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {import("./file_browser_pane_view.js").PaneRenderModel} model Pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 */
export function renderGridView(documentObject, ui, host, model, nowMs) {
    renderFlatItemCollection(documentObject, ui, host, model, "sf-grid-view", buildGridTile, nowMs);
}

/**
 * Renders the Folio List / Expandable-Tree view.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {import("./file_browser_pane_view.js").PaneRenderModel} model Pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 */
export function renderListView(documentObject, ui, host, model, nowMs) {
    renderFlatItemCollection(documentObject, ui, host, model, "sf-list-view", buildListRow, nowMs);
}

/**
 * Scrolls the rendered entry matching `cursorId` into view inside the mounted pane in `O(1)` when indexed.
 * @param {import("./file_browser_pane_view.js").PaneDomRefs | null} refs Mounted pane DOM refs.
 * @param {string | null} cursorId Active cursor entry path.
 */
export function scrollPaneCursorIntoView(refs, cursorId) {
    if (!refs || !cursorId) {
        return;
    }
    const index = getValidContentIndex(refs.contentHost);
    if (index) {
        const target = index.rowNodesByPath.get(cursorId);
        if (target && typeof target.scrollIntoView === "function") {
            target.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
        return;
    }
    const items = refs.contentHost.querySelectorAll("[data-sf-entry-path]");
    for (const item of items) {
        if (item.getAttribute("data-sf-entry-path") === cursorId) {
            if (typeof item.scrollIntoView === "function") {
                item.scrollIntoView({ block: "nearest", inline: "nearest" });
            }
            return;
        }
    }
}

/**
 * Synchronizes selection, cursor, cut state, and the inline Columns Inspector in place without
 * replacing entry DOM nodes (preserving native browser `dblclick` delivery and scroll position).
 * Uses the `WeakMap` row index in `O(delta)` when mounted via `renderPane`, with clean fallback.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {import("./file_browser_pane_view.js").PaneDomRefs} refs Mounted pane DOM refs.
 * @param {import("./file_browser_pane_view.js").PaneSelectionModel} model Selection and inspector state snapshot.
 */
export function syncPaneSelectionDom(documentObject, ui, refs, model) {
    const index = getValidContentIndex(refs.contentHost);
    if (index) {
        syncIndexedSelection(index, model);
    } else {
        syncFallbackSelection(refs.contentHost, model);
    }

    if (model.viewMode !== "columns") {
        return;
    }
    const detailCol = index
        ? index.columnsDetailNode
        : /** @type {HTMLElement | null} */ (refs.contentHost.querySelector("[data-sf-columns-inspector]"));
    if (detailCol) {
        renderDetailsInspector(documentObject, ui, detailCol, {
            capabilities: model.capabilities,
            openWithApps: model.openWithApps,
            selectedAppId: model.selectedAppId ?? null,
            selectedEntries: model.selectedEntries,
        });
    }
}

/**
 * Builds one compact item row for the left column of `columns` mode (`screenshot-10-46-49`).
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {import("./file_browser_pane_view.js").VisiblePaneRow} row Visible row record.
 * @param {import("./file_browser_pane_view.js").PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildCompactColumnRow(documentObject, uiDom, row, model) {
    const { entry } = row;
    const rowElement = uiDom.createElement(documentObject, "div", {
        attrs: buildItemAttrs(entry, model),
        className: buildRowClassName(
            "sf-col-row",
            model.selectedIds.has(entry.path),
            model.cursorId === entry.path,
            model.cutPaths.has(entry.path)
        ),
    });
    rowElement.append(
        createEntryRowIcon(documentObject, uiDom, entry, "sf-row-icon"),
        uiDom.createElement(documentObject, "span", {
            className: "sf-col-name",
            textContent: entry.name,
            title: entry.name,
        })
    );
    return rowElement;
}

/**
 * Builds a clean empty-state note tailored to Trash, Recents, Search, or an empty folder.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {import("./file_browser_pane_view.js").PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildEmptyNote(documentObject, ui, model) {
    let text = "This folder is empty.";
    if (hasActiveSearchQuery(model.searchQuery)) {
        text = "No files match the current search.";
    } else if (model.location.kind === "trash") {
        text = model.capabilities.canTrash
            ? "Trash is empty."
            : "OS Trash requires Stratomicon system_fs:trash host support.";
    } else if (model.location.kind === "recents") {
        text = "No recent files yet.";
    }
    return ui.components.createEmptyState(documentObject, {
        className: "sf-empty-state",
        title: text,
    });
}

/**
 * Builds one Grid view tile with SVG placeholder card, filename, and metadata subtitle.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {import("./file_browser_pane_view.js").VisiblePaneRow} row Visible row record.
 * @param {import("./file_browser_pane_view.js").PaneRenderModel} model Pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @returns {HTMLElement}
 */
function buildGridTile(documentObject, uiDom, row, model, nowMs) {
    const { entry } = row;
    const tile = uiDom.createElement(documentObject, "div", {
        attrs: buildItemAttrs(entry, model),
        className: buildRowClassName(
            "sf-grid-tile",
            model.selectedIds.has(entry.path),
            model.cursorId === entry.path,
            model.cutPaths.has(entry.path)
        ),
    });

    const thumb = uiDom.createElement(documentObject, "div", { className: "sf-grid-thumb" });
    thumb.appendChild(createPreviewPlaceholderSvg(documentObject, uiDom, entry, "tile"));

    const nameElement = uiDom.createElement(documentObject, "div", {
        className: "sf-grid-name",
        textContent: entry.name,
        title: entry.name,
    });
    const sizeOrCount = entry.isDir
        ? formatFolderItemCount(entry.childCount)
        : formatFileSize(entry.sizeBytes);
    const dateLabel = formatEntryTimestamp(entry.modifiedAtMs, nowMs);
    const metaElement = uiDom.createElement(documentObject, "div", {
        className: "sf-grid-meta skit-tabular",
        textContent: dateLabel ? `${sizeOrCount} · ${dateLabel}` : sizeOrCount,
    });

    tile.append(thumb, nameElement, metaElement);
    return tile;
}

/**
 * Builds standard ARIA, selection, and folder drop-target data attributes for one rendered item.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Explorer entry.
 * @param {import("./file_browser_pane_view.js").PaneRenderModel} model Pane state snapshot.
 * @returns {Record<string, string>}
 */
function buildItemAttrs(entry, model) {
    /** @type {Record<string, string>} */
    const attrs = {
        "aria-selected": String(model.selectedIds.has(entry.path)),
        "data-sf-entry-path": entry.path,
        "data-sf-pane-id": model.paneId,
        role: "option",
    };
    if (entry.isDir && entry.trashId === null && model.location.kind !== "trash") {
        attrs["data-sf-drop-dir"] = entry.path;
        attrs["data-sf-drop-pane"] = model.paneId;
    }
    return attrs;
}

/**
 * Builds one List / Expandable-Tree row matching Folio screenshots `10-45-47` and `10-48-44`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {import("./file_browser_pane_view.js").VisiblePaneRow} row Visible row record.
 * @param {import("./file_browser_pane_view.js").PaneRenderModel} model Pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @returns {HTMLElement}
 */
function buildListRow(documentObject, uiDom, row, model, nowMs) {
    const { depth, entry, expanded } = row;
    const rowElement = uiDom.createElement(documentObject, "div", {
        attrs: buildItemAttrs(entry, model),
        className: buildRowClassName(
            "sf-list-row",
            model.selectedIds.has(entry.path),
            model.cursorId === entry.path,
            model.cutPaths.has(entry.path)
        ),
    });
    if (depth > 0) {
        rowElement.style.paddingLeft = `${12 + depth * 18}px`;
    }

    rowElement.append(
        buildListRowChevron(documentObject, uiDom, entry, expanded, model),
        createEntryRowIcon(documentObject, uiDom, entry, "sf-row-icon"),
        uiDom.createElement(documentObject, "span", {
            className: "sf-row-name",
            textContent: entry.name,
            title: entry.path,
        }),
        uiDom.createElement(documentObject, "span", {
            className: "sf-row-size skit-tabular",
            textContent: entry.isDir ? formatFolderItemCount(entry.childCount) : formatFileSize(entry.sizeBytes),
        }),
        uiDom.createElement(documentObject, "span", {
            className: "sf-row-date skit-tabular",
            textContent: formatEntryTimestamp(entry.modifiedAtMs, nowMs),
        })
    );
    return rowElement;
}

/**
 * Builds the expand/collapse chevron button for directory list rows, or a spacer otherwise.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Explorer entry.
 * @param {boolean} expanded Whether directory is currently expanded.
 * @param {import("./file_browser_pane_view.js").PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildListRowChevron(documentObject, uiDom, entry, expanded, model) {
    if (!entry.isDir || model.location.kind !== "directory" || hasActiveSearchQuery(model.searchQuery)) {
        return uiDom.createElement(documentObject, "span", { className: "sf-chevron-spacer" });
    }
    const toggle = uiDom.createElement(documentObject, "button", {
        attrs: {
            "aria-expanded": String(expanded),
            "aria-label": expanded ? `Collapse ${entry.name}` : `Expand ${entry.name}`,
            "data-sf-expand-dir": entry.path,
            "data-sf-pane-id": model.paneId,
        },
        className: "sf-chevron-btn",
        type: "button",
    });
    toggle.appendChild(
        createUiIcon(documentObject, uiDom, expanded ? "chevron-down" : "chevron-right", "sf-chevron-icon", "sm")
    );
    return toggle;
}

/**
 * Composes CSS class names for a file row or grid tile.
 * @param {string} baseClass Base CSS class name.
 * @param {boolean} selected Whether item is selected.
 * @param {boolean} isCursor Whether item has focus cursor.
 * @param {boolean} isCut Whether item is queued for Cut.
 * @returns {string}
 */
function buildRowClassName(baseClass, selected, isCursor, isCut) {
    const parts = [baseClass];
    if (selected) {
        parts.push("sf-item-selected");
    }
    if (isCursor) {
        parts.push("sf-item-cursor");
    }
    if (isCut) {
        parts.push("sf-item-cut");
    }
    return parts.join(" ");
}

/**
 * Creates a fresh monomorphic DOM index record for one rendered pane content tree.
 * @param {HTMLElement} rootChild Mounted view root element inside `contentHost`.
 * @param {HTMLElement | null} [columnsListNode] Optional Columns view list container.
 * @param {HTMLElement | null} [columnsDetailNode] Optional Columns view detail inspector container.
 * @returns {PaneContentDomIndex}
 */
function createContentDomIndex(rootChild, columnsListNode = null, columnsDetailNode = null) {
    return {
        columnsDetailNode,
        columnsListNode,
        cursorNode: null,
        cutNodes: new Set(),
        rootChild,
        rowNodesByPath: new Map(),
        selectedNodes: new Set(),
    };
}

/**
 * Returns the cached `PaneContentDomIndex` for `host` if its mounted root is still attached.
 * @param {HTMLElement} host Pane content host element.
 * @returns {PaneContentDomIndex | null}
 */
function getValidContentIndex(host) {
    const index = PANE_CONTENT_INDEX.get(host);
    if (!index) {
        return null;
    }
    if (index.rootChild === null || index.rootChild.parentNode !== host) {
        PANE_CONTENT_INDEX.delete(host);
        return null;
    }
    return index;
}

/**
 * Records a rendered entry node in `index` for `O(1)` lookup and `O(delta)` selection updates.
 * @param {PaneContentDomIndex} index Target pane DOM index.
 * @param {string} entryPath Entry path identifier.
 * @param {HTMLElement} node Rendered row or tile DOM element.
 * @param {import("./file_browser_pane_view.js").PaneRenderModel} model Pane state snapshot.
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
 * Renders a flat indexed collection view (`list` or `grid`) into `host` with batched fragment insertion.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {import("./file_browser_pane_view.js").PaneRenderModel} model Pane state snapshot.
 * @param {string} containerClassName View container CSS class.
 * @param {(documentObject: Document, uiDom: Readonly<StratomiconUiDomApi>, row: import("./file_browser_pane_view.js").VisiblePaneRow, model: import("./file_browser_pane_view.js").PaneRenderModel, nowMs: number) => HTMLElement} buildItemNode Row or tile element builder.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 */
function renderFlatItemCollection(documentObject, ui, host, model, containerClassName, buildItemNode, nowMs) {
    const uiDom = ui.dom;
    const container = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-items-container": model.paneId, role: "listbox" },
        className: containerClassName,
    });
    const index = createContentDomIndex(container);
    if (model.visibleRows.length === 0) {
        container.appendChild(buildEmptyNote(documentObject, ui, model));
    } else {
        const fragment = documentObject.createDocumentFragment();
        for (const row of model.visibleRows) {
            const itemNode = buildItemNode(documentObject, uiDom, row, model, nowMs);
            registerIndexedRowNode(index, row.entry.path, itemNode, model);
            fragment.appendChild(itemNode);
        }
        container.appendChild(fragment);
    }
    host.replaceChildren(container);
    PANE_CONTENT_INDEX.set(host, index);
}

/**
 * Fallback full scan for externally populated `contentHost` trees without a `WeakMap` index.
 * @param {HTMLElement} host Pane content host element.
 * @param {import("./file_browser_pane_view.js").PaneSelectionModel} model Selection state snapshot.
 */
function syncFallbackSelection(host, model) {
    const selectedIds = model.selectedIds ?? EMPTY_STRING_SET;
    const cutPaths = model.cutPaths ?? EMPTY_STRING_SET;
    const items = host.querySelectorAll("[data-sf-entry-path]");
    for (const item of items) {
        const entryPath = item.getAttribute("data-sf-entry-path");
        const isSelected = entryPath !== null && selectedIds.has(entryPath);
        const isCursor = entryPath !== null && model.cursorId === entryPath;
        const isCut = entryPath !== null && cutPaths.has(entryPath);
        item.classList.toggle("sf-item-selected", isSelected);
        item.classList.toggle("sf-item-cursor", isCursor);
        item.classList.toggle("sf-item-cut", isCut);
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
    for (const nextPath of targetPaths) {
        const nextNode = rowNodesByPath.get(nextPath);
        if (!nextNode || trackedNodes.has(nextNode)) {
            continue;
        }
        nextNode.classList.toggle(className, true);
        if (syncAriaSelected) {
            nextNode.setAttribute("aria-selected", "true");
        }
        trackedNodes.add(nextNode);
    }
}

/**
 * Updates selection, cut, and cursor DOM classes incrementally using the pane's `WeakMap` index.
 * @param {PaneContentDomIndex} index Cached pane content index.
 * @param {import("./file_browser_pane_view.js").PaneSelectionModel} model Selection state snapshot.
 */
function syncIndexedSelection(index, model) {
    const selectedIds = model.selectedIds ?? EMPTY_STRING_SET;
    const cutPaths = model.cutPaths ?? EMPTY_STRING_SET;

    syncIndexedClassSet(index.selectedNodes, selectedIds, index.rowNodesByPath, "sf-item-selected", true);
    syncIndexedClassSet(index.cutNodes, cutPaths, index.rowNodesByPath, "sf-item-cut", false);

    const nextCursorNode = model.cursorId !== null ? (index.rowNodesByPath.get(model.cursorId) ?? null) : null;
    if (index.cursorNode !== nextCursorNode) {
        if (index.cursorNode) {
            index.cursorNode.classList.toggle("sf-item-cursor", false);
        }
        if (nextCursorNode) {
            nextCursorNode.classList.toggle("sf-item-cursor", true);
        }
        index.cursorNode = nextCursorNode;
    }
}

/**
 * @typedef {{
 *   columnsDetailNode: HTMLElement | null,
 *   columnsListNode: HTMLElement | null,
 *   cursorNode: HTMLElement | null,
 *   cutNodes: Set<HTMLElement>,
 *   rootChild: HTMLElement | null,
 *   rowNodesByPath: Map<string, HTMLElement>,
 *   selectedNodes: Set<HTMLElement>,
 * }} PaneContentDomIndex
 */
