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

/** @type {WeakMap<HTMLElement, InspectorDomCacheEntry>} */
const INSPECTOR_DOM_CACHE = new WeakMap();

/**
 * Renders the Details & SVG Placeholder Inspector into `container`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLElement} container Destination inspector container.
 * @param {InspectorRenderModel} model Current selection and capability state.
 */
export function renderDetailsInspector(documentObject, uiDom, container, model) {
    const selected = model.selectedEntries;
    if (selected.length === 0) {
        INSPECTOR_DOM_CACHE.delete(container);
        const fragment = documentObject.createDocumentFragment();
        fragment.appendChild(
            uiDom.createElement(documentObject, "div", {
                className: "sf-inspector-empty",
                textContent: "Select a file or folder to view details.",
            })
        );
        container.replaceChildren(fragment);
        return;
    }

    if (selected.length > 1) {
        INSPECTOR_DOM_CACHE.delete(container);
        const fragment = documentObject.createDocumentFragment();
        renderMultiSelectionInspector(documentObject, uiDom, fragment, selected);
        container.replaceChildren(fragment);
        return;
    }

    const entry = selected[0];
    const openWithApps = Array.isArray(model.openWithApps) ? model.openWithApps : [];
    const activeApp = resolveSelectedApp(openWithApps, model.selectedAppId ?? null);
    const signature = buildInspectorSignature(entry, model, openWithApps);
    if (tryUpdateCachedInspector(container, signature, entry, activeApp)) {
        return;
    }

    const built = buildSingleEntryInspector(documentObject, uiDom, entry, model, openWithApps, activeApp);
    container.replaceChildren(built.fragment);
    INSPECTOR_DOM_CACHE.set(container, {
        appSelect: built.appSelect,
        primaryButton: built.primaryButton,
        primaryLabelNode: built.primaryLabelNode,
        rootElement: built.rootElement,
        selectedAppId: activeApp ? activeApp.id : null,
        signature,
    });
}

/**
 * Builds the key-value metadata definition list matching Folio screenshot `10-46-49`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @param {SystemAppInfo | null} activeApp Currently selected or default launch app.
 * @param {boolean} primaryDisabled True when launching the file is disabled.
 * @returns {{ appSelect: HTMLSelectElement | null, table: HTMLElement }}
 */
function buildInspectorMetadataTable(
    documentObject,
    uiDom,
    entry,
    model,
    openWithApps,
    activeApp,
    primaryDisabled
) {
    const table = uiDom.createElement(documentObject, "dl", { className: "sf-inspector-dl" });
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
        table.append(
            uiDom.createElement(documentObject, "dt", { textContent: label }),
            uiDom.createElement(documentObject, "dd", { textContent: value })
        );
    }
    if (entry.isDir) {
        return { appSelect: null, table };
    }
    const openWithRow = buildOpenWithRow(documentObject, uiDom, entry, openWithApps, activeApp, primaryDisabled);
    table.append(openWithRow.dt, openWithRow.dd);
    return { appSelect: openWithRow.select, table };
}

/**
 * Computes a collision-free structural signature for single-entry inspector DOM reuse.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @returns {string}
 */
function buildInspectorSignature(entry, model, openWithApps) {
    const appRows = [];
    for (const app of openWithApps) {
        appRows.push([
            app.id ?? "",
            app.name ?? "",
            /** @type {{ label?: string }} */ (app).label ?? "",
            Boolean(app.isDefault),
        ]);
    }
    return JSON.stringify([
        entry.path ?? "",
        entry.name ?? "",
        entry.extension ?? "",
        Boolean(entry.isDir),
        entry.trashId ?? null,
        Number.isFinite(entry.sizeBytes) ? entry.sizeBytes : null,
        Number.isFinite(entry.modifiedAtMs) ? entry.modifiedAtMs : null,
        Number.isFinite(entry.createdAtMs) ? entry.createdAtMs : null,
        Number.isFinite(entry.childCount) ? entry.childCount : null,
        Boolean(entry.isExecutable),
        Boolean(entry.isReadonly),
        Boolean(entry.isSymlink),
        entry.symlinkTarget ?? null,
        entry.originalPath ?? null,
        entry.permissionsText ?? null,
        model.capabilities?.mode ?? "vault",
        Boolean(model.capabilities?.canOpenWith),
        model.capabilities?.homeLabel ?? "",
        Boolean(model.inQuickPreview),
        model.showPrimaryButton !== false,
        appRows,
    ]);
}

/**
 * Builds the `Opens with` metadata definition term, description, and `<select>` element.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected file entry.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @param {SystemAppInfo | null} activeApp Currently selected or default launch app.
 * @param {boolean} primaryDisabled True when launching the file is disabled.
 * @returns {{ dd: HTMLElement, dt: HTMLElement, select: HTMLSelectElement }}
 */
function buildOpenWithRow(documentObject, uiDom, entry, openWithApps, activeApp, primaryDisabled) {
    const dt = uiDom.createElement(documentObject, "dt", { textContent: "Opens with" });
    const dd = uiDom.createElement(documentObject, "dd");
    const select = /** @type {HTMLSelectElement} */ (
        uiDom.createElement(documentObject, "select", {
            attrs: { "aria-label": "Opens with", "data-sf-opens-with": entry.path },
            className: "sf-opens-with-select",
            disabled: primaryDisabled,
        })
    );
    if (openWithApps.length === 0) {
        const option = /** @type {HTMLOptionElement} */ (
            uiDom.createElement(documentObject, "option", { textContent: "System default" })
        );
        option.value = "";
        select.appendChild(option);
        select.value = "";
        dd.appendChild(select);
        return { dd, dt, select };
    }
    for (const app of openWithApps) {
        const option = /** @type {HTMLOptionElement} */ (
            uiDom.createElement(documentObject, "option", { textContent: app.name })
        );
        option.value = app.id;
        option.selected = Boolean(activeApp && app.id === activeApp.id);
        select.appendChild(option);
    }
    if (activeApp) {
        select.value = activeApp.id;
    }
    dd.appendChild(select);
    return { dd, dt, select };
}

/**
 * Builds the primary open CTA button with dynamic label span and return arrow glyph.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {SystemAppInfo | null} activeApp Currently selected launch app.
 * @param {boolean} primaryDisabled True when launching the entry is disabled.
 * @returns {{ primaryButton: HTMLButtonElement, primaryLabelNode: HTMLElement }}
 */
function buildPrimaryCtaButton(documentObject, uiDom, entry, activeApp, primaryDisabled) {
    const primaryButton = /** @type {HTMLButtonElement} */ (
        uiDom.createElement(documentObject, "button", {
            attrs: { "data-sf-inspector-open": entry.path },
            className: "sf-inspector-cta",
            type: "button",
        })
    );
    primaryButton.disabled = primaryDisabled;
    const primaryLabelNode = uiDom.createElement(documentObject, "span", {
        textContent: buildPrimaryCtaLabel(entry, activeApp),
    });
    primaryButton.append(
        primaryLabelNode,
        uiDom.createElement(documentObject, "span", { className: "sf-cta-return", textContent: "↵" })
    );
    return { primaryButton, primaryLabelNode };
}

/**
 * Formats the primary open CTA button text for a single selected entry.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {SystemAppInfo | null} activeApp Active Open With app.
 * @returns {string}
 */
function buildPrimaryCtaLabel(entry, activeApp) {
    if (entry.isDir) {
        return "Open folder";
    }
    return activeApp ? `Open with ${activeApp.name}` : "Open externally";
}

/**
 * Builds the full single-entry inspector fragment along with reusable interactive node refs.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @param {SystemAppInfo | null} activeApp Active Open With app.
 * @returns {{
 *   appSelect: HTMLSelectElement | null,
 *   fragment: DocumentFragment,
 *   primaryButton: HTMLButtonElement | null,
 *   primaryLabelNode: HTMLElement | null,
 *   rootElement: HTMLElement,
 * }}
 */
function buildSingleEntryInspector(documentObject, uiDom, entry, model, openWithApps, activeApp) {
    const fragment = documentObject.createDocumentFragment();
    const previewStage = uiDom.createElement(documentObject, "div", { className: "sf-inspector-stage" });
    previewStage.appendChild(createPreviewPlaceholderSvg(documentObject, uiDom, entry, "preview"));

    const title = uiDom.createElement(documentObject, "div", {
        className: "sf-inspector-title",
        textContent: entry.name,
    });
    const metaSubtitle = entry.isDir
        ? `Folder · ${formatFolderItemCount(entry.childCount) || "Directory"}`
        : `${formatFileKindLabel(entry)} · ${formatFileSize(entry.sizeBytes)}`;
    const subtitle = uiDom.createElement(documentObject, "div", {
        className: "sf-inspector-subtitle",
        textContent: metaSubtitle,
    });

    const primaryDisabled =
        isEntryTrashed(entry) ||
        (!entry.isDir && model.capabilities.mode === "system" && !model.capabilities.canOpenWith);
    const { appSelect, table } = buildInspectorMetadataTable(
        documentObject,
        uiDom,
        entry,
        model,
        openWithApps,
        activeApp,
        primaryDisabled
    );
    fragment.append(previewStage, title, subtitle, table);

    if (model.showPrimaryButton === false) {
        return { appSelect, fragment, primaryButton: null, primaryLabelNode: null, rootElement: previewStage };
    }
    const footer = uiDom.createElement(documentObject, "div", { className: "sf-inspector-footer" });
    const { primaryButton, primaryLabelNode } = buildPrimaryCtaButton(
        documentObject,
        uiDom,
        entry,
        activeApp,
        primaryDisabled
    );
    footer.appendChild(primaryButton);
    fragment.appendChild(footer);
    return { appSelect, fragment, primaryButton, primaryLabelNode, rootElement: previewStage };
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
 * Returns true when `entry` represents an item currently inside Trash.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Candidate entry.
 * @returns {boolean}
 */
function isEntryTrashed(entry) {
    return entry.trashId !== null && entry.trashId !== undefined;
}

/**
 * Renders multi-selection summary inside the Details inspector.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {DocumentFragment} fragment Destination fragment.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Selected entries.
 */
function renderMultiSelectionInspector(documentObject, uiDom, fragment, entries) {
    let totalBytes = 0;
    let folderCount = 0;
    let fileCount = 0;
    for (const entry of entries) {
        if (entry.isDir) {
            folderCount += 1;
            continue;
        }
        fileCount += 1;
        if (typeof entry.sizeBytes === "number" && Number.isFinite(entry.sizeBytes) && entry.sizeBytes > 0) {
            totalBytes += entry.sizeBytes;
        }
    }
    const summaryTitle = uiDom.createElement(documentObject, "div", {
        className: "sf-inspector-title",
        textContent: `${entries.length} items selected`,
    });
    const detail = uiDom.createElement(documentObject, "div", {
        className: "sf-inspector-subtitle",
        textContent: `${folderCount} folders · ${fileCount} files · ${formatFileSize(totalBytes)}`,
    });
    fragment.append(summaryTitle, detail);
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
 * Synchronizes `<option>.selected` flags inside `selectElement` to match `nextValue`.
 * @param {HTMLSelectElement} selectElement Mounted select element.
 * @param {string} nextValue Target option value.
 */
function syncSelectOptionsSelection(selectElement, nextValue) {
    for (const child of selectElement.children) {
        const option = /** @type {HTMLOptionElement} */ (child);
        option.selected = option.value === nextValue;
    }
}

/**
 * Updates cached inspector interactive controls in place when `signature` matches the mounted DOM.
 * @param {HTMLElement} container Mounted inspector container.
 * @param {string} signature Current structural signature.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {SystemAppInfo | null} activeApp Active Open With app.
 * @returns {boolean}
 */
function tryUpdateCachedInspector(container, signature, entry, activeApp) {
    const cached = INSPECTOR_DOM_CACHE.get(container);
    if (!cached || cached.signature !== signature || getFirstElementChild(container) !== cached.rootElement) {
        return false;
    }
    if (cached.primaryButton !== null && !container.contains(cached.primaryButton)) {
        return false;
    }
    if (cached.appSelect !== null && !container.contains(cached.appSelect)) {
        return false;
    }
    const nextAppId = activeApp ? activeApp.id : null;
    const nextSelectValue = nextAppId ?? "";
    if (cached.appSelect !== null && cached.appSelect.value !== nextSelectValue) {
        cached.appSelect.value = nextSelectValue;
        syncSelectOptionsSelection(cached.appSelect, nextSelectValue);
    }
    if (cached.primaryLabelNode !== null) {
        const nextLabel = buildPrimaryCtaLabel(entry, activeApp);
        if (cached.primaryLabelNode.textContent !== nextLabel) {
            cached.primaryLabelNode.textContent = nextLabel;
        }
    }
    cached.selectedAppId = nextAppId;
    return true;
}

/**
 * @typedef {{
 *   appSelect: HTMLSelectElement | null,
 *   primaryButton: HTMLButtonElement | null,
 *   primaryLabelNode: HTMLElement | null,
 *   rootElement: HTMLElement,
 *   selectedAppId: string | null,
 *   signature: string,
 * }} InspectorDomCacheEntry
 */

/**
 * @typedef {{
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   inQuickPreview?: boolean,
 *   openWithApps: ReadonlyArray<SystemAppInfo>,
 *   selectedAppId?: string | null,
 *   selectedEntries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   showPrimaryButton?: boolean,
 * }} InspectorRenderModel
 */
