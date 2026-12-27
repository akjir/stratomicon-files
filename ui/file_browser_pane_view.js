// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe-DOM chrome builders and top-level pane renderer for one `stratomicon-files`
 * Viewport pane (path breadcrumb/address bar, inline search strip, Trash and truncation
 * banners, and scroll-container resolution). Delegates item-view rendering and incremental
 * selection sync to `file_browser_pane_content.js`.
 */

import { buildBreadcrumbSegments, getLocationPath } from "./file_browser_model.js";
import {
    disposePaneVirtualizer,
    getPaneGridColumnCount,
    getPanePageStepCount,
    getPaneScrollContainer,
    hasActiveSearchQuery,
    readColumnsScrollOffsets,
    renderColumnsView,
    renderGridView,
    renderListView,
    scrollPaneCursorIntoView,
    syncPaneSelectionDom,
} from "./file_browser_pane_content.js";
import { getExplorerStyleScope } from "./file_browser_ui_helpers.js";
import { createUiIcon } from "./file_icons.js";

const PATHBAR_ACTION_BUTTONS = Object.freeze([
    Object.freeze({ activeTab: true, iconName: "search", markerAttribute: "data-sf-search-toggle", title: "Search folder (/)" }),
    Object.freeze({ activeTab: false, iconName: "folder-plus", markerAttribute: "data-sf-new-folder", title: "New folder (Ctrl+Shift+N)" }),
    Object.freeze({ activeTab: true, iconName: "split", markerAttribute: "data-sf-toggle-split", title: "Split vertically (Ctrl+\\)" }),
]);

const PATHBAR_NAVIGATION_BUTTONS = Object.freeze([
    Object.freeze({ activeTab: false, iconName: "arrow-left", markerAttribute: "data-sf-nav-back", title: "Back (Ctrl+[)" }),
    Object.freeze({ activeTab: false, iconName: "arrow-right", markerAttribute: "data-sf-nav-forward", title: "Forward (Ctrl+])" }),
    Object.freeze({ activeTab: false, iconName: "arrow-up", markerAttribute: "data-sf-nav-up", title: "Parent folder (Backspace)" }),
]);

export {
    disposePaneVirtualizer,
    getPaneGridColumnCount,
    getPanePageStepCount,
    getPaneScrollContainer,
    scrollPaneCursorIntoView,
    syncPaneSelectionDom,
};

/**
 * Builds the DOM skeleton for one Viewport pane (`"left"` or `"right"`).
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {ViewportPaneId} paneId Owning pane identifier.
 * @returns {PaneDomRefs}
 */
export function buildPaneDom(documentObject, ui, paneId) {
    const scope = getExplorerStyleScope(ui);
    const root = ui.components.createSurface(documentObject, {
        attrs: { "data-sf-pane": paneId },
        className: scope.className("pane"),
        plane: "workspace",
    });
    const tabBar = buildPaneTabBar(documentObject, ui, scope, paneId);
    const { bar: pathBarElement, ...pathBarRefs } = buildPathToolbar(documentObject, ui, scope, paneId);
    const searchBar = buildSearchBar(documentObject, ui, scope, paneId);
    const trashBanner = buildTrashBanner(documentObject, ui, scope, paneId);
    const truncatedBanner = buildTruncatedBanner(documentObject, ui, scope, paneId);
    const { body, contentHost, marqueeBox } = buildPaneBody(documentObject, ui.dom, scope, paneId);
    root.append(tabBar.bar, pathBarElement, searchBar.bar, trashBanner.banner, truncatedBanner, body);
    return {
        ...pathBarRefs,
        body,
        contentHost,
        emptyTrashButton: trashBanner.emptyButton,
        marqueeBox,
        newTabButton: tabBar.newTabButton,
        paneId,
        root,
        searchBar: searchBar.bar,
        searchClearButton: searchBar.clearButton,
        searchCount: searchBar.countNode,
        searchInput: searchBar.input,
        tabBar: tabBar.bar,
        tabList: tabBar.list,
        trashBanner: trashBanner.banner,
        truncatedBanner,
    };
}

/**
 * Renders the per-pane in-window tab strip for `paneId` using safe DOM nodes.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {{ activeTabId: string | null, isSplit: boolean, tabs: ReadonlyArray<UiWorkspaceTab> }} model Tab strip snapshot.
 */
export function renderPaneTabs(documentObject, ui, refs, model) {
    if (!refs.tabList) {
        return;
    }
    const scope = getExplorerStyleScope(ui);
    const fragment = documentObject.createDocumentFragment();
    const canCloseSingle = model.isSplit || model.tabs.length > 1;
    for (const tab of model.tabs) {
        const isActive = tab.id === model.activeTabId;
        const item = ui.dom.createElement(documentObject, "div", {
            attrs: {
                "aria-selected": String(isActive),
                "data-sf-tab-id": tab.id,
                "data-sf-tab-pane": refs.paneId,
                role: "tab",
            },
            className: isActive
                ? ui.dom.composeClasses(scope.className("tab"), scope.className("tab-active"))
                : scope.className("tab"),
            title: tab.location.tooltip || tab.location.title,
        });
        const label = ui.dom.createElement(documentObject, "button", {
            attrs: { "data-sf-tab-select": tab.id },
            className: scope.className("tab-label"),
            textContent: tab.location.title || "Files",
            title: tab.location.tooltip || tab.location.title,
            type: "button",
        });
        item.appendChild(label);
        if (canCloseSingle) {
            const closeBtn = ui.dom.createElement(documentObject, "button", {
                attrs: {
                    "aria-label": `Close ${tab.location.title || "tab"}`,
                    "data-sf-tab-close": tab.id,
                },
                className: scope.className("tab-close"),
                title: "Close tab (Ctrl+W)",
                type: "button",
            });
            closeBtn.appendChild(createUiIcon(documentObject, ui.dom, "close"));
            item.appendChild(closeBtn);
        }
        fragment.appendChild(item);
    }
    refs.tabList.replaceChildren(fragment);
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
        renderGridView(documentObject, ui, refs.contentHost, model, nowMs, refs.body);
    } else if (model.viewMode === "columns") {
        renderColumnsView(documentObject, ui, refs.contentHost, model, savedColumnsScroll);
    } else {
        renderListView(documentObject, ui, refs.contentHost, model, nowMs, refs.body);
    }

    if (!model.editingAddress && !refs.breadcrumbs.hidden && model.location.kind === "directory") {
        scrollBreadcrumbsToEnd(refs);
    }
}

/**
 * Builds the breadcrumb container and hidden inline address input inside the pathbar.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {{ addressInput: HTMLInputElement, addressRegion: HTMLElement, breadcrumbs: HTMLElement }}
 */
function buildAddressRegion(documentObject, ui, scope, paneId) {
    const uiDom = ui.dom;
    const addressRegion = uiDom.createElement(documentObject, "div", {
        className: scope.className("address-region"),
    });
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
    return { addressInput, addressRegion, breadcrumbs };
}

/**
 * Builds one clickable breadcrumb segment button with drop-target attributes.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {{ label: string, path: string }} segment Breadcrumb segment label and target path.
 * @param {boolean} isLast True when `segment` is the current terminal folder.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {HTMLElement}
 */
function buildBreadcrumbButton(documentObject, uiDom, segment, isLast, paneId) {
    return uiDom.createElement(documentObject, "button", {
        attrs: {
            "data-sf-crumb-path": segment.path,
            "data-sf-drop-dir": segment.path,
            "data-sf-drop-pane": paneId,
        },
        className: isLast ? "sf-crumb sf-crumb-current" : "sf-crumb",
        textContent: segment.label,
        type: "button",
    });
}

/**
 * Builds the compact per-pane in-window tab strip above the path toolbar.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {{ bar: HTMLElement, list: HTMLElement, newTabButton: HTMLButtonElement }}
 */
function buildPaneTabBar(documentObject, ui, scope, paneId) {
    const bar = ui.dom.createElement(documentObject, "div", {
        attrs: { "data-sf-tabbar": paneId },
        className: scope.className("tabbar"),
    });
    const list = ui.dom.createElement(documentObject, "div", {
        attrs: { "aria-label": `${paneId} pane tabs`, "data-sf-tab-list": paneId, role: "tablist" },
        className: scope.className("tab-list"),
    });
    const newTabButton = ui.components.createIconButton(documentObject, {
        ariaLabel: "New tab",
        attrs: { "data-sf-new-tab": paneId },
        className: scope.className("tab-new"),
        icon: createUiIcon(documentObject, ui.dom, "plus"),
        size: "sm",
        title: "New tab (Ctrl+T)",
    });
    bar.append(list, newTabButton);
    return { bar, list, newTabButton };
}

/**
 * Builds the scrollable pane body, content host, and marquee selection box.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {{ body: HTMLElement, contentHost: HTMLElement, marqueeBox: HTMLElement }}
 */
function buildPaneBody(documentObject, uiDom, scope, paneId) {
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
    return { body, contentHost, marqueeBox };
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
    const bar = ui.dom.createElement(documentObject, "div", { className: scope.className("pathbar") });
    const navigation = buildToolbarButtonGroup(
        documentObject, ui, scope, "pathbar-nav", PATHBAR_NAVIGATION_BUTTONS, paneId
    );
    const [backButton, forwardButton, upButton] = navigation.buttons;
    const { addressInput, addressRegion, breadcrumbs } = buildAddressRegion(documentObject, ui, scope, paneId);
    const actions = buildToolbarButtonGroup(
        documentObject, ui, scope, "pathbar-actions", PATHBAR_ACTION_BUTTONS, paneId
    );
    const [searchToggleButton, newFolderButton, splitButton] = actions.buttons;
    bar.append(navigation.group, addressRegion, actions.group);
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
 * Builds one pathbar icon button group from a static descriptor table.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {string} groupClassSuffix Scoped CSS class suffix for the button group container.
 * @param {ReadonlyArray<ToolbarButtonSpec>} descriptors Static button descriptors.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {{ buttons: Array<HTMLButtonElement>, group: HTMLElement }}
 */
function buildToolbarButtonGroup(documentObject, ui, scope, groupClassSuffix, descriptors, paneId) {
    const group = ui.dom.createElement(documentObject, "div", { className: scope.className(groupClassSuffix) });
    /** @type {Array<HTMLButtonElement>} */
    const buttons = [];
    for (let index = 0; index < descriptors.length; index += 1) {
        const descriptor = descriptors[index];
        const button = createToolbarIconButton(
            documentObject,
            ui,
            scope,
            descriptor.iconName,
            descriptor.title,
            descriptor.markerAttribute,
            paneId,
            descriptor.activeTab
        );
        buttons.push(button);
        group.appendChild(button);
    }
    return { buttons, group };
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
 * Builds the hidden directory truncation warning banner for listings capped at 10,000 items.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @returns {HTMLElement}
 */
function buildTruncatedBanner(documentObject, ui, scope, paneId) {
    const truncatedBanner = ui.components.createBanner(documentObject, {
        attrs: { "data-sf-truncated-banner": paneId },
        className: scope.className("truncated-banner"),
        message: "Showing first 10,000 items (directory listing truncated).",
        tone: "warn",
    });
    truncatedBanner.hidden = true;
    return truncatedBanner;
}

/**
 * Builds one compact icon button for the pane pathbar or search bar using `context.ui.components.createIconButton`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {string} iconName Icon token.
 * @param {string} title Accessible label and tooltip.
 * @param {string} markerAttribute Data marker attribute name.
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
    markerAttribute,
    paneId,
    activeTab = false
) {
    return ui.components.createIconButton(documentObject, {
        activeTab,
        ariaLabel: title,
        attrs: { [markerAttribute]: paneId },
        className: scope.className("icon-btn"),
        icon: createUiIcon(documentObject, ui.dom, iconName),
        size: "sm",
        title,
    });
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

    if (model.location.kind === "recents" || model.location.kind === "trash") {
        const label = model.location.kind === "trash" ? "Trash" : "Recents";
        refs.breadcrumbs.replaceChildren(
            uiDom.createElement(documentObject, "span", { className: "sf-crumb sf-crumb-current", textContent: label })
        );
        return;
    }

    const fragment = documentObject.createDocumentFragment();
    const segments = buildBreadcrumbSegments(locationPath, {
        homeLabel: model.capabilities.homeLabel,
        homePath: model.capabilities.homePath,
        mode: model.capabilities.mode,
        separator: model.capabilities.pathSeparator,
    });
    for (let index = 0; index < segments.length; index += 1) {
        if (index > 0) {
            fragment.appendChild(
                uiDom.createElement(documentObject, "span", { attrs: { "aria-hidden": "true" }, className: "sf-crumb-sep", textContent: "/" })
            );
        }
        const isLast = index === segments.length - 1;
        fragment.appendChild(buildBreadcrumbButton(documentObject, uiDom, segments[index], isLast, model.paneId));
    }
    refs.breadcrumbs.replaceChildren(fragment);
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
 *   activeTab: boolean,
 *   iconName: string,
 *   markerAttribute: string,
 *   title: string,
 * }} ToolbarButtonSpec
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
 *   newTabButton: HTMLButtonElement,
 *   paneId: ViewportPaneId,
 *   root: HTMLElement,
 *   searchBar: HTMLElement,
 *   searchClearButton: HTMLButtonElement,
 *   searchCount: HTMLElement,
 *   searchInput: HTMLInputElement,
 *   searchToggleButton: HTMLButtonElement,
 *   splitButton: HTMLButtonElement,
 *   tabBar: HTMLElement,
 *   tabList: HTMLElement,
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
 *   globalObject?: Record<string, unknown>,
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
 *   sortBy?: "kind" | "name" | "newest" | "oldest" | "size",
 *   sortDirection?: "asc" | "desc",
 *   truncated: boolean,
 *   useFileHandling?: boolean,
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
 *   useFileHandling?: boolean,
 *   viewMode: "columns" | "grid" | "list",
 * }} PaneSelectionModel
 */
