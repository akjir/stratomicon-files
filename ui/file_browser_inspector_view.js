// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Shared Folio-aligned File Details and SVG Placeholder Preview renderer
 * reused by the `columns` view mode, `right_panel` Inspector, and `Space` Quick Preview modal.
 */

import {
    computeSelectionByteSummary,
    formatDetailedTimestamp,
    formatFileKindLabel,
    formatFileSize,
    formatFolderItemCount,
} from "./file_browser_model.js";
import { getExplorerStyleScope, getFirstElementChild } from "./file_browser_ui_helpers.js";
import { createPreviewPlaceholderSvg } from "./file_icons.js";

/** @type {WeakMap<HTMLElement, InspectorDomCacheEntry>} */
const INSPECTOR_DOM_CACHE = new WeakMap();

/**
 * Renders the Details & SVG Placeholder Inspector into `container`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} container Destination inspector container.
 * @param {InspectorRenderModel} model Current selection and capability state.
 */
export function renderDetailsInspector(documentObject, ui, container, model) {
    const scope = getExplorerStyleScope(ui);
    const selected = model.selectedEntries;
    if (selected.length === 0) {
        renderEmptyInspector(documentObject, ui, scope, container);
        return;
    }

    if (selected.length > 1) {
        renderMultiSelectionInspector(documentObject, ui, scope, container, selected);
        return;
    }

    const entry = selected[0];
    const openWithApps = Array.isArray(model.openWithApps) ? model.openWithApps : [];
    const useFileHandling = Boolean(model.useFileHandling) && !entry.isDir;
    const activeApp = resolveSelectedApp(openWithApps, model.selectedAppId ?? null, useFileHandling);
    const signature = buildInspectorSignature(entry, model, openWithApps, useFileHandling);
    if (tryUpdateCachedInspector(container, signature, entry, activeApp, useFileHandling)) {
        return;
    }

    const built = buildSingleEntryInspector(documentObject, ui, scope, entry, model, openWithApps, activeApp, useFileHandling);
    container.replaceChildren(built.fragment);
    INSPECTOR_DOM_CACHE.set(container, {
        appSelect: built.appSelect,
        primaryButton: built.primaryButton,
        primaryLabelNode: built.primaryLabelNode,
        rootElement: built.rootElement,
        signature,
    });
}

/**
 * Builds the key-value metadata definition list matching Folio screenshot `10-46-49`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @param {SystemAppInfo | null} activeApp Currently selected or default launch app.
 * @param {boolean} primaryDisabled True when launching the file is disabled.
 * @returns {{ appSelect: HTMLSelectElement | null, table: HTMLElement }}
 */
function buildInspectorMetadataTable(
    documentObject,
    ui,
    scope,
    entry,
    model,
    openWithApps,
    activeApp,
    primaryDisabled,
    useFileHandling
) {
    const uiDom = ui.dom;
    const table = uiDom.createElement(documentObject, "dl", { className: scope.className("inspector-dl") });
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
    const openWithRow = buildOpenWithRow(
        documentObject,
        ui,
        scope,
        entry,
        openWithApps,
        activeApp,
        primaryDisabled,
        useFileHandling
    );
    table.append(openWithRow.dt, openWithRow.dd);
    return { appSelect: openWithRow.select, table };
}

/**
 * Computes a collision-free structural signature for single-entry inspector DOM reuse.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @param {boolean} useFileHandling True when default open routes through Stratomicon File handling.
 * @returns {string}
 */
function buildInspectorSignature(entry, model, openWithApps, useFileHandling) {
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
        useFileHandling,
        appRows,
    ]);
}

/**
 * Builds the `Opens with` metadata definition term, description, and themed `<select>` element.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected file entry.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @param {SystemAppInfo | null} activeApp Currently selected or default launch app.
 * @param {boolean} primaryDisabled True when launching the file is disabled.
 * @param {boolean} useFileHandling True when default option uses Stratomicon File handling.
 * @returns {{ dd: HTMLElement, dt: HTMLElement, select: HTMLSelectElement }}
 */
function buildOpenWithRow(documentObject, ui, scope, entry, openWithApps, activeApp, primaryDisabled, useFileHandling) {
    const dt = ui.dom.createElement(documentObject, "dt", { textContent: "Opens with" });
    const dd = ui.dom.createElement(documentObject, "dd");
    const appOptions = openWithApps.map((app) => ({ label: app.name, value: app.id }));
    const selectOptions = useFileHandling
        ? [{ label: "File handling (Stratomicon)", value: "" }, ...appOptions]
        : openWithApps.length === 0
          ? [{ label: "System default", value: "" }]
          : appOptions;
    const activeValue = activeApp ? activeApp.id : "";
    const select = ui.components.createSelect(documentObject, {
        ariaLabel: "Opens with",
        attrs: { "data-sf-opens-with": entry.path },
        className: scope.className("opens-with-select"),
        disabled: primaryDisabled,
        options: selectOptions,
        value: activeValue,
    });
    syncSelectOptionsSelection(select, activeValue);
    dd.appendChild(select);
    return { dd, dt, select };
}

/**
 * Builds the primary open CTA button using `context.ui.components.createButton` (`variant: "solid"`).
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {SystemAppInfo | null} activeApp Currently selected launch app.
 * @param {boolean} primaryDisabled True when launching the entry is disabled.
 * @param {boolean} useFileHandling True when default open routes through Stratomicon File handling.
 * @returns {{ primaryButton: HTMLButtonElement, primaryLabelNode: HTMLElement }}
 */
function buildPrimaryCtaButton(documentObject, ui, scope, entry, activeApp, primaryDisabled, useFileHandling) {
    const primaryButton = ui.components.createButton(documentObject, {
        attrs: { "data-sf-inspector-open": entry.path },
        className: scope.className("inspector-cta"),
        disabled: primaryDisabled,
        label: buildPrimaryCtaLabel(entry, activeApp, useFileHandling),
        variant: "solid",
    });
    const primaryLabelNode = /** @type {HTMLElement} */ (primaryButton.children[0]);
    primaryButton.appendChild(
        ui.dom.createElement(documentObject, "span", {
            className: scope.className("cta-return"),
            textContent: "↵",
        })
    );
    return { primaryButton, primaryLabelNode };
}

/**
 * Formats the primary open CTA button text for a single selected entry.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {SystemAppInfo | null} activeApp Active Open With app.
 * @param {boolean} [useFileHandling] True when default open routes through Stratomicon File handling.
 * @returns {string}
 */
function buildPrimaryCtaLabel(entry, activeApp, useFileHandling = false) {
    if (entry.isDir) {
        return "Open folder";
    }
    if (activeApp) {
        return `Open with ${activeApp.name}`;
    }
    return useFileHandling ? "Open" : "Open externally";
}

/**
 * Builds the full single-entry inspector fragment along with reusable interactive node refs.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @param {SystemAppInfo | null} activeApp Active Open With app.
 * @param {boolean} useFileHandling True when default open routes through Stratomicon File handling.
 * @returns {{
 *   appSelect: HTMLSelectElement | null,
 *   fragment: DocumentFragment,
 *   primaryButton: HTMLButtonElement | null,
 *   primaryLabelNode: HTMLElement | null,
 *   rootElement: HTMLElement,
 * }}
 */
function buildSingleEntryInspector(documentObject, ui, scope, entry, model, openWithApps, activeApp, useFileHandling) {
    const uiDom = ui.dom;
    const fragment = documentObject.createDocumentFragment();
    const previewStage = ui.components.createCard(documentObject, {
        children: createPreviewPlaceholderSvg(documentObject, uiDom, entry, "preview"),
        className: scope.className("inspector-stage"),
        padding: "none",
    });

    const title = uiDom.createElement(documentObject, "div", {
        className: scope.className("inspector-title"),
        textContent: entry.name,
    });
    const metaSubtitle = entry.isDir
        ? `Folder · ${formatFolderItemCount(entry.childCount) || "Directory"}`
        : `${formatFileKindLabel(entry)} · ${formatFileSize(entry.sizeBytes)}`;
    const subtitle = uiDom.createElement(documentObject, "div", {
        className: uiDom.composeClasses(scope.className("inspector-subtitle"), "skit-tabular"),
        textContent: metaSubtitle,
    });

    const primaryDisabled =
        isEntryTrashed(entry) ||
        (!entry.isDir && !useFileHandling && model.capabilities.mode === "system" && !model.capabilities.canOpenWith);
    const { appSelect, table } = buildInspectorMetadataTable(
        documentObject,
        ui,
        scope,
        entry,
        model,
        openWithApps,
        activeApp,
        primaryDisabled,
        useFileHandling
    );
    fragment.append(previewStage, title, subtitle, table);

    if (model.showPrimaryButton === false) {
        return { appSelect, fragment, primaryButton: null, primaryLabelNode: null, rootElement: previewStage };
    }
    const footer = uiDom.createElement(documentObject, "div", { className: scope.className("inspector-footer") });
    const { primaryButton, primaryLabelNode } = buildPrimaryCtaButton(
        documentObject,
        ui,
        scope,
        entry,
        activeApp,
        primaryDisabled,
        useFileHandling
    );
    footer.appendChild(primaryButton);
    fragment.appendChild(footer);
    return { appSelect, fragment, primaryButton, primaryLabelNode, rootElement: previewStage };
}

/**
 * Returns true when `container` already holds the mounted DOM matching static cache `signature`.
 * @param {HTMLElement} container Mounted inspector container.
 * @param {string} signature Static cache signature (`"empty"` or `"multi:..."`).
 * @returns {boolean}
 */
function hasMatchingStaticCache(container, signature) {
    const cached = INSPECTOR_DOM_CACHE.get(container);
    return Boolean(cached && cached.signature === signature && getFirstElementChild(container) === cached.rootElement);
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
 * Renders and caches the empty-selection Details inspector state.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {HTMLElement} container Destination inspector container.
 */
function renderEmptyInspector(documentObject, ui, scope, container) {
    const signature = "empty";
    if (hasMatchingStaticCache(container, signature)) {
        return;
    }
    const emptyState = ui.components.createEmptyState(documentObject, {
        className: scope.className("inspector-empty"),
        title: "Select a file or folder to view details.",
    });
    container.replaceChildren(emptyState);
    INSPECTOR_DOM_CACHE.set(container, {
        appSelect: null,
        primaryButton: null,
        primaryLabelNode: null,
        rootElement: emptyState,
        signature,
    });
}

/**
 * Renders and caches the multi-selection summary inside the Details inspector.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {HTMLElement} container Destination inspector container.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Selected entries.
 */
function renderMultiSelectionInspector(documentObject, ui, scope, container, entries) {
    const { fileCount, folderCount, totalBytes } = computeSelectionByteSummary(entries);
    const signature = `multi:${entries.length}:${folderCount}:${fileCount}:${totalBytes}`;
    if (hasMatchingStaticCache(container, signature)) {
        return;
    }
    const fragment = documentObject.createDocumentFragment();
    const summaryTitle = ui.dom.createElement(documentObject, "div", {
        className: scope.className("inspector-title"),
        textContent: `${entries.length} items selected`,
    });
    const detail = ui.dom.createElement(documentObject, "div", {
        className: ui.dom.composeClasses(scope.className("inspector-subtitle"), "skit-tabular"),
        textContent: `${folderCount} folders · ${fileCount} files · ${formatFileSize(totalBytes)}`,
    });
    fragment.append(summaryTitle, detail);
    container.replaceChildren(fragment);
    INSPECTOR_DOM_CACHE.set(container, {
        appSelect: null,
        primaryButton: null,
        primaryLabelNode: null,
        rootElement: summaryTitle,
        signature,
    });
}

/**
 * Resolves the active Open With app from an explicit user choice, default flag, or first available app.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate apps.
 * @param {string | null} selectedAppId Optional user-chosen app ID.
 * @param {boolean} [useFileHandling] True when default unselected state uses Stratomicon File handling.
 * @returns {SystemAppInfo | null}
 */
function resolveSelectedApp(openWithApps, selectedAppId, useFileHandling = false) {
    if (selectedAppId) {
        const matched = openWithApps.find((app) => app.id === selectedAppId);
        if (matched) {
            return matched;
        }
    }
    if (useFileHandling) {
        return null;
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
 * @param {boolean} useFileHandling True when default open routes through Stratomicon File handling.
 * @returns {boolean}
 */
function tryUpdateCachedInspector(container, signature, entry, activeApp, useFileHandling) {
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
    const nextSelectValue = activeApp ? activeApp.id : "";
    if (cached.appSelect !== null && cached.appSelect.value !== nextSelectValue) {
        cached.appSelect.value = nextSelectValue;
        syncSelectOptionsSelection(cached.appSelect, nextSelectValue);
    }
    if (cached.primaryLabelNode !== null) {
        const nextLabel = buildPrimaryCtaLabel(entry, activeApp, useFileHandling);
        if (cached.primaryLabelNode.textContent !== nextLabel) {
            cached.primaryLabelNode.textContent = nextLabel;
        }
    }
    return true;
}

/**
 * @typedef {{
 *   appSelect: HTMLSelectElement | null,
 *   primaryButton: HTMLButtonElement | null,
 *   primaryLabelNode: HTMLElement | null,
 *   rootElement: HTMLElement,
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
 *   useFileHandling?: boolean,
 * }} InspectorRenderModel
 */
