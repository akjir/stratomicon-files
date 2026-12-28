// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe-DOM builders and renderers for Left panel places/views (`HOME`, `PINNED`, `DEVICES`, `VIEWS`),
 * Left panel footer (`?`, view-mode cycle, Sort popover), Right panel Inspector,
 * and Settings options card for `stratomicon-files`.
 */

import { defaultSortDirectionForField } from "./file_browser_model.js";
import { getLocationPath, normalizePathForCompare } from "./file_browser_paths.js";
import { getExplorerStyleScope, getFirstElementChild } from "./file_browser_ui_helpers.js";
import { createUiIcon } from "./file_icons.js";

/** @type {WeakMap<HTMLElement, FooterModeCacheEntry>} */
const FOOTER_MODE_CACHE = new WeakMap();
/** @type {WeakMap<HTMLElement, SidebarStateCacheEntry>} */
const SIDEBAR_STATE_CACHE = new WeakMap();
const SIDEBAR_VIEW_ITEMS = Object.freeze([
    Object.freeze({ icon: "clock", kind: "recents", label: "Recents" }),
    Object.freeze({ icon: "trash", kind: "trash", label: "Trash" }),
]);
const SORT_MENU_OPTIONS = Object.freeze([
    Object.freeze({ label: "Name", value: "name" }),
    Object.freeze({ label: "Kind", value: "kind" }),
    Object.freeze({ label: "Newest", value: "newest" }),
    Object.freeze({ label: "Oldest", value: "oldest" }),
    Object.freeze({ label: "Size", value: "size" }),
]);
const VIEW_MODE_CYCLE_META = Object.freeze({
    columns: Object.freeze({ icon: "columns", nextLabel: "Show as list", nextMode: "list" }),
    grid: Object.freeze({ icon: "grid", nextLabel: "Show as columns", nextMode: "columns" }),
    list: Object.freeze({ icon: "list", nextLabel: "Show as grid", nextMode: "grid" }),
});
const VIEW_MODE_OPTIONS = Object.freeze([
    Object.freeze({ label: "List", value: "list" }),
    Object.freeze({ label: "Grid", value: "grid" }),
    Object.freeze({ label: "Columns", value: "columns" }),
]);
const WINDOWS_DRIVE_START_PATTERN = /^[A-Za-z]:/;

/**
 * Builds the Left panel footer (`?` shortcuts, view-mode cycle, Sort popover trigger)
 * matching Folio screenshots `10-45-47`, `10-45-57`, `10-46-49`, and `10-47-34`.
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
    root.append(home.heading, home.list, pinned.heading, pinned.list, devices.heading, devices.list, views.heading, views.list);
    return {
        devicesHeading: devices.heading, devicesList: devices.list,
        pinnedHeading: pinned.heading, pinnedList: pinned.list,
        placesList: home.list, root, viewsList: views.list,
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
 * Builds the Settings -> Plugin options -> Files card DOM tree using `context.ui.components`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {SettingsRefs}
 */
export function buildSettingsDom(documentObject, ui) {
    const scope = getExplorerStyleScope(ui);
    const uiDom = ui.dom;

    const heading = uiDom.createElement(documentObject, "div", {
        className: scope.className("settings-heading"),
        textContent: "Files options",
    });
    const modeNote = uiDom.createElement(documentObject, "p", {
        attrs: { "data-sf-settings-mode": "true" },
        className: scope.className("muted"),
        textContent: "Checking host filesystem capabilities...",
    });

    const sortRow = buildSelectRow(documentObject, ui, scope, "Default sort order", "data-sf-settings-sort", SORT_MENU_OPTIONS);
    const viewRow = buildSelectRow(documentObject, ui, scope, "Default view mode", "data-sf-settings-view", VIEW_MODE_OPTIONS);
    const foldersFirstToggle = buildToggleRow(documentObject, ui, scope, "Folders first", "data-sf-settings-folders-first");
    const hiddenToggle = buildToggleRow(documentObject, ui, scope, "Show hidden files", "data-sf-settings-hidden");
    const restoreSessionToggle = buildToggleRow(documentObject, ui, scope, "Restore last session", "data-sf-settings-restore-session");
    const sessionStateNote = uiDom.createElement(documentObject, "p", {
        attrs: { "data-sf-settings-session-state": "true" },
        className: scope.className("muted"),
        hidden: true,
    });

    const resetRow = uiDom.createElement(documentObject, "div", {
        className: scope.className("settings-row"),
    });
    const resetLabel = uiDom.createElement(documentObject, "span", { textContent: "Sidebar places" });
    const resetHiddenButton = ui.components.createButton(documentObject, {
        attrs: { "data-sf-settings-reset-places": "true" },
        className: scope.className("btn"),
        label: "Restore hidden places",
    });
    resetRow.append(resetLabel, resetHiddenButton);

    const root = ui.components.createCard(documentObject, {
        children: [
            heading, modeNote, sortRow.row, viewRow.row,
            foldersFirstToggle.root, hiddenToggle.root,
            restoreSessionToggle.root, sessionStateNote, resetRow,
        ],
        className: scope.className("settings-card"),
    });

    return {
        foldersFirstToggle, hiddenToggle, modeNote, resetHiddenButton, restoreSessionToggle,
        root, sessionStateNote, sortSelect: sortRow.select, viewModeSelect: viewRow.select,
    };
}

/**
 * Returns the next view mode in the Folio cycle (`list` -> `grid` -> `columns` -> `list`).
 * @param {"columns" | "grid" | "list"} currentMode Current mode.
 * @returns {"columns" | "grid" | "list"}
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
 * @param {"columns" | "grid" | "list"} activeViewMode Focused pane view mode.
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
 * Preserves existing DOM and SVG icons across unchanged selection-only chrome renders.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {LeftPanelRefs} refs Left panel DOM refs.
 * @param {LeftSidebarModel} model Sidebar state snapshot.
 */
export function renderLeftSidebar(documentObject, ui, refs, model) {
    const places = Array.isArray(model.places) ? model.places : [];
    const showTrash = model.showTrash !== false;
    const renderContext = {
        activeKind: model.activeLocation?.kind ?? "directory",
        activePath: getLocationPath(model.activeLocation),
        mode: resolveSidebarPathMode(model, places),
    };
    const partitioned = partitionSidebarPlaces(places);
    const signature = buildSidebarSignature(places, renderContext, showTrash);
    const expectedCounts = {
        devices: partitioned.devicePlaces.length,
        home: partitioned.homePlaces.length,
        pinned: partitioned.pinnedPlaces.length > 0 ? partitioned.pinnedPlaces.length : 1,
        views: showTrash ? SIDEBAR_VIEW_ITEMS.length : SIDEBAR_VIEW_ITEMS.length - 1,
    };
    const cached = refs.root ? SIDEBAR_STATE_CACHE.get(refs.root) : undefined;
    if (cached && cached.signature === signature && hasExpectedSidebarDom(refs, cached, expectedCounts)) {
        return;
    }

    const firstPlaceChild = refs.placesList
        ? renderSidebarPlaceButtons(documentObject, ui.dom, refs.placesList, partitioned.homePlaces, renderContext, false)
        : null;
    const firstPinnedChild = refs.pinnedList
        ? renderSidebarPinned(documentObject, ui.dom, refs.pinnedList, partitioned.pinnedPlaces, renderContext)
        : null;
    const devicesHidden = partitioned.devicePlaces.length === 0;
    if (refs.devicesHeading) {
        refs.devicesHeading.hidden = devicesHidden;
    }
    let firstDeviceChild = null;
    if (refs.devicesList) {
        refs.devicesList.hidden = devicesHidden;
        firstDeviceChild = renderSidebarPlaceButtons(documentObject, ui.dom, refs.devicesList, partitioned.devicePlaces, renderContext, false);
    }
    const firstViewChild = refs.viewsList
        ? renderSidebarViews(documentObject, ui.dom, refs.viewsList, renderContext.activeKind, showTrash)
        : null;
    if (refs.root) {
        SIDEBAR_STATE_CACHE.set(refs.root, { firstDeviceChild, firstPinnedChild, firstPlaceChild, firstViewChild, signature });
    }
}

/**
 * Synchronizes Settings card controls with persisted plugin configuration, backend mode, and host session state.
 * @param {SettingsRefs} refs Mounted Settings card refs.
 * @param {{
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   clipboardCapabilities?: { canRead: boolean, canWrite: boolean, hostManaged: boolean } | null,
 *   config: import("./file_browser_model.js").NormalizedPluginConfig,
 *   hostSessionState?: { enabled: boolean } | null,
 * }} state Current settings state.
 */
export function renderSettingsState(refs, state) {
    refs.sortSelect.value = state.config.sortBy;
    refs.viewModeSelect.value = state.config.viewMode;
    refs.foldersFirstToggle.setChecked(state.config.foldersFirst);
    refs.hiddenToggle.setChecked(state.config.showHidden);
    if (state.hostSessionState) {
        refs.restoreSessionToggle.root.hidden = true;
        refs.sessionStateNote.hidden = false;
        const statusWord = state.hostSessionState.enabled ? "enabled" : "disabled";
        refs.sessionStateNote.textContent =
            `Session restore is managed by Stratomicon (${statusWord} for this vault) under Settings -> Appearance -> Restore workspace state.`;
    } else {
        refs.restoreSessionToggle.root.hidden = false;
        refs.sessionStateNote.hidden = true;
        refs.restoreSessionToggle.setChecked(Boolean(state.config.restoreSession));
    }
    refs.resetHiddenButton.disabled = state.config.hiddenPlaces.length === 0;
    const clipboardSuffix = formatClipboardGrantsNote(state.clipboardCapabilities ?? null);
    if (state.capabilities.mode === "system") {
        const grants = ["Read"];
        if (state.capabilities.canWrite) { grants.push("Write"); }
        if (state.capabilities.canTrash) { grants.push("Trash"); }
        if (state.capabilities.canOpenWith || state.capabilities.canOpenTerminal) { grants.push("Launch"); }
        if (state.clipboardCapabilities?.hostManaged) {
            if (state.clipboardCapabilities.canRead) { grants.push("Clipboard read"); }
            if (state.clipboardCapabilities.canWrite) { grants.push("Clipboard write"); }
        }
        refs.modeNote.textContent = `Backend: Desktop System-FS (${state.capabilities.platform}; ${grants.join(", ")}). Preferences persist in config.nom.`;
    } else {
        refs.modeNote.textContent =
            `Backend: Vault mode.${clipboardSuffix} Approve desktop host permissions in Settings -> Plugins -> Files to enable full OS filesystem browsing.`;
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
 * Compares two sidebar paths using canonical slash normalization (and Windows drive case folding).
 * @param {string} leftPath Active directory path.
 * @param {string} rightPath Place path.
 * @param {"system" | "vault"} mode Path mode.
 * @returns {boolean}
 */
function areSidebarPathsEqual(leftPath, rightPath, mode) {
    const normalizedLeft = normalizePathForCompare(leftPath, mode);
    const normalizedRight = normalizePathForCompare(rightPath, mode);
    if (normalizedLeft === normalizedRight) {
        return true;
    }
    return (
        mode === "system" &&
        WINDOWS_DRIVE_START_PATTERN.test(normalizedLeft) &&
        normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    );
}

/**
 * Builds one themed `<select>` setting row using `context.ui.components.createSelect`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {string} labelText Row label.
 * @param {string} markerAttr Data marker attribute.
 * @param {ReadonlyArray<UiSelectOption>} items Option items.
 * @returns {{ row: HTMLElement, select: HTMLSelectElement }}
 */
function buildSelectRow(documentObject, ui, scope, labelText, markerAttr, items) {
    const row = ui.dom.createElement(documentObject, "label", {
        className: scope.className("settings-row"),
    });
    const label = ui.dom.createElement(documentObject, "span", { textContent: labelText });
    const select = ui.components.createSelect(documentObject, {
        ariaLabel: labelText,
        attrs: { [markerAttr]: "true" },
        className: scope.className("select"),
        options: items,
    });
    row.append(label, select);
    return { row, select };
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
 * Computes a deterministic structural signature for sidebar places (including `kind`), active location, and Trash gating.
 * @param {ReadonlyArray<SystemPlaceEntry>} places Sidebar place entries.
 * @param {SidebarRenderContext} renderContext Active location and path comparison mode.
 * @param {boolean} showTrash Whether Trash view is shown.
 * @returns {string}
 */
function buildSidebarSignature(places, renderContext, showTrash) {
    const placeRows = [];
    for (const place of places) {
        const isActive =
            renderContext.activeKind === "directory" &&
            areSidebarPathsEqual(renderContext.activePath, place.path, renderContext.mode);
        placeRows.push([place.kind ?? "", place.path, place.label, place.icon || "folder", isActive]);
    }
    return JSON.stringify([renderContext.mode, showTrash, renderContext.activeKind, placeRows]);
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
        attrs: { "aria-label": `Sort order: ${directionLabel}`, "data-sf-sort-direction": activeDirection, role: "menuitem" },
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
        attrs: { "aria-checked": String(Boolean(options.foldersFirst)), "data-sf-sort-folders-first": "true", role: "menuitemcheckbox" },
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
 * Builds one accessible `role="switch"` toggle setting row using `context.ui.components.createToggle`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {string} labelText Row label.
 * @param {string} markerAttr Data marker attribute placed on the interactive switch button.
 * @returns {UiToggleHandle}
 */
function buildToggleRow(documentObject, ui, scope, labelText, markerAttr) {
    const toggle = ui.components.createToggle(documentObject, {
        ariaLabel: labelText,
        className: scope.className("settings-row"),
        label: labelText,
    });
    toggle.button.setAttribute(markerAttr, "true");
    return toggle;
}

/**
 * Formats approved clipboard permission status for Vault mode settings copy.
 * @param {{ canRead: boolean, canWrite: boolean, hostManaged: boolean } | null} clipboardCapabilities Clipboard approval summary.
 * @returns {string}
 */
function formatClipboardGrantsNote(clipboardCapabilities) {
    if (!clipboardCapabilities?.hostManaged) {
        return "";
    }
    const grants = [];
    if (clipboardCapabilities.canRead) {
        grants.push("Clipboard read");
    }
    if (clipboardCapabilities.canWrite) {
        grants.push("Clipboard write");
    }
    return grants.length > 0 ? ` Clipboard: ${grants.join(", ")}.` : "";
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
 * Returns true when `candidatePath` uses POSIX root or Windows drive syntax.
 * @param {unknown} candidatePath Candidate directory path.
 * @returns {boolean}
 */
function isSystemStylePath(candidatePath) {
    return (
        typeof candidatePath === "string" &&
        (candidatePath.startsWith("/") || WINDOWS_DRIVE_START_PATTERN.test(candidatePath))
    );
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
 * @returns {HTMLElement | null}
 */
function renderSidebarPinned(documentObject, uiDom, pinnedList, pinnedPlaces, renderContext) {
    if (pinnedPlaces.length === 0) {
        const hintNode = uiDom.createElement(documentObject, "div", {
            attrs: { "data-sf-drop-pin-zone": "true" },
            className: "sf-sidebar-pin-hint",
            textContent: "Drop a folder here to pin",
        });
        pinnedList.replaceChildren(hintNode);
        return hintNode;
    }
    return renderSidebarPlaceButtons(documentObject, uiDom, pinnedList, pinnedPlaces, renderContext, true);
}

/**
 * Renders a list of place buttons into `listElement` and returns the first rendered button.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLElement} listElement Destination sidebar list element.
 * @param {ReadonlyArray<SystemPlaceEntry>} places Places to render.
 * @param {SidebarRenderContext} renderContext Active location and path comparison mode.
 * @param {boolean} markPinned Whether to attach `data-sf-pinned-path` for pinned reordering.
 * @returns {HTMLElement | null}
 */
function renderSidebarPlaceButtons(documentObject, uiDom, listElement, places, renderContext, markPinned) {
    const fragment = documentObject.createDocumentFragment();
    /** @type {HTMLElement | null} */
    let firstChild = null;
    for (const place of places) {
        const isActive =
            renderContext.activeKind === "directory" &&
            areSidebarPathsEqual(renderContext.activePath, place.path, renderContext.mode);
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
 * @returns {HTMLElement | null}
 */
function renderSidebarViews(documentObject, uiDom, viewsList, activeKind, showTrash) {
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
        firstChild ??= button;
        viewsFragment.appendChild(button);
    }
    viewsList.replaceChildren(viewsFragment);
    return firstChild;
}

/**
 * Resolves the path comparison mode (`"system"` or `"vault"`) for `renderLeftSidebar`.
 * @param {LeftSidebarModel} model Sidebar state snapshot.
 * @param {ReadonlyArray<SystemPlaceEntry>} places Normalized sidebar places array.
 * @returns {"system" | "vault"}
 */
function resolveSidebarPathMode(model, places) {
    if (model.mode === "system" || model.mode === "vault") {
        return model.mode;
    }
    if (model.capabilities?.mode === "system" || model.capabilities?.mode === "vault") {
        return model.capabilities.mode;
    }
    if (isSystemStylePath(getLocationPath(model.activeLocation))) {
        return "system";
    }
    for (const place of places) {
        if (isSystemStylePath(place.path)) {
            return "system";
        }
    }
    return "vault";
}

/**
 * Looks up view-mode cycle metadata safely using `Object.hasOwn`, falling back to `list`.
 * @param {unknown} rawMode Candidate view mode key.
 * @returns {{ icon: string, nextLabel: string, nextMode: "columns" | "grid" | "list" }}
 */
function resolveViewModeCycleMeta(rawMode) {
    if (typeof rawMode === "string" && Object.hasOwn(VIEW_MODE_CYCLE_META, rawMode)) {
        return VIEW_MODE_CYCLE_META[/** @type {"columns" | "grid" | "list"} */ (rawMode)];
    }
    return VIEW_MODE_CYCLE_META.list;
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
 *   capabilities?: import("./fs_adapter.js").ExplorerCapabilities,
 *   mode?: "system" | "vault",
 *   places: ReadonlyArray<SystemPlaceEntry>,
 *   showTrash?: boolean,
 * }} LeftSidebarModel
 * @typedef {{
 *   foldersFirstToggle: UiToggleHandle,
 *   hiddenToggle: UiToggleHandle,
 *   modeNote: HTMLElement,
 *   resetHiddenButton: HTMLButtonElement,
 *   restoreSessionToggle: UiToggleHandle,
 *   root: HTMLElement,
 *   sessionStateNote: HTMLElement,
 *   sortSelect: HTMLSelectElement,
 *   viewModeSelect: HTMLSelectElement,
 * }} SettingsRefs
 * @typedef {{ activeKind: string, activePath: string, mode: "system" | "vault" }} SidebarRenderContext
 * @typedef {{
 *   extraListClass?: string,
 *   headingAttrs?: Readonly<Record<string, string>>,
 *   headingText: string,
 *   hidden?: boolean,
 *   listAttrs: Readonly<Record<string, string>>,
 * }} SidebarSectionSpec
 * @typedef {{
 *   firstDeviceChild: HTMLElement | null,
 *   firstPinnedChild: HTMLElement | null,
 *   firstPlaceChild: HTMLElement | null,
 *   firstViewChild: HTMLElement | null,
 *   signature: string,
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
