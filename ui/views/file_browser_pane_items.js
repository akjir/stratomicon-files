// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure safe-DOM item, header, flag, empty-state, and lazy thumbnail slot builders for
 * `stratomicon-files` List and Grid views.
 */

import {
    formatEntryTimestamp,
    formatFileSize,
    formatFolderItemCount,
} from "../domain/file_browser_formatters.js";
import {
    computeEntryDisplaySubpath,
    defaultSortDirectionForField,
    parseSearchQuery,
    splitHighlightSegments,
} from "../domain/file_browser_sort.js";
import {
    formatThumbnailErrorSummary,
    isThumbnailEligibleEntry,
} from "../domain/file_browser_thumbnail_policy.js";
import { getFirstElementChild } from "../domain/file_browser_ui_helpers.js";
import { createEntryRowIcon, createPreviewPlaceholderSvg, createUiIcon } from "./file_icons.js";

/** @type {WeakMap<Element, string>} */
const HEADER_BUTTON_ICON = new WeakMap();
/** @type {WeakMap<HTMLElement, Element>} */
const ITEM_THUMBNAIL_TARGETS = new WeakMap();
const LIST_HEADER_COLUMNS = Object.freeze([
    Object.freeze({ alignRight: false, columnKey: "name", label: "Name" }),
    Object.freeze({ alignRight: true, columnKey: "size", label: "Size" }),
    Object.freeze({ alignRight: true, columnKey: "modified", label: "Modified" }),
]);

/**
 * Builds a clean empty-state note tailored to Trash, Recents, Search, or an empty folder.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
export function buildEmptyNote(documentObject, ui, model) {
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
    return ui.components.createEmptyState(documentObject, { className: "sf-empty-state", title: text });
}

/**
 * Builds one Grid view tile with SVG placeholder, highlighted name, optional subpath, metadata, and flags.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {VisiblePaneRow} row Visible row record.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @param {PaneThumbnailScope | null} thumbnailScope Active pane thumbnail scope.
 * @param {import("../domain/file_browser_sort.js").ParsedSearchQuery | null} [parsedSearchQuery] Optional pre-parsed search query.
 * @returns {HTMLElement}
 */
export function buildGridTile(documentObject, uiDom, row, model, nowMs, thumbnailScope, parsedSearchQuery = undefined) {
    const { entry } = row;
    const searchActive =
        parsedSearchQuery !== undefined ? parsedSearchQuery !== null : hasActiveSearchQuery(model.searchQuery);
    const tile = buildItemElement(documentObject, "sf-grid-tile", entry, model);

    const thumb = documentObject.createElement("div");
    thumb.className = "sf-grid-thumb";
    const placeholder = documentObject.createElement("div");
    placeholder.className = "sf-grid-thumb-placeholder";
    placeholder.appendChild(createPreviewPlaceholderSvg(documentObject, uiDom, entry, "tile"));
    thumb.appendChild(placeholder);
    const observeTarget = bindGridTileThumbnail(documentObject, thumb, placeholder, entry, model, thumbnailScope);
    if (observeTarget !== null) {
        ITEM_THUMBNAIL_TARGETS.set(tile, observeTarget);
    }

    const nameElement = documentObject.createElement("div");
    nameElement.className = "sf-grid-name";
    nameElement.title = entry.name;
    appendHighlightedText(documentObject, nameElement, entry.name, model.searchQuery, parsedSearchQuery);
    tile.append(thumb, nameElement);

    const subpath = resolveEntrySubpath(entry, model, searchActive);
    if (subpath.length > 0) {
        const subpathNode = documentObject.createElement("div");
        subpathNode.className = "sf-grid-subpath";
        subpathNode.textContent = subpath;
        subpathNode.title = subpath;
        tile.appendChild(subpathNode);
    }

    const sizeOrCount = entry.isDir ? formatFolderItemCount(entry.childCount) : formatFileSize(entry.sizeBytes);
    const dateLabel = formatEntryTimestamp(entry.modifiedAtMs, nowMs);
    const metaText = sizeOrCount && dateLabel ? `${sizeOrCount} · ${dateLabel}` : sizeOrCount || dateLabel;
    const metaNode = documentObject.createElement("div");
    metaNode.className = "sf-grid-meta skit-tabular";
    metaNode.textContent = metaText;
    tile.appendChild(metaNode);

    const flags = buildEntryFlags(documentObject, uiDom, entry, "sf-grid-flags");
    if (flags !== null) {
        tile.appendChild(flags);
    }
    return tile;
}

/**
 * Builds the sticky sortable 5-column header row for List view matching `.sf-list-row`.
 * Places `aria-sort` strictly on each `role="columnheader"` cell wrapper rather than bare `<button>`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
export function buildListColumnHeader(documentObject, uiDom, model) {
    const header = documentObject.createElement("div");
    header.className = "sf-list-header";
    header.setAttribute("role", "row");

    for (let spacerIndex = 0; spacerIndex < 2; spacerIndex += 1) {
        const spacer = documentObject.createElement("span");
        spacer.className = "sf-chevron-spacer";
        spacer.setAttribute("aria-hidden", "true");
        header.appendChild(spacer);
    }

    const sortBy = typeof model.sortBy === "string" && model.sortBy.length > 0 ? model.sortBy : "name";
    const direction =
        model.sortDirection === "asc" || model.sortDirection === "desc"
            ? model.sortDirection
            : defaultSortDirectionForField(sortBy);
    const iconToken = direction === "asc" ? "chevron-up" : "chevron-down";

    for (let index = 0; index < LIST_HEADER_COLUMNS.length; index += 1) {
        const column = LIST_HEADER_COLUMNS[index];
        const isActive =
            column.columnKey === "modified" ? sortBy === "newest" || sortBy === "oldest" : sortBy === column.columnKey;
        const ariaSort = isActive ? (direction === "asc" ? "ascending" : "descending") : "none";
        const columnHeader = documentObject.createElement("div");
        columnHeader.setAttribute("aria-sort", ariaSort);
        columnHeader.setAttribute("data-sf-sort-column", column.columnKey);
        columnHeader.setAttribute("role", "columnheader");

        const button = documentObject.createElement("button");
        button.type = "button";
        button.className = `sf-list-header-btn${column.alignRight ? " sf-list-header-btn-right" : ""}${isActive ? " sf-list-header-btn-active" : ""}`;
        button.textContent = column.label;
        if (isActive) {
            button.appendChild(createUiIcon(documentObject, uiDom, iconToken, "sf-list-header-sort-icon"));
            HEADER_BUTTON_ICON.set(button, iconToken);
        }
        columnHeader.appendChild(button);
        header.appendChild(columnHeader);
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
 * @param {PaneThumbnailScope | null} thumbnailScope Active pane thumbnail scope.
 * @param {import("../domain/file_browser_sort.js").ParsedSearchQuery | null} [parsedSearchQuery] Optional pre-parsed search query.
 * @returns {HTMLElement}
 */
export function buildListRow(documentObject, uiDom, row, model, nowMs, thumbnailScope, parsedSearchQuery = undefined) {
    const { depth, entry, expanded } = row;
    const searchActive =
        parsedSearchQuery !== undefined ? parsedSearchQuery !== null : hasActiveSearchQuery(model.searchQuery);
    const rowElement = buildItemElement(documentObject, "sf-list-row", entry, model);
    if (depth > 0) {
        rowElement.style.paddingLeft = `${12 + depth * 18}px`;
    }
    const { element: leadingVisual, observeTarget } = buildRowLeadingVisual(
        documentObject,
        uiDom,
        entry,
        model,
        thumbnailScope
    );
    if (observeTarget !== null) {
        ITEM_THUMBNAIL_TARGETS.set(rowElement, observeTarget);
    }

    const sizeNode = documentObject.createElement("span");
    sizeNode.className = "sf-row-size skit-tabular";
    sizeNode.textContent = entry.isDir ? formatFolderItemCount(entry.childCount) : formatFileSize(entry.sizeBytes);

    const dateNode = documentObject.createElement("span");
    dateNode.className = "sf-row-date skit-tabular";
    dateNode.textContent = formatEntryTimestamp(entry.modifiedAtMs, nowMs);

    rowElement.append(
        buildListRowChevron(documentObject, uiDom, entry, expanded, model, searchActive),
        leadingVisual,
        buildNameWrap(documentObject, uiDom, entry, "sf-row-name", entry.path, model, parsedSearchQuery, searchActive),
        sizeNode,
        dateNode
    );
    return rowElement;
}

/**
 * Returns and removes the registered thumbnail observe target associated with `itemNode`, if any.
 * @param {HTMLElement} itemNode Mounted row or tile DOM element.
 * @returns {Element | null}
 */
export function consumeItemThumbnailTarget(itemNode) {
    const target = ITEM_THUMBNAIL_TARGETS.get(itemNode) ?? null;
    if (target !== null) {
        ITEM_THUMBNAIL_TARGETS.delete(itemNode);
    }
    return target;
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
 * Parses `searchQuery` once per pane render, returning `null` when no active search query is present.
 * @param {unknown} searchQuery Raw search query string.
 * @returns {import("../domain/file_browser_sort.js").ParsedSearchQuery | null}
 */
export function resolveParsedSearchQuery(searchQuery) {
    return hasActiveSearchQuery(searchQuery) ? parseSearchQuery(searchQuery) : null;
}

/**
 * Synchronizes `aria-sort`, `.sf-list-header-btn-active`, and sort chevron icons in place on
 * existing List column header buttons so keyboard focus on `Name`/`Size`/`Modified` is preserved.
 * Returns `false` if `headerElement` lacks the expected 3-column DOM structure.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLElement | null | undefined} headerElement Mounted `.sf-list-header` row element.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {boolean}
 */
export function syncListColumnHeader(documentObject, uiDom, headerElement, model) {
    if (!headerElement || headerElement.children.length !== LIST_HEADER_COLUMNS.length + 2) {
        return false;
    }
    const sortBy = typeof model.sortBy === "string" && model.sortBy.length > 0 ? model.sortBy : "name";
    const direction =
        model.sortDirection === "asc" || model.sortDirection === "desc"
            ? model.sortDirection
            : defaultSortDirectionForField(sortBy);
    const activeIconToken = direction === "asc" ? "chevron-up" : "chevron-down";

    for (let index = 0; index < LIST_HEADER_COLUMNS.length; index += 1) {
        const column = LIST_HEADER_COLUMNS[index];
        const columnHeader = headerElement.children[index + 2];
        const button = columnHeader ? getFirstElementChild(columnHeader) : null;
        if (
            !columnHeader ||
            columnHeader.getAttribute("data-sf-sort-column") !== column.columnKey ||
            !button ||
            button.tagName !== "BUTTON"
        ) {
            return false;
        }
        const isActive =
            column.columnKey === "modified" ? sortBy === "newest" || sortBy === "oldest" : sortBy === column.columnKey;
        const ariaSort = isActive ? (direction === "asc" ? "ascending" : "descending") : "none";
        if (columnHeader.getAttribute("aria-sort") !== ariaSort) {
            columnHeader.setAttribute("aria-sort", ariaSort);
        }
        button.classList.toggle("sf-list-header-btn-active", isActive);
        const existingIcon = button.children[0] ?? null;
        if (!isActive) {
            existingIcon?.remove();
            HEADER_BUTTON_ICON.delete(button);
        } else if (!existingIcon || HEADER_BUTTON_ICON.get(button) !== activeIconToken) {
            existingIcon?.remove();
            button.appendChild(createUiIcon(documentObject, uiDom, activeIconToken, "sf-list-header-sort-icon"));
            HEADER_BUTTON_ICON.set(button, activeIconToken);
        }
    }
    return true;
}

/**
 * Populates `targetElement` with `text`, wrapping matched search spans in safe `<mark>` nodes.
 * Uses a fast `textContent` path when `nameQuery` is empty or unmatched.
 * @param {Document} documentObject DOM document factory.
 * @param {HTMLElement} targetElement Destination text element.
 * @param {string} text Raw text content.
 * @param {string} rawQuery Raw search query string.
 * @param {import("../domain/file_browser_sort.js").ParsedSearchQuery | null | undefined} parsedSearchQuery Optional pre-parsed search query.
 */
function appendHighlightedText(documentObject, targetElement, text, rawQuery, parsedSearchQuery) {
    const query =
        parsedSearchQuery !== undefined ? parsedSearchQuery : resolveParsedSearchQuery(rawQuery);
    if (query === null || query.nameQuery.length === 0) {
        targetElement.textContent = text;
        return;
    }
    const segments = splitHighlightSegments(text, query);
    if (segments.length === 0 || (segments.length === 1 && !segments[0].match)) {
        targetElement.textContent = text;
        return;
    }
    for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index];
        if (segment.match) {
            const mark = documentObject.createElement("mark");
            mark.className = "sf-search-mark";
            mark.textContent = segment.text;
            targetElement.appendChild(mark);
        } else {
            targetElement.appendChild(documentObject.createTextNode(segment.text));
        }
    }
}

/**
 * Registers a lazy `md` thumbnail slot on a Grid tile when the host provides `context.thumbnails`.
 * Returns the observed thumbnail container element when registered, or `null` otherwise.
 * @param {Document} documentObject DOM document factory.
 * @param {HTMLElement} thumb Grid thumbnail container element.
 * @param {HTMLElement} placeholder SVG placeholder wrapper element.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {PaneThumbnailScope | null} thumbnailScope Active pane thumbnail scope.
 * @returns {Element | null}
 */
function bindGridTileThumbnail(documentObject, thumb, placeholder, entry, model, thumbnailScope) {
    if (!thumbnailScope || !isThumbnailEligibleEntry(entry)) {
        return null;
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
    return thumb;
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
    const isSymlink = entry.isSymlink === true;
    const isExecutable = !entry.isDir && entry.isExecutable === true;
    const isReadonly = entry.isReadonly === true;
    if (!isSymlink && !isExecutable && !isReadonly) {
        return null;
    }
    const container = documentObject.createElement("span");
    container.className = className;
    if (isSymlink) {
        appendEntryFlagBadge(
            documentObject,
            uiDom,
            container,
            "symlink",
            "link",
            entry.symlinkTarget ? `Symlink -> ${entry.symlinkTarget}` : "Symlink",
            "sf-entry-flag"
        );
    }
    if (isExecutable) {
        appendEntryFlagBadge(
            documentObject,
            uiDom,
            container,
            "executable",
            "terminal",
            "Executable",
            "sf-entry-flag sf-entry-flag-exec"
        );
    }
    if (isReadonly) {
        appendEntryFlagBadge(
            documentObject,
            uiDom,
            container,
            "readonly",
            "lock",
            "Read-only",
            "sf-entry-flag"
        );
    }
    return container;
}

/**
 * Appends one icon flag badge span into `container`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLElement} container Flag wrapper span.
 * @param {string} flagKind Data flag identifier.
 * @param {string} iconName UI icon token.
 * @param {string} title Hover tooltip text.
 * @param {string} badgeClass CSS class string.
 */
function appendEntryFlagBadge(documentObject, uiDom, container, flagKind, iconName, title, badgeClass) {
    const badge = documentObject.createElement("span");
    badge.className = badgeClass;
    badge.title = title;
    badge.setAttribute("data-sf-flag", flagKind);
    badge.appendChild(createUiIcon(documentObject, uiDom, iconName, "sf-entry-flag-icon"));
    container.appendChild(badge);
}

/**
 * Builds the outer selectable `div` with ARIA, folder drop-target, and state classes for one entry.
 * @param {Document} documentObject DOM document factory.
 * @param {string} baseClass View-specific item CSS class name.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildItemElement(documentObject, baseClass, entry, model) {
    const selected = model.selectedIds.has(entry.path);
    const element = documentObject.createElement("div");
    element.className = buildRowClassName(
        baseClass,
        selected,
        model.cursorId === entry.path,
        model.cutPaths.has(entry.path),
        entry.isHidden === true
    );
    element.setAttribute("aria-label", entry.name);
    element.setAttribute("aria-selected", selected ? "true" : "false");
    element.setAttribute("data-sf-entry-path", entry.path);
    element.setAttribute("role", "option");
    if (entry.isDir && entry.trashId === null && model.location.kind !== "trash") {
        element.setAttribute("data-sf-drop-dir", entry.path);
    }
    return element;
}

/**
 * Builds the expand/collapse chevron button for directory list rows, or a spacer otherwise.
 * Removes the chevron from sequential Tab order (`tabindex="-1"`) so `role="option"` stays single-stop.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {boolean} expanded Whether directory is currently expanded.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {boolean} searchActive Whether search filtering is currently active.
 * @returns {HTMLElement}
 */
function buildListRowChevron(documentObject, uiDom, entry, expanded, model, searchActive) {
    if (!entry.isDir || model.location.kind !== "directory" || searchActive) {
        const spacer = documentObject.createElement("span");
        spacer.className = "sf-chevron-spacer";
        return spacer;
    }
    const toggle = documentObject.createElement("button");
    toggle.type = "button";
    toggle.className = "sf-chevron-btn";
    toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    toggle.setAttribute("aria-label", expanded ? `Collapse ${entry.name}` : `Expand ${entry.name}`);
    toggle.setAttribute("data-sf-expand-dir", entry.path);
    toggle.setAttribute("tabindex", "-1");
    toggle.appendChild(
        createUiIcon(documentObject, uiDom, expanded ? "chevron-down" : "chevron-right", "sf-chevron-icon", "sm")
    );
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
 * @param {import("../domain/file_browser_sort.js").ParsedSearchQuery | null | undefined} parsedSearchQuery Optional pre-parsed search query.
 * @param {boolean} searchActive Whether search filtering is currently active.
 * @returns {HTMLElement}
 */
function buildNameWrap(
    documentObject,
    uiDom,
    entry,
    nameClassName,
    nameTitle,
    model,
    parsedSearchQuery,
    searchActive
) {
    const wrap = documentObject.createElement("div");
    wrap.className = "sf-row-name-wrap";

    const nameElement = documentObject.createElement("span");
    nameElement.className = nameClassName;
    nameElement.title = nameTitle;
    appendHighlightedText(documentObject, nameElement, entry.name, model.searchQuery, parsedSearchQuery);
    wrap.appendChild(nameElement);

    const subpath = resolveEntrySubpath(entry, model, searchActive);
    if (subpath.length > 0) {
        const subpathNode = documentObject.createElement("span");
        subpathNode.className = "sf-row-subpath";
        subpathNode.textContent = subpath;
        subpathNode.title = subpath;
        wrap.appendChild(subpathNode);
    }
    const flags = buildEntryFlags(documentObject, uiDom, entry);
    if (flags !== null) {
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
 * Builds the leading `20x20` icon or lazy `sm` thumbnail slot for List rows, returning both the
 * visual node and optional `observeTarget` so `isThumbnailEligibleEntry` runs only once per row.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {PaneThumbnailScope | null} thumbnailScope Active pane thumbnail scope.
 * @returns {{ element: Element, observeTarget: Element | null }}
 */
function buildRowLeadingVisual(documentObject, uiDom, entry, model, thumbnailScope) {
    const icon = createEntryRowIcon(documentObject, uiDom, entry, "sf-row-icon");
    if (!thumbnailScope || !isThumbnailEligibleEntry(entry)) {
        return { element: icon, observeTarget: null };
    }
    const slot = documentObject.createElement("span");
    slot.className = "sf-row-thumb-slot";
    const placeholder = documentObject.createElement("span");
    placeholder.className = "sf-row-thumb-placeholder";
    placeholder.appendChild(icon);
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
    return { element: slot, observeTarget: slot };
}

/**
 * Resolves the relative display subpath shown beside/below entry names in search results and Recents.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {boolean} searchActive Whether search filtering is currently active.
 * @returns {string}
 */
function resolveEntrySubpath(entry, model, searchActive) {
    return searchActive || model.location.kind === "recents"
        ? computeEntryDisplaySubpath(entry, model.location, model.capabilities)
        : "";
}

/** @typedef {import("../adapters/fs_adapter.js").ExplorerEntry} ExplorerEntry */
/** @typedef {import("./file_browser_pane_view.js").PaneRenderModel} PaneRenderModel */
/** @typedef {import("./file_browser_pane_view.js").VisiblePaneRow} VisiblePaneRow */
/** @typedef {import("../ops/file_browser_thumbnails.js").PaneThumbnailScope} PaneThumbnailScope */
