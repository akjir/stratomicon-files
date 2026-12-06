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
} from "./file_browser_model.js";
import { createEntryRowIcon, createPreviewPlaceholderSvg, createUiIcon } from "./file_icons.js";
import { createElement } from "./kit/dom_helpers.js";

/**
 * Builds the DOM skeleton for one Viewport pane (`"left"` or `"right"`).
 * @param {Document} documentObject DOM document factory.
 * @param {ViewportPaneId} paneId Owning pane identifier.
 * @returns {PaneDomRefs}
 */
export function buildPaneDom(documentObject, paneId) {
    const root = createElement(documentObject, "section", {
        attrs: { "data-sf-pane": paneId },
        className: "sf-pane",
    });

    const pathBar = buildPathToolbar(documentObject, paneId);
    const searchBar = buildSearchBar(documentObject, paneId);
    const trashBanner = buildTrashBanner(documentObject, paneId);
    const truncatedBanner = createElement(documentObject, "div", {
        attrs: { "data-sf-truncated-banner": paneId },
        className: "sf-truncated-banner",
        hidden: true,
        textContent: "Showing first 10,000 items (directory listing truncated).",
    });

    const body = createElement(documentObject, "div", {
        attrs: { "data-sf-pane-body": paneId },
        className: "sf-pane-body",
    });
    const contentHost = createElement(documentObject, "div", {
        attrs: { "data-sf-content-host": paneId },
        className: "sf-content-host",
    });
    const marqueeBox = createElement(documentObject, "div", {
        className: "sf-marquee-box",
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
 * @param {Document} documentObject DOM document factory.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneRenderModel} model Snapshot of pane state.
 */
export function renderPane(documentObject, refs, model) {
    refs.root.classList.toggle("sf-pane-focused", model.isFocused);
    refs.backButton.disabled = !model.canGoBack;
    refs.forwardButton.disabled = !model.canGoForward;
    refs.upButton.disabled = !model.canGoUp;
    refs.newFolderButton.disabled = !model.capabilities.canWrite || model.location.kind !== "directory";
    refs.splitButton.classList.toggle("sf-icon-btn-active", model.isSplit);
    refs.splitButton.setAttribute("aria-pressed", String(model.isSplit));
    refs.splitButton.title = model.isSplit ? "Close split pane (Ctrl+\\)" : "Split vertically (Ctrl+\\)";

    renderBreadcrumbs(documentObject, refs, model);
    renderSearchStrip(refs, model);

    const isTrash = model.location.kind === "trash";
    refs.trashBanner.hidden = !isTrash;
    refs.emptyTrashButton.disabled = !model.capabilities.canTrash || model.visibleRows.length === 0;
    refs.truncatedBanner.hidden = !model.truncated;

    const locationKey = `${model.location.kind}:${model.location.path}`;
    if (refs.root.getAttribute("data-sf-rendered-location") !== locationKey) {
        refs.root.setAttribute("data-sf-rendered-location", locationKey);
        refs.body.scrollTop = 0;
    }
    refs.body.classList.toggle("sf-pane-body-columns", model.viewMode === "columns");

    if (model.viewMode === "grid") {
        renderGridView(documentObject, refs.contentHost, model);
    } else if (model.viewMode === "columns") {
        renderColumnsView(documentObject, refs.contentHost, model);
    } else {
        renderListView(documentObject, refs.contentHost, model);
    }
}

/**
 * Scrolls the rendered entry matching `cursorId` into view inside the mounted pane.
 * @param {PaneDomRefs | null} refs Mounted pane DOM refs.
 * @param {string | null} cursorId Active cursor entry path.
 */
export function scrollPaneCursorIntoView(refs, cursorId) {
    if (!refs || !cursorId) {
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
 * @param {Document} documentObject DOM document factory.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneSelectionModel} model Selection and inspector state snapshot.
 */
export function syncPaneSelectionDom(documentObject, refs, model) {
    const items = refs.contentHost.querySelectorAll("[data-sf-entry-path]");
    for (const item of items) {
        const entryPath = item.getAttribute("data-sf-entry-path");
        const isSelected = entryPath !== null && model.selectedIds.has(entryPath);
        const isCursor = entryPath !== null && model.cursorId === entryPath;
        const isCut = entryPath !== null && model.cutPaths.has(entryPath);
        item.classList.toggle("sf-item-selected", isSelected);
        item.classList.toggle("sf-item-cursor", isCursor);
        item.classList.toggle("sf-item-cut", isCut);
        item.setAttribute("aria-selected", String(isSelected));
    }

    if (model.viewMode === "columns") {
        const detailCol = /** @type {HTMLElement | null} */ (
            refs.contentHost.querySelector("[data-sf-columns-inspector]")
        );
        if (detailCol) {
            renderDetailsInspector(documentObject, detailCol, {
                capabilities: model.capabilities,
                openWithApps: model.openWithApps,
                selectedAppId: model.selectedAppId ?? null,
                selectedEntries: model.selectedEntries,
            });
        }
    }
}

/**
 * Builds one compact item row for the left column of `columns` mode (`screenshot-10-46-49`).
 * @param {Document} documentObject DOM document factory.
 * @param {VisiblePaneRow} row Visible row record.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildCompactColumnRow(documentObject, row, model) {
    const { entry } = row;
    const attrs = buildItemAttrs(entry, model);
    const rowEl = createElement(documentObject, "div", {
        attrs,
        className: buildRowClassName(
            "sf-col-row",
            model.selectedIds.has(entry.path),
            model.cursorId === entry.path,
            model.cutPaths.has(entry.path)
        ),
    });
    rowEl.append(
        createEntryRowIcon(documentObject, entry, "sf-row-icon"),
        createElement(documentObject, "span", {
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
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildEmptyNote(documentObject, model) {
    let text = "This folder is empty.";
    if (model.searchQuery) {
        text = "No files match the current search.";
    } else if (model.location.kind === "trash") {
        text = model.capabilities.canTrash
            ? "Trash is empty."
            : "OS Trash requires Stratomicon system_fs:trash host support.";
    } else if (model.location.kind === "recents") {
        text = "No recent files yet.";
    }
    return createElement(documentObject, "div", {
        className: "sf-empty-state",
        textContent: text,
    });
}

/**
 * Builds one Grid view tile with SVG placeholder card, filename, and metadata subtitle.
 * @param {Document} documentObject DOM document factory.
 * @param {VisiblePaneRow} row Visible row record.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildGridTile(documentObject, row, model) {
    const { entry } = row;
    const tile = createElement(documentObject, "div", {
        attrs: buildItemAttrs(entry, model),
        className: buildRowClassName(
            "sf-grid-tile",
            model.selectedIds.has(entry.path),
            model.cursorId === entry.path,
            model.cutPaths.has(entry.path)
        ),
    });

    const thumb = createElement(documentObject, "div", { className: "sf-grid-thumb" });
    thumb.appendChild(createPreviewPlaceholderSvg(documentObject, entry, "tile"));

    const nameEl = createElement(documentObject, "div", {
        className: "sf-grid-name",
        textContent: entry.name,
        title: entry.name,
    });
    const sizeOrCount = entry.isDir
        ? formatFolderItemCount(entry.childCount)
        : formatFileSize(entry.sizeBytes);
    const dateLabel = formatEntryTimestamp(entry.modifiedAtMs);
    const metaEl = createElement(documentObject, "div", {
        className: "sf-grid-meta",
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
 * @param {VisiblePaneRow} row Visible row record.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @returns {HTMLElement}
 */
function buildListRow(documentObject, row, model) {
    const { depth, entry, expanded } = row;
    const rowEl = createElement(documentObject, "div", {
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

    if (entry.isDir && model.location.kind === "directory" && !model.searchQuery) {
        const toggle = createElement(documentObject, "button", {
            attrs: {
                "aria-expanded": String(expanded),
                "aria-label": expanded ? `Collapse ${entry.name}` : `Expand ${entry.name}`,
                "data-sf-expand-dir": entry.path,
                "data-sf-pane-id": model.paneId,
            },
            className: "sf-chevron-btn",
            type: "button",
        });
        toggle.appendChild(createUiIcon(documentObject, expanded ? "chevron-down" : "chevron-right", "sf-chevron-icon"));
        rowEl.appendChild(toggle);
    } else {
        rowEl.appendChild(createElement(documentObject, "span", { className: "sf-chevron-spacer" }));
    }

    rowEl.append(
        createEntryRowIcon(documentObject, entry, "sf-row-icon"),
        createElement(documentObject, "span", {
            className: "sf-row-name",
            textContent: entry.name,
            title: entry.path,
        }),
        createElement(documentObject, "span", {
            className: "sf-row-size",
            textContent: entry.isDir ? formatFolderItemCount(entry.childCount) : formatFileSize(entry.sizeBytes),
        }),
        createElement(documentObject, "span", {
            className: "sf-row-date",
            textContent: formatEntryTimestamp(entry.modifiedAtMs),
        })
    );
    return rowEl;
}

/**
 * Builds the top path breadcrumb and navigation toolbar inside one pane (below Shell tabs).
 * @param {Document} documentObject DOM document factory.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {PathToolbarRefs}
 */
function buildPathToolbar(documentObject, paneId) {
    const bar = createElement(documentObject, "div", { className: "sf-pathbar" });

    const navGroup = createElement(documentObject, "div", { className: "sf-pathbar-nav" });
    const backButton = createToolbarIconButton(documentObject, "arrow-left", "Back (Alt+Left)", "data-sf-nav-back", paneId);
    const forwardButton = createToolbarIconButton(documentObject, "arrow-right", "Forward (Alt+Right)", "data-sf-nav-forward", paneId);
    const upButton = createToolbarIconButton(documentObject, "arrow-up", "Parent folder (Backspace)", "data-sf-nav-up", paneId);
    navGroup.append(backButton, forwardButton, upButton);

    const addressRegion = createElement(documentObject, "div", { className: "sf-address-region" });
    const breadcrumbs = createElement(documentObject, "div", {
        attrs: { "aria-label": "Current path", "data-sf-breadcrumbs": paneId, role: "navigation" },
        className: "sf-breadcrumbs",
    });
    const addressInput = /** @type {HTMLInputElement} */ (
        createElement(documentObject, "input", {
            attrs: { "aria-label": "Directory path", "data-sf-address-input": paneId },
            className: "sf-address-input",
            hidden: true,
            placeholder: "Enter folder path...",
            type: "text",
        })
    );
    addressRegion.append(breadcrumbs, addressInput);

    const actionsGroup = createElement(documentObject, "div", { className: "sf-pathbar-actions" });
    const searchToggleButton = createToolbarIconButton(documentObject, "search", "Search folder (/)", "data-sf-search-toggle", paneId);
    const newFolderButton = createToolbarIconButton(documentObject, "folder-plus", "New folder (Ctrl+Shift+N)", "data-sf-new-folder", paneId);
    const splitButton = createToolbarIconButton(documentObject, "split", "Split vertically (Ctrl+\\)", "data-sf-toggle-split", paneId);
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
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {{ bar: HTMLElement, clearButton: HTMLButtonElement, countNode: HTMLElement, input: HTMLInputElement }}
 */
function buildSearchBar(documentObject, paneId) {
    const bar = createElement(documentObject, "div", {
        attrs: { "data-sf-search-bar": paneId },
        className: "sf-search-bar",
        hidden: true,
    });
    const icon = createUiIcon(documentObject, "search", "sf-search-icon");
    const input = /** @type {HTMLInputElement} */ (
        createElement(documentObject, "input", {
            attrs: { "aria-label": "Search current folder", "data-sf-search-input": paneId },
            className: "sf-search-input",
            placeholder: "Search folder or ext:jpg,png...",
            type: "search",
        })
    );
    const countNode = createElement(documentObject, "span", { className: "sf-search-count" });
    const clearButton = createToolbarIconButton(documentObject, "close", "Close search (Escape)", "data-sf-search-clear", paneId);
    bar.append(icon, input, countNode, clearButton);
    return { bar, clearButton, countNode, input };
}

/**
 * Builds the Trash view header banner with centered `Empty Trash` button.
 * @param {Document} documentObject DOM document factory.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {{ banner: HTMLElement, emptyButton: HTMLButtonElement }}
 */
function buildTrashBanner(documentObject, paneId) {
    const banner = createElement(documentObject, "div", {
        className: "sf-trash-banner",
        hidden: true,
    });
    const emptyButton = /** @type {HTMLButtonElement} */ (
        createElement(documentObject, "button", {
            attrs: { "data-sf-empty-trash": paneId },
            className: "sf-trash-empty-btn",
            textContent: "Empty Trash",
            type: "button",
        })
    );
    banner.appendChild(emptyButton);
    return { banner, emptyButton };
}

/**
 * Builds one compact icon button for the pane pathbar or search bar.
 * @param {Document} documentObject DOM document factory.
 * @param {string} iconName Icon token.
 * @param {string} title Accessible label and tooltip.
 * @param {string} markerAttr Data marker attribute name.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {HTMLButtonElement}
 */
function createToolbarIconButton(documentObject, iconName, title, markerAttr, paneId) {
    const button = /** @type {HTMLButtonElement} */ (
        createElement(documentObject, "button", {
            attrs: { "aria-label": title, [markerAttr]: paneId },
            className: "sf-icon-btn",
            title,
            type: "button",
        })
    );
    button.appendChild(createUiIcon(documentObject, iconName));
    return button;
}

/**
 * Renders clickable breadcrumb segments (or special view label like `Recents` / `Trash`).
 * @param {Document} documentObject DOM document factory.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneRenderModel} model Pane state snapshot.
 */
function renderBreadcrumbs(documentObject, refs, model) {
    refs.breadcrumbs.hidden = model.editingAddress;
    refs.addressInput.hidden = !model.editingAddress;
    if (model.editingAddress) {
        return;
    }

    const fragment = documentObject.createDocumentFragment();
    if (model.location.kind === "recents" || model.location.kind === "trash") {
        fragment.appendChild(
            createElement(documentObject, "span", {
                className: "sf-crumb sf-crumb-current",
                textContent: model.location.kind === "trash" ? "Trash" : "Recents",
            })
        );
        refs.breadcrumbs.replaceChildren(fragment);
        return;
    }

    const segments = buildBreadcrumbSegments(model.location.path, {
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
                createElement(documentObject, "span", {
                    attrs: { "aria-hidden": "true" },
                    className: "sf-crumb-sep",
                    textContent: "/",
                })
            );
        }
        fragment.appendChild(
            createElement(documentObject, "button", {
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
    if (Number.isFinite(refs.breadcrumbs.scrollWidth)) {
        refs.breadcrumbs.scrollLeft = refs.breadcrumbs.scrollWidth;
    }
}

/**
 * Renders the 3rd Folio view mode (`columns`): compact list left + SVG placeholder details right.
 * @param {Document} documentObject DOM document factory.
 * @param {HTMLElement} host Content host element.
 * @param {PaneRenderModel} model Pane state snapshot.
 */
function renderColumnsView(documentObject, host, model) {
    const splitRoot = createElement(documentObject, "div", { className: "sf-columns-view" });
    const listCol = createElement(documentObject, "div", {
        attrs: { "data-sf-items-container": model.paneId, role: "listbox" },
        className: "sf-columns-list",
    });

    if (model.visibleRows.length === 0) {
        listCol.appendChild(buildEmptyNote(documentObject, model));
    } else {
        const fragment = documentObject.createDocumentFragment();
        for (const row of model.visibleRows) {
            fragment.appendChild(buildCompactColumnRow(documentObject, row, model));
        }
        listCol.appendChild(fragment);
    }

    const detailCol = createElement(documentObject, "div", {
        attrs: { "data-sf-columns-inspector": model.paneId },
        className: "sf-columns-detail",
    });
    renderDetailsInspector(documentObject, detailCol, {
        capabilities: model.capabilities,
        openWithApps: model.openWithApps,
        selectedAppId: model.selectedAppId ?? null,
        selectedEntries: model.selectedEntries,
    });

    splitRoot.append(listCol, detailCol);
    host.replaceChildren(splitRoot);
}

/**
 * Renders the responsive Folio Grid view with large SVG folder silhouettes and badged file cards.
 * @param {Document} documentObject DOM document factory.
 * @param {HTMLElement} host Content host element.
 * @param {PaneRenderModel} model Pane state snapshot.
 */
function renderGridView(documentObject, host, model) {
    const grid = createElement(documentObject, "div", {
        attrs: { "data-sf-items-container": model.paneId, role: "listbox" },
        className: "sf-grid-view",
    });
    if (model.visibleRows.length === 0) {
        grid.appendChild(buildEmptyNote(documentObject, model));
        host.replaceChildren(grid);
        return;
    }

    const fragment = documentObject.createDocumentFragment();
    for (const row of model.visibleRows) {
        fragment.appendChild(buildGridTile(documentObject, row, model));
    }
    grid.appendChild(fragment);
    host.replaceChildren(grid);
}

/**
 * Renders the Folio List / Expandable-Tree view.
 * @param {Document} documentObject DOM document factory.
 * @param {HTMLElement} host Content host element.
 * @param {PaneRenderModel} model Pane state snapshot.
 */
function renderListView(documentObject, host, model) {
    const list = createElement(documentObject, "div", {
        attrs: { "data-sf-items-container": model.paneId, role: "listbox" },
        className: "sf-list-view",
    });
    if (model.visibleRows.length === 0) {
        list.appendChild(buildEmptyNote(documentObject, model));
        host.replaceChildren(list);
        return;
    }

    const fragment = documentObject.createDocumentFragment();
    for (const row of model.visibleRows) {
        fragment.appendChild(buildListRow(documentObject, row, model));
    }
    list.appendChild(fragment);
    host.replaceChildren(list);
}

/**
 * Synchronizes inline search bar visibility and live match count.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneRenderModel} model Pane state snapshot.
 */
function renderSearchStrip(refs, model) {
    refs.searchBar.hidden = !model.searchOpen;
    refs.searchToggleButton.classList.toggle("sf-icon-btn-active", model.searchOpen);
    refs.searchToggleButton.setAttribute("aria-pressed", String(model.searchOpen));
    if (refs.searchInput.value !== model.searchQuery) {
        refs.searchInput.value = model.searchQuery;
    }
    refs.searchCount.textContent = model.searchQuery
        ? `${model.visibleRows.length} match${model.visibleRows.length === 1 ? "" : "es"}`
        : "";
}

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
 *   location: import("./kit/split_workspace.js").WorkspaceLocation,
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
