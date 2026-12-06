// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe-DOM builders and renderers for Left panel places/views (`HOME` + `VIEWS`),
 * Left panel footer (`?`, view-mode cycle, Sort popover), Right panel Inspector,
 * and Settings options card for `stratomicon-files`.
 */

import { createUiIcon } from "./file_icons.js";
import { createElement } from "./kit/dom_helpers.js";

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

/**
 * Builds the Left panel footer (`?` shortcuts, view-mode cycle, Sort popover trigger)
 * matching Folio screenshots `10-45-47`, `10-45-57`, `10-46-49`, and `10-47-34`.
 * @param {Document} documentObject DOM document factory.
 * @returns {LeftFooterRefs}
 */
export function buildLeftFooterDom(documentObject) {
    const root = createElement(documentObject, "div", { className: "sf-left-footer" });

    const helpButton = /** @type {HTMLButtonElement} */ (
        createElement(documentObject, "button", {
            attrs: { "aria-label": "Keyboard shortcuts", "data-sf-footer-help": "true" },
            className: "sf-footer-btn",
            title: "Keyboard shortcuts (?)",
            type: "button",
        })
    );
    helpButton.appendChild(createUiIcon(documentObject, "help"));

    const viewModeButton = /** @type {HTMLButtonElement} */ (
        createElement(documentObject, "button", {
            attrs: { "aria-label": "Show as grid", "data-sf-footer-view-mode": "true" },
            className: "sf-footer-btn",
            title: "Show as grid",
            type: "button",
        })
    );
    viewModeButton.appendChild(createUiIcon(documentObject, "list"));

    const sortButton = /** @type {HTMLButtonElement} */ (
        createElement(documentObject, "button", {
            attrs: {
                "aria-haspopup": "menu",
                "aria-label": "Sort order",
                "data-sf-footer-sort": "true",
            },
            className: "sf-footer-btn",
            title: "Sort order",
            type: "button",
        })
    );
    sortButton.appendChild(createUiIcon(documentObject, "sort"));

    root.append(helpButton, viewModeButton, sortButton);
    return { helpButton, root, sortButton, viewModeButton };
}

/**
 * Builds the Left panel (`HOME` + `VIEWS`) container matching Folio screenshot `10-45-47`.
 * @param {Document} documentObject DOM document factory.
 * @returns {LeftPanelRefs}
 */
export function buildLeftPanelDom(documentObject) {
    const root = createElement(documentObject, "nav", {
        attrs: { "aria-label": "File explorer places" },
        className: "sf-sidebar",
    });

    const homeHeading = createElement(documentObject, "div", {
        className: "sf-sidebar-heading",
        textContent: "HOME",
    });
    const placesList = createElement(documentObject, "div", {
        attrs: { "data-sf-places-list": "true" },
        className: "sf-sidebar-list",
    });

    const viewsHeading = createElement(documentObject, "div", {
        className: "sf-sidebar-heading",
        textContent: "VIEWS",
    });
    const viewsList = createElement(documentObject, "div", {
        attrs: { "data-sf-views-list": "true" },
        className: "sf-sidebar-list",
    });

    root.append(homeHeading, placesList, viewsHeading, viewsList);
    return { placesList, root, viewsList };
}

/**
 * Builds the Right panel Details Inspector host container.
 * @param {Document} documentObject DOM document factory.
 * @returns {{ body: HTMLElement, root: HTMLElement }}
 */
export function buildRightInspectorDom(documentObject) {
    const root = createElement(documentObject, "aside", {
        attrs: { "aria-label": "File details" },
        className: "sf-right-inspector",
    });
    const body = createElement(documentObject, "div", {
        attrs: { "data-sf-right-inspector-body": "true" },
        className: "sf-right-inspector-body",
    });
    root.appendChild(body);
    return { body, root };
}

/**
 * Builds the Settings -> Plugin options -> Stratomicon files card DOM tree.
 * @param {Document} documentObject DOM document factory.
 * @returns {SettingsRefs}
 */
export function buildSettingsDom(documentObject) {
    const root = createElement(documentObject, "div", { className: "sf-settings-card" });

    const heading = createElement(documentObject, "div", {
        className: "sf-settings-heading",
        textContent: "Stratomicon files options",
    });
    const modeNote = createElement(documentObject, "p", {
        attrs: { "data-sf-settings-mode": "true" },
        className: "sf-muted",
        textContent: "Checking host filesystem capabilities...",
    });

    const sortRow = buildSelectRow(documentObject, "Default sort order", "data-sf-settings-sort", SORT_MENU_OPTIONS);
    const viewRow = buildSelectRow(documentObject, "Default view mode", "data-sf-settings-view", [
        { label: "List", value: "list" },
        { label: "Grid", value: "grid" },
        { label: "Columns", value: "columns" },
    ]);
    const foldersFirstRow = buildCheckboxRow(documentObject, "Folders first", "data-sf-settings-folders-first");
    const hiddenRow = buildCheckboxRow(documentObject, "Show hidden files", "data-sf-settings-hidden");
    const splitRow = buildCheckboxRow(documentObject, "Start with vertical split", "data-sf-settings-split");

    const resetRow = createElement(documentObject, "div", { className: "sf-settings-row" });
    const resetLabel = createElement(documentObject, "span", { textContent: "Sidebar places" });
    const resetHiddenButton = /** @type {HTMLButtonElement} */ (
        createElement(documentObject, "button", {
            attrs: { "data-sf-settings-reset-places": "true" },
            className: "sf-btn",
            textContent: "Restore hidden places",
            type: "button",
        })
    );
    resetRow.append(resetLabel, resetHiddenButton);

    root.append(
        heading,
        modeNote,
        sortRow.row,
        viewRow.row,
        foldersFirstRow.row,
        hiddenRow.row,
        splitRow.row,
        resetRow
    );

    return {
        foldersFirstCheckbox: foldersFirstRow.checkbox,
        hiddenCheckbox: hiddenRow.checkbox,
        modeNote,
        resetHiddenButton,
        root,
        sortSelect: sortRow.select,
        startSplitCheckbox: splitRow.checkbox,
        viewModeSelect: viewRow.select,
    };
}

/**
 * Mounts the Folio Sort Popover menu items (`Name`, `Kind`, `Newest`, `Oldest`, `Size`, `Folders first`)
 * matching screenshot `10-45-57`.
 * @param {Document} documentObject DOM document factory.
 * @param {HTMLElement} container Popover container element.
 * @param {{
 *   foldersFirst: boolean,
 *   onSelectSort: (nextSort: string) => void,
 *   onToggleFoldersFirst: () => void,
 *   sortBy: string,
 * }} options Current sort options and handlers.
 */
export function renderSortPopoverContent(documentObject, container, options) {
    const fragment = documentObject.createDocumentFragment();
    for (const option of SORT_MENU_OPTIONS) {
        const isActive = option.value === options.sortBy;
        const item = createElement(documentObject, "button", {
            attrs: {
                "aria-checked": String(isActive),
                "data-sf-sort-option": option.value,
                role: "menuitemradio",
            },
            className: isActive ? "sf-sort-item sf-sort-item-active" : "sf-sort-item",
            type: "button",
        });
        item.appendChild(createElement(documentObject, "span", { textContent: option.label }));
        if (isActive) {
            item.appendChild(createUiIcon(documentObject, "check", "sf-sort-check"));
        }
        item.addEventListener("click", () => options.onSelectSort(option.value));
        fragment.appendChild(item);
    }

    fragment.appendChild(createElement(documentObject, "div", { className: "sf-sort-separator" }));

    const foldersItem = createElement(documentObject, "button", {
        attrs: {
            "aria-checked": String(Boolean(options.foldersFirst)),
            "data-sf-sort-folders-first": "true",
            role: "menuitemcheckbox",
        },
        className: "sf-sort-item",
        type: "button",
    });
    foldersItem.appendChild(createElement(documentObject, "span", { textContent: "Folders first" }));
    if (options.foldersFirst) {
        foldersItem.appendChild(createUiIcon(documentObject, "check", "sf-sort-check"));
    }
    foldersItem.addEventListener("click", () => options.onToggleFoldersFirst());
    fragment.appendChild(foldersItem);

    container.replaceChildren(fragment);
}

/**
 * Updates the Left panel footer view-mode icon and hover tooltip (`Show as grid` / `Show as list`).
 * @param {Document} documentObject DOM document factory.
 * @param {LeftFooterRefs} refs Left footer DOM refs.
 * @param {"columns" | "grid" | "list"} activeViewMode Focused pane view mode.
 */
export function renderLeftFooterState(documentObject, refs, activeViewMode) {
    const meta = VIEW_MODE_CYCLE_META[activeViewMode] ?? VIEW_MODE_CYCLE_META.list;
    refs.viewModeButton.title = meta.nextLabel;
    refs.viewModeButton.setAttribute("aria-label", meta.nextLabel);
    refs.viewModeButton.replaceChildren(createUiIcon(documentObject, meta.icon));
}

/**
 * Renders the Left panel `HOME` places and `VIEWS` (`Recents`, `Trash`) lists.
 * @param {Document} documentObject DOM document factory.
 * @param {LeftPanelRefs} refs Left panel DOM refs.
 * @param {{
 *   activeLocation: import("./kit/split_workspace.js").WorkspaceLocation,
 *   places: ReadonlyArray<SystemPlaceEntry>,
 * }} model Sidebar state snapshot.
 */
export function renderLeftSidebar(documentObject, refs, model) {
    const placesFrag = documentObject.createDocumentFragment();
    for (const place of model.places) {
        const isActive =
            model.activeLocation.kind === "directory" && model.activeLocation.path === place.path;
        const button = createElement(documentObject, "button", {
            attrs: {
                "data-sf-drop-dir": place.path,
                "data-sf-place-path": place.path,
            },
            className: isActive ? "sf-sidebar-item sf-sidebar-item-active" : "sf-sidebar-item",
            title: place.path || place.label,
            type: "button",
        });
        button.append(
            createUiIcon(documentObject, place.icon || "folder", "sf-sidebar-icon"),
            createElement(documentObject, "span", {
                className: "sf-sidebar-label",
                textContent: place.label,
            })
        );
        placesFrag.appendChild(button);
    }
    refs.placesList.replaceChildren(placesFrag);

    const viewsFrag = documentObject.createDocumentFragment();
    const views = [
        { icon: "clock", kind: "recents", label: "Recents" },
        { icon: "trash", kind: "trash", label: "Trash" },
    ];
    for (const view of views) {
        const isActive = model.activeLocation.kind === view.kind;
        const attrs = { "data-sf-view-kind": view.kind };
        if (view.kind === "trash") {
            attrs["data-sf-drop-trash"] = "true";
        }
        const button = createElement(documentObject, "button", {
            attrs,
            className: isActive ? "sf-sidebar-item sf-sidebar-item-active" : "sf-sidebar-item",
            type: "button",
        });
        button.append(
            createUiIcon(documentObject, view.icon, "sf-sidebar-icon"),
            createElement(documentObject, "span", {
                className: "sf-sidebar-label",
                textContent: view.label,
            })
        );
        viewsFrag.appendChild(button);
    }
    refs.viewsList.replaceChildren(viewsFrag);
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
    refs.foldersFirstCheckbox.checked = state.config.foldersFirst;
    refs.hiddenCheckbox.checked = state.config.showHidden;
    refs.startSplitCheckbox.checked = state.config.startSplit;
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
 * Returns the next view mode in the Folio cycle (`list` -> `grid` -> `columns` -> `list`).
 * @param {"columns" | "grid" | "list"} currentMode Current mode.
 * @returns {"columns" | "grid" | "list"}
 */
export function nextViewModeInCycle(currentMode) {
    return (VIEW_MODE_CYCLE_META[currentMode] ?? VIEW_MODE_CYCLE_META.list).nextMode;
}

/**
 * Builds one checkbox setting row.
 * @param {Document} documentObject DOM document factory.
 * @param {string} labelText Row label.
 * @param {string} markerAttr Data marker attribute.
 * @returns {{ checkbox: HTMLInputElement, row: HTMLElement }}
 */
function buildCheckboxRow(documentObject, labelText, markerAttr) {
    const row = createElement(documentObject, "label", { className: "sf-settings-row" });
    const label = createElement(documentObject, "span", { textContent: labelText });
    const checkbox = /** @type {HTMLInputElement} */ (
        createElement(documentObject, "input", {
            attrs: { [markerAttr]: "true" },
            type: "checkbox",
        })
    );
    row.append(label, checkbox);
    return { checkbox, row };
}

/**
 * Builds one `<select>` setting row.
 * @param {Document} documentObject DOM document factory.
 * @param {string} labelText Row label.
 * @param {string} markerAttr Data marker attribute.
 * @param {ReadonlyArray<{ label: string, value: string }>} items Option items.
 * @returns {{ row: HTMLElement, select: HTMLSelectElement }}
 */
function buildSelectRow(documentObject, labelText, markerAttr, items) {
    const row = createElement(documentObject, "label", { className: "sf-settings-row" });
    const label = createElement(documentObject, "span", { textContent: labelText });
    const select = /** @type {HTMLSelectElement} */ (
        createElement(documentObject, "select", {
            attrs: { "aria-label": labelText, [markerAttr]: "true" },
            className: "sf-select",
        })
    );
    for (const item of items) {
        const option = /** @type {HTMLOptionElement} */ (
            createElement(documentObject, "option", { textContent: item.label })
        );
        option.value = item.value;
        select.appendChild(option);
    }
    row.append(label, select);
    return { row, select };
}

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
 *   foldersFirstCheckbox: HTMLInputElement,
 *   hiddenCheckbox: HTMLInputElement,
 *   modeNote: HTMLElement,
 *   resetHiddenButton: HTMLButtonElement,
 *   root: HTMLElement,
 *   sortSelect: HTMLSelectElement,
 *   startSplitCheckbox: HTMLInputElement,
 *   viewModeSelect: HTMLSelectElement,
 * }} SettingsRefs
 */
