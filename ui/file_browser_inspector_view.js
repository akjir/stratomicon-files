// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Shared Folio-aligned File Details and SVG Placeholder Preview renderer
 * reused by the `columns` view mode, `right_panel` Inspector, and `Space` Quick Preview modal.
 */

import {
    formatDetailedTimestamp,
    formatFileKindLabel,
    formatFileSize,
    formatFolderItemCount,
} from "./file_browser_model.js";
import { createPreviewPlaceholderSvg } from "./file_icons.js";
import { createElement } from "./kit/dom_helpers.js";

/**
 * Renders the Details & SVG Placeholder Inspector into `container`.
 * @param {Document} documentObject DOM document factory.
 * @param {HTMLElement} container Destination inspector container.
 * @param {InspectorRenderModel} model Current selection and capability state.
 */
export function renderDetailsInspector(documentObject, container, model) {
    const fragment = documentObject.createDocumentFragment();
    const selected = model.selectedEntries;

    if (selected.length === 0) {
        fragment.appendChild(
            createElement(documentObject, "div", {
                className: "sf-inspector-empty",
                textContent: "Select a file or folder to view details.",
            })
        );
        container.replaceChildren(fragment);
        return;
    }

    if (selected.length > 1) {
        renderMultiSelectionInspector(documentObject, fragment, selected);
        container.replaceChildren(fragment);
        return;
    }

    const entry = selected[0];
    const previewStage = createElement(documentObject, "div", { className: "sf-inspector-stage" });
    previewStage.appendChild(createPreviewPlaceholderSvg(documentObject, entry, "preview"));

    const title = createElement(documentObject, "div", {
        className: "sf-inspector-title",
        textContent: entry.name,
    });
    const metaSubtitle = entry.isDir
        ? `Folder · ${formatFolderItemCount(entry.childCount) || "Directory"}`
        : `${formatFileKindLabel(entry)} · ${formatFileSize(entry.sizeBytes)}`;
    const subtitle = createElement(documentObject, "div", {
        className: "sf-inspector-subtitle",
        textContent: metaSubtitle,
    });

    const primaryDisabled =
        !entry.isDir &&
        (entry.trashId !== null ||
            (model.capabilities.mode === "system" && !model.capabilities.canOpenWith));
    const activeApp = resolveSelectedApp(model.openWithApps, model.selectedAppId ?? null);
    const table = buildInspectorMetadataTable(documentObject, entry, model, activeApp, primaryDisabled);
    const footer = createElement(documentObject, "div", { className: "sf-inspector-footer" });
    const primaryLabel = entry.isDir
        ? "Open folder"
        : activeApp
          ? `Open with ${activeApp.name}`
          : "Open externally";

    const primaryButton = /** @type {HTMLButtonElement} */ (
        createElement(documentObject, "button", {
            attrs: { "data-sf-inspector-open": entry.path },
            className: "sf-inspector-cta",
            type: "button",
        })
    );
    primaryButton.disabled = primaryDisabled;
    primaryButton.append(
        createElement(documentObject, "span", { textContent: primaryLabel }),
        createElement(documentObject, "span", { className: "sf-cta-return", textContent: "↵" })
    );
    footer.appendChild(primaryButton);

    fragment.append(previewStage, title, subtitle, table, footer);
    container.replaceChildren(fragment);
}

/**
 * Builds the key-value metadata definition list matching Folio screenshot `10-46-49`.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {SystemAppInfo | null} activeApp Currently selected or default launch app.
 * @param {boolean} primaryDisabled True when launching the file is disabled.
 * @returns {HTMLElement}
 */
function buildInspectorMetadataTable(documentObject, entry, model, activeApp, primaryDisabled) {
    const list = createElement(documentObject, "dl", { className: "sf-inspector-dl" });
    const pairs = [
        ["Created", formatDetailedTimestamp(entry.createdAtMs)],
        ["Modified", formatDetailedTimestamp(entry.modifiedAtMs)],
        ["Permissions", entry.permissionsText || (entry.isReadonly ? "r--r--r--" : "Standard")],
        ["Location", entry.originalPath || entry.path || model.capabilities.homeLabel],
    ];
    if (entry.isSymlink && entry.symlinkTarget) {
        pairs.push(["Symlink target", entry.symlinkTarget]);
    }
    for (const [label, value] of pairs) {
        list.append(
            createElement(documentObject, "dt", { textContent: label }),
            createElement(documentObject, "dd", { textContent: value })
        );
    }
    if (!entry.isDir) {
        const dt = createElement(documentObject, "dt", { textContent: "Opens with" });
        const dd = createElement(documentObject, "dd");
        const select = /** @type {HTMLSelectElement} */ (
            createElement(documentObject, "select", {
                attrs: { "aria-label": "Opens with", "data-sf-opens-with": entry.path },
                className: "sf-opens-with-select",
                disabled: primaryDisabled,
            })
        );
        if (model.openWithApps.length === 0) {
            const option = /** @type {HTMLOptionElement} */ (
                createElement(documentObject, "option", { textContent: "System default" })
            );
            option.value = "";
            select.appendChild(option);
            select.value = "";
        } else {
            for (const app of model.openWithApps) {
                const option = /** @type {HTMLOptionElement} */ (
                    createElement(documentObject, "option", { textContent: app.name })
                );
                option.value = app.id;
                if (activeApp && app.id === activeApp.id) {
                    option.selected = true;
                }
                select.appendChild(option);
            }
            if (activeApp) {
                select.value = activeApp.id;
            }
        }
        dd.appendChild(select);
        list.append(dt, dd);
    }
    return list;
}

/**
 * Resolves the active Open With app from an explicit user choice, default flag, or first available app.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate apps.
 * @param {string | null} selectedAppId Optional user-chosen app ID.
 * @returns {SystemAppInfo | null}
 */
function resolveSelectedApp(openWithApps, selectedAppId) {
    if (selectedAppId) {
        const matched = openWithApps.find((app) => app.id === selectedAppId);
        if (matched) {
            return matched;
        }
    }
    return openWithApps.find((app) => app.isDefault) ?? openWithApps[0] ?? null;
}

/**
 * Renders multi-selection summary inside the Details inspector.
 * @param {Document} documentObject DOM document factory.
 * @param {DocumentFragment} fragment Destination fragment.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Selected entries.
 */
function renderMultiSelectionInspector(documentObject, fragment, entries) {
    let totalBytes = 0;
    let folderCount = 0;
    let fileCount = 0;
    for (const entry of entries) {
        if (entry.isDir) {
            folderCount += 1;
        } else {
            fileCount += 1;
            totalBytes += entry.sizeBytes;
        }
    }
    const summaryTitle = createElement(documentObject, "div", {
        className: "sf-inspector-title",
        textContent: `${entries.length} items selected`,
    });
    const detail = createElement(documentObject, "div", {
        className: "sf-inspector-subtitle",
        textContent: `${folderCount} folders · ${fileCount} files · ${formatFileSize(totalBytes)}`,
    });
    fragment.append(summaryTitle, detail);
}

/**
 * @typedef {{
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   openWithApps: ReadonlyArray<SystemAppInfo>,
 *   selectedAppId?: string | null,
 *   selectedEntries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 * }} InspectorRenderModel
 */
