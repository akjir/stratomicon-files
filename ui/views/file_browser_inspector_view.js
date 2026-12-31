// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Shared Folio-aligned File Details, Central Thumbnail, and Tier B Preview Inspector renderer
 * reused by the `files-inspector` Right drawer and `Space` Quick Preview modal.
 */

import {
    computeSelectionByteSummary,
    formatDetailedTimestamp,
    formatFileKindLabel,
    formatFileSize,
    formatFolderItemCount,
} from "../domain/file_browser_formatters.js";
import { getExplorerStyleScope, getFirstElementChild } from "../domain/file_browser_ui_helpers.js";
import {
    isEntryTrashed,
    syncInspectorStageThumbnail,
    syncTierBPreviewSection,
} from "./file_browser_inspector_preview.js";
import { createPreviewPlaceholderSvg } from "./file_icons.js";

/** @type {WeakMap<HTMLElement, InspectorDomCacheEntry>} */
const INSPECTOR_DOM_CACHE = new WeakMap();

/**
 * Disposes any active central thumbnail binding attached to inspector `container`.
 * @param {HTMLElement | null | undefined} container Inspector container element.
 */
export function disposeInspectorThumbnails(container) {
    const cached = container ? INSPECTOR_DOM_CACHE.get(container) : null;
    if (!cached) {
        return;
    }
    if (cached.thumbnailBinding !== null) {
        cached.thumbnailBinding.dispose();
        cached.thumbnailBinding = null;
        cached.thumbnailBindKey = null;
    }
}

/**
 * Renders the Details, Central Thumbnail, and Tier B Preview Inspector into `container`.
 * Patches volatile entry metadata, Open With `<select>` options, active selection, Tier B
 * preview, and stage thumbnails in place to prevent focus loss and thumbnail flicker on refreshes.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {HTMLElement} container Destination inspector container.
 * @param {InspectorRenderModel} model Current selection, preview, and capability state.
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
    const preview = model.preview ?? null;
    const thumbnailService = model.thumbnailService ?? null;
    if (
        tryUpdateCachedInspector(
            documentObject,
            ui,
            scope,
            container,
            entry,
            model,
            openWithApps,
            activeApp,
            useFileHandling,
            preview,
            thumbnailService
        )
    ) {
        return;
    }

    disposeInspectorThumbnails(container);
    const built = buildSingleEntryInspector(
        documentObject,
        ui,
        scope,
        entry,
        model,
        openWithApps,
        activeApp,
        useFileHandling
    );
    container.replaceChildren(built.fragment);
    /** @type {InspectorDomCacheEntry} */
    const cacheEntry = {
        appSelect: built.appSelect,
        canOpenWith: Boolean(model.capabilities?.canOpenWith),
        childCount: normalizeNullableFinite(entry.childCount),
        createdAtMs: normalizeNullableFinite(entry.createdAtMs),
        createdNode: built.createdNode,
        entryExtension: entry.extension ?? "",
        entryName: entry.name ?? "",
        entryPath: entry.path ?? "",
        hasSymlinkTarget: Boolean(entry.isSymlink && entry.symlinkTarget),
        homeLabel: model.capabilities?.homeLabel ?? "",
        inQuickPreview: Boolean(model.inQuickPreview),
        isDir: Boolean(entry.isDir),
        isReadonly: Boolean(entry.isReadonly),
        isSymlink: Boolean(entry.isSymlink),
        kind: "single",
        lastPreview: undefined,
        locationNode: built.locationNode,
        mode: model.capabilities?.mode ?? "vault",
        modifiedAtMs: normalizeNullableFinite(entry.modifiedAtMs),
        modifiedNode: built.modifiedNode,
        multiCount: 0,
        multiFileCount: 0,
        multiFolderCount: 0,
        multiSelectedRef: null,
        multiTotalBytes: 0,
        openWithAppsRef: openWithApps,
        openWithAppsSnapshot: snapshotOpenWithApps(openWithApps),
        originalPath: entry.originalPath ?? null,
        permissionsNode: built.permissionsNode,
        permissionsText: entry.permissionsText ?? null,
        placeholderElement: built.placeholderElement,
        previewSection: built.previewSection,
        previewSignature: "",
        primaryButton: built.primaryButton,
        primaryLabelNode: built.primaryLabelNode,
        rootElement: built.rootElement,
        showPrimaryButton: model.showPrimaryButton !== false,
        sizeBytes: normalizeNullableFinite(entry.sizeBytes),
        stageElement: built.stageElement,
        subtitleNode: built.subtitleNode,
        symlinkTarget: entry.symlinkTarget ?? null,
        symlinkTargetNode: built.symlinkTargetNode,
        tableElement: built.tableElement,
        thumbnailBindKey: null,
        thumbnailBinding: null,
        trashId: entry.trashId ?? null,
        useFileHandling,
    };
    INSPECTOR_DOM_CACHE.set(container, cacheEntry);
    syncTierBPreviewSection(documentObject, ui.dom, scope, cacheEntry, preview);
    syncInspectorStageThumbnail(documentObject, ui, cacheEntry, entry, model, preview, thumbnailService);
}

/**
 * Builds the key-value metadata definition list and returns text node refs for in-place patching.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @param {SystemAppInfo | null} activeApp Currently selected or default launch app.
 * @param {boolean} primaryDisabled True when launching the file is disabled.
 * @param {boolean} useFileHandling True when default open routes through Stratomicon File handling.
 * @returns {{
 *   appSelect: HTMLSelectElement | null,
 *   createdNode: HTMLElement,
 *   locationNode: HTMLElement,
 *   modifiedNode: HTMLElement,
 *   permissionsNode: HTMLElement,
 *   symlinkTargetNode: HTMLElement | null,
 *   table: HTMLElement,
 * }}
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
    const createdNode = uiDom.createElement(documentObject, "dd", {
        textContent: formatDetailedTimestamp(entry.createdAtMs),
    });
    const modifiedNode = uiDom.createElement(documentObject, "dd", {
        textContent: formatDetailedTimestamp(entry.modifiedAtMs),
    });
    const permissionsNode = uiDom.createElement(documentObject, "dd", {
        textContent: formatPermissionsText(entry),
    });
    const locationNode = uiDom.createElement(documentObject, "dd", {
        textContent: formatLocationText(entry, model.capabilities.homeLabel),
    });
    table.append(
        uiDom.createElement(documentObject, "dt", { textContent: "Created" }),
        createdNode,
        uiDom.createElement(documentObject, "dt", { textContent: "Modified" }),
        modifiedNode,
        uiDom.createElement(documentObject, "dt", { textContent: "Permissions" }),
        permissionsNode,
        uiDom.createElement(documentObject, "dt", { textContent: "Location" }),
        locationNode
    );
    /** @type {HTMLElement | null} */
    let symlinkTargetNode = null;
    if (entry.isSymlink && entry.symlinkTarget) {
        symlinkTargetNode = uiDom.createElement(documentObject, "dd", { textContent: entry.symlinkTarget });
        table.append(
            uiDom.createElement(documentObject, "dt", { textContent: "Symlink target" }),
            symlinkTargetNode
        );
    }
    if (entry.isDir) {
        return {
            appSelect: null,
            createdNode,
            locationNode,
            modifiedNode,
            permissionsNode,
            symlinkTargetNode,
            table,
        };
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
    return {
        appSelect: openWithRow.select,
        createdNode,
        locationNode,
        modifiedNode,
        permissionsNode,
        symlinkTargetNode,
        table,
    };
}

/**
 * Builds the `Opens with` metadata definition term, description, and themed `<select>` element.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected file entry.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @param {SystemAppInfo | null} activeApp Currently selected or default launch app.
 * @param {boolean} primaryDisabled True when launching the file is disabled.
 * @param {boolean} useFileHandling True when default option uses Stratomicon File handling.
 * @returns {{ dd: HTMLElement, dt: HTMLElement, select: HTMLSelectElement }}
 */
function buildOpenWithRow(documentObject, ui, scope, entry, openWithApps, activeApp, primaryDisabled, useFileHandling) {
    const dt = ui.dom.createElement(documentObject, "dt", { textContent: "Opens with" });
    const dd = ui.dom.createElement(documentObject, "dd");
    const selectOptions = buildOpenWithSelectOptions(openWithApps, useFileHandling);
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
 * Maps `openWithApps` and `useFileHandling` into `<select>` option descriptors.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @param {boolean} useFileHandling True when default option uses Stratomicon File handling.
 * @returns {Array<{ label: string, value: string }>}
 */
function buildOpenWithSelectOptions(openWithApps, useFileHandling) {
    const appOptions = openWithApps.map((app) => ({ label: app.name, value: app.id }));
    if (useFileHandling) {
        return [{ label: "File handling (Stratomicon)", value: "" }, ...appOptions];
    }
    if (openWithApps.length === 0) {
        return [{ label: "System default", value: "" }];
    }
    return appOptions;
}

/**
 * Builds the primary open CTA button using `context.ui.components.createButton` (`variant: "solid"`).
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {SystemAppInfo | null} activeApp Currently selected or default launch app.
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
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected entry.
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
 * Builds the full single-entry inspector fragment along with reusable interactive and metadata node refs.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @param {SystemAppInfo | null} activeApp Active Open With app.
 * @param {boolean} useFileHandling True when default open routes through Stratomicon File handling.
 * @returns {{
 *   appSelect: HTMLSelectElement | null,
 *   createdNode: HTMLElement,
 *   fragment: DocumentFragment,
 *   locationNode: HTMLElement,
 *   modifiedNode: HTMLElement,
 *   permissionsNode: HTMLElement,
 *   placeholderElement: HTMLElement,
 *   previewSection: HTMLElement,
 *   primaryButton: HTMLButtonElement | null,
 *   primaryLabelNode: HTMLElement | null,
 *   rootElement: HTMLElement,
 *   stageElement: HTMLElement,
 *   subtitleNode: HTMLElement,
 *   symlinkTargetNode: HTMLElement | null,
 *   tableElement: HTMLElement,
 * }}
 */
function buildSingleEntryInspector(documentObject, ui, scope, entry, model, openWithApps, activeApp, useFileHandling) {
    const uiDom = ui.dom;
    const fragment = documentObject.createDocumentFragment();
    const placeholderElement = uiDom.createElement(documentObject, "div", {
        children: createPreviewPlaceholderSvg(documentObject, uiDom, entry, "preview"),
        className: scope.className("inspector-placeholder"),
    });
    const stageClassName = model.inQuickPreview
        ? uiDom.composeClasses(scope.className("inspector-stage"), scope.className("inspector-stage-quick-preview"))
        : scope.className("inspector-stage");
    const previewStage = ui.components.createCard(documentObject, {
        attrs: { "data-sf-inspector-stage": "true" },
        children: placeholderElement,
        className: stageClassName,
        padding: "none",
    });

    const title = uiDom.createElement(documentObject, "div", {
        className: scope.className("inspector-title"),
        textContent: entry.name,
    });
    const subtitle = uiDom.createElement(documentObject, "div", {
        className: uiDom.composeClasses(scope.className("inspector-subtitle"), "skit-tabular"),
        textContent: formatInspectorSubtitle(entry),
    });
    const previewSection = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-preview-section": "true" },
        className: scope.className("preview-section"),
        hidden: true,
    });

    const primaryDisabled =
        isEntryTrashed(entry) ||
        (!entry.isDir && !useFileHandling && model.capabilities.mode === "system" && !model.capabilities.canOpenWith);
    const {
        appSelect,
        createdNode,
        locationNode,
        modifiedNode,
        permissionsNode,
        symlinkTargetNode,
        table,
    } = buildInspectorMetadataTable(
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
    fragment.append(previewStage, title, subtitle, previewSection, table);

    if (model.showPrimaryButton === false) {
        return {
            appSelect,
            createdNode,
            fragment,
            locationNode,
            modifiedNode,
            permissionsNode,
            placeholderElement,
            previewSection,
            primaryButton: null,
            primaryLabelNode: null,
            rootElement: previewStage,
            stageElement: previewStage,
            subtitleNode: subtitle,
            symlinkTargetNode,
            tableElement: table,
        };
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
    return {
        appSelect,
        createdNode,
        fragment,
        locationNode,
        modifiedNode,
        permissionsNode,
        placeholderElement,
        previewSection,
        primaryButton,
        primaryLabelNode,
        rootElement: previewStage,
        stageElement: previewStage,
        subtitleNode: subtitle,
        symlinkTargetNode,
        tableElement: table,
    };
}

/**
 * Formats the subtitle line (`Folder · N items` or `<Kind> · <Size>`) for a single entry.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @returns {string}
 */
function formatInspectorSubtitle(entry) {
    return entry.isDir
        ? `Folder · ${formatFolderItemCount(entry.childCount) || "Directory"}`
        : `${formatFileKindLabel(entry)} · ${formatFileSize(entry.sizeBytes)}`;
}

/**
 * Formats the Location metadata cell text.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {string} homeLabel Fallback root label.
 * @returns {string}
 */
function formatLocationText(entry, homeLabel) {
    return entry.originalPath || entry.path || homeLabel;
}

/**
 * Formats the Permissions metadata cell text.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @returns {string}
 */
function formatPermissionsText(entry) {
    return entry.permissionsText || (entry.isReadonly ? "r--r--r--" : "Standard");
}

/**
 * Compares `openWithApps` against a previously snapshotted app list without `JSON.stringify`.
 * @param {ReadonlyArray<{ id: string, isDefault: boolean, label: string, name: string }>} snapshot Cached snapshot.
 * @param {ReadonlyArray<SystemAppInfo>} nextApps Candidate app list.
 * @returns {boolean}
 */
function isSameOpenWithApps(snapshot, nextApps) {
    if (snapshot.length !== nextApps.length) {
        return false;
    }
    for (let index = 0; index < nextApps.length; index += 1) {
        const previous = snapshot[index];
        const current = nextApps[index];
        if (
            previous.id !== (current.id ?? "") ||
            previous.name !== (current.name ?? "") ||
            previous.label !== (/** @type {{ label?: string }} */ (current).label ?? "") ||
            previous.isDefault !== Boolean(current.isDefault)
        ) {
            return false;
        }
    }
    return true;
}

/**
 * Checks whether immutable structural keys of `cached` match the incoming single-entry render inputs.
 * Excludes volatile metadata (`sizeBytes`, `modifiedAtMs`, `createdAtMs`, `childCount`, `permissionsText`)
 * so background metadata updates patch `<dd>` and subtitle cells in place without stealing `<select>` focus.
 * @param {InspectorDomCacheEntry} cached Cached inspector state.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {boolean} useFileHandling True when default open routes through Stratomicon File handling.
 * @returns {boolean}
 */
function matchesSingleInspectorStructure(cached, entry, model, useFileHandling) {
    return (
        cached.kind === "single" &&
        cached.entryPath === (entry.path ?? "") &&
        cached.entryName === (entry.name ?? "") &&
        cached.entryExtension === (entry.extension ?? "") &&
        cached.isDir === Boolean(entry.isDir) &&
        cached.trashId === (entry.trashId ?? null) &&
        cached.isSymlink === Boolean(entry.isSymlink) &&
        cached.hasSymlinkTarget === Boolean(entry.isSymlink && entry.symlinkTarget) &&
        cached.mode === (model.capabilities?.mode ?? "vault") &&
        cached.canOpenWith === Boolean(model.capabilities?.canOpenWith) &&
        cached.inQuickPreview === Boolean(model.inQuickPreview) &&
        cached.showPrimaryButton === (model.showPrimaryButton !== false) &&
        cached.useFileHandling === useFileHandling
    );
}

/**
 * Normalizes an optional numeric metadata field into a finite number or `null`.
 * @param {unknown} value Candidate number.
 * @returns {number | null}
 */
function normalizeNullableFinite(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Patches volatile entry metadata cells (`subtitle`, `Created`, `Modified`, `Permissions`, `Location`,
 * `Symlink target`) in place when any underlying field changed.
 * @param {InspectorDomCacheEntry} cached Cached inspector record.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 */
function patchVolatileInspectorMetadata(cached, entry, model) {
    const nextSizeBytes = normalizeNullableFinite(entry.sizeBytes);
    const nextChildCount = normalizeNullableFinite(entry.childCount);
    if (cached.sizeBytes !== nextSizeBytes || cached.childCount !== nextChildCount) {
        cached.sizeBytes = nextSizeBytes;
        cached.childCount = nextChildCount;
        if (cached.subtitleNode !== null) {
            const nextSubtitle = formatInspectorSubtitle(entry);
            if (cached.subtitleNode.textContent !== nextSubtitle) {
                cached.subtitleNode.textContent = nextSubtitle;
            }
        }
    }
    const nextCreatedAtMs = normalizeNullableFinite(entry.createdAtMs);
    if (cached.createdAtMs !== nextCreatedAtMs) {
        cached.createdAtMs = nextCreatedAtMs;
        if (cached.createdNode !== null) {
            const nextCreated = formatDetailedTimestamp(entry.createdAtMs);
            if (cached.createdNode.textContent !== nextCreated) {
                cached.createdNode.textContent = nextCreated;
            }
        }
    }
    const nextModifiedAtMs = normalizeNullableFinite(entry.modifiedAtMs);
    if (cached.modifiedAtMs !== nextModifiedAtMs) {
        cached.modifiedAtMs = nextModifiedAtMs;
        if (cached.modifiedNode !== null) {
            const nextModified = formatDetailedTimestamp(entry.modifiedAtMs);
            if (cached.modifiedNode.textContent !== nextModified) {
                cached.modifiedNode.textContent = nextModified;
            }
        }
    }
    const nextPermissionsText = entry.permissionsText ?? null;
    const nextIsReadonly = Boolean(entry.isReadonly);
    if (cached.permissionsText !== nextPermissionsText || cached.isReadonly !== nextIsReadonly) {
        cached.permissionsText = nextPermissionsText;
        cached.isReadonly = nextIsReadonly;
        if (cached.permissionsNode !== null) {
            const nextPermissions = formatPermissionsText(entry);
            if (cached.permissionsNode.textContent !== nextPermissions) {
                cached.permissionsNode.textContent = nextPermissions;
            }
        }
    }
    const nextOriginalPath = entry.originalPath ?? null;
    const nextHomeLabel = model.capabilities?.homeLabel ?? "";
    if (cached.originalPath !== nextOriginalPath || cached.homeLabel !== nextHomeLabel) {
        cached.originalPath = nextOriginalPath;
        cached.homeLabel = nextHomeLabel;
        if (cached.locationNode !== null) {
            const nextLocation = formatLocationText(entry, nextHomeLabel);
            if (cached.locationNode.textContent !== nextLocation) {
                cached.locationNode.textContent = nextLocation;
            }
        }
    }
    const nextSymlinkTarget = entry.symlinkTarget ?? null;
    if (cached.symlinkTarget !== nextSymlinkTarget) {
        cached.symlinkTarget = nextSymlinkTarget;
        if (cached.symlinkTargetNode !== null && typeof nextSymlinkTarget === "string") {
            if (cached.symlinkTargetNode.textContent !== nextSymlinkTarget) {
                cached.symlinkTargetNode.textContent = nextSymlinkTarget;
            }
        }
    }
}

/**
 * Renders and caches the empty-selection Details inspector state.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {HTMLElement} container Destination inspector container.
 */
function renderEmptyInspector(documentObject, ui, scope, container) {
    const cached = INSPECTOR_DOM_CACHE.get(container);
    if (cached && cached.kind === "empty" && getFirstElementChild(container) === cached.rootElement) {
        return;
    }
    disposeInspectorThumbnails(container);
    const emptyState = ui.components.createEmptyState(documentObject, {
        className: scope.className("inspector-empty"),
        title: "Select a file or folder to view details.",
    });
    container.replaceChildren(emptyState);
    INSPECTOR_DOM_CACHE.set(container, createStaticInspectorCacheEntry("empty", emptyState));
}

/**
 * Renders and caches the multi-selection summary inside the Details inspector.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {HTMLElement} container Destination inspector container.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Selected entries.
 */
function renderMultiSelectionInspector(documentObject, ui, scope, container, entries) {
    const cached = INSPECTOR_DOM_CACHE.get(container);
    const rootMatches = Boolean(cached && cached.kind === "multi" && getFirstElementChild(container) === cached.rootElement);
    if (rootMatches && cached && cached.multiSelectedRef === entries && cached.multiCount === entries.length) {
        return;
    }
    const { fileCount, folderCount, totalBytes } = computeSelectionByteSummary(entries);
    if (
        rootMatches &&
        cached &&
        cached.multiCount === entries.length &&
        cached.multiFolderCount === folderCount &&
        cached.multiFileCount === fileCount &&
        cached.multiTotalBytes === totalBytes
    ) {
        cached.multiSelectedRef = entries;
        return;
    }
    disposeInspectorThumbnails(container);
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
    const nextCache = createStaticInspectorCacheEntry("multi", summaryTitle);
    nextCache.multiCount = entries.length;
    nextCache.multiFileCount = fileCount;
    nextCache.multiFolderCount = folderCount;
    nextCache.multiSelectedRef = entries;
    nextCache.multiTotalBytes = totalBytes;
    INSPECTOR_DOM_CACHE.set(container, nextCache);
}

/**
 * Replaces the `<option>` children of `selectElement` in place and applies `activeValue`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {HTMLSelectElement} selectElement Mounted select element.
 * @param {ReadonlyArray<{ label: string, value: string }>} selectOptions Next option descriptors.
 * @param {string} activeValue Selected option value.
 */
function replaceSelectOptions(documentObject, uiDom, selectElement, selectOptions, activeValue) {
    const fragment = documentObject.createDocumentFragment();
    for (let index = 0; index < selectOptions.length; index += 1) {
        const choice = selectOptions[index];
        const optionElement = /** @type {HTMLOptionElement} */ (
            uiDom.createElement(documentObject, "option", {
                textContent: String(choice.label ?? choice.value ?? ""),
                value: String(choice.value ?? ""),
            })
        );
        optionElement.selected = optionElement.value === activeValue;
        fragment.appendChild(optionElement);
    }
    selectElement.replaceChildren(fragment);
    selectElement.value = activeValue;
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
 * Captures a compact structural snapshot of `openWithApps` for allocation-free equality checks.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @returns {Array<{ id: string, isDefault: boolean, label: string, name: string }>}
 */
function snapshotOpenWithApps(openWithApps) {
    const snapshot = new Array(openWithApps.length);
    for (let index = 0; index < openWithApps.length; index += 1) {
        const app = openWithApps[index];
        snapshot[index] = {
            id: app.id ?? "",
            isDefault: Boolean(app.isDefault),
            label: /** @type {{ label?: string }} */ (app).label ?? "",
            name: app.name ?? "",
        };
    }
    return snapshot;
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
 * Updates cached inspector volatile metadata, interactive controls, `<select>` options, Tier B preview,
 * and thumbnail binding in place when structural keys match the mounted DOM.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {HTMLElement} container Mounted inspector container.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Candidate launch apps.
 * @param {SystemAppInfo | null} activeApp Active Open With app.
 * @param {boolean} useFileHandling True when default open routes through Stratomicon File handling.
 * @param {FilePreview | null} preview Active Tier B preview.
 * @param {import("../ops/file_browser_thumbnails.js").ExplorerThumbnailService | null} thumbnailService Central thumbnail service.
 * @returns {boolean}
 */
function tryUpdateCachedInspector(
    documentObject,
    ui,
    scope,
    container,
    entry,
    model,
    openWithApps,
    activeApp,
    useFileHandling,
    preview,
    thumbnailService
) {
    const cached = INSPECTOR_DOM_CACHE.get(container);
    if (
        !cached ||
        !matchesSingleInspectorStructure(cached, entry, model, useFileHandling) ||
        getFirstElementChild(container) !== cached.rootElement
    ) {
        return false;
    }
    if (cached.primaryButton !== null && !container.contains(cached.primaryButton)) {
        return false;
    }
    if (cached.appSelect !== null && !container.contains(cached.appSelect)) {
        return false;
    }
    if (cached.tableElement !== null && !container.contains(cached.tableElement)) {
        return false;
    }

    patchVolatileInspectorMetadata(cached, entry, model);

    const nextSelectValue = activeApp ? activeApp.id : "";
    if (cached.appSelect !== null) {
        const appsUnchanged =
            cached.openWithAppsRef === openWithApps ||
            isSameOpenWithApps(cached.openWithAppsSnapshot, openWithApps);
        if (!appsUnchanged) {
            replaceSelectOptions(
                documentObject,
                ui.dom,
                cached.appSelect,
                buildOpenWithSelectOptions(openWithApps, useFileHandling),
                nextSelectValue
            );
            cached.openWithAppsRef = openWithApps;
            cached.openWithAppsSnapshot = snapshotOpenWithApps(openWithApps);
        } else {
            cached.openWithAppsRef = openWithApps;
            if (cached.appSelect.value !== nextSelectValue) {
                cached.appSelect.value = nextSelectValue;
                syncSelectOptionsSelection(cached.appSelect, nextSelectValue);
            }
        }
    }
    if (cached.primaryLabelNode !== null) {
        const nextLabel = buildPrimaryCtaLabel(entry, activeApp, useFileHandling);
        if (cached.primaryLabelNode.textContent !== nextLabel) {
            cached.primaryLabelNode.textContent = nextLabel;
        }
    }
    syncTierBPreviewSection(documentObject, ui.dom, scope, cached, preview);
    syncInspectorStageThumbnail(documentObject, ui, cached, entry, model, preview, thumbnailService);
    return true;
}

/**
 * Builds a monomorphic `InspectorDomCacheEntry` for empty or multi-selection inspector states.
 * @param {"empty" | "multi"} kind Static inspector view kind.
 * @param {HTMLElement} rootElement First mounted element inside `container`.
 * @returns {InspectorDomCacheEntry}
 */
function createStaticInspectorCacheEntry(kind, rootElement) {
    return {
        appSelect: null,
        canOpenWith: false,
        childCount: null,
        createdAtMs: null,
        createdNode: null,
        entryExtension: "",
        entryName: "",
        entryPath: "",
        hasSymlinkTarget: false,
        homeLabel: "",
        inQuickPreview: false,
        isDir: false,
        isReadonly: false,
        isSymlink: false,
        kind,
        lastPreview: undefined,
        locationNode: null,
        mode: "vault",
        modifiedAtMs: null,
        modifiedNode: null,
        multiCount: 0,
        multiFileCount: 0,
        multiFolderCount: 0,
        multiSelectedRef: null,
        multiTotalBytes: 0,
        openWithAppsRef: null,
        openWithAppsSnapshot: [],
        originalPath: null,
        permissionsNode: null,
        permissionsText: null,
        placeholderElement: null,
        previewSection: null,
        previewSignature: "",
        primaryButton: null,
        primaryLabelNode: null,
        rootElement,
        showPrimaryButton: false,
        sizeBytes: null,
        stageElement: null,
        subtitleNode: null,
        symlinkTarget: null,
        symlinkTargetNode: null,
        tableElement: null,
        thumbnailBindKey: null,
        thumbnailBinding: null,
        trashId: null,
        useFileHandling: false,
    };
}

/**
 * @typedef {{
 *   appSelect: HTMLSelectElement | null,
 *   canOpenWith: boolean,
 *   childCount: number | null,
 *   createdAtMs: number | null,
 *   createdNode: HTMLElement | null,
 *   entryExtension: string,
 *   entryName: string,
 *   entryPath: string,
 *   hasSymlinkTarget: boolean,
 *   homeLabel: string,
 *   inQuickPreview: boolean,
 *   isDir: boolean,
 *   isReadonly: boolean,
 *   isSymlink: boolean,
 *   kind: "empty" | "multi" | "single",
 *   lastPreview: FilePreview | null | undefined,
 *   locationNode: HTMLElement | null,
 *   mode: "system" | "vault",
 *   modifiedAtMs: number | null,
 *   modifiedNode: HTMLElement | null,
 *   multiCount: number,
 *   multiFileCount: number,
 *   multiFolderCount: number,
 *   multiSelectedRef: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry> | null,
 *   multiTotalBytes: number,
 *   openWithAppsRef: ReadonlyArray<SystemAppInfo> | null,
 *   openWithAppsSnapshot: Array<{ id: string, isDefault: boolean, label: string, name: string }>,
 *   originalPath: string | null,
 *   permissionsNode: HTMLElement | null,
 *   permissionsText: string | null,
 *   placeholderElement: HTMLElement | null,
 *   previewSection: HTMLElement | null,
 *   previewSignature: string,
 *   primaryButton: HTMLButtonElement | null,
 *   primaryLabelNode: HTMLElement | null,
 *   rootElement: HTMLElement,
 *   showPrimaryButton: boolean,
 *   sizeBytes: number | null,
 *   stageElement: HTMLElement | null,
 *   subtitleNode: HTMLElement | null,
 *   symlinkTarget: string | null,
 *   symlinkTargetNode: HTMLElement | null,
 *   tableElement: HTMLElement | null,
 *   thumbnailBindKey: string | null,
 *   thumbnailBinding: import("../ops/file_browser_thumbnails.js").InspectorThumbnailBinding | null,
 *   trashId: string | null,
 *   useFileHandling: boolean,
 * }} InspectorDomCacheEntry
 */

/**
 * @typedef {{
 *   capabilities: import("../adapters/fs_adapter.js").ExplorerCapabilities,
 *   inQuickPreview?: boolean,
 *   openWithApps: ReadonlyArray<SystemAppInfo>,
 *   preview?: FilePreview | null,
 *   selectedAppId?: string | null,
 *   selectedEntries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   showPrimaryButton?: boolean,
 *   thumbnailService?: import("../ops/file_browser_thumbnails.js").ExplorerThumbnailService | null,
 *   useFileHandling?: boolean,
 * }} InspectorRenderModel
 */
