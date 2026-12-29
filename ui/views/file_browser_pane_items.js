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
    splitHighlightSegments,
} from "../domain/file_browser_sort.js";
import {
    formatThumbnailErrorSummary,
    isThumbnailEligibleEntry,
} from "../domain/file_browser_thumbnail_policy.js";
import { createEntryRowIcon, createPreviewPlaceholderSvg, createUiIcon } from "./file_icons.js";

/** @type {WeakMap<HTMLElement, Element>} */
const ITEM_THUMBNAIL_TARGETS = new WeakMap();
const LIST_HEADER_COLUMNS = Object.freeze([
    Object.freeze({ alignRight: false, columnKey: "name", label: "Name" }),
    Object.freeze({ alignRight: true, columnKey: "size", label: "Size" }),
    Object.freeze({ alignRight: true, columnKey: "modified", label: "Modified" }),
]);

/**
 * Populates `targetElement` with `text`, wrapping matched search spans in safe `<mark>` nodes.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLElement} targetElement Destination text element.
 * @param {string} text Raw text content.
 * @param {string} rawQuery Raw search query string.
 */
export function appendHighlightedText(documentObject, uiDom, targetElement, text, rawQuery) {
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
export function bindGridTileThumbnail(documentObject, thumb, placeholder, entry, model, thumbnailScope) {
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
 * Builds inline indicator badges for symlink, executable file, and read-only entry states.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {ExplorerEntry} entry Explorer entry.
 * @param {string} [className] Wrapper CSS class name.
 * @returns {HTMLElement | null}
 */
export function buildEntryFlags(documentObject, uiDom, entry, className = "sf-entry-flags") {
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
 * @param {PaneThumbnailScope | null} thumbnailScope Active pane thumbnail scope.
 * @returns {HTMLElement}
 */
export function buildGridTile(documentObject, uiDom, row, model, nowMs, thumbnailScope) {
    const { entry } = row;
    const tile = buildItemElement(documentObject, uiDom, "sf-grid-tile", entry, model);
    const thumb = uiDom.createElement(documentObject, "div", { className: "sf-grid-thumb" });
    const placeholder = uiDom.createElement(documentObject, "div", {
        children: createPreviewPlaceholderSvg(documentObject, uiDom, entry, "tile"),
        className: "sf-grid-thumb-placeholder",
    });
    thumb.appendChild(placeholder);
    const observeTarget = bindGridTileThumbnail(documentObject, thumb, placeholder, entry, model, thumbnailScope);
    if (observeTarget) {
        ITEM_THUMBNAIL_TARGETS.set(tile, observeTarget);
    }
    const nameElement = uiDom.createElement(documentObject, "div", { className: "sf-grid-name", title: entry.name });
    appendHighlightedText(documentObject, uiDom, nameElement, entry.name, model.searchQuery);
    tile.append(thumb, nameElement);

    const subpath = resolveEntrySubpath(entry, model);
    if (subpath.length > 0) {
        tile.appendChild(
            uiDom.createElement(documentObject, "div", {
                className: "sf-grid-subpath",
                textContent: subpath,
                title: subpath,
            })
        );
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
 * Builds the sticky sortable 5-column header row for List view matching `.sf-list-row`.
 * Places `aria-sort` strictly on each `role="columnheader"` cell wrapper rather than bare `<button>`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
export function buildListColumnHeader(documentObject, uiDom, model) {
    const header = uiDom.createElement(documentObject, "div", {
        attrs: { role: "row" },
        className: "sf-list-header",
    });
    const spacer = { attrs: { "aria-hidden": "true" }, className: "sf-chevron-spacer" };
    header.append(uiDom.createElement(documentObject, "span", spacer), uiDom.createElement(documentObject, "span", spacer));
    const sortBy = typeof model.sortBy === "string" && model.sortBy.length > 0 ? model.sortBy : "name";
    const direction =
        model.sortDirection === "asc" || model.sortDirection === "desc"
            ? model.sortDirection
            : defaultSortDirectionForField(sortBy);
    for (let index = 0; index < LIST_HEADER_COLUMNS.length; index += 1) {
        const column = LIST_HEADER_COLUMNS[index];
        const isActive =
            column.columnKey === "modified" ? sortBy === "newest" || sortBy === "oldest" : sortBy === column.columnKey;
        const ariaSort = isActive ? (direction === "asc" ? "ascending" : "descending") : "none";
        const className = uiDom.composeClasses(
            "sf-list-header-btn",
            column.alignRight && "sf-list-header-btn-right",
            isActive && "sf-list-header-btn-active"
        );
        const columnHeader = uiDom.createElement(documentObject, "div", {
            attrs: {
                "aria-sort": ariaSort,
                "data-sf-sort-column": column.columnKey,
                role: "columnheader",
            },
        });
        const button = uiDom.createElement(documentObject, "button", {
            className,
            textContent: column.label,
            type: "button",
        });
        if (isActive) {
            button.appendChild(
                createUiIcon(
                    documentObject,
                    uiDom,
                    direction === "asc" ? "chevron-up" : "chevron-down",
                    "sf-list-header-sort-icon"
                )
            );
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
 * @returns {HTMLElement}
 */
export function buildListRow(documentObject, uiDom, row, model, nowMs, thumbnailScope) {
    const { depth, entry, expanded } = row;
    const rowElement = buildItemElement(documentObject, uiDom, "sf-list-row", entry, model);
    if (depth > 0) {
        rowElement.style.paddingLeft = `${12 + depth * 18}px`;
    }
    const leadingVisual = buildRowLeadingVisual(documentObject, uiDom, entry, model, thumbnailScope);
    if (thumbnailScope && isThumbnailEligibleEntry(entry)) {
        ITEM_THUMBNAIL_TARGETS.set(rowElement, leadingVisual);
    }
    const sizeText = entry.isDir ? formatFolderItemCount(entry.childCount) : formatFileSize(entry.sizeBytes);
    rowElement.append(
        buildListRowChevron(documentObject, uiDom, entry, expanded, model),
        leadingVisual,
        buildNameWrap(documentObject, uiDom, entry, "sf-row-name", entry.path, model),
        uiDom.createElement(documentObject, "span", { className: "sf-row-size skit-tabular", textContent: sizeText }),
        uiDom.createElement(documentObject, "span", {
            className: "sf-row-date skit-tabular",
            textContent: formatEntryTimestamp(entry.modifiedAtMs, nowMs),
        })
    );
    return rowElement;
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
export function buildNameWrap(documentObject, uiDom, entry, nameClassName, nameTitle, model) {
    const wrap = uiDom.createElement(documentObject, "div", { className: "sf-row-name-wrap" });
    const nameElement = uiDom.createElement(documentObject, "span", { className: nameClassName, title: nameTitle });
    appendHighlightedText(documentObject, uiDom, nameElement, entry.name, model.searchQuery);
    wrap.appendChild(nameElement);
    const subpath = resolveEntrySubpath(entry, model);
    if (subpath.length > 0) {
        wrap.appendChild(
            uiDom.createElement(documentObject, "span", {
                className: "sf-row-subpath",
                textContent: subpath,
                title: subpath,
            })
        );
    }
    const flags = buildEntryFlags(documentObject, uiDom, entry);
    if (flags) {
        wrap.appendChild(flags);
    }
    return wrap;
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
export function buildRowLeadingVisual(documentObject, uiDom, entry, model, thumbnailScope) {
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
    const attrs = {
        "aria-label": entry.name,
        "aria-selected": String(selected),
        "data-sf-entry-path": entry.path,
        role: "option",
    };
    if (entry.isDir && entry.trashId === null && model.location.kind !== "trash") {
        attrs["data-sf-drop-dir"] = entry.path;
    }
    const className = buildRowClassName(
        baseClass,
        selected,
        model.cursorId === entry.path,
        model.cutPaths.has(entry.path),
        entry.isHidden === true
    );
    return uiDom.createElement(documentObject, "div", { attrs, className });
}

/**
 * Builds the expand/collapse chevron button for directory list rows, or a spacer otherwise.
 * Removes the chevron from sequential Tab order (`tabindex="-1"`) so `role="option"` stays single-stop.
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
    const attrs = {
        "aria-expanded": String(expanded),
        "aria-label": expanded ? `Collapse ${entry.name}` : `Expand ${entry.name}`,
        "data-sf-expand-dir": entry.path,
        tabindex: "-1",
    };
    const toggle = uiDom.createElement(documentObject, "button", {
        attrs,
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
 * @param {boolean} [isHidden] Whether entry is hidden.
 * @returns {string}
 */
function buildRowClassName(baseClass, selected, isCursor, isCut, isHidden = false) {
    return `${baseClass}${selected ? " sf-item-selected" : ""}${isCursor ? " sf-item-cursor" : ""}${isCut ? " sf-item-cut" : ""}${isHidden ? " sf-item-hidden" : ""}`;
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

/** @typedef {import("../adapters/fs_adapter.js").ExplorerEntry} ExplorerEntry */
/** @typedef {import("./file_browser_pane_view.js").PaneRenderModel} PaneRenderModel */
/** @typedef {import("./file_browser_pane_view.js").VisiblePaneRow} VisiblePaneRow */
/** @typedef {import("../ops/file_browser_thumbnails.js").PaneThumbnailScope} PaneThumbnailScope */
