// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe-DOM builders and batched renderers for one `stratomicon-files` Viewport pane
 * (path breadcrumb/address bar below Shell tabs, inline search bar, Trash banner,
 * List/Expandable-Tree, Grid, and Folio Columns views with SVG placeholders).
 */

import { renderDetailsInspector } from "./file_browser_inspector_view.js";
import {
    buildBreadcrumbSegments,
    formatEntryTimestamp,
    formatFileSize,
    formatFolderItemCount,
    getLocationPath,
} from "./file_browser_model.js";
import { createEntryRowIcon, createPreviewPlaceholderSvg, createUiIcon } from "./file_icons.js";

/** @type {ReadonlySet<string>} */
const EMPTY_STRING_SET = Object.freeze(new Set());
/** @type {WeakMap<HTMLElement, PaneContentDomIndex>} */
const PANE_CONTENT_INDEX = new WeakMap();

/**
 * Builds the DOM skeleton for one Viewport pane (`"left"` or `"right"`).
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {ViewportPaneId} paneId Owning pane identifier.
 * @returns {PaneDomRefs}
 */
export function buildPaneDom(documentObject, ui, paneId) {
    const scope = ui.theme.createStyleScope("sf");
    const uiDom = ui.dom;
    const root = ui.components.createSurface(documentObject, {
        attrs: { "data-sf-pane": paneId },
        className: scope.className("pane"),
        plane: "workspace",
    });

    const pathBar = buildPathToolbar(documentObject, ui, scope, paneId);
    const searchBar = buildSearchBar(documentObject, ui, scope, paneId);
    const trashBanner = buildTrashBanner(documentObject, ui, scope, paneId);
    const truncatedBanner = ui.components.createBanner(documentObject, {
        attrs: { "data-sf-truncated-banner": paneId },
        className: scope.className("truncated-banner"),
        message: "Showing first 10,000 items (directory listing truncated).",
        tone: "warn",
    });
    truncatedBanner.hidden = true;

    const body = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-pane-body": paneId },
        className: scope.className("pane-body"),
    });
    const contentHost = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-content-host": paneId },
        className: scope.className("content-host"),
    });
    const marqueeBox = uiDom.createElement(documentObject, "div", {
        className: scope.className("marquee-box"),
        hidden: true,
    });
    body.append(contentHost, marqueeBox);

    root.append(pathBar.bar, searchBar.bar, trashBanner.banner, truncatedBanner, body);
    return {
        addressInput: pathBar.addressInput,
        backButton: pathBar.backButton,
        body,
        breadcrumbs: pathBar.breadcrumbs,
        contentHost,
        emptyTrashButton: trashBanner.emptyButton,
        forwardButton: pathBar.forwardButton,
        marqueeBox,
        newFolderButton: pathBar.newFolderButton,
        paneId,
        root,
        searchBar: searchBar.bar,
        searchClearButton: searchBar.clearButton,
        searchCount: searchBar.countNode,
        searchInput: searchBar.input,
        searchToggleButton: pathBar.searchToggleButton,
        splitButton: pathBar.splitButton,
        trashBanner: trashBanner.banner,
        truncatedBanner,
        upButton: pathBar.upButton,
    };
}

/**
 * Renders the complete pane contents (breadcrumbs, search strip, Trash banner, and active view mode).
 * Batches layout reads before DOM writes and defers breadcrumb scroll measurement to the end.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneRenderModel} model Snapshot of pane state.
 */
export function renderPane(documentObject, ui, refs, model) {
    const locationPath = getLocationPath(model.location);
    const locationKey = `${model.location.kind}:${locationPath}`;
    const sameLocation = refs.root.getAttribute("data-sf-rendered-location") === locationKey;
    const savedColumnsScroll =
        sameLocation && model.viewMode === "columns"
            ? readColumnsScrollOffsets(refs.contentHost)
            : { detailScrollTop: 0, listScrollTop: 0 };

    syncPaneToolbarState(refs, model);
    renderBreadcrumbs(documentObject, ui.dom, refs, model, locationPath);
    renderSearchStrip(refs, model);

    if (!sameLocation) {
        refs.root.setAttribute("data-sf-rendered-location", locationKey);
        refs.body.scrollTop = 0;
    }
    refs.body.classList.toggle("sf-pane-body-columns", model.viewMode === "columns");

    const nowMs = Date.now();
    if (model.viewMode === "grid") {
        renderGridView(documentObject, ui, refs.contentHost, model, nowMs);
    } else if (model.viewMode === "columns") {
        renderColumnsView(documentObject, ui, refs.contentHost, model, savedColumnsScroll);
    } else {
        renderListView(documentObject, ui, refs.contentHost, model, nowMs);
    }

    if (!model.editingAddress && !refs.breadcrumbs.hidden && model.location.kind === "directory") {
        scrollBreadcrumbsToEnd(refs);
    }
}

/**
 * Scrolls the rendered entry matching `cursorId` into view inside the mounted pane in `O(1)` when indexed.
 * @param {PaneDomRefs | null} refs Mounted pane DOM refs.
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
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneSelectionModel} model Selection and inspector state snapshot.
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
 * @param {VisiblePaneRow} row Visible row record.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildCompactColumnRow(documentObject, uiDom, row, model) {
    const { entry } = row;
    const attrs = buildItemAttrs(entry, model);
    const rowEl = uiDom.createElement(documentObject, "div", {
        attrs,
        className: buildRowClassName(
            "sf-col-row",
            model.selectedIds.has(entry.path),
            model.cursorId === entry.path,
            model.cutPaths.has(entry.path)
        ),
    });
    rowEl.append(
        createEntryRowIcon(documentObject, uiDom, entry, "sf-row-icon"),
        uiDom.createElement(documentObject, "span", {
            className: "sf-col-name",
            textContent: entry.name,
            title: entry.name,
        })
    );
    return rowEl;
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
 * @param {VisiblePaneRow} row Visible row record.
 * @param {PaneRenderModel} model Pane state snapshot.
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

    const nameEl = uiDom.createElement(documentObject, "div", {
        className: "sf-grid-name",
        textContent: entry.name,
        title: entry.name,
    });
    const sizeOrCount = entry.isDir
        ? formatFolderItemCount(entry.childCount)
        : formatFileSize(entry.sizeBytes);
    const dateLabel = formatEntryTimestamp(entry.modifiedAtMs, nowMs);
    const metaEl = uiDom.createElement(documentObject, "div", {
        className: "sf-grid-meta skit-tabular",
        textContent: dateLabel ? `${sizeOrCount} · ${dateLabel}` : sizeOrCount,
    });

    tile.append(thumb, nameEl, metaEl);
    return tile;
}

/**
 * Builds standard ARIA, selection, and folder drop-target data attributes for one rendered item.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Explorer entry.
 * @param {PaneRenderModel} model Pane state snapshot.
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
 * @param {VisiblePaneRow} row Visible row record.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 * @returns {HTMLElement}
 */
function buildListRow(documentObject, uiDom, row, model, nowMs) {
    const { depth, entry, expanded } = row;
    const rowEl = uiDom.createElement(documentObject, "div", {
        attrs: buildItemAttrs(entry, model),
        className: buildRowClassName(
            "sf-list-row",
            model.selectedIds.has(entry.path),
            model.cursorId === entry.path,
            model.cutPaths.has(entry.path)
        ),
    });
    if (depth > 0) {
        rowEl.style.paddingLeft = `${12 + depth * 18}px`;
    }

    rowEl.append(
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
    return rowEl;
}

/**
 * Builds the expand/collapse chevron button for directory list rows, or a spacer otherwise.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Explorer entry.
 * @param {boolean} expanded Whether directory is currently expanded.
 * @param {PaneRenderModel} model Pane state snapshot.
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
 * Builds the top path breadcrumb and navigation toolbar inside one pane (below Shell tabs).
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {PathToolbarRefs}
 */
function buildPathToolbar(documentObject, ui, scope, paneId) {
    const uiDom = ui.dom;
    const bar = uiDom.createElement(documentObject, "div", { className: scope.className("pathbar") });

    const navGroup = uiDom.createElement(documentObject, "div", { className: scope.className("pathbar-nav") });
    const backButton = createToolbarIconButton(documentObject, ui, scope, "arrow-left", "Back (Alt+Left)", "data-sf-nav-back", paneId);
    const forwardButton = createToolbarIconButton(documentObject, ui, scope, "arrow-right", "Forward (Alt+Right)", "data-sf-nav-forward", paneId);
    const upButton = createToolbarIconButton(documentObject, ui, scope, "arrow-up", "Parent folder (Backspace)", "data-sf-nav-up", paneId);
    navGroup.append(backButton, forwardButton, upButton);

    const addressRegion = uiDom.createElement(documentObject, "div", { className: scope.className("address-region") });
    const breadcrumbs = uiDom.createElement(documentObject, "div", {
        attrs: { "aria-label": "Current path", "data-sf-breadcrumbs": paneId, role: "navigation" },
        className: scope.className("breadcrumbs"),
    });
    const addressInput = ui.components.createInput(documentObject, {
        ariaLabel: "Directory path",
        attrs: { "data-sf-address-input": paneId },
        className: scope.className("address-input"),
        mono: true,
        placeholder: "Enter folder path...",
        type: "text",
    });
    addressInput.hidden = true;
    addressRegion.append(breadcrumbs, addressInput);

    const actionsGroup = uiDom.createElement(documentObject, "div", { className: scope.className("pathbar-actions") });
    const searchToggleButton = createToolbarIconButton(documentObject, ui, scope, "search", "Search folder (/)", "data-sf-search-toggle", paneId, true);
    const newFolderButton = createToolbarIconButton(documentObject, ui, scope, "folder-plus", "New folder (Ctrl+Shift+N)", "data-sf-new-folder", paneId);
    const splitButton = createToolbarIconButton(documentObject, ui, scope, "split", "Split vertically (Ctrl+\\)", "data-sf-toggle-split", paneId, true);
    actionsGroup.append(searchToggleButton, newFolderButton, splitButton);

    bar.append(navGroup, addressRegion, actionsGroup);
    return {
        addressInput,
        backButton,
        bar,
        breadcrumbs,
        forwardButton,
        newFolderButton,
        searchToggleButton,
        splitButton,
        upButton,
    };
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
 * Builds the collapsible inline search strip supporting `ext:jpg,png` extension queries.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {{ bar: HTMLElement, clearButton: HTMLButtonElement, countNode: HTMLElement, input: HTMLInputElement }}
 */
function buildSearchBar(documentObject, ui, scope, paneId) {
    const uiDom = ui.dom;
    const bar = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-search-bar": paneId },
        className: scope.className("search-bar"),
        hidden: true,
    });
    const icon = createUiIcon(documentObject, uiDom, "search", scope.className("search-icon"));
    const input = /** @type {HTMLInputElement} */ (
        uiDom.createElement(documentObject, "input", {
            attrs: { "aria-label": "Search current folder", "data-sf-search-input": paneId },
            className: scope.className("search-input"),
            placeholder: "Search folder or ext:jpg,png...",
            type: "search",
        })
    );
    const countNode = uiDom.createElement(documentObject, "span", {
        className: uiDom.composeClasses(scope.className("search-count"), "skit-tabular"),
    });
    const clearButton = createToolbarIconButton(
        documentObject,
        ui,
        scope,
        "close",
        "Close search (Escape)",
        "data-sf-search-clear",
        paneId
    );
    bar.append(icon, input, countNode, clearButton);
    return { bar, clearButton, countNode, input };
}

/**
 * Builds the Trash view header banner with centered `Empty Trash` button.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {{ banner: HTMLElement, emptyButton: HTMLButtonElement }}
 */
function buildTrashBanner(documentObject, ui, scope, paneId) {
    const banner = ui.dom.createElement(documentObject, "div", {
        className: scope.className("trash-banner"),
        hidden: true,
    });
    const emptyButton = ui.components.createButton(documentObject, {
        attrs: { "data-sf-empty-trash": paneId },
        className: scope.className("trash-empty-btn"),
        label: "Empty Trash",
        variant: "danger",
    });
    banner.appendChild(emptyButton);
    return { banner, emptyButton };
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
 * Builds one compact icon button for the pane pathbar or search bar using `context.ui.components.createIconButton`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {string} iconName Icon token.
 * @param {string} title Accessible label and tooltip.
 * @param {string} markerAttr Data marker attribute name.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @param {boolean} [activeTab] Whether pressed state uses accent tab styling.
 * @returns {HTMLButtonElement}
 */
function createToolbarIconButton(
    documentObject,
    ui,
    scope,
    iconName,
    title,
    markerAttr,
    paneId,
    activeTab = false
) {
    return ui.components.createIconButton(documentObject, {
        activeTab,
        ariaLabel: title,
        attrs: { [markerAttr]: paneId },
        className: scope.className("icon-btn"),
        icon: createUiIcon(documentObject, ui.dom, iconName),
        size: "sm",
        title,
    });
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
 * Returns true when `searchQuery` contains at least one non-whitespace character.
 * @param {unknown} searchQuery Raw search query string.
 * @returns {boolean}
 */
function hasActiveSearchQuery(searchQuery) {
    return typeof searchQuery === "string" && searchQuery.trim().length > 0;
}

/**
 * Captures existing Columns view list and detail `scrollTop` values before DOM writes.
 * @param {HTMLElement} host Pane content host element.
 * @returns {{ detailScrollTop: number, listScrollTop: number }}
 */
function readColumnsScrollOffsets(host) {
    const index = getValidContentIndex(host);
    const listCol = index?.columnsListNode ?? host.querySelector(".sf-columns-list");
    const detailCol = index?.columnsDetailNode ?? host.querySelector(".sf-columns-detail");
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
 * Renders clickable breadcrumb segments (or special view label like `Recents` / `Trash`).
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {string} locationPath Resolved directory path string.
 */
function renderBreadcrumbs(documentObject, uiDom, refs, model, locationPath) {
    refs.breadcrumbs.hidden = model.editingAddress;
    refs.addressInput.hidden = !model.editingAddress;
    if (model.editingAddress) {
        return;
    }

    const fragment = documentObject.createDocumentFragment();
    if (model.location.kind === "recents" || model.location.kind === "trash") {
        fragment.appendChild(
            uiDom.createElement(documentObject, "span", {
                className: "sf-crumb sf-crumb-current",
                textContent: model.location.kind === "trash" ? "Trash" : "Recents",
            })
        );
        refs.breadcrumbs.replaceChildren(fragment);
        return;
    }

    const segments = buildBreadcrumbSegments(locationPath, {
        homeLabel: model.capabilities.homeLabel,
        homePath: model.capabilities.homePath,
        mode: model.capabilities.mode,
        separator: model.capabilities.pathSeparator,
    });

    for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index];
        const isLast = index === segments.length - 1;
        if (index > 0) {
            fragment.appendChild(
                uiDom.createElement(documentObject, "span", {
                    attrs: { "aria-hidden": "true" },
                    className: "sf-crumb-sep",
                    textContent: "/",
                })
            );
        }
        fragment.appendChild(
            uiDom.createElement(documentObject, "button", {
                attrs: {
                    "data-sf-crumb-path": segment.path,
                    "data-sf-drop-dir": segment.path,
                    "data-sf-drop-pane": model.paneId,
                },
                className: isLast ? "sf-crumb sf-crumb-current" : "sf-crumb",
                textContent: segment.label,
                type: "button",
            })
        );
    }
    refs.breadcrumbs.replaceChildren(fragment);
}

/**
 * Renders the 3rd Folio view mode (`columns`): compact list left + SVG placeholder details right.
 * Restores preserved `scrollTop` values on same-location re-renders.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {{ detailScrollTop: number, listScrollTop: number }} savedScroll Captured scroll offsets.
 */
function renderColumnsView(documentObject, ui, host, model, savedScroll) {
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
            const rowEl = buildCompactColumnRow(documentObject, uiDom, row, model);
            registerIndexedRowNode(index, row.entry.path, rowEl, model);
            fragment.appendChild(rowEl);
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
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 */
function renderGridView(documentObject, ui, host, model, nowMs) {
    const uiDom = ui.dom;
    const grid = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-items-container": model.paneId, role: "listbox" },
        className: "sf-grid-view",
    });
    const index = createContentDomIndex(grid);
    if (model.visibleRows.length === 0) {
        grid.appendChild(buildEmptyNote(documentObject, ui, model));
        host.replaceChildren(grid);
        PANE_CONTENT_INDEX.set(host, index);
        return;
    }

    const fragment = documentObject.createDocumentFragment();
    for (const row of model.visibleRows) {
        const tile = buildGridTile(documentObject, uiDom, row, model, nowMs);
        registerIndexedRowNode(index, row.entry.path, tile, model);
        fragment.appendChild(tile);
    }
    grid.appendChild(fragment);
    host.replaceChildren(grid);
    PANE_CONTENT_INDEX.set(host, index);
}

/**
 * Renders the Folio List / Expandable-Tree view.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} host Content host element.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {number} nowMs Hoisted current timestamp in milliseconds.
 */
function renderListView(documentObject, ui, host, model, nowMs) {
    const uiDom = ui.dom;
    const list = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-items-container": model.paneId, role: "listbox" },
        className: "sf-list-view",
    });
    const index = createContentDomIndex(list);
    if (model.visibleRows.length === 0) {
        list.appendChild(buildEmptyNote(documentObject, ui, model));
        host.replaceChildren(list);
        PANE_CONTENT_INDEX.set(host, index);
        return;
    }

    const fragment = documentObject.createDocumentFragment();
    for (const row of model.visibleRows) {
        const rowEl = buildListRow(documentObject, uiDom, row, model, nowMs);
        registerIndexedRowNode(index, row.entry.path, rowEl, model);
        fragment.appendChild(rowEl);
    }
    list.appendChild(fragment);
    host.replaceChildren(list);
    PANE_CONTENT_INDEX.set(host, index);
}

/**
 * Synchronizes inline search bar visibility and live match count.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneRenderModel} model Pane state snapshot.
 */
function renderSearchStrip(refs, model) {
    const rawSearchQuery = typeof model.searchQuery === "string" ? model.searchQuery : "";
    refs.searchBar.hidden = !model.searchOpen;
    refs.searchToggleButton.classList.toggle("sf-icon-btn-active", model.searchOpen);
    refs.searchToggleButton.setAttribute("aria-pressed", String(model.searchOpen));
    if (refs.searchInput.value !== rawSearchQuery) {
        refs.searchInput.value = rawSearchQuery;
    }
    refs.searchCount.textContent = hasActiveSearchQuery(rawSearchQuery)
        ? `${model.visibleRows.length} match${model.visibleRows.length === 1 ? "" : "es"}`
        : "";
}

/**
 * Scrolls the breadcrumb bar to its rightmost segment after all pane DOM writes finish.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 */
function scrollBreadcrumbsToEnd(refs) {
    const scrollWidth = refs.breadcrumbs.scrollWidth;
    if (Number.isFinite(scrollWidth)) {
        refs.breadcrumbs.scrollLeft = scrollWidth;
    }
}

/**
 * Fallback full scan for externally populated `contentHost` trees without a `WeakMap` index.
 * @param {HTMLElement} host Pane content host element.
 * @param {PaneSelectionModel} model Selection state snapshot.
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
 * @param {PaneSelectionModel} model Selection state snapshot.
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
 * Updates pane focus, navigation buttons, split toggle, and Trash/truncation banners.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneRenderModel} model Pane state snapshot.
 */
function syncPaneToolbarState(refs, model) {
    refs.root.classList.toggle("sf-pane-focused", model.isFocused);
    refs.backButton.disabled = !model.canGoBack;
    refs.forwardButton.disabled = !model.canGoForward;
    refs.upButton.disabled = !model.canGoUp;
    refs.newFolderButton.disabled = !model.capabilities.canWrite || model.location.kind !== "directory";
    refs.splitButton.classList.toggle("sf-icon-btn-active", model.isSplit);
    refs.splitButton.setAttribute("aria-pressed", String(model.isSplit));
    refs.splitButton.title = model.isSplit ? "Close split pane (Ctrl+\\)" : "Split vertically (Ctrl+\\)";

    const isTrash = model.location.kind === "trash";
    refs.trashBanner.hidden = !isTrash;
    refs.emptyTrashButton.disabled = !model.capabilities.canTrash || model.visibleRows.length === 0;
    refs.truncatedBanner.hidden = !model.truncated;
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

/**
 * @typedef {{
 *   depth: number,
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   expanded: boolean,
 * }} VisiblePaneRow
 */

/**
 * @typedef {{
 *   addressInput: HTMLInputElement,
 *   backButton: HTMLButtonElement,
 *   bar: HTMLElement,
 *   breadcrumbs: HTMLElement,
 *   forwardButton: HTMLButtonElement,
 *   newFolderButton: HTMLButtonElement,
 *   searchToggleButton: HTMLButtonElement,
 *   splitButton: HTMLButtonElement,
 *   upButton: HTMLButtonElement,
 * }} PathToolbarRefs
 */

/**
 * @typedef {{
 *   addressInput: HTMLInputElement,
 *   backButton: HTMLButtonElement,
 *   body: HTMLElement,
 *   breadcrumbs: HTMLElement,
 *   contentHost: HTMLElement,
 *   emptyTrashButton: HTMLButtonElement,
 *   forwardButton: HTMLButtonElement,
 *   marqueeBox: HTMLElement,
 *   newFolderButton: HTMLButtonElement,
 *   paneId: ViewportPaneId,
 *   root: HTMLElement,
 *   searchBar: HTMLElement,
 *   searchClearButton: HTMLButtonElement,
 *   searchCount: HTMLElement,
 *   searchInput: HTMLInputElement,
 *   searchToggleButton: HTMLButtonElement,
 *   splitButton: HTMLButtonElement,
 *   trashBanner: HTMLElement,
 *   truncatedBanner: HTMLElement,
 *   upButton: HTMLButtonElement,
 * }} PaneDomRefs
 */

/**
 * @typedef {{
 *   canGoBack: boolean,
 *   canGoForward: boolean,
 *   canGoUp: boolean,
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   cursorId: string | null,
 *   cutPaths: ReadonlySet<string>,
 *   editingAddress: boolean,
 *   isFocused: boolean,
 *   isSplit: boolean,
 *   location: UiWorkspaceLocation,
 *   openWithApps: ReadonlyArray<SystemAppInfo>,
 *   paneId: ViewportPaneId,
 *   searchOpen: boolean,
 *   searchQuery: string,
 *   selectedAppId?: string | null,
 *   selectedEntries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   selectedIds: ReadonlySet<string>,
 *   truncated: boolean,
 *   viewMode: "columns" | "grid" | "list",
 *   visibleRows: ReadonlyArray<VisiblePaneRow>,
 * }} PaneRenderModel
 */

/**
 * @typedef {{
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   cursorId: string | null,
 *   cutPaths: ReadonlySet<string>,
 *   openWithApps: ReadonlyArray<SystemAppInfo>,
 *   selectedAppId?: string | null,
 *   selectedEntries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   selectedIds: ReadonlySet<string>,
 *   viewMode: "columns" | "grid" | "list",
 * }} PaneSelectionModel
 */
