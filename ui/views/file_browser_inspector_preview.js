// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Tier B preview metadata/excerpt rendering and high-priority central stage thumbnail
 * binding helpers for the `stratomicon-files` Details Inspector and Quick Preview modal.
 */

import { resolveLowercaseExtension } from "../domain/file_browser_sort.js";
import { isThumbnailEligibleEntry } from "../domain/file_browser_thumbnail_policy.js";

const DUPLICATE_CHIP_KEYS = Object.freeze(new Set(["extension", "size"]));

/**
 * Builds a deterministic structural signature for one Tier B `FilePreview` snapshot.
 * @param {FilePreview | null} preview Active Tier B preview or `null`.
 * @returns {string}
 */
export function buildPreviewSectionSignature(preview) {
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
 * Returns true when `entry` represents an item currently inside Trash.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Candidate entry.
 * @returns {boolean}
 */
export function isEntryTrashed(entry) {
    return entry.trashId !== null && entry.trashId !== undefined;
}

/**
 * Resolves the desired stage thumbnail binding key and target override for `entry` and `preview`.
 * Blocks 0-byte and `.nom` files from triggering entry thumbnails even if `preview.thumbnailSupported`
 * is true, allowing `.nom` entries to bind their optional `coverRelativePath` instead.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorPreviewModel} model Inspector render context.
 * @param {FilePreview | null} preview Active Tier B preview.
 * @param {import("../ops/file_browser_thumbnails.js").ExplorerThumbnailService | null} thumbnailService Central thumbnail service.
 * @returns {{ bindKey: string, size: ThumbnailSizeBucket, targetOverride: ThumbnailTarget | null } | null}
 */
export function resolveStageThumbnailBindingSpec(entry, model, preview, thumbnailService) {
    if (!thumbnailService || !thumbnailService.hasThumbnails || entry.isSymlink || isEntryTrashed(entry)) {
        return null;
    }
    const size = model.inQuickPreview ? "xl" : "lg";
    const isZeroByteEntry =
        typeof entry.sizeBytes === "number" && Number.isFinite(entry.sizeBytes) && entry.sizeBytes <= 0;
    const isNomEntry = entry.isNom === true || resolveLowercaseExtension(entry) === "nom";
    const allowPreviewThumbnail = preview?.thumbnailSupported === true && !isNomEntry && !isZeroByteEntry;
    if (!entry.isDir && (isThumbnailEligibleEntry(entry) || allowPreviewThumbnail)) {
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
 * @param {InspectorPreviewCacheHost} cacheEntry Mounted inspector cache record.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Selected entry.
 * @param {InspectorPreviewModel} model Inspector render context.
 * @param {FilePreview | null} preview Active Tier B preview.
 * @param {import("../ops/file_browser_thumbnails.js").ExplorerThumbnailService | null} thumbnailService Central thumbnail service.
 */
export function syncInspectorStageThumbnail(documentObject, ui, cacheEntry, entry, model, preview, thumbnailService) {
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
 * Updates the mounted Tier B preview metadata chips and excerpt/sample block in place.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {InspectorPreviewCacheHost} cacheEntry Mounted inspector cache record.
 * @param {FilePreview | null} preview Active Tier B preview.
 */
export function syncTierBPreviewSection(documentObject, uiDom, scope, cacheEntry, preview) {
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
        fragment.appendChild(buildPreviewChipList(documentObject, uiDom, scope, chips));
    }
    if (lines.length > 0) {
        appendPreviewExcerptBlock(documentObject, uiDom, scope, fragment, preview.kind, lines);
    }

    section.replaceChildren(fragment);
    section.hidden = false;
}

/**
 * Appends a Tier B archive/folder list or safe `<pre>` text excerpt block into `fragment`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {DocumentFragment} fragment Destination document fragment.
 * @param {FilePreview["kind"]} previewKind Preview category.
 * @param {ReadonlyArray<string>} lines Sample entry names or excerpt lines.
 */
function appendPreviewExcerptBlock(documentObject, uiDom, scope, fragment, previewKind, lines) {
    const isSampleList = previewKind === "archive" || previewKind === "folder";
    const headingText =
        previewKind === "archive"
            ? "Archive contents"
            : previewKind === "folder"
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
        return;
    }
    fragment.appendChild(
        uiDom.createElement(documentObject, "pre", {
            attrs: { "data-sf-preview-excerpt": "true" },
            className: scope.className("preview-excerpt"),
            textContent: lines.join("\n"),
        })
    );
}

/**
 * Builds the non-duplicate Tier B metadata chip strip.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @param {ReadonlyArray<PreviewMetadataItem>} chips Filtered metadata items.
 * @returns {HTMLElement}
 */
function buildPreviewChipList(documentObject, uiDom, scope, chips) {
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
    return chipList;
}

/**
 * @typedef {{
 *   lastPreview: FilePreview | null | undefined,
 *   placeholderElement: HTMLElement | null,
 *   previewSection: HTMLElement | null,
 *   previewSignature: string,
 *   stageElement: HTMLElement | null,
 *   thumbnailBindKey: string | null,
 *   thumbnailBinding: import("../ops/file_browser_thumbnails.js").InspectorThumbnailBinding | null,
 * }} InspectorPreviewCacheHost
 */

/**
 * @typedef {{
 *   capabilities: import("../adapters/fs_adapter.js").ExplorerCapabilities,
 *   inQuickPreview?: boolean,
 * }} InspectorPreviewModel
 */
