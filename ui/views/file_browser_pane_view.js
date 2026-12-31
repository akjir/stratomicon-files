// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe-DOM chrome builders and top-level pane renderer for one `stratomicon-files`
 * Tile Window (memoized path breadcrumb/address bar, inline search strip, Trash and
 * truncation banners, and scroll-container resolution). Delegates item-view rendering
 * and incremental selection sync to `file_browser_pane_content.js`.
 */

import { buildBreadcrumbSegments, getLocationPath } from "../domain/file_browser_paths.js";
import { getExplorerStyleScope, getFirstElementChild } from "../domain/file_browser_ui_helpers.js";
import { renderGridView, renderListView } from "./file_browser_pane_content.js";
import { hasActiveSearchQuery } from "./file_browser_pane_items.js";
import { createUiIcon } from "./file_icons.js";

/** @type {WeakMap<HTMLElement, BreadcrumbCacheEntry>} */
const BREADCRUMB_CACHE = new WeakMap();
const PANE_MARKER = "main";
const PATHBAR_ACTION_BUTTONS = Object.freeze([
    Object.freeze({ activeTab: true, iconName: "search", markerAttribute: "data-sf-search-toggle", title: "Search folder (/)" }),
    Object.freeze({ activeTab: false, iconName: "folder-plus", markerAttribute: "data-sf-new-folder", title: "New folder (Ctrl+Shift+N)" }),
    Object.freeze({ activeTab: false, iconName: "plus", markerAttribute: "data-sf-new-window", title: "New Files window" }),
]);

const PATHBAR_NAVIGATION_BUTTONS = Object.freeze([
    Object.freeze({ activeTab: false, iconName: "arrow-left", markerAttribute: "data-sf-nav-back", title: "Back (Ctrl+[)" }),
    Object.freeze({ activeTab: false, iconName: "arrow-right", markerAttribute: "data-sf-nav-forward", title: "Forward (Ctrl+])" }),
    Object.freeze({ activeTab: false, iconName: "arrow-up", markerAttribute: "data-sf-nav-up", title: "Parent folder (Backspace)" }),
]);

/**
 * Builds the DOM skeleton for one single-view `stratomicon-files` Tile Window pane.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {PaneDomRefs}
 */
export function buildPaneDom(documentObject, ui) {
    const scope = getExplorerStyleScope(ui);
    const root = ui.components.createSurface(documentObject, {
        attrs: { "data-sf-pane": PANE_MARKER },
        className: scope.className("pane"),
        plane: "workspace",
    });
    const { bar: pathBarElement, ...pathBarRefs } = buildPathToolbar(documentObject, ui, scope);
    const searchBar = buildSearchBar(documentObject, ui, scope);
    const trashBanner = buildTrashBanner(documentObject, ui, scope);
    const truncatedBanner = buildTruncatedBanner(documentObject, ui, scope);
    const { body, contentHost, marqueeBox } = buildPaneBody(documentObject, ui.dom, scope);
    root.append(pathBarElement, searchBar.bar, trashBanner.banner, truncatedBanner, body);
    return {
        ...pathBarRefs,
        body,
        contentHost,
        emptyTrashButton: trashBanner.emptyButton,
        marqueeBox,
        root,
        searchBar: searchBar.bar,
        searchClearButton: searchBar.clearButton,
        searchCount: searchBar.countNode,
        searchInput: searchBar.input,
        trashBanner: trashBanner.banner,
        truncatedBanner,
    };
}

/**
 * Renders the complete pane contents (memoized breadcrumbs, search strip, Trash banner, and active view mode).
 * Resets scroll offset on location or search-query changes and defers breadcrumb scroll measurement
 * to the end only when breadcrumbs actually changed.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneRenderModel} model Snapshot of pane state.
 */
export function renderPane(documentObject, ui, refs, model) {
    const locationPath = getLocationPath(model.location);
    const locationKey = `${model.location.kind}:${locationPath}`;
    const queryKey = typeof model.searchQuery === "string" ? model.searchQuery.trim() : "";
    const scrollResetKey = `${locationKey}\0${queryKey}`;
    const sameScrollScope = refs.root.getAttribute("data-sf-rendered-location") === scrollResetKey;
    const overrideScrollTop = sameScrollScope ? undefined : 0;

    // Render item content before toolbar/breadcrumb/scrollTop mutations so virtualized
    // viewport measurements read clean layout without forcing a synchronous reflow.
    const nowMs = Date.now();
    if (model.viewMode === "grid") {
        renderGridView(documentObject, ui, refs.contentHost, model, nowMs, refs.body, overrideScrollTop);
    } else {
        renderListView(documentObject, ui, refs.contentHost, model, nowMs, refs.body, overrideScrollTop);
    }

    syncPaneToolbarState(refs, model);
    const breadcrumbsChanged = renderBreadcrumbs(documentObject, ui.dom, refs, model, locationPath);
    renderSearchStrip(refs, model);

    if (!sameScrollScope) {
        refs.root.setAttribute("data-sf-rendered-location", scrollResetKey);
        refs.body.scrollTop = 0;
    }

    if (breadcrumbsChanged && !model.editingAddress && !refs.breadcrumbs.hidden && model.location.kind === "directory") {
        scrollBreadcrumbsToEnd(refs, model.globalObject);
    }
}

/**
 * Builds the breadcrumb container and hidden inline address input inside the pathbar.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @returns {{ addressInput: HTMLInputElement, addressRegion: HTMLElement, breadcrumbs: HTMLElement }}
 */
function buildAddressRegion(documentObject, ui, scope) {
    const uiDom = ui.dom;
    const addressRegion = uiDom.createElement(documentObject, "div", {
        className: scope.className("address-region"),
    });
    const breadcrumbs = uiDom.createElement(documentObject, "div", {
        attrs: { "aria-label": "Current path", "data-sf-breadcrumbs": PANE_MARKER, role: "navigation" },
        className: scope.className("breadcrumbs"),
    });
    const addressInput = ui.components.createInput(documentObject, {
        ariaLabel: "Directory path",
        attrs: { "data-sf-address-input": PANE_MARKER },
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
 * @returns {HTMLElement}
 */
function buildBreadcrumbButton(documentObject, uiDom, segment, isLast) {
    return uiDom.createElement(documentObject, "button", {
        attrs: {
            "data-sf-crumb-path": segment.path,
            "data-sf-drop-dir": segment.path,
        },
        className: isLast ? "sf-crumb sf-crumb-current" : "sf-crumb",
        textContent: segment.label,
        type: "button",
    });
}

/**
 * Cancels any pending `requestAnimationFrame` scheduled to scroll `breadcrumbs` to its rightmost segment.
 * @param {BreadcrumbCacheEntry | undefined} cached Cached breadcrumb state entry.
 */
function cancelPendingBreadcrumbScroll(cached) {
    if (!cached || cached.pendingScrollFrameId === null) {
        return;
    }
    const frameId = cached.pendingScrollFrameId;
    const frameGlobal = cached.pendingScrollGlobal;
    cached.pendingScrollFrameId = null;
    cached.pendingScrollGlobal = null;
    if (typeof frameGlobal?.cancelAnimationFrame === "function") {
        frameGlobal.cancelAnimationFrame(frameId);
    }
}

/**
 * Compares cached primitive breadcrumb inputs against `model` and `locationPath` without `JSON.stringify`.
 * @param {BreadcrumbCacheEntry} cached Previous breadcrumb cache entry.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {string} locationPath Resolved directory path string.
 * @returns {boolean}
 */
function matchesBreadcrumbCache(cached, model, locationPath) {
    if (cached.locationKind !== model.location.kind) {
        return false;
    }
    if (model.location.kind === "recents" || model.location.kind === "trash") {
        return true;
    }
    return (
        cached.locationPath === locationPath &&
        cached.mode === model.capabilities.mode &&
        cached.homeLabel === model.capabilities.homeLabel &&
        cached.homePath === model.capabilities.homePath &&
        cached.pathSeparator === model.capabilities.pathSeparator
    );
}

/**
 * Builds the scrollable pane body, content host, and marquee selection box.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @returns {{ body: HTMLElement, contentHost: HTMLElement, marqueeBox: HTMLElement }}
 */
function buildPaneBody(documentObject, uiDom, scope) {
    const body = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-pane-body": PANE_MARKER },
        className: scope.className("pane-body"),
    });
    const contentHost = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-content-host": PANE_MARKER },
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
 * Builds the top path breadcrumb and navigation toolbar inside the window.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @returns {PathToolbarRefs}
 */
function buildPathToolbar(documentObject, ui, scope) {
    const bar = ui.dom.createElement(documentObject, "div", { className: scope.className("pathbar") });
    const navigation = buildToolbarButtonGroup(
        documentObject, ui, scope, "pathbar-nav", PATHBAR_NAVIGATION_BUTTONS
    );
    const [backButton, forwardButton, upButton] = navigation.buttons;
    const { addressInput, addressRegion, breadcrumbs } = buildAddressRegion(documentObject, ui, scope);
    const actions = buildToolbarButtonGroup(
        documentObject, ui, scope, "pathbar-actions", PATHBAR_ACTION_BUTTONS
    );
    const [searchToggleButton, newFolderButton, newWindowButton] = actions.buttons;
    bar.append(navigation.group, addressRegion, actions.group);
    return {
        addressInput,
        backButton,
        bar,
        breadcrumbs,
        forwardButton,
        newFolderButton,
        newWindowButton,
        searchToggleButton,
        upButton,
    };
}

/**
 * Builds the collapsible inline search strip supporting `ext:jpg,png` extension queries.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @returns {{ bar: HTMLElement, clearButton: HTMLButtonElement, countNode: HTMLElement, input: HTMLInputElement }}
 */
function buildSearchBar(documentObject, ui, scope) {
    const uiDom = ui.dom;
    const bar = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-search-bar": PANE_MARKER },
        className: scope.className("search-bar"),
        hidden: true,
    });
    const icon = createUiIcon(documentObject, uiDom, "search", scope.className("search-icon"));
    const input = /** @type {HTMLInputElement} */ (
        uiDom.createElement(documentObject, "input", {
            attrs: { "aria-label": "Search current folder", "data-sf-search-input": PANE_MARKER },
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
        "data-sf-search-clear"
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
 * @returns {{ buttons: Array<HTMLButtonElement>, group: HTMLElement }}
 */
function buildToolbarButtonGroup(documentObject, ui, scope, groupClassSuffix, descriptors) {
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
 * @returns {{ banner: HTMLElement, emptyButton: HTMLButtonElement }}
 */
function buildTrashBanner(documentObject, ui, scope) {
    const banner = ui.dom.createElement(documentObject, "div", {
        className: scope.className("trash-banner"),
        hidden: true,
    });
    const emptyButton = ui.components.createButton(documentObject, {
        attrs: { "data-sf-empty-trash": PANE_MARKER },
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
 * @returns {HTMLElement}
 */
function buildTruncatedBanner(documentObject, ui, scope) {
    const truncatedBanner = ui.components.createBanner(documentObject, {
        attrs: { "data-sf-truncated-banner": PANE_MARKER },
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
    activeTab = false
) {
    return ui.components.createIconButton(documentObject, {
        activeTab,
        ariaLabel: title,
        attrs: { [markerAttribute]: PANE_MARKER },
        className: scope.className("icon-btn"),
        icon: createUiIcon(documentObject, ui.dom, iconName),
        size: "sm",
        title,
    });
}

/**
 * Renders clickable breadcrumb segments (or special view label like `Recents` / `Trash`),
 * skipping DOM rebuilds when the cached breadcrumb signature and DOM root are unchanged.
 * Returns true when breadcrumbs were rebuilt.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneRenderModel} model Pane state snapshot.
 * @param {string} locationPath Resolved directory path string.
 * @returns {boolean}
 */
function renderBreadcrumbs(documentObject, uiDom, refs, model, locationPath) {
    refs.breadcrumbs.hidden = model.editingAddress;
    refs.addressInput.hidden = !model.editingAddress;
    const cached = BREADCRUMB_CACHE.get(refs.breadcrumbs);
    if (model.editingAddress) {
        cancelPendingBreadcrumbScroll(cached);
        return false;
    }

    if (
        cached &&
        matchesBreadcrumbCache(cached, model, locationPath) &&
        refs.breadcrumbs.children.length === cached.childCount &&
        getFirstElementChild(refs.breadcrumbs) === cached.firstChild
    ) {
        return false;
    }

    cancelPendingBreadcrumbScroll(cached);

    if (model.location.kind === "recents" || model.location.kind === "trash") {
        const label = model.location.kind === "trash" ? "Trash" : "Recents";
        const labelNode = uiDom.createElement(documentObject, "span", {
            className: "sf-crumb sf-crumb-current",
            textContent: label,
        });
        refs.breadcrumbs.replaceChildren(labelNode);
        BREADCRUMB_CACHE.set(refs.breadcrumbs, {
            childCount: 1,
            firstChild: labelNode,
            homeLabel: "",
            homePath: "",
            locationKind: model.location.kind,
            locationPath: "",
            mode: model.capabilities.mode,
            pathSeparator: "/",
            pendingScrollFrameId: null,
            pendingScrollGlobal: null,
        });
        return true;
    }

    const fragment = documentObject.createDocumentFragment();
    const segments = buildBreadcrumbSegments(locationPath, {
        homeLabel: model.capabilities.homeLabel,
        homePath: model.capabilities.homePath,
        mode: model.capabilities.mode,
        separator: model.capabilities.pathSeparator,
    });
    /** @type {Element | null} */
    let firstChild = null;
    let childCount = 0;
    for (let index = 0; index < segments.length; index += 1) {
        if (index > 0) {
            fragment.appendChild(
                uiDom.createElement(documentObject, "span", {
                    attrs: { "aria-hidden": "true" },
                    className: "sf-crumb-sep",
                    textContent: "/",
                })
            );
            childCount += 1;
        }
        const isLast = index === segments.length - 1;
        const button = buildBreadcrumbButton(documentObject, uiDom, segments[index], isLast);
        firstChild ??= button;
        fragment.appendChild(button);
        childCount += 1;
    }
    refs.breadcrumbs.replaceChildren(fragment);
    BREADCRUMB_CACHE.set(refs.breadcrumbs, {
        childCount,
        firstChild,
        homeLabel: model.capabilities.homeLabel,
        homePath: model.capabilities.homePath,
        locationKind: model.location.kind,
        locationPath,
        mode: model.capabilities.mode,
        pathSeparator: model.capabilities.pathSeparator,
        pendingScrollFrameId: null,
        pendingScrollGlobal: null,
    });
    return true;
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
 * Scrolls the breadcrumb bar to its rightmost segment, deferring layout measurement to
 * `requestAnimationFrame` when available on `globalObject` and falling back synchronously otherwise.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {Record<string, any> | null | undefined} globalObject Optional host global object.
 */
function scrollBreadcrumbsToEnd(refs, globalObject) {
    const applyScroll = () => {
        if (refs.breadcrumbs.hidden || refs.breadcrumbs.isConnected === false) {
            return;
        }
        const scrollWidth = refs.breadcrumbs.scrollWidth;
        if (Number.isFinite(scrollWidth)) {
            refs.breadcrumbs.scrollLeft = scrollWidth;
        }
    };
    const requestFrame =
        typeof globalObject?.requestAnimationFrame === "function"
            ? /** @type {(callback: FrameRequestCallback) => number} */ (globalObject.requestAnimationFrame)
            : null;
    if (!requestFrame) {
        applyScroll();
        return;
    }
    const cached = BREADCRUMB_CACHE.get(refs.breadcrumbs);
    cancelPendingBreadcrumbScroll(cached);
    let handledSynchronously = false;
    const frameId = requestFrame.call(globalObject, () => {
        handledSynchronously = true;
        if (cached && cached.pendingScrollFrameId === frameId) {
            cached.pendingScrollFrameId = null;
            cached.pendingScrollGlobal = null;
        }
        applyScroll();
    });
    if (cached && !handledSynchronously) {
        cached.pendingScrollFrameId = frameId;
        cached.pendingScrollGlobal = globalObject ?? null;
    }
}

/**
 * Updates navigation buttons, new-folder gating, and Trash/truncation banners.
 * @param {PaneDomRefs} refs Mounted pane DOM refs.
 * @param {PaneRenderModel} model Pane state snapshot.
 */
function syncPaneToolbarState(refs, model) {
    refs.backButton.disabled = !model.canGoBack;
    refs.forwardButton.disabled = !model.canGoForward;
    refs.upButton.disabled = !model.canGoUp;
    refs.newFolderButton.disabled = !model.capabilities.canWrite || model.location.kind !== "directory";

    const isTrash = model.location.kind === "trash";
    refs.trashBanner.hidden = !isTrash;
    refs.emptyTrashButton.disabled = !model.capabilities.canTrash || model.visibleRows.length === 0;
    refs.truncatedBanner.hidden = !model.truncated;
}

/**
 * @typedef {{
 *   childCount: number,
 *   firstChild: Element | null,
 *   homeLabel: string,
 *   homePath: string,
 *   locationKind: string,
 *   locationPath: string,
 *   mode: "system" | "vault",
 *   pathSeparator: string,
 *   pendingScrollFrameId: number | null,
 *   pendingScrollGlobal: Record<string, any> | null,
 * }} BreadcrumbCacheEntry
 */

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
 *   entry: import("../adapters/fs_adapter.js").ExplorerEntry,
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
 *   newWindowButton: HTMLButtonElement,
 *   searchToggleButton: HTMLButtonElement,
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
 *   newWindowButton: HTMLButtonElement,
 *   root: HTMLElement,
 *   searchBar: HTMLElement,
 *   searchClearButton: HTMLButtonElement,
 *   searchCount: HTMLElement,
 *   searchInput: HTMLInputElement,
 *   searchToggleButton: HTMLButtonElement,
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
 *   capabilities: import("../adapters/fs_adapter.js").ExplorerCapabilities,
 *   cursorId: string | null,
 *   cutPaths: ReadonlySet<string>,
 *   editingAddress: boolean,
 *   globalObject?: Record<string, unknown>,
 *   location: UiWorkspaceLocation,
 *   searchOpen: boolean,
 *   searchQuery: string,
 *   selectedIds: ReadonlySet<string>,
 *   sortBy?: "kind" | "name" | "newest" | "oldest" | "size",
 *   sortDirection?: "asc" | "desc",
 *   thumbnailService?: import("../ops/file_browser_thumbnails.js").ExplorerThumbnailService | null,
 *   truncated: boolean,
 *   viewMode: "grid" | "list",
 *   visibleRows: ReadonlyArray<VisiblePaneRow>,
 * }} PaneRenderModel
 */

/**
 * @typedef {{
 *   cursorId: string | null,
 *   cutPaths: ReadonlySet<string>,
 *   selectedIds: ReadonlySet<string>,
 * }} PaneSelectionModel
 */
