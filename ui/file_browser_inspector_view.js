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
} from "./file_browser_model.js";
import { isThumbnailEligibleEntry } from "./file_browser_thumbnails.js";
import { getExplorerStyleScope, getFirstElementChild } from "./file_browser_ui_helpers.js";
import { createPreviewPlaceholderSvg } from "./file_icons.js";

const DUPLICATE_CHIP_KEYS = Object.freeze(new Set(["extension", "size"]));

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
    const signature = buildInspectorSignature(entry, model, openWithApps, useFileHandling);
    const preview = model.preview ?? null;
    const thumbnailService = model.thumbnailService ?? null;
    if (
        tryUpdateCachedInspector(
            documentObject,
            ui,
            scope,
            container,
            signature,
            entry,
            model,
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
        lastPreview: undefined,
        placeholderElement: built.placeholderElement,
        previewSection: built.previewSection,
        previewSignature: "",
        primaryButton: built.primaryButton,
        primaryLabelNode: built.primaryLabelNode,
        rootElement: built.rootElement,
        signature,
        stageElement: built.stageElement,
        thumbnailBindKey: null,
        thumbnailBinding: null,
    };
    INSPECTOR_DOM_CACHE.set(container, cacheEntry);
    syncTierBPreviewSection(documentObject, ui.dom, scope, cacheEntry, preview);
    syncInspectorStageThumbnail(documentObject, ui, cacheEntry, entry, model, preview, thumbnailService);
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
 * @param {boolean} useFileHandling True when default open routes through Stratomicon File handling.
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
 * Builds a deterministic structural signature for one Tier B `FilePreview` snapshot.
 * @param {FilePreview | null} preview Active Tier B preview or `null`.
 * @returns {string}
 */
function buildPreviewSectionSignature(preview) {
    if (!preview) {
        return "";
    }
    return JSON.stringify([
        preview.kind,
        preview.title,
        preview.coverRelativePath,
        preview.width,
        preview.height,
        preview.animated,
        preview.metadata,
        preview.excerptLines,
    ]);
}

/**
 * Builds the primary open CTA button using `context.ui.components.createButton` (`variant: "solid"`).
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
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
 *   placeholderElement: HTMLElement,
 *   previewSection: HTMLElement,
 *   primaryButton: HTMLButtonElement | null,
 *   primaryLabelNode: HTMLElement | null,
 *   rootElement: HTMLElement,
 *   stageElement: HTMLElement,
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
    const metaSubtitle = entry.isDir
        ? `Folder · ${formatFolderItemCount(entry.childCount) || "Directory"}`
        : `${formatFileKindLabel(entry)} · ${formatFileSize(entry.sizeBytes)}`;
    const subtitle = uiDom.createElement(documentObject, "div", {
        className: uiDom.composeClasses(scope.className("inspector-subtitle"), "skit-tabular"),
        textContent: metaSubtitle,
    });
    const previewSection = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-preview-section": "true" },
        className: scope.className("preview-section"),
        hidden: true,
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
    fragment.append(previewStage, title, subtitle, previewSection, table);

    if (model.showPrimaryButton === false) {
        return {
            appSelect,
            fragment,
            placeholderElement,
            previewSection,
            primaryButton: null,
            primaryLabelNode: null,
            rootElement: previewStage,
            stageElement: previewStage,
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
        fragment,
        placeholderElement,
        previewSection,
        primaryButton,
        primaryLabelNode,
        rootElement: previewStage,
        stageElement: previewStage,
    };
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
    disposeInspectorThumbnails(container);
    const emptyState = ui.components.createEmptyState(documentObject, {
        className: scope.className("inspector-empty"),
        title: "Select a file or folder to view details.",
    });
    container.replaceChildren(emptyState);
    INSPECTOR_DOM_CACHE.set(container, {
        appSelect: null,
        lastPreview: undefined,
        placeholderElement: null,
        previewSection: null,
        previewSignature: "",
        primaryButton: null,
        primaryLabelNode: null,
        rootElement: emptyState,
        signature,
        stageElement: null,
        thumbnailBindKey: null,
        thumbnailBinding: null,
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
    INSPECTOR_DOM_CACHE.set(container, {
        appSelect: null,
        lastPreview: undefined,
        placeholderElement: null,
        previewSection: null,
        previewSignature: "",
        primaryButton: null,
        primaryLabelNode: null,
        rootElement: summaryTitle,
        signature,
        stageElement: null,
        thumbnailBindKey: null,
        thumbnailBinding: null,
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
 * Resolves the desired stage thumbnail binding key and target override for `entry` and `preview`.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {FilePreview | null} preview Active Tier B preview.
 * @param {import("./file_browser_thumbnails.js").ExplorerThumbnailService | null} thumbnailService Central thumbnail service.
 * @returns {{ bindKey: string, size: ThumbnailSizeBucket, targetOverride: ThumbnailTarget | null } | null}
 */
function resolveStageThumbnailBindingSpec(entry, model, preview, thumbnailService) {
    if (!thumbnailService || !thumbnailService.hasThumbnails || entry.isSymlink || isEntryTrashed(entry)) {
        return null;
    }
    const size = model.inQuickPreview ? "xl" : "lg";
    if (!entry.isDir && (isThumbnailEligibleEntry(entry) || preview?.thumbnailSupported === true)) {
        return {
            bindKey: `entry:${model.capabilities.mode}:${entry.path}:${entry.sizeBytes}:${entry.modifiedAtMs ?? "na"}:${size}`,
            size,
            targetOverride: null,
        };
    }
    if (preview?.coverRelativePath) {
        return {
            bindKey: `cover:vault:${preview.coverRelativePath}:${size}`,
            size,
            targetOverride: { kind: "vault", relativePath: preview.coverRelativePath },
        };
    }
    return null;
}

/**
 * Binds or updates the stage central thumbnail in place when target eligibility changes.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {InspectorDomCacheEntry} cacheEntry Mounted inspector cache record.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {FilePreview | null} preview Active Tier B preview.
 * @param {import("./file_browser_thumbnails.js").ExplorerThumbnailService | null} thumbnailService Central thumbnail service.
 */
function syncInspectorStageThumbnail(documentObject, ui, cacheEntry, entry, model, preview, thumbnailService) {
    if (!cacheEntry.stageElement) {
        return;
    }
    const spec = resolveStageThumbnailBindingSpec(entry, model, preview, thumbnailService);
    const nextKey = spec ? spec.bindKey : null;
    if (cacheEntry.thumbnailBindKey === nextKey) {
        return;
    }
    if (cacheEntry.thumbnailBinding !== null) {
        cacheEntry.thumbnailBinding.dispose();
        cacheEntry.thumbnailBinding = null;
    }
    cacheEntry.thumbnailBindKey = nextKey;
    if (spec && thumbnailService) {
        cacheEntry.thumbnailBinding = thumbnailService.bindInspectorStage({
            documentObject,
            entry,
            mode: model.capabilities.mode,
            placeholderElement: cacheEntry.placeholderElement,
            preserveAnimation: true,
            size: spec.size,
            stageElement: cacheEntry.stageElement,
            targetOverride: spec.targetOverride,
            ui,
        });
    }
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
 * Updates the mounted Tier B preview metadata chips and excerpt/sample block in place.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {InspectorDomCacheEntry} cacheEntry Mounted inspector cache record.
 * @param {FilePreview | null} preview Active Tier B preview.
 */
function syncTierBPreviewSection(documentObject, uiDom, scope, cacheEntry, preview) {
    const section = cacheEntry.previewSection;
    if (!section) {
        return;
    }
    if (cacheEntry.lastPreview === preview) {
        return;
    }
    cacheEntry.lastPreview = preview;
    const nextSignature = buildPreviewSectionSignature(preview);
    if (cacheEntry.previewSignature === nextSignature) {
        return;
    }
    cacheEntry.previewSignature = nextSignature;
    if (!preview) {
        section.hidden = true;
        section.replaceChildren();
        return;
    }
    const chips = preview.metadata.filter((item) => !DUPLICATE_CHIP_KEYS.has(item.key));
    const lines = preview.excerptLines;
    if (chips.length === 0 && lines.length === 0) {
        section.hidden = true;
        section.replaceChildren();
        return;
    }

    const fragment = documentObject.createDocumentFragment();
    if (chips.length > 0) {
        const chipList = uiDom.createElement(documentObject, "div", {
            attrs: { "data-sf-preview-chips": "true" },
            className: scope.className("preview-chips"),
        });
        for (const item of chips) {
            const chip = uiDom.createElement(documentObject, "span", {
                attrs: { "data-sf-preview-chip": item.key },
                className: scope.className("preview-chip"),
            });
            chip.append(
                uiDom.createElement(documentObject, "span", {
                    className: scope.className("preview-chip-label"),
                    textContent: item.label,
                }),
                uiDom.createElement(documentObject, "span", {
                    className: uiDom.composeClasses(scope.className("preview-chip-value"), "skit-tabular"),
                    textContent: item.value,
                })
            );
            chipList.appendChild(chip);
        }
        fragment.appendChild(chipList);
    }

    if (lines.length > 0) {
        const isSampleList = preview.kind === "archive" || preview.kind === "folder";
        const headingText =
            preview.kind === "archive"
                ? "Archive contents"
                : preview.kind === "folder"
                  ? "Folder contents"
                  : "Preview";
        fragment.appendChild(
            uiDom.createElement(documentObject, "div", {
                className: scope.className("preview-heading"),
                textContent: headingText,
            })
        );
        if (isSampleList) {
            const list = uiDom.createElement(documentObject, "ul", {
                attrs: { "data-sf-preview-list": "true" },
                className: scope.className("preview-list"),
            });
            for (const line of lines) {
                list.appendChild(uiDom.createElement(documentObject, "li", { textContent: line }));
            }
            fragment.appendChild(list);
        } else {
            fragment.appendChild(
                uiDom.createElement(documentObject, "pre", {
                    attrs: { "data-sf-preview-excerpt": "true" },
                    className: scope.className("preview-excerpt"),
                    textContent: lines.join("\n"),
                })
            );
        }
    }

    section.replaceChildren(fragment);
    section.hidden = false;
}

/**
 * Updates cached inspector interactive controls, Tier B preview, and thumbnail binding in place
 * when `signature` matches the mounted DOM.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {HTMLElement} container Mounted inspector container.
 * @param {string} signature Current structural signature.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorRenderModel} model Inspector render context.
 * @param {SystemAppInfo | null} activeApp Active Open With app.
 * @param {boolean} useFileHandling True when default open routes through Stratomicon File handling.
 * @param {FilePreview | null} preview Active Tier B preview.
 * @param {import("./file_browser_thumbnails.js").ExplorerThumbnailService | null} thumbnailService Central thumbnail service.
 * @returns {boolean}
 */
function tryUpdateCachedInspector(
    documentObject,
    ui,
    scope,
    container,
    signature,
    entry,
    model,
    activeApp,
    useFileHandling,
    preview,
    thumbnailService
) {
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
    syncTierBPreviewSection(documentObject, ui.dom, scope, cached, preview);
    syncInspectorStageThumbnail(documentObject, ui, cached, entry, model, preview, thumbnailService);
    return true;
}

/**
 * @typedef {{
 *   appSelect: HTMLSelectElement | null,
 *   lastPreview: FilePreview | null | undefined,
 *   placeholderElement: HTMLElement | null,
 *   previewSection: HTMLElement | null,
 *   previewSignature: string,
 *   primaryButton: HTMLButtonElement | null,
 *   primaryLabelNode: HTMLElement | null,
 *   rootElement: HTMLElement,
 *   signature: string,
 *   stageElement: HTMLElement | null,
 *   thumbnailBindKey: string | null,
 *   thumbnailBinding: import("./file_browser_thumbnails.js").InspectorThumbnailBinding | null,
 * }} InspectorDomCacheEntry
 */

/**
 * @typedef {{
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   inQuickPreview?: boolean,
 *   openWithApps: ReadonlyArray<SystemAppInfo>,
 *   preview?: FilePreview | null,
 *   selectedAppId?: string | null,
 *   selectedEntries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   showPrimaryButton?: boolean,
 *   thumbnailService?: import("./file_browser_thumbnails.js").ExplorerThumbnailService | null,
 *   useFileHandling?: boolean,
 * }} InspectorRenderModel
 */
