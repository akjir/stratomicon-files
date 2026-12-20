// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe-DOM builders and renderers for Left panel places/views (`HOME` + `VIEWS`),
 * Left panel footer (`?`, view-mode cycle, Sort popover), Right panel Inspector,
 * and Settings options card for `stratomicon-files`.
 */

import { getLocationPath, normalizePathForCompare } from "./file_browser_paths.js";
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
    const scope = ui.theme.createStyleScope("sf");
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
        attrs: {
            "aria-haspopup": "menu",
            "data-sf-footer-sort": "true",
        },
        className: scope.className("footer-btn"),
        icon: createUiIcon(documentObject, ui.dom, "sort"),
        size: "sm",
        title: "Sort order",
    });

    root.append(helpButton, viewModeButton, sortButton);
    return { helpButton, root, sortButton, viewModeButton };
}

/**
 * Builds the Left panel (`HOME` + `VIEWS`) container matching Folio screenshot `10-45-47`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {LeftPanelRefs}
 */
export function buildLeftPanelDom(documentObject, ui) {
    const scope = ui.theme.createStyleScope("sf");
    const uiDom = ui.dom;
    const root = uiDom.createElement(documentObject, "nav", {
        attrs: { "aria-label": "File explorer places" },
        className: scope.className("sidebar"),
    });

    const homeHeading = uiDom.createElement(documentObject, "div", {
        className: scope.className("sidebar-heading"),
        textContent: "HOME",
    });
    const placesList = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-places-list": "true" },
        className: scope.className("sidebar-list"),
    });

    const viewsHeading = uiDom.createElement(documentObject, "div", {
        className: scope.className("sidebar-heading"),
        textContent: "VIEWS",
    });
    const viewsList = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-views-list": "true" },
        className: scope.className("sidebar-list"),
    });

    root.append(homeHeading, placesList, viewsHeading, viewsList);
    return { placesList, root, viewsList };
}

/**
 * Builds the Right panel Details Inspector host container.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {{ body: HTMLElement, root: HTMLElement }}
 */
export function buildRightInspectorDom(documentObject, ui) {
    const scope = ui.theme.createStyleScope("sf");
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
 * Builds the Settings -> Plugin options -> Stratomicon files card DOM tree using `context.ui.components`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {SettingsRefs}
 */
export function buildSettingsDom(documentObject, ui) {
    const scope = ui.theme.createStyleScope("sf");
    const uiDom = ui.dom;

    const heading = uiDom.createElement(documentObject, "div", {
        className: scope.className("settings-heading"),
        textContent: "Stratomicon files options",
    });
    const modeNote = uiDom.createElement(documentObject, "p", {
        attrs: { "data-sf-settings-mode": "true" },
        className: scope.className("muted"),
        textContent: "Checking host filesystem capabilities...",
    });

    const sortRow = buildSelectRow(
        documentObject,
        ui,
        scope,
        "Default sort order",
        "data-sf-settings-sort",
        SORT_MENU_OPTIONS
    );
    const viewRow = buildSelectRow(
        documentObject,
        ui,
        scope,
        "Default view mode",
        "data-sf-settings-view",
        VIEW_MODE_OPTIONS
    );
    const foldersFirstToggle = buildToggleRow(
        documentObject,
        ui,
        scope,
        "Folders first",
        "data-sf-settings-folders-first"
    );
    const hiddenToggle = buildToggleRow(
        documentObject,
        ui,
        scope,
        "Show hidden files",
        "data-sf-settings-hidden"
    );
    const startSplitToggle = buildToggleRow(
        documentObject,
        ui,
        scope,
        "Start with vertical split",
        "data-sf-settings-split"
    );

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
            heading,
            modeNote,
            sortRow.row,
            viewRow.row,
            foldersFirstToggle.root,
            hiddenToggle.root,
            startSplitToggle.root,
            resetRow,
        ],
        className: scope.className("settings-card"),
    });

    return {
        foldersFirstToggle,
        hiddenToggle,
        modeNote,
        resetHiddenButton,
        root,
        sortSelect: sortRow.select,
        startSplitToggle,
        viewModeSelect: viewRow.select,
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
 * Renders the Left panel `HOME` places and `VIEWS` (`Recents`, `Trash`) lists.
 * Preserves existing DOM and SVG icons across unchanged selection-only chrome renders.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {LeftPanelRefs} refs Left panel DOM refs.
 * @param {LeftSidebarModel} model Sidebar state snapshot.
 */
export function renderLeftSidebar(documentObject, ui, refs, model) {
    const showTrash = model.showTrash !== false;
    const mode = resolveSidebarPathMode(model);
    const signature = buildSidebarSignature(model, mode, showTrash);
    const expectedViewsCount = showTrash ? SIDEBAR_VIEW_ITEMS.length : SIDEBAR_VIEW_ITEMS.length - 1;
    const cached = SIDEBAR_STATE_CACHE.get(refs.root);

    if (
        cached &&
        cached.signature === signature &&
        hasExpectedSidebarDom(refs, cached, model.places.length, expectedViewsCount)
    ) {
        return;
    }

    const firstPlaceChild = renderSidebarPlaces(documentObject, ui.dom, refs.placesList, model, mode);
    const firstViewChild = renderSidebarViews(documentObject, ui.dom, refs.viewsList, model.activeLocation.kind, showTrash);
    SIDEBAR_STATE_CACHE.set(refs.root, { firstPlaceChild, firstViewChild, signature });
}

/**
 * Synchronizes Settings card controls with persisted plugin configuration and backend mode.
 * @param {SettingsRefs} refs Mounted Settings card refs.
 * @param {{
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   config: import("./file_browser_model.js").NormalizedPluginConfig,
 * }} state Current settings state.
 */
export function renderSettingsState(refs, state) {
    refs.sortSelect.value = state.config.sortBy;
    refs.viewModeSelect.value = state.config.viewMode;
    refs.foldersFirstToggle.setChecked(state.config.foldersFirst);
    refs.hiddenToggle.setChecked(state.config.showHidden);
    refs.startSplitToggle.setChecked(state.config.startSplit);
    refs.resetHiddenButton.disabled = state.config.hiddenPlaces.length === 0;
    if (state.capabilities.mode === "system") {
        const grants = ["Read"];
        if (state.capabilities.canWrite) {
            grants.push("Write");
        }
        if (state.capabilities.canTrash) {
            grants.push("Trash");
        }
        if (state.capabilities.canOpenWith || state.capabilities.canOpenTerminal) {
            grants.push("Launch");
        }
        refs.modeNote.textContent = `Backend: Desktop System-FS (${state.capabilities.platform}; ${grants.join(", ")}). Preferences persist in config.nom.`;
    } else {
        refs.modeNote.textContent =
            "Backend: Vault mode. Approve desktop host permissions in Settings -> Plugins -> Stratomicon files to enable full OS filesystem browsing.";
    }
}

/**
 * Mounts the Folio Sort Popover menu items (`Name`, `Kind`, `Newest`, `Oldest`, `Size`, `Folders first`)
 * matching screenshot `10-45-57`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} container Popover container element.
 * @param {{
 *   foldersFirst: boolean,
 *   onSelectSort: (nextSort: string) => void,
 *   onToggleFoldersFirst: () => void,
 *   sortBy: string,
 * }} options Current sort options and handlers.
 */
export function renderSortPopoverContent(documentObject, ui, container, options) {
    const uiDom = ui.dom;
    const fragment = documentObject.createDocumentFragment();
    for (const option of SORT_MENU_OPTIONS) {
        const isActive = option.value === options.sortBy;
        const item = uiDom.createElement(documentObject, "button", {
            attrs: {
                "aria-checked": String(isActive),
                "data-sf-sort-option": option.value,
                role: "menuitemradio",
            },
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

    fragment.appendChild(uiDom.createElement(documentObject, "div", { className: "sf-sort-separator" }));

    const foldersItem = uiDom.createElement(documentObject, "button", {
        attrs: {
            "aria-checked": String(Boolean(options.foldersFirst)),
            "data-sf-sort-folders-first": "true",
            role: "menuitemcheckbox",
        },
        className: "sf-sort-item",
        type: "button",
    });
    foldersItem.appendChild(uiDom.createElement(documentObject, "span", { textContent: "Folders first" }));
    if (options.foldersFirst) {
        foldersItem.appendChild(createUiIcon(documentObject, uiDom, "check", "sf-sort-check"));
    }
    foldersItem.addEventListener("click", () => options.onToggleFoldersFirst());
    fragment.appendChild(foldersItem);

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
 * Computes a deterministic structural signature for sidebar places, active location, and Trash gating.
 * @param {LeftSidebarModel} model Sidebar state snapshot.
 * @param {"system" | "vault"} mode Path comparison mode.
 * @param {boolean} showTrash Whether Trash view is shown.
 * @returns {string}
 */
function buildSidebarSignature(model, mode, showTrash) {
    const activeKind = model.activeLocation?.kind ?? "directory";
    const activePath = getLocationPath(model.activeLocation);
    const placeRows = [];
    for (const place of model.places) {
        const isActive = activeKind === "directory" && areSidebarPathsEqual(activePath, place.path, mode);
        placeRows.push([place.path, place.label, place.icon || "folder", isActive]);
    }
    return JSON.stringify([mode, showTrash, activeKind, placeRows]);
}

/**
 * Returns the first element child of `container` across browser DOM and minimal test DOM mocks.
 * @param {Element} container Parent element.
 * @returns {Element | null}
 */
function getFirstElementChild(container) {
    if (container.firstElementChild !== undefined) {
        return container.firstElementChild;
    }
    return container.children[0] ?? null;
}

/**
 * Verifies that `refs.placesList` and `refs.viewsList` still hold the cached first elements and counts.
 * @param {LeftPanelRefs} refs Mounted sidebar refs.
 * @param {SidebarStateCacheEntry} cached Previous sidebar cache record.
 * @param {number} expectedPlacesCount Expected places button count.
 * @param {number} expectedViewsCount Expected views button count.
 * @returns {boolean}
 */
function hasExpectedSidebarDom(refs, cached, expectedPlacesCount, expectedViewsCount) {
    if (refs.placesList.children.length !== expectedPlacesCount || refs.viewsList.children.length !== expectedViewsCount) {
        return false;
    }
    if (expectedPlacesCount > 0 && getFirstElementChild(refs.placesList) !== cached.firstPlaceChild) {
        return false;
    }
    return expectedViewsCount === 0 || getFirstElementChild(refs.viewsList) === cached.firstViewChild;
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
 * Renders the `HOME` places button list into `placesList` and returns the first rendered button.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLElement} placesList Destination places list element.
 * @param {LeftSidebarModel} model Sidebar state snapshot.
 * @param {"system" | "vault"} mode Path comparison mode.
 * @returns {HTMLElement | null}
 */
function renderSidebarPlaces(documentObject, uiDom, placesList, model, mode) {
    const placesFrag = documentObject.createDocumentFragment();
    const activeKind = model.activeLocation.kind;
    const activePath = getLocationPath(model.activeLocation);
    /** @type {HTMLElement | null} */
    let firstChild = null;
    for (const place of model.places) {
        const isActive = activeKind === "directory" && areSidebarPathsEqual(activePath, place.path, mode);
        const button = uiDom.createElement(documentObject, "button", {
            attrs: {
                "data-sf-drop-dir": place.path,
                "data-sf-place-path": place.path,
            },
            className: isActive ? "sf-sidebar-item sf-sidebar-item-active" : "sf-sidebar-item",
            title: place.path || place.label,
            type: "button",
        });
        button.append(
            createUiIcon(documentObject, uiDom, place.icon || "folder", "sf-sidebar-icon"),
            uiDom.createElement(documentObject, "span", {
                className: "sf-sidebar-label",
                textContent: place.label,
            })
        );
        if (firstChild === null) {
            firstChild = button;
        }
        placesFrag.appendChild(button);
    }
    placesList.replaceChildren(placesFrag);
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
    const viewsFrag = documentObject.createDocumentFragment();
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
            uiDom.createElement(documentObject, "span", {
                className: "sf-sidebar-label",
                textContent: view.label,
            })
        );
        if (firstChild === null) {
            firstChild = button;
        }
        viewsFrag.appendChild(button);
    }
    viewsList.replaceChildren(viewsFrag);
    return firstChild;
}

/**
 * Resolves the path comparison mode (`"system"` or `"vault"`) for `renderLeftSidebar`.
 * @param {LeftSidebarModel} model Sidebar state snapshot.
 * @returns {"system" | "vault"}
 */
function resolveSidebarPathMode(model) {
    if (model.mode === "system" || model.mode === "vault") {
        return model.mode;
    }
    if (model.capabilities?.mode === "system" || model.capabilities?.mode === "vault") {
        return model.capabilities.mode;
    }
    if (isSystemStylePath(getLocationPath(model.activeLocation))) {
        return "system";
    }
    for (const place of model.places) {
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
 * @typedef {{
 *   iconNode: Element,
 *   signature: string,
 * }} FooterModeCacheEntry
 */

/**
 * @typedef {{
 *   firstPlaceChild: HTMLElement | null,
 *   firstViewChild: HTMLElement | null,
 *   signature: string,
 * }} SidebarStateCacheEntry
 */

/**
 * @typedef {{
 *   helpButton: HTMLButtonElement,
 *   root: HTMLElement,
 *   sortButton: HTMLButtonElement,
 *   viewModeButton: HTMLButtonElement,
 * }} LeftFooterRefs
 */

/**
 * @typedef {{
 *   placesList: HTMLElement,
 *   root: HTMLElement,
 *   viewsList: HTMLElement,
 * }} LeftPanelRefs
 */

/**
 * @typedef {{
 *   activeLocation: UiWorkspaceLocation,
 *   capabilities?: import("./fs_adapter.js").ExplorerCapabilities,
 *   mode?: "system" | "vault",
 *   places: ReadonlyArray<SystemPlaceEntry>,
 *   showTrash?: boolean,
 * }} LeftSidebarModel
 */

/**
 * @typedef {{
 *   foldersFirstToggle: UiToggleHandle,
 *   hiddenToggle: UiToggleHandle,
 *   modeNote: HTMLElement,
 *   resetHiddenButton: HTMLButtonElement,
 *   root: HTMLElement,
 *   sortSelect: HTMLSelectElement,
 *   startSplitToggle: UiToggleHandle,
 *   viewModeSelect: HTMLSelectElement,
 * }} SettingsRefs
 */
