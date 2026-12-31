// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe-DOM builders and renderers for Left panel places/views (`HOME`, `PINNED`, `DEVICES`, `VIEWS`),
 * Left panel footer (`?`, view-mode cycle, Sort popover), and Right panel Inspector shell for
 * `stratomicon-files`.
 */

import { SORT_MENU_OPTIONS } from "../domain/file_browser_constants.js";
import { getLocationPath, normalizePathCompareKey, resolvePathMode } from "../domain/file_browser_paths.js";
import { defaultSortDirectionForField } from "../domain/file_browser_sort.js";
import { getExplorerStyleScope, getFirstElementChild } from "../domain/file_browser_ui_helpers.js";
import { createUiIcon } from "./file_icons.js";

/** @type {WeakMap<HTMLElement, FooterModeCacheEntry>} */
const FOOTER_MODE_CACHE = new WeakMap();
/** @type {WeakMap<HTMLElement, SidebarStateCacheEntry>} */
const SIDEBAR_STATE_CACHE = new WeakMap();
const SIDEBAR_VIEW_ITEMS = Object.freeze([
    Object.freeze({ icon: "clock", kind: "recents", label: "Recents" }),
    Object.freeze({ icon: "trash", kind: "trash", label: "Trash" }),
]);
const VIEW_MODE_CYCLE_META = Object.freeze({
    grid: Object.freeze({ icon: "grid", nextLabel: "Show as list", nextMode: "list" }),
    list: Object.freeze({ icon: "list", nextLabel: "Show as grid", nextMode: "grid" }),
});

/**
 * Builds the Left panel footer (`?` shortcuts, view-mode toggle, Sort popover trigger).
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {LeftFooterRefs}
 */
export function buildLeftFooterDom(documentObject, ui) {
    const scope = getExplorerStyleScope(ui);
    const root = ui.dom.createElement(documentObject, "div", { className: scope.className("left-footer") });

    const helpButton = ui.components.createIconButton(documentObject, {
        ariaLabel: "Keyboard shortcuts",
        attrs: { "data-sf-footer-help": "true" },
        className: scope.className("footer-btn"),
        icon: createUiIcon(documentObject, ui.dom, "help"),
        size: "sm",
        title: "Keyboard shortcuts (?)",
    });

    const viewModeButton = ui.components.createIconButton(documentObject, {
        ariaLabel: "Show as grid",
        attrs: { "data-sf-footer-view-mode": "true" },
        className: scope.className("footer-btn"),
        icon: createUiIcon(documentObject, ui.dom, "list"),
        size: "sm",
        title: "Show as grid",
    });

    const sortButton = ui.components.createIconButton(documentObject, {
        ariaLabel: "Sort order",
        attrs: { "aria-haspopup": "menu", "data-sf-footer-sort": "true" },
        className: scope.className("footer-btn"),
        icon: createUiIcon(documentObject, ui.dom, "sort"),
        size: "sm",
        title: "Sort order",
    });

    root.append(helpButton, viewModeButton, sortButton);
    return { helpButton, root, sortButton, viewModeButton };
}

/**
 * Builds the Left panel (`HOME`, `PINNED`, `DEVICES`, `VIEWS`) container matching Folio layout.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {LeftPanelRefs}
 */
export function buildLeftPanelDom(documentObject, ui) {
    const scope = getExplorerStyleScope(ui);
    const uiDom = ui.dom;
    const root = uiDom.createElement(documentObject, "nav", {
        attrs: { "aria-label": "File explorer places" },
        className: scope.className("sidebar"),
    });
    const home = buildSidebarSection(documentObject, uiDom, scope, {
        headingText: "HOME",
        listAttrs: { "data-sf-places-list": "true" },
    });
    const pinned = buildSidebarSection(documentObject, uiDom, scope, {
        extraListClass: "sidebar-pin-zone",
        headingAttrs: { "data-sf-drop-pin-zone": "true", "data-sf-pinned-heading": "true" },
        headingText: "PINNED",
        listAttrs: { "data-sf-drop-pin-zone": "true", "data-sf-pinned-list": "true" },
    });
    const devices = buildSidebarSection(documentObject, uiDom, scope, {
        headingAttrs: { "data-sf-devices-heading": "true" },
        headingText: "DEVICES",
        hidden: true,
        listAttrs: { "data-sf-devices-list": "true" },
    });
    const views = buildSidebarSection(documentObject, uiDom, scope, {
        headingText: "VIEWS",
        listAttrs: { "data-sf-views-list": "true" },
    });
    root.append(
        home.heading,
        home.list,
        pinned.heading,
        pinned.list,
        devices.heading,
        devices.list,
        views.heading,
        views.list
    );
    return {
        devicesHeading: devices.heading,
        devicesList: devices.list,
        pinnedHeading: pinned.heading,
        pinnedList: pinned.list,
        placesList: home.list,
        root,
        viewsList: views.list,
    };
}

/**
 * Builds the Right panel Details Inspector host container.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {{ body: HTMLElement, root: HTMLElement }}
 */
export function buildRightInspectorDom(documentObject, ui) {
    const scope = getExplorerStyleScope(ui);
    const uiDom = ui.dom;
    const root = uiDom.createElement(documentObject, "aside", {
        attrs: { "aria-label": "File details" },
        className: scope.className("right-inspector"),
    });
    const body = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-right-inspector-body": "true" },
        className: scope.className("right-inspector-body"),
    });
    root.appendChild(body);
    return { body, root };
}

/**
 * Returns the next view mode in the toggle cycle (`list` -> `grid` -> `list`).
 * @param {"grid" | "list"} currentMode Current mode.
 * @returns {"grid" | "list"}
 */
export function nextViewModeInCycle(currentMode) {
    return resolveViewModeCycleMeta(currentMode).nextMode;
}

/**
 * Updates the Left panel footer view-mode icon and hover tooltip (`Show as grid` / `Show as list`).
 * Preserves the existing SVG DOM node when the resolved mode has not changed.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {LeftFooterRefs} refs Left footer DOM refs.
 * @param {"grid" | "list"} activeViewMode Focused pane view mode.
 */
export function renderLeftFooterState(documentObject, ui, refs, activeViewMode) {
    const meta = resolveViewModeCycleMeta(activeViewMode);
    const signature = `${meta.icon}|${meta.nextLabel}`;
    const cached = FOOTER_MODE_CACHE.get(refs.viewModeButton);
    if (
        cached &&
        cached.signature === signature &&
        getFirstElementChild(refs.viewModeButton) === cached.iconNode &&
        refs.viewModeButton.title === meta.nextLabel &&
        refs.viewModeButton.getAttribute("aria-label") === meta.nextLabel
    ) {
        return;
    }
    refs.viewModeButton.title = meta.nextLabel;
    refs.viewModeButton.setAttribute("aria-label", meta.nextLabel);
    const iconNode = createUiIcon(documentObject, ui.dom, meta.icon);
    refs.viewModeButton.replaceChildren(iconNode);
    FOOTER_MODE_CACHE.set(refs.viewModeButton, { iconNode, signature });
}

/**
 * Renders the Left panel `HOME`, `PINNED`, `DEVICES`, and `VIEWS` (`Recents`, `Trash`) sections.
 * Short-circuits in `O(1)` when unchanged and toggles `.sf-sidebar-item-active` in place across
 * folder/view navigation whenever `places`, `showTrash`, and `mode` remain unchanged.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {LeftPanelRefs} refs Left panel DOM refs.
 * @param {LeftSidebarModel} model Sidebar state snapshot.
 */
export function renderLeftSidebar(documentObject, ui, refs, model) {
    const places = Array.isArray(model.places) ? model.places : [];
    const showTrash = model.showTrash !== false;
    const activeKind = model.activeLocation?.kind ?? "directory";
    const activePath = getLocationPath(model.activeLocation);
    const explicitMode = resolveExplicitSidebarMode(model);
    const cached = refs.root ? SIDEBAR_STATE_CACHE.get(refs.root) : undefined;

    if (
        cached &&
        cached.placesRef === places &&
        cached.placesLength === places.length &&
        cached.showTrash === showTrash &&
        (explicitMode === null || cached.mode === explicitMode) &&
        cached.activeKind === activeKind &&
        cached.activePathRaw === activePath &&
        hasExpectedSidebarDom(refs, cached, cached.counts)
    ) {
        return;
    }

    const mode = explicitMode ?? resolveSidebarPathMode(activePath, places);
    const activeCompareKey = normalizePathCompareKey(activePath, mode);
    const structureMatches = Boolean(
        cached &&
            cached.showTrash === showTrash &&
            cached.mode === mode &&
            hasExpectedSidebarDom(refs, cached, cached.counts) &&
            ((cached.placesRef === places && cached.placesLength === places.length) ||
                isSamePlacesSnapshot(cached.placesSnapshot, places))
    );

    if (structureMatches && cached) {
        updateSidebarActiveButtonsInPlace(cached, activeKind, activeCompareKey, activePath, places);
        return;
    }

    const renderContext = { activeCompareKey, activeKind, mode };
    const partitioned = partitionSidebarPlaces(places);
    /** @type {Map<string, Array<HTMLElement>>} */
    const buttonsByCompareKey = new Map();
    /** @type {Map<string, HTMLElement>} */
    const buttonByViewKind = new Map();
    /** @type {Array<HTMLElement>} */
    const activeButtons = [];

    const firstPlaceChild = refs.placesList
        ? renderSidebarPlaceButtons(
              documentObject,
              ui.dom,
              refs.placesList,
              partitioned.homePlaces,
              renderContext,
              false,
              buttonsByCompareKey,
              activeButtons
          )
        : null;
    const firstPinnedChild = refs.pinnedList
        ? renderSidebarPinned(
              documentObject,
              ui.dom,
              refs.pinnedList,
              partitioned.pinnedPlaces,
              renderContext,
              buttonsByCompareKey,
              activeButtons
          )
        : null;
    const devicesHidden = partitioned.devicePlaces.length === 0;
    if (refs.devicesHeading) {
        refs.devicesHeading.hidden = devicesHidden;
    }
    let firstDeviceChild = null;
    if (refs.devicesList) {
        refs.devicesList.hidden = devicesHidden;
        firstDeviceChild = renderSidebarPlaceButtons(
            documentObject,
            ui.dom,
            refs.devicesList,
            partitioned.devicePlaces,
            renderContext,
            false,
            buttonsByCompareKey,
            activeButtons
        );
    }
    const firstViewChild = refs.viewsList
        ? renderSidebarViews(
              documentObject,
              ui.dom,
              refs.viewsList,
              renderContext.activeKind,
              showTrash,
              buttonByViewKind,
              activeButtons
          )
        : null;
    if (refs.root) {
        SIDEBAR_STATE_CACHE.set(refs.root, {
            activeButtons,
            activeCompareKey,
            activeKind,
            activePathRaw: activePath,
            buttonByViewKind,
            buttonsByCompareKey,
            counts: {
                devices: partitioned.devicePlaces.length,
                home: partitioned.homePlaces.length,
                pinned: partitioned.pinnedPlaces.length > 0 ? partitioned.pinnedPlaces.length : 1,
                views: showTrash ? SIDEBAR_VIEW_ITEMS.length : SIDEBAR_VIEW_ITEMS.length - 1,
            },
            firstDeviceChild,
            firstPinnedChild,
            firstPlaceChild,
            firstViewChild,
            mode,
            placesLength: places.length,
            placesRef: places,
            placesSnapshot: snapshotSidebarPlaces(places),
            showTrash,
        });
    }
}

/**
 * Mounts the Folio Sort Popover menu items (`Name`, `Kind`, `Newest`, `Oldest`, `Size`, `Folders first`, direction)
 * matching screenshot `10-45-57`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} container Popover container element.
 * @param {SortPopoverOptions} options Current sort options and handlers.
 */
export function renderSortPopoverContent(documentObject, ui, container, options) {
    const uiDom = ui.dom;
    const fragment = documentObject.createDocumentFragment();
    for (const option of SORT_MENU_OPTIONS) {
        const isActive = option.value === options.sortBy;
        const item = uiDom.createElement(documentObject, "button", {
            attrs: { "aria-checked": String(isActive), "data-sf-sort-option": option.value, role: "menuitemradio" },
            className: isActive ? "sf-sort-item sf-sort-item-active" : "sf-sort-item",
            type: "button",
        });
        item.appendChild(uiDom.createElement(documentObject, "span", { textContent: option.label }));
        if (isActive) {
            item.appendChild(createUiIcon(documentObject, uiDom, "check", "sf-sort-check"));
        }
        item.addEventListener("click", () => options.onSelectSort(option.value));
        fragment.appendChild(item);
    }
    fragment.append(
        uiDom.createElement(documentObject, "div", { className: "sf-sort-separator" }),
        buildSortFoldersButton(documentObject, uiDom, options),
        buildSortDirectionButton(documentObject, uiDom, options)
    );
    container.replaceChildren(fragment);
}

/**
 * Builds one sidebar section heading and list container pair.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {SidebarSectionSpec} spec Section attributes and label.
 * @returns {{ heading: HTMLElement, list: HTMLElement }}
 */
function buildSidebarSection(documentObject, uiDom, scope, spec) {
    const heading = uiDom.createElement(documentObject, "div", {
        attrs: spec.headingAttrs,
        className: scope.className("sidebar-heading"),
        hidden: spec.hidden,
        textContent: spec.headingText,
    });
    const listClassName = spec.extraListClass
        ? uiDom.composeClasses(scope.className("sidebar-list"), scope.className(spec.extraListClass))
        : scope.className("sidebar-list");
    const list = uiDom.createElement(documentObject, "div", {
        attrs: spec.listAttrs,
        className: listClassName,
        hidden: spec.hidden,
    });
    return { heading, list };
}

/**
 * Builds the Sort popover ascending/descending direction toggle button.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {SortPopoverOptions} options Sort popover options and handlers.
 * @returns {HTMLElement}
 */
function buildSortDirectionButton(documentObject, uiDom, options) {
    const activeDirection =
        options.sortDirection === "desc" || options.sortDirection === "asc"
            ? options.sortDirection
            : defaultSortDirectionForField(options.sortBy);
    const directionLabel = activeDirection === "asc" ? "Ascending" : "Descending";
    const button = uiDom.createElement(documentObject, "button", {
        attrs: {
            "aria-label": `Sort order: ${directionLabel}`,
            "data-sf-sort-direction": activeDirection,
            role: "menuitem",
        },
        className: "sf-sort-item",
        type: "button",
    });
    button.append(
        uiDom.createElement(documentObject, "span", { textContent: `Direction: ${directionLabel}` }),
        createUiIcon(documentObject, uiDom, activeDirection === "asc" ? "chevron-up" : "chevron-down", "sf-sort-check")
    );
    button.addEventListener("click", () => options.onToggleSortDirection?.());
    return button;
}

/**
 * Builds the Sort popover `Folders first` toggle button.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {SortPopoverOptions} options Sort popover options and handlers.
 * @returns {HTMLElement}
 */
function buildSortFoldersButton(documentObject, uiDom, options) {
    const button = uiDom.createElement(documentObject, "button", {
        attrs: {
            "aria-checked": String(Boolean(options.foldersFirst)),
            "data-sf-sort-folders-first": "true",
            role: "menuitemcheckbox",
        },
        className: "sf-sort-item",
        type: "button",
    });
    button.appendChild(uiDom.createElement(documentObject, "span", { textContent: "Folders first" }));
    if (options.foldersFirst) {
        button.appendChild(createUiIcon(documentObject, uiDom, "check", "sf-sort-check"));
    }
    button.addEventListener("click", () => options.onToggleFoldersFirst());
    return button;
}

/**
 * Verifies that one mounted sidebar list still matches its expected child count and cached first element.
 * @param {HTMLElement | null | undefined} listElement Sidebar list container.
 * @param {number} expectedCount Expected element count.
 * @param {HTMLElement | null} cachedFirstChild Previously rendered first element.
 * @returns {boolean}
 */
function hasExpectedListDom(listElement, expectedCount, cachedFirstChild) {
    if (!listElement) {
        return true;
    }
    if (listElement.children.length !== expectedCount) {
        return false;
    }
    return expectedCount === 0 || getFirstElementChild(listElement) === cachedFirstChild;
}

/**
 * Verifies that all mounted sidebar lists and Devices section visibility match the cached render.
 * @param {LeftPanelRefs} refs Mounted sidebar refs.
 * @param {SidebarStateCacheEntry} cached Previous sidebar cache record.
 * @param {{ devices: number, home: number, pinned: number, views: number }} expectedCounts Expected counts per list.
 * @returns {boolean}
 */
function hasExpectedSidebarDom(refs, cached, expectedCounts) {
    const devicesHidden = expectedCounts.devices === 0;
    if (refs.devicesHeading && Boolean(refs.devicesHeading.hidden) !== devicesHidden) {
        return false;
    }
    if (refs.devicesList && Boolean(refs.devicesList.hidden) !== devicesHidden) {
        return false;
    }
    return (
        hasExpectedListDom(refs.placesList, expectedCounts.home, cached.firstPlaceChild) &&
        hasExpectedListDom(refs.pinnedList, expectedCounts.pinned, cached.firstPinnedChild) &&
        hasExpectedListDom(refs.devicesList, expectedCounts.devices, cached.firstDeviceChild) &&
        hasExpectedListDom(refs.viewsList, expectedCounts.views, cached.firstViewChild)
    );
}

/**
 * Compares a snapshotted place descriptor list against incoming `places` without `JSON.stringify`.
 * @param {ReadonlyArray<SidebarPlaceSnapshot>} snapshot Cached place descriptors.
 * @param {ReadonlyArray<SystemPlaceEntry>} places Candidate places array.
 * @returns {boolean}
 */
function isSamePlacesSnapshot(snapshot, places) {
    if (snapshot.length !== places.length) {
        return false;
    }
    for (let index = 0; index < places.length; index += 1) {
        const previous = snapshot[index];
        const current = places[index];
        if (
            previous.kind !== (current.kind ?? "") ||
            previous.path !== current.path ||
            previous.label !== current.label ||
            previous.icon !== (current.icon || "folder")
        ) {
            return false;
        }
    }
    return true;
}

/**
 * Partitions sidebar places into `HOME`, `PINNED`, and `DEVICES` lists in a single linear pass.
 * @param {ReadonlyArray<SystemPlaceEntry>} places Sidebar place entries.
 * @returns {{ devicePlaces: Array<SystemPlaceEntry>, homePlaces: Array<SystemPlaceEntry>, pinnedPlaces: Array<SystemPlaceEntry> }}
 */
function partitionSidebarPlaces(places) {
    /** @type {Array<SystemPlaceEntry>} */
    const homePlaces = [];
    /** @type {Array<SystemPlaceEntry>} */
    const pinnedPlaces = [];
    /** @type {Array<SystemPlaceEntry>} */
    const devicePlaces = [];
    for (const place of places) {
        if (place.kind === "pinned") {
            pinnedPlaces.push(place);
        } else if (place.kind === "drive" || place.kind === "mount") {
            devicePlaces.push(place);
        } else {
            homePlaces.push(place);
        }
    }
    return { devicePlaces, homePlaces, pinnedPlaces };
}

/**
 * Renders the `PINNED` section buttons or its empty drop-zone hint into `pinnedList`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLElement} pinnedList Destination pinned list element.
 * @param {ReadonlyArray<SystemPlaceEntry>} pinnedPlaces Pinned place entries.
 * @param {SidebarRenderContext} renderContext Active location and path comparison mode.
 * @param {Map<string, Array<HTMLElement>>} buttonsByCompareKey Index collecting buttons by normalized path.
 * @param {Array<HTMLElement>} activeButtons Accumulator for active sidebar buttons.
 * @returns {HTMLElement | null}
 */
function renderSidebarPinned(
    documentObject,
    uiDom,
    pinnedList,
    pinnedPlaces,
    renderContext,
    buttonsByCompareKey,
    activeButtons
) {
    if (pinnedPlaces.length === 0) {
        const hintNode = uiDom.createElement(documentObject, "div", {
            attrs: { "data-sf-drop-pin-zone": "true" },
            className: "sf-sidebar-pin-hint",
            textContent: "Drop a folder here to pin",
        });
        pinnedList.replaceChildren(hintNode);
        return hintNode;
    }
    return renderSidebarPlaceButtons(
        documentObject,
        uiDom,
        pinnedList,
        pinnedPlaces,
        renderContext,
        true,
        buttonsByCompareKey,
        activeButtons
    );
}

/**
 * Renders a list of place buttons into `listElement` and returns the first rendered button.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLElement} listElement Destination sidebar list element.
 * @param {ReadonlyArray<SystemPlaceEntry>} places Places to render.
 * @param {SidebarRenderContext} renderContext Active location and path comparison mode.
 * @param {boolean} markPinned Whether to attach `data-sf-pinned-path` for pinned reordering.
 * @param {Map<string, Array<HTMLElement>>} buttonsByCompareKey Index collecting buttons by normalized path.
 * @param {Array<HTMLElement>} activeButtons Accumulator for active sidebar buttons.
 * @returns {HTMLElement | null}
 */
function renderSidebarPlaceButtons(
    documentObject,
    uiDom,
    listElement,
    places,
    renderContext,
    markPinned,
    buttonsByCompareKey,
    activeButtons
) {
    const fragment = documentObject.createDocumentFragment();
    /** @type {HTMLElement | null} */
    let firstChild = null;
    for (const place of places) {
        const compareKey = normalizePathCompareKey(place.path, renderContext.mode);
        const isActive =
            renderContext.activeKind === "directory" && compareKey === renderContext.activeCompareKey;
        /** @type {Record<string, string>} */
        const attrs = { "data-sf-drop-dir": place.path, "data-sf-place-path": place.path };
        if (markPinned) {
            attrs["data-sf-pinned-path"] = place.path;
        }
        const button = uiDom.createElement(documentObject, "button", {
            attrs,
            className: isActive ? "sf-sidebar-item sf-sidebar-item-active" : "sf-sidebar-item",
            title: place.path || place.label,
            type: "button",
        });
        button.append(
            createUiIcon(documentObject, uiDom, place.icon || "folder", "sf-sidebar-icon"),
            uiDom.createElement(documentObject, "span", { className: "sf-sidebar-label", textContent: place.label })
        );
        let bucket = buttonsByCompareKey.get(compareKey);
        if (!bucket) {
            bucket = [];
            buttonsByCompareKey.set(compareKey, bucket);
        }
        bucket.push(button);
        if (isActive) {
            activeButtons.push(button);
        }
        firstChild ??= button;
        fragment.appendChild(button);
    }
    listElement.replaceChildren(fragment);
    return firstChild;
}

/**
 * Renders the `VIEWS` (`Recents`, optional `Trash`) button list into `viewsList` and returns the first button.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLElement} viewsList Destination views list element.
 * @param {string} activeKind Active workspace location kind.
 * @param {boolean} showTrash Whether Trash view is shown.
 * @param {Map<string, HTMLElement>} buttonByViewKind Index collecting view buttons by kind.
 * @param {Array<HTMLElement>} activeButtons Accumulator for active sidebar buttons.
 * @returns {HTMLElement | null}
 */
function renderSidebarViews(
    documentObject,
    uiDom,
    viewsList,
    activeKind,
    showTrash,
    buttonByViewKind,
    activeButtons
) {
    const viewsFragment = documentObject.createDocumentFragment();
    /** @type {HTMLElement | null} */
    let firstChild = null;
    for (const view of SIDEBAR_VIEW_ITEMS) {
        if (view.kind === "trash" && !showTrash) {
            continue;
        }
        const isActive = activeKind === view.kind;
        /** @type {Record<string, string>} */
        const attrs = { "data-sf-view-kind": view.kind };
        if (view.kind === "trash") {
            attrs["data-sf-drop-trash"] = "true";
        }
        const button = uiDom.createElement(documentObject, "button", {
            attrs,
            className: isActive ? "sf-sidebar-item sf-sidebar-item-active" : "sf-sidebar-item",
            type: "button",
        });
        button.append(
            createUiIcon(documentObject, uiDom, view.icon, "sf-sidebar-icon"),
            uiDom.createElement(documentObject, "span", { className: "sf-sidebar-label", textContent: view.label })
        );
        buttonByViewKind.set(view.kind, button);
        if (isActive) {
            activeButtons.push(button);
        }
        firstChild ??= button;
        viewsFragment.appendChild(button);
    }
    viewsList.replaceChildren(viewsFragment);
    return firstChild;
}

/**
 * Returns the explicit sidebar mode from `model.mode` or `model.capabilities.mode`, or `null` if unspecified.
 * @param {LeftSidebarModel} model Sidebar state snapshot.
 * @returns {"system" | "vault" | null}
 */
function resolveExplicitSidebarMode(model) {
    if (model.mode === "system" || model.mode === "vault") {
        return model.mode;
    }
    if (model.capabilities?.mode === "system" || model.capabilities?.mode === "vault") {
        return model.capabilities.mode;
    }
    return null;
}

/**
 * Infers the path comparison mode (`"system"` or `"vault"`) for `renderLeftSidebar` via `resolvePathMode`.
 * @param {string} activePath Active location path.
 * @param {ReadonlyArray<SystemPlaceEntry>} places Normalized sidebar places array.
 * @returns {"system" | "vault"}
 */
function resolveSidebarPathMode(activePath, places) {
    if (resolvePathMode(activePath) === "system") {
        return "system";
    }
    for (const place of places) {
        if (resolvePathMode(place.path) === "system") {
            return "system";
        }
    }
    return "vault";
}

/**
 * Looks up view-mode cycle metadata safely using `Object.hasOwn`, falling back to `list`.
 * @param {unknown} rawMode Candidate view mode key.
 * @returns {{ icon: string, nextLabel: string, nextMode: "grid" | "list" }}
 */
function resolveViewModeCycleMeta(rawMode) {
    if (typeof rawMode === "string" && Object.hasOwn(VIEW_MODE_CYCLE_META, rawMode)) {
        return VIEW_MODE_CYCLE_META[/** @type {"grid" | "list"} */ (rawMode)];
    }
    return VIEW_MODE_CYCLE_META.list;
}

/**
 * Snapshots sidebar place identity fields for zero-`JSON.stringify` structural comparisons.
 * @param {ReadonlyArray<SystemPlaceEntry>} places Sidebar places list.
 * @returns {Array<SidebarPlaceSnapshot>}
 */
function snapshotSidebarPlaces(places) {
    const snapshot = new Array(places.length);
    for (let index = 0; index < places.length; index += 1) {
        const place = places[index];
        snapshot[index] = {
            icon: place.icon || "folder",
            kind: place.kind ?? "",
            label: place.label,
            path: place.path,
        };
    }
    return snapshot;
}

/**
 * Toggles `.sf-sidebar-item-active` in place on cached sidebar buttons when only the active location changed.
 * @param {SidebarStateCacheEntry} cached Mounted sidebar cache entry.
 * @param {string} activeKind Next location kind.
 * @param {string} activeCompareKey Normalized next directory comparison key.
 * @param {string} activePath Raw next location path.
 * @param {ReadonlyArray<SystemPlaceEntry>} places Current places reference.
 */
function updateSidebarActiveButtonsInPlace(cached, activeKind, activeCompareKey, activePath, places) {
    cached.placesRef = places;
    cached.activePathRaw = activePath;
    if (cached.activeKind === activeKind && cached.activeCompareKey === activeCompareKey) {
        return;
    }
    for (let index = 0; index < cached.activeButtons.length; index += 1) {
        cached.activeButtons[index].classList.remove("sf-sidebar-item-active");
    }
    /** @type {Array<HTMLElement>} */
    let nextActive = [];
    if (activeKind === "directory") {
        const matched = cached.buttonsByCompareKey.get(activeCompareKey);
        if (matched) {
            nextActive = [...matched];
        }
    } else {
        const viewButton = cached.buttonByViewKind.get(activeKind);
        if (viewButton) {
            nextActive = [viewButton];
        }
    }
    for (let index = 0; index < nextActive.length; index += 1) {
        nextActive[index].classList.add("sf-sidebar-item-active");
    }
    cached.activeButtons = nextActive;
    cached.activeKind = activeKind;
    cached.activeCompareKey = activeCompareKey;
}

/**
 * @typedef {{ iconNode: Element, signature: string }} FooterModeCacheEntry
 * @typedef {{ helpButton: HTMLButtonElement, root: HTMLElement, sortButton: HTMLButtonElement, viewModeButton: HTMLButtonElement }} LeftFooterRefs
 * @typedef {{
 *   devicesHeading: HTMLElement,
 *   devicesList: HTMLElement,
 *   pinnedHeading: HTMLElement,
 *   pinnedList: HTMLElement,
 *   placesList: HTMLElement,
 *   root: HTMLElement,
 *   viewsList: HTMLElement,
 * }} LeftPanelRefs
 * @typedef {{
 *   activeLocation: UiWorkspaceLocation,
 *   capabilities?: import("../adapters/fs_adapter.js").ExplorerCapabilities,
 *   mode?: "system" | "vault",
 *   places: ReadonlyArray<SystemPlaceEntry>,
 *   showTrash?: boolean,
 * }} LeftSidebarModel
 * @typedef {import("./file_browser_settings_view.js").SettingsRefs} SettingsRefs
 * @typedef {{ icon: string, kind: string, label: string, path: string }} SidebarPlaceSnapshot
 * @typedef {{ activeCompareKey: string, activeKind: string, mode: "system" | "vault" }} SidebarRenderContext
 * @typedef {{
 *   extraListClass?: string,
 *   headingAttrs?: Readonly<Record<string, string>>,
 *   headingText: string,
 *   hidden?: boolean,
 *   listAttrs: Readonly<Record<string, string>>,
 * }} SidebarSectionSpec
 * @typedef {{
 *   activeButtons: Array<HTMLElement>,
 *   activeCompareKey: string,
 *   activeKind: string,
 *   activePathRaw: string,
 *   buttonByViewKind: Map<string, HTMLElement>,
 *   buttonsByCompareKey: Map<string, Array<HTMLElement>>,
 *   counts: { devices: number, home: number, pinned: number, views: number },
 *   firstDeviceChild: HTMLElement | null,
 *   firstPinnedChild: HTMLElement | null,
 *   firstPlaceChild: HTMLElement | null,
 *   firstViewChild: HTMLElement | null,
 *   mode: "system" | "vault",
 *   placesLength: number,
 *   placesRef: ReadonlyArray<SystemPlaceEntry>,
 *   placesSnapshot: Array<SidebarPlaceSnapshot>,
 *   showTrash: boolean,
 * }} SidebarStateCacheEntry
 * @typedef {{
 *   foldersFirst: boolean,
 *   onSelectSort: (nextSort: string) => void,
 *   onToggleFoldersFirst: () => void,
 *   onToggleSortDirection?: () => void,
 *   sortBy: string,
 *   sortDirection?: "asc" | "desc",
 * }} SortPopoverOptions
 */
