// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Indexed pane content renderers (`list`, `grid`), sticky sortable List headers,
 * search/Recents subpaths with safe `<mark>` highlighting, entry state badges, windowed
 * virtualization, `O(delta)` selection sync, and `O(1)` cursor scroll targeting.
 */

import {
    computeEntryDisplaySubpath,
    defaultSortDirectionForField,
    formatEntryTimestamp,
    formatFileSize,
    formatFolderItemCount,
    splitHighlightSegments,
} from "./file_browser_model.js";
import {
    formatThumbnailErrorSummary,
    isThumbnailEligibleEntry,
} from "./file_browser_thumbnails.js";
import { EMPTY_STRING_SET } from "./file_browser_ui_helpers.js";
import {
    computeGridColumnCount,
    computePageStepCount,
    createPaneVirtualizer,
    measureContainerDimensions,
    VIRTUALIZE_THRESHOLD,
} from "./file_browser_virtualizer.js";
import { createEntryRowIcon, createPreviewPlaceholderSvg, createUiIcon } from "./file_icons.js";

const GRID_ROW_GAP_PX = 18;
const LIST_HEADER_COLUMNS = Object.freeze([
    Object.freeze({ alignRight: false, columnKey: "name", label: "Name" }),
    Object.freeze({ alignRight: true, columnKey: "size", label: "Size" }),
    Object.freeze({ alignRight: true, columnKey: "modified", label: "Modified" }),
]);
const LIST_ROW_GAP_PX = 1;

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
    PANE_CONTENT_INDEX.delete(host);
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
 * Returns true when `searchQuery` contains at least one non-whitespace character.
 * @param {unknown} searchQuery Raw search query string.
 * @returns {boolean}
 */
export function hasActiveSearchQuery(searchQuery) {
    return typeof searchQuery === "string" && searchQuery.trim().length > 0;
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
    const gridRoot = ui.dom.createElement(documentObject, "div", { attrs: { "data-sf-items-container": "main", role: "listbox" }, className: "sf-grid-view" });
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
    const itemsContainer = uiDom.createElement(documentObject, "div", { attrs: { "data-sf-items-container": "main", role: "listbox" }, className: "sf-list-items" });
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
 * Populates `targetElement` with `text`, wrapping matched search spans in safe `<mark>` nodes.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLElement} targetElement Destination text element.
 * @param {string} text Raw text content.
 * @param {string} rawQuery Raw search query string.
 */
function appendHighlightedText(documentObject, uiDom, targetElement, text, rawQuery) {
    const segments = hasActiveSearchQuery(rawQuery) ? splitHighlightSegments(text, rawQuery) : [];
    if (segments.length === 0) {
        targetElement.textContent = text;
        return;
    }
    for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index];
        targetElement.appendChild(
            segment.match
                ? uiDom.createElement(documentObject, "mark", { className: "sf-search-mark", textContent: segment.text })
                : documentObject.createTextNode(segment.text)
        );
    }
}

/**
 * Builds a clean empty-state note tailored to Trash, Recents, Search, or an empty folder.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildEmptyNote(documentObject, ui, model) {
    let text = "This folder is empty.";
    if (hasActiveSearchQuery(model.searchQuery)) {
        text = "No files match the current search.";
    } else if (model.location.kind === "trash") {
        text = model.capabilities.canTrash ? "Trash is empty." : "OS Trash requires Stratomicon system_fs:trash host support.";
    } else if (model.location.kind === "recents") {
        text = "No recent files yet.";
    }
    return ui.components.createEmptyState(documentObject, { className: "sf-empty-state", title: text });
}

/**
 * Builds inline indicator badges for symlink, executable file, and read-only entry states.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {string} [className] Wrapper CSS class name.
 * @returns {HTMLElement | null}
 */
function buildEntryFlags(documentObject, uiDom, entry, className = "sf-entry-flags") {
    /** @type {Array<readonly [string, string, string, string]>} */
    const badges = [];
    if (entry.isSymlink === true) {
        badges.push(["symlink", "link", entry.symlinkTarget ? `Symlink -> ${entry.symlinkTarget}` : "Symlink", ""]);
    }
    if (!entry.isDir && entry.isExecutable === true) {
        badges.push(["executable", "terminal", "Executable", "sf-entry-flag-exec"]);
    }
    if (entry.isReadonly === true) {
        badges.push(["readonly", "lock", "Read-only", ""]);
    }
    if (badges.length === 0) {
        return null;
    }
    const container = uiDom.createElement(documentObject, "span", { className });
    for (let index = 0; index < badges.length; index += 1) {
        const [flagKind, iconName, title, extraClass] = badges[index];
        const badge = uiDom.createElement(documentObject, "span", {
            attrs: { "data-sf-flag": flagKind },
            className: extraClass ? `sf-entry-flag ${extraClass}` : "sf-entry-flag",
            title,
        });
        badge.appendChild(createUiIcon(documentObject, uiDom, iconName, "sf-entry-flag-icon"));
        container.appendChild(badge);
    }
    return container;
}

/**
 * Builds one Grid view tile with SVG placeholder, highlighted name, optional subpath, metadata, and flags.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {VisiblePaneRow} row Visible row record.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @returns {HTMLElement}
 */
function buildGridTile(documentObject, uiDom, row, model, nowMs, thumbnailScope) {
    const { entry } = row;
    const tile = buildItemElement(documentObject, uiDom, "sf-grid-tile", entry, model);
    const thumb = uiDom.createElement(documentObject, "div", { className: "sf-grid-thumb" });
    const placeholder = uiDom.createElement(documentObject, "div", {
        children: createPreviewPlaceholderSvg(documentObject, uiDom, entry, "tile"),
        className: "sf-grid-thumb-placeholder",
    });
    thumb.appendChild(placeholder);
    bindGridTileThumbnail(documentObject, thumb, placeholder, entry, model, thumbnailScope);
    const nameElement = uiDom.createElement(documentObject, "div", { className: "sf-grid-name", title: entry.name });
    appendHighlightedText(documentObject, uiDom, nameElement, entry.name, model.searchQuery);
    tile.append(thumb, nameElement);

    const subpath = resolveEntrySubpath(entry, model);
    if (subpath.length > 0) {
        tile.appendChild(uiDom.createElement(documentObject, "div", { className: "sf-grid-subpath", textContent: subpath, title: subpath }));
    }
    const sizeOrCount = entry.isDir ? formatFolderItemCount(entry.childCount) : formatFileSize(entry.sizeBytes);
    const dateLabel = formatEntryTimestamp(entry.modifiedAtMs, nowMs);
    const metaText = sizeOrCount && dateLabel ? `${sizeOrCount} · ${dateLabel}` : sizeOrCount || dateLabel;
    tile.appendChild(uiDom.createElement(documentObject, "div", { className: "sf-grid-meta skit-tabular", textContent: metaText }));
    const flags = buildEntryFlags(documentObject, uiDom, entry, "sf-grid-flags");
    if (flags) {
        tile.appendChild(flags);
    }
    return tile;
}

/**
 * Builds the outer selectable `div` with ARIA, folder drop-target, and state classes for one entry.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {string} baseClass View-specific item CSS class name.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildItemElement(documentObject, uiDom, baseClass, entry, model) {
    const selected = model.selectedIds.has(entry.path);
    /** @type {Record<string, string>} */
    const attrs = { "aria-selected": String(selected), "data-sf-entry-path": entry.path, role: "option" };
    if (entry.isDir && entry.trashId === null && model.location.kind !== "trash") {
        attrs["data-sf-drop-dir"] = entry.path;
    }
    const className = buildRowClassName(baseClass, selected, model.cursorId === entry.path, model.cutPaths.has(entry.path), entry.isHidden === true);
    return uiDom.createElement(documentObject, "div", { attrs, className });
}

/**
 * Builds the sticky sortable 5-column header row for List view matching `.sf-list-row`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildListColumnHeader(documentObject, uiDom, model) {
    const header = uiDom.createElement(documentObject, "div", { className: "sf-list-header" });
    const spacer = { attrs: { "aria-hidden": "true" }, className: "sf-chevron-spacer" };
    header.append(uiDom.createElement(documentObject, "span", spacer), uiDom.createElement(documentObject, "span", spacer));
    const sortBy = typeof model.sortBy === "string" && model.sortBy.length > 0 ? model.sortBy : "name";
    const direction = model.sortDirection === "asc" || model.sortDirection === "desc" ? model.sortDirection : defaultSortDirectionForField(sortBy);
    for (let index = 0; index < LIST_HEADER_COLUMNS.length; index += 1) {
        const column = LIST_HEADER_COLUMNS[index];
        const isActive = column.columnKey === "modified" ? sortBy === "newest" || sortBy === "oldest" : sortBy === column.columnKey;
        const ariaSort = isActive ? (direction === "asc" ? "ascending" : "descending") : "none";
        const className = uiDom.composeClasses("sf-list-header-btn", column.alignRight && "sf-list-header-btn-right", isActive && "sf-list-header-btn-active");
        const button = uiDom.createElement(documentObject, "button", {
            attrs: { "aria-sort": ariaSort, "data-sf-sort-column": column.columnKey },
            className,
            textContent: column.label,
            type: "button",
        });
        if (isActive) {
            button.appendChild(createUiIcon(documentObject, uiDom, direction === "asc" ? "chevron-up" : "chevron-down", "sf-list-header-sort-icon"));
        }
        header.appendChild(button);
    }
    return header;
}

/**
 * Builds one List / Expandable-Tree row matching Folio layout.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {VisiblePaneRow} row Visible row record.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @returns {HTMLElement}
 */
function buildListRow(documentObject, uiDom, row, model, nowMs, thumbnailScope) {
    const { depth, entry, expanded } = row;
    const rowElement = buildItemElement(documentObject, uiDom, "sf-list-row", entry, model);
    if (depth > 0) {
        rowElement.style.paddingLeft = `${12 + depth * 18}px`;
    }
    const sizeText = entry.isDir ? formatFolderItemCount(entry.childCount) : formatFileSize(entry.sizeBytes);
    rowElement.append(
        buildListRowChevron(documentObject, uiDom, entry, expanded, model),
        buildRowLeadingVisual(documentObject, uiDom, entry, model, thumbnailScope),
        buildNameWrap(documentObject, uiDom, entry, "sf-row-name", entry.path, model),
        uiDom.createElement(documentObject, "span", { className: "sf-row-size skit-tabular", textContent: sizeText }),
        uiDom.createElement(documentObject, "span", { className: "sf-row-date skit-tabular", textContent: formatEntryTimestamp(entry.modifiedAtMs, nowMs) })
    );
    return rowElement;
}

/**
 * Registers a lazy `md` thumbnail slot on a Grid tile when the host provides `context.thumbnails`.
 * @param {Document} documentObject DOM document factory.
 * @param {HTMLElement} thumb Grid thumbnail container element.
 * @param {HTMLElement} placeholder SVG placeholder wrapper element.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {PaneThumbnailScope | null} thumbnailScope Active pane thumbnail scope.
 */
function bindGridTileThumbnail(documentObject, thumb, placeholder, entry, model, thumbnailScope) {
    if (!thumbnailScope || !isThumbnailEligibleEntry(entry)) {
        return;
    }
    const imageElement = /** @type {HTMLImageElement} */ (documentObject.createElement("img"));
    imageElement.className = "sf-grid-thumb-img";
    imageElement.alt = "";
    thumb.appendChild(imageElement);
    /** @type {HTMLElement | null} */
    let statusBadge = null;
    const clearStatusBadge = () => {
        statusBadge?.remove();
        statusBadge = null;
    };
    thumbnailScope.registerSlot({
        entry,
        imageElement,
        mode: model.capabilities.mode,
        onDetach: clearStatusBadge,
        onError(error, code) {
            clearStatusBadge();
            const message = formatThumbnailErrorSummary(
                code,
                typeof (/** @type {{ message?: unknown }} */ (error)?.message) === "string"
                    ? /** @type {{ message: string }} */ (error).message
                    : ""
            );
            const badge = documentObject.createElement("span");
            badge.className = "sf-thumb-badge sf-thumb-badge-error";
            badge.setAttribute("data-sf-thumb-error-badge", code);
            badge.title = message;
            badge.textContent = "!";
            statusBadge = badge;
            thumb.appendChild(badge);
        },
        onReady(result) {
            clearStatusBadge();
            if (result.animated) {
                const badge = documentObject.createElement("span");
                badge.className = "sf-thumb-badge sf-thumb-badge-anim";
                badge.setAttribute("data-sf-thumb-animated-badge", "true");
                badge.textContent = "ANIM";
                statusBadge = badge;
                thumb.appendChild(badge);
            }
        },
        onUnsupported() {
            clearStatusBadge();
        },
        placeholderElement: placeholder,
        preserveAnimation: true,
        size: "md",
        tileElement: thumb,
    });
}

/**
 * Builds the leading `20x20` icon or lazy `sm` thumbnail slot for List rows.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {PaneThumbnailScope | null} thumbnailScope Active pane thumbnail scope.
 * @returns {Element}
 */
function buildRowLeadingVisual(documentObject, uiDom, entry, model, thumbnailScope) {
    const icon = createEntryRowIcon(documentObject, uiDom, entry, "sf-row-icon");
    if (!thumbnailScope || !isThumbnailEligibleEntry(entry)) {
        return icon;
    }
    const slot = uiDom.createElement(documentObject, "span", { className: "sf-row-thumb-slot" });
    const placeholder = uiDom.createElement(documentObject, "span", {
        children: icon,
        className: "sf-row-thumb-placeholder",
    });
    const imageElement = /** @type {HTMLImageElement} */ (documentObject.createElement("img"));
    imageElement.className = "sf-row-thumb-img";
    imageElement.alt = "";
    slot.append(placeholder, imageElement);
    const clearSlotTitle = () => slot.removeAttribute("title");
    thumbnailScope.registerSlot({
        entry,
        imageElement,
        mode: model.capabilities.mode,
        onDetach: clearSlotTitle,
        onError(error, code) {
            const fallback =
                typeof (/** @type {{ message?: unknown }} */ (error)?.message) === "string"
                    ? /** @type {{ message: string }} */ (error).message
                    : "";
            slot.title = formatThumbnailErrorSummary(code, fallback);
        },
        onReady: clearSlotTitle,
        onUnsupported: clearSlotTitle,
        placeholderElement: placeholder,
        preserveAnimation: false,
        size: "sm",
        tileElement: slot,
    });
    return slot;
}

/**
 * Builds the expand/collapse chevron button for directory list rows, or a spacer otherwise.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {boolean} expanded Whether directory is currently expanded.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildListRowChevron(documentObject, uiDom, entry, expanded, model) {
    if (!entry.isDir || model.location.kind !== "directory" || hasActiveSearchQuery(model.searchQuery)) {
        return uiDom.createElement(documentObject, "span", { className: "sf-chevron-spacer" });
    }
    const attrs = { "aria-expanded": String(expanded), "aria-label": expanded ? `Collapse ${entry.name}` : `Expand ${entry.name}`, "data-sf-expand-dir": entry.path };
    const toggle = uiDom.createElement(documentObject, "button", { attrs, className: "sf-chevron-btn", type: "button" });
    toggle.appendChild(createUiIcon(documentObject, uiDom, expanded ? "chevron-down" : "chevron-right", "sf-chevron-icon", "sm"));
    return toggle;
}

/**
 * Builds the flex filename wrapper containing highlighted name, optional subpath, and state badges.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {string} nameClassName Filename element CSS class (`sf-row-name`).
 * @param {string} nameTitle Tooltip title on the filename element.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildNameWrap(documentObject, uiDom, entry, nameClassName, nameTitle, model) {
    const wrap = uiDom.createElement(documentObject, "div", { className: "sf-row-name-wrap" });
    const nameElement = uiDom.createElement(documentObject, "span", { className: nameClassName, title: nameTitle });
    appendHighlightedText(documentObject, uiDom, nameElement, entry.name, model.searchQuery);
    wrap.appendChild(nameElement);
    const subpath = resolveEntrySubpath(entry, model);
    if (subpath.length > 0) {
        wrap.appendChild(uiDom.createElement(documentObject, "span", { className: "sf-row-subpath", textContent: subpath, title: subpath }));
    }
    const flags = buildEntryFlags(documentObject, uiDom, entry);
    if (flags) {
        wrap.appendChild(flags);
    }
    return wrap;
}

/**
 * Composes CSS class names for a file row or grid tile.
 * @param {string} baseClass Base CSS class name.
 * @param {boolean} selected Whether item is selected.
 * @param {boolean} isCursor Whether item has focus cursor.
 * @param {boolean} isCut Whether item is queued for Cut.
 * @param {boolean} [isHidden] Whether entry is hidden.
 * @returns {string}
 */
function buildRowClassName(baseClass, selected, isCursor, isCut, isHidden = false) {
    return `${baseClass}${selected ? " sf-item-selected" : ""}${isCursor ? " sf-item-cursor" : ""}${isCut ? " sf-item-cut" : ""}${isHidden ? " sf-item-hidden" : ""}`;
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
        cursorNode: null, cutNodes: new Set(),
        liveSelection: { cursorId: model.cursorId ?? null, cutPaths: model.cutPaths ?? EMPTY_STRING_SET, selectedIds: model.selectedIds ?? EMPTY_STRING_SET },
        rootChild, rowIndexByPath: new Map(), rowNodesByPath: new Map(), selectedNodes: new Set(),
        thumbnailScope: null, viewMode, virtualizer: null,
    };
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
 * Mounts a virtualized collection in a single pass, reading external scroll metrics before mutating `host`.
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
    let mounted = false;
    const virtualizer = createPaneVirtualizer({
        globalObject: model.globalObject,
        onRenderWindow(windowState) {
            if (mounted && getValidContentIndex(host) !== index) {
                virtualizer.dispose();
                return;
            }
            renderVirtualWindowSlice(documentObject, ui.dom, itemsContainer, index, model, buildItemNode, nowMs, windowState, scrollContainer, mounted);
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
 * Mounts one virtualized `[startIndex, endIndex)` slice with top/bottom spacers using live selection state.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLElement} itemsContainer Destination listbox element.
 * @param {PaneContentDomIndex} index Active pane DOM index.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {PaneItemNodeBuilder} buildItemNode Row or tile element builder.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @param {VirtualWindowState} windowState Active virtual window geometry.
 */
function renderVirtualWindowSlice(documentObject, uiDom, itemsContainer, index, model, buildItemNode, nowMs, windowState, scrollContainer, observeImmediately) {
    index.thumbnailScope?.dispose();
    index.thumbnailScope = createPaneThumbnailScopeForSpec(documentObject, model, scrollContainer);
    index.rowNodesByPath.clear();
    index.selectedNodes.clear();
    index.cutNodes.clear();
    index.cursorNode = null;
    const windowModel = { ...model, ...index.liveSelection };
    const rowGapPx = index.viewMode === "grid" ? GRID_ROW_GAP_PX : LIST_ROW_GAP_PX;
    const createSpacer = (markerAttribute, heightPx) => {
        const spacer = uiDom.createElement(documentObject, "div", { attrs: { "aria-hidden": "true", [markerAttribute]: "true" }, className: "sf-virtual-spacer" });
        spacer.style.height = `${Math.max(0, heightPx - rowGapPx)}px`;
        return spacer;
    };
    const fragment = documentObject.createDocumentFragment();
    if (windowState.topSpacerPx > 0) {
        fragment.appendChild(createSpacer("data-sf-virtual-top", windowState.topSpacerPx));
    }
    const visibleRows = model.visibleRows;
    const endIndex = Math.min(visibleRows.length, windowState.endIndex);
    for (let rowIndex = windowState.startIndex; rowIndex < endIndex; rowIndex += 1) {
        const row = visibleRows[rowIndex];
        const itemNode = buildItemNode(documentObject, uiDom, row, windowModel, nowMs, index.thumbnailScope);
        registerIndexedRowNode(index, row.entry.path, itemNode, windowModel);
        fragment.appendChild(itemNode);
    }
    if (windowState.bottomSpacerPx > 0) {
        fragment.appendChild(createSpacer("data-sf-virtual-bottom", windowState.bottomSpacerPx));
    }
    itemsContainer.replaceChildren(fragment);
    if (observeImmediately) {
        index.thumbnailScope?.observeAll();
    }
}

/**
 * Resolves the relative display subpath shown beside/below entry names in search results and Recents.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {string}
 */
function resolveEntrySubpath(entry, model) {
    return hasActiveSearchQuery(model.searchQuery) || model.location.kind === "recents"
        ? computeEntryDisplaySubpath(entry, model.location, model.capabilities)
        : "";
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

/** @typedef {import("./fs_adapter.js").ExplorerEntry} ExplorerEntry */
/** @typedef {import("./file_browser_pane_view.js").PaneDomRefs} PaneDomRefs */
/** @typedef {import("./file_browser_pane_view.js").PaneRenderModel} PaneRenderModel */
/** @typedef {import("./file_browser_pane_view.js").PaneSelectionModel} PaneSelectionModel */
/** @typedef {import("./file_browser_pane_view.js").VisiblePaneRow} VisiblePaneRow */
/** @typedef {import("./file_browser_thumbnails.js").PaneThumbnailScope} PaneThumbnailScope */
/** @typedef {import("./file_browser_virtualizer.js").PaneVirtualizerController} PaneVirtualizerController */
/** @typedef {import("./file_browser_virtualizer.js").VirtualWindowState} VirtualWindowState */
/** @typedef {{ buildItemNode: PaneItemNodeBuilder, itemsContainer: HTMLElement, nowMs: number, rootElement: HTMLElement, scrollContainer: HTMLElement }} PaneCollectionMountSpec */
/** @typedef {(documentObject: Document, uiDom: Readonly<StratomiconUiDomApi>, row: VisiblePaneRow, model: PaneRenderModel, nowMs: number, thumbnailScope: PaneThumbnailScope | null) => HTMLElement} PaneItemNodeBuilder */
/** @typedef {{ cursorNode: HTMLElement | null, cutNodes: Set<HTMLElement>, liveSelection: { cursorId: string | null, cutPaths: ReadonlySet<string>, selectedIds: ReadonlySet<string> }, rootChild: HTMLElement | null, rowIndexByPath: Map<string, number>, rowNodesByPath: Map<string, HTMLElement>, selectedNodes: Set<HTMLElement>, thumbnailScope: PaneThumbnailScope | null, viewMode: "grid" | "list", virtualizer: PaneVirtualizerController | null }} PaneContentDomIndex */
