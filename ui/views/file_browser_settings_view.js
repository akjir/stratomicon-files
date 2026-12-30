// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Standalone Settings -> Plugin options -> Files card safe-DOM builder and state
 * synchronizer for `stratomicon-files`.
 */

import { SORT_MENU_OPTIONS } from "../domain/file_browser_constants.js";
import { getExplorerStyleScope } from "../domain/file_browser_ui_helpers.js";

const VIEW_MODE_OPTIONS = Object.freeze([
    Object.freeze({ label: "List", value: "list" }),
    Object.freeze({ label: "Grid", value: "grid" }),
]);

/**
 * Builds the Settings -> Plugin options -> Files card DOM tree using `context.ui.components`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {SettingsRefs}
 */
export function buildSettingsDom(documentObject, ui) {
    const scope = getExplorerStyleScope(ui);
    const uiDom = ui.dom;

    const header = uiDom.createElement(documentObject, "div", {
        className: scope.className("settings-header"),
    });
    const heading = uiDom.createElement(documentObject, "div", {
        className: scope.className("settings-heading"),
        textContent: "Files options",
    });
    const scopeBadge = uiDom.createElement(documentObject, "span", {
        attrs: { "data-settings-scope-badge": "device" },
        className: scope.className("settings-scope-badge"),
        textContent: "This device",
    });
    header.append(heading, scopeBadge);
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
            header, modeNote, sortRow.row, viewRow.row,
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
 * Synchronizes Settings card controls with persisted plugin configuration, backend mode, and host session state.
 * @param {SettingsRefs} refs Mounted Settings card refs.
 * @param {{
 *   capabilities: import("../adapters/fs_adapter.js").ExplorerCapabilities,
 *   clipboardCapabilities?: { canRead: boolean, canWrite: boolean, hostManaged: boolean } | null,
 *   config: import("../domain/file_browser_config.js").NormalizedPluginConfig,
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
        refs.modeNote.textContent =
            `Backend: Desktop System-FS (${state.capabilities.platform}; ${grants.join(", ")}). Preferences apply to this device.`;
    } else {
        refs.modeNote.textContent =
            `Backend: Vault mode.${clipboardSuffix} Approve desktop host permissions in Settings -> Plugins -> Files to enable full OS filesystem browsing.`;
    }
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
 */
