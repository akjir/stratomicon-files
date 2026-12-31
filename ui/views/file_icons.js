// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe-DOM monochrome SVG icons and large category preview placeholders for `stratomicon-files`.
 * Uses `createElementNS` and `textContent` exclusively (zero `innerHTML` or data-URI SVG injection).
 */

import { stripControlCharacters } from "../domain/file_browser_path_security.js";
import { extractLowercaseExtension } from "../domain/file_browser_paths.js";
import { classifyFileCategory } from "../domain/file_browser_sort.js";

const BASE_UI_ICON_CLASS = "skit-icon sf-ui-icon";
const CATEGORY_TO_ICON = Object.freeze({
    archive: "archive",
    audio: "audio",
    code: "code",
    document: "document",
    folder: "folder",
    generic: "file",
    image: "image",
    nom: "document",
    pdf: "document",
    video: "video",
});
const ICON_SIZE_CLASSES = Object.freeze({
    md: "",
    sm: "skit-icon-sm",
    xs: "skit-icon-xs",
});
/** @type {WeakSet<Document>} */
const NON_CLONABLE_DOCUMENTS = new WeakSet();
/** @type {WeakMap<Document, Map<string, Element>>} */
const PLACEHOLDER_TEMPLATE_CACHE = new WeakMap();
/** @type {WeakMap<Document, Map<string, Element>>} */
const UI_ICON_TEMPLATE_CACHE = new WeakMap();

/** @type {Map<string, ReadonlyArray<readonly [string, Readonly<Record<string, string>>]>>} */
const UI_ICON_SHAPES = new Map([
    [
        "archive",
        [
            ["rect", { height: "16", rx: "2", width: "16", x: "4", y: "4" }],
            ["line", { x1: "4", x2: "20", y1: "10", y2: "10" }],
            ["line", { x1: "12", x2: "12", y1: "10", y2: "16" }],
            ["line", { x1: "10", x2: "14", y1: "13", y2: "13" }],
        ],
    ],
    [
        "arrow-left",
        [
            ["line", { x1: "19", x2: "5", y1: "12", y2: "12" }],
            ["polyline", { points: "11 6 5 12 11 18" }],
        ],
    ],
    [
        "arrow-right",
        [
            ["line", { x1: "5", x2: "19", y1: "12", y2: "12" }],
            ["polyline", { points: "13 6 19 12 13 18" }],
        ],
    ],
    [
        "arrow-up",
        [
            ["line", { x1: "12", x2: "12", y1: "19", y2: "5" }],
            ["polyline", { points: "6 11 12 5 18 11" }],
        ],
    ],
    [
        "audio",
        [
            ["path", { d: "M9 18V5l12-2v13" }],
            ["circle", { cx: "6", cy: "18", r: "3" }],
            ["circle", { cx: "18", cy: "16", r: "3" }],
        ],
    ],
    [
        "check",
        [["polyline", { points: "20 6 9 17 4 12" }]],
    ],
    [
        "chevron-down",
        [["polyline", { points: "6 9 12 15 18 9" }]],
    ],
    [
        "chevron-right",
        [["polyline", { points: "9 6 15 12 9 18" }]],
    ],
    [
        "chevron-up",
        [["polyline", { points: "18 15 12 9 6 15" }]],
    ],
    [
        "clock",
        [
            ["circle", { cx: "12", cy: "12", r: "9" }],
            ["polyline", { points: "12 7 12 12 15.5 14" }],
        ],
    ],
    [
        "close",
        [
            ["line", { x1: "6", x2: "18", y1: "6", y2: "18" }],
            ["line", { x1: "18", x2: "6", y1: "6", y2: "18" }],
        ],
    ],
    [
        "code",
        [
            ["polyline", { points: "8 8 4 12 8 16" }],
            ["polyline", { points: "16 8 20 12 16 16" }],
            ["line", { x1: "14", x2: "10", y1: "5", y2: "19" }],
        ],
    ],
    [
        "copy",
        [
            ["rect", { height: "13", rx: "2", width: "13", x: "9", y: "9" }],
            ["path", { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" }],
        ],
    ],
    [
        "cut",
        [
            ["circle", { cx: "6", cy: "6", r: "3" }],
            ["circle", { cx: "6", cy: "18", r: "3" }],
            ["line", { x1: "20", x2: "8.12", y1: "4", y2: "15.88" }],
            ["line", { x1: "14.47", x2: "20", y1: "14.48", y2: "20" }],
            ["line", { x1: "8.12", x2: "12", y1: "8.12", y2: "12" }],
        ],
    ],
    [
        "document",
        [
            ["path", { d: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" }],
            ["polyline", { points: "14 3 14 8 19 8" }],
            ["line", { x1: "9", x2: "15", y1: "13", y2: "13" }],
            ["line", { x1: "9", x2: "13", y1: "17", y2: "17" }],
        ],
    ],
    [
        "documents",
        [
            ["path", { d: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" }],
            ["polyline", { points: "14 3 14 8 19 8" }],
            ["line", { x1: "9", x2: "15", y1: "13", y2: "13" }],
            ["line", { x1: "9", x2: "15", y1: "17", y2: "17" }],
        ],
    ],
    [
        "download",
        [
            ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }],
            ["polyline", { points: "7 10 12 15 17 10" }],
            ["line", { x1: "12", x2: "12", y1: "15", y2: "3" }],
        ],
    ],
    [
        "edit",
        [
            ["path", { d: "M12 20h9" }],
            ["path", { d: "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" }],
        ],
    ],
    [
        "external",
        [
            ["path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }],
            ["polyline", { points: "15 3 21 3 21 9" }],
            ["line", { x1: "10", x2: "21", y1: "14", y2: "3" }],
        ],
    ],
    [
        "external-link",
        [
            ["path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }],
            ["polyline", { points: "15 3 21 3 21 9" }],
            ["line", { x1: "10", x2: "21", y1: "14", y2: "3" }],
        ],
    ],
    [
        "eye",
        [
            ["path", { d: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z" }],
            ["circle", { cx: "12", cy: "12", r: "3" }],
        ],
    ],
    [
        "eye-off",
        [
            ["path", { d: "M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a18.45 18.45 0 0 1 5.06-5.94" }],
            ["path", { d: "M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19" }],
            ["line", { x1: "1", x2: "23", y1: "1", y2: "23" }],
        ],
    ],
    [
        "file",
        [
            ["path", { d: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" }],
            ["polyline", { points: "14 3 14 8 19 8" }],
        ],
    ],
    [
        "file-plus",
        [
            ["path", { d: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" }],
            ["polyline", { points: "14 3 14 8 19 8" }],
            ["line", { x1: "12", x2: "12", y1: "11", y2: "17" }],
            ["line", { x1: "9", x2: "15", y1: "14", y2: "14" }],
        ],
    ],
    [
        "file-text",
        [
            ["path", { d: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" }],
            ["polyline", { points: "14 3 14 8 19 8" }],
            ["line", { x1: "9", x2: "15", y1: "13", y2: "13" }],
            ["line", { x1: "9", x2: "13", y1: "17", y2: "17" }],
        ],
    ],
    [
        "folder",
        [["path", { d: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" }]],
    ],
    [
        "folder-open",
        [
            ["path", { d: "M2 7a2 2 0 0 1 2-2h4l2 2h10a2 2 0 0 1 2 2v1H6l-2 9H4a2 2 0 0 1-2-2z" }],
            ["path", { d: "M4 19l2-9h16l-2 9z" }],
        ],
    ],
    [
        "folder-plus",
        [
            ["path", { d: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" }],
            ["line", { x1: "12", x2: "12", y1: "11", y2: "16" }],
            ["line", { x1: "9.5", x2: "14.5", y1: "13.5", y2: "13.5" }],
        ],
    ],
    [
        "grid",
        [
            ["rect", { height: "6", rx: "1", width: "6", x: "4", y: "4" }],
            ["rect", { height: "6", rx: "1", width: "6", x: "14", y: "4" }],
            ["rect", { height: "6", rx: "1", width: "6", x: "4", y: "14" }],
            ["rect", { height: "6", rx: "1", width: "6", x: "14", y: "14" }],
        ],
    ],
    [
        "hard-drive",
        [
            ["rect", { height: "14", rx: "2", width: "18", x: "3", y: "5" }],
            ["line", { x1: "3", x2: "21", y1: "14", y2: "14" }],
            ["circle", { cx: "17", cy: "17", r: "0.9" }],
        ],
    ],
    [
        "help",
        [
            ["circle", { cx: "12", cy: "12", r: "9" }],
            ["path", { d: "M9.4 9.2a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.3-2.6 3.7" }],
            ["circle", { cx: "12", cy: "17.2", r: "0.7" }],
        ],
    ],
    [
        "help-circle",
        [
            ["circle", { cx: "12", cy: "12", r: "9" }],
            ["path", { d: "M9.4 9.2a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.3-2.6 3.7" }],
            ["circle", { cx: "12", cy: "17.2", r: "0.7" }],
        ],
    ],
    [
        "home",
        [
            ["path", { d: "M3 10.5L12 3l9 7.5" }],
            ["path", { d: "M5 9.5V20h14V9.5" }],
        ],
    ],
    [
        "image",
        [
            ["rect", { height: "16", rx: "2", width: "18", x: "3", y: "4" }],
            ["circle", { cx: "8.5", cy: "9.5", r: "1.5" }],
            ["polyline", { points: "21 16 15.5 11 6 20" }],
        ],
    ],
    [
        "link",
        [
            ["path", { d: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" }],
            ["path", { d: "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" }],
        ],
    ],
    [
        "list",
        [
            ["line", { x1: "4", x2: "20", y1: "7", y2: "7" }],
            ["line", { x1: "4", x2: "20", y1: "12", y2: "12" }],
            ["line", { x1: "4", x2: "20", y1: "17", y2: "17" }],
        ],
    ],
    [
        "lock",
        [
            ["rect", { height: "10", rx: "2", width: "14", x: "5", y: "11" }],
            ["path", { d: "M7 11V7a5 5 0 0 1 10 0v4" }],
        ],
    ],
    [
        "music",
        [
            ["path", { d: "M9 18V5l12-2v13" }],
            ["circle", { cx: "6", cy: "18", r: "3" }],
            ["circle", { cx: "18", cy: "16", r: "3" }],
        ],
    ],
    [
        "panel-right",
        [
            ["rect", { height: "16", rx: "2", width: "18", x: "3", y: "4" }],
            ["line", { x1: "15", x2: "15", y1: "4", y2: "20" }],
        ],
    ],
    [
        "paste",
        [
            ["rect", { height: "14", rx: "2", width: "12", x: "6", y: "6" }],
            ["path", { d: "M9 6V4h6v2" }],
        ],
    ],
    [
        "pin",
        [
            ["path", { d: "M12 17v5" }],
            ["path", { d: "M7 4h10l-1.5 6 2.5 3H6l2.5-3z" }],
        ],
    ],
    [
        "plus",
        [
            ["line", { x1: "12", x2: "12", y1: "5", y2: "19" }],
            ["line", { x1: "5", x2: "19", y1: "12", y2: "12" }],
        ],
    ],
    [
        "refresh",
        [
            ["polyline", { points: "23 4 23 10 17 10" }],
            ["polyline", { points: "1 20 1 14 7 14" }],
            ["path", { d: "M3.5 9a9 9 0 0 1 14.8-3.4L23 10" }],
            ["path", { d: "M20.5 15a9 9 0 0 1-14.8 3.4L1 14" }],
        ],
    ],
    [
        "restore",
        [
            ["polyline", { points: "1 4 1 10 7 10" }],
            ["path", { d: "M3.5 15a9 9 0 1 0 2.1-9.4L1 10" }],
        ],
    ],
    [
        "search",
        [
            ["circle", { cx: "11", cy: "11", r: "7" }],
            ["line", { x1: "20", x2: "16.2", y1: "20", y2: "16.2" }],
        ],
    ],
    [
        "sort",
        [
            ["line", { x1: "7", x2: "7", y1: "4", y2: "20" }],
            ["polyline", { points: "4 17 7 20 10 17" }],
            ["line", { x1: "14", x2: "20", y1: "7", y2: "7" }],
            ["line", { x1: "14", x2: "18", y1: "12", y2: "12" }],
            ["line", { x1: "14", x2: "16", y1: "17", y2: "17" }],
        ],
    ],
    [
        "terminal",
        [
            ["polyline", { points: "4 17 10 11 4 5" }],
            ["line", { x1: "12", x2: "20", y1: "19", y2: "19" }],
        ],
    ],
    [
        "trash",
        [
            ["polyline", { points: "4 7 20 7" }],
            ["path", { d: "M9 7V4h6v3" }],
            ["path", { d: "M6 7l1 13h10l1-13" }],
            ["line", { x1: "10", x2: "10", y1: "11", y2: "16" }],
            ["line", { x1: "14", x2: "14", y1: "11", y2: "16" }],
        ],
    ],
    [
        "video",
        [
            ["rect", { height: "14", rx: "2", width: "18", x: "3", y: "5" }],
            ["polygon", { points: "10 9 16 12 10 15 10 9" }],
        ],
    ],
]);

const UI_ICON_TUPLES = buildIconAttributeTuples(UI_ICON_SHAPES);

/**
 * Creates a small inline SVG icon for an explorer entry based on its file category.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {{ extension?: string, isDir?: boolean, name?: string }} entry Explorer entry.
 * @param {string} [extraClass] Extra CSS class names.
 * @returns {Element}
 */
export function createEntryRowIcon(documentObject, uiDom, entry, extraClass = "") {
    const category = classifyFileCategory(entry);
    const token = CATEGORY_TO_ICON[category] ?? "file";
    const classSuffix = extraClass.length > 0 ? `sf-cat-${category} ${extraClass}` : `sf-cat-${category}`;
    return createUiIcon(documentObject, uiDom, token, classSuffix);
}

/**
 * Creates a large Folio-aligned SVG placeholder graphic (folder silhouette or badged file card)
 * used in Grid view, Right panel Inspector, and Quick Preview modal.
 * Clones per-document cached base templates on `cloneNode`-capable documents and updates only
 * the extension badge width and text.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {{ extension?: string, isDir?: boolean, name?: string }} entry Explorer entry.
 * @param {"preview" | "tile"} [variant] Visual sizing preset.
 * @returns {Element}
 */
export function createPreviewPlaceholderSvg(documentObject, uiDom, entry, variant = "tile") {
    const category = classifyFileCategory(entry);
    const badgeText = category === "folder" ? "" : resolveExtensionBadge(entry, category);
    if (NON_CLONABLE_DOCUMENTS.has(documentObject)) {
        return buildPreviewPlaceholderElement(documentObject, uiDom.SVG_NAMESPACE, category, variant, badgeText);
    }

    const docCache = getDocumentTemplateCache(PLACEHOLDER_TEMPLATE_CACHE, documentObject);
    const cacheKey = `${variant}:${category}`;
    let template = docCache.get(cacheKey);
    if (!template) {
        const built = buildPreviewPlaceholderElement(
            documentObject,
            uiDom.SVG_NAMESPACE,
            category,
            variant,
            category === "folder" ? "" : "FILE"
        );
        if (typeof built.cloneNode !== "function") {
            NON_CLONABLE_DOCUMENTS.add(documentObject);
            if (category !== "folder") {
                updatePlaceholderBadge(built, badgeText);
            }
            return built;
        }
        docCache.set(cacheKey, built);
        template = built;
    }

    const cloned = /** @type {Element} */ (template.cloneNode(true));
    if (category !== "folder") {
        updatePlaceholderBadge(cloned, badgeText);
    }
    return cloned;
}

/**
 * Creates a compact monochrome 24x24 UI icon from the local icon registry (`STRAT-UI-012`).
 * Clones per-document cached base `<svg>` templates when supported and fast-paths direct safe
 * SVG node creation on minimal DOMs without `cloneNode`.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {string} iconName Canonical UI icon name.
 * @param {string} [extraClass] Optional extra CSS class names.
 * @param {"md" | "sm" | "xs"} [size] Optional canonical `stratomicon-ui` icon size preset.
 * @returns {Element}
 */
export function createUiIcon(documentObject, uiDom, iconName, extraClass = "", size = undefined) {
    const resolvedToken = UI_ICON_SHAPES.has(iconName) ? iconName : "file";
    const className = formatUiIconClass(uiDom, extraClass, size);
    if (NON_CLONABLE_DOCUMENTS.has(documentObject)) {
        return buildFastUiIcon(documentObject, uiDom.SVG_NAMESPACE, resolvedToken, className);
    }

    const docCache = getDocumentTemplateCache(UI_ICON_TEMPLATE_CACHE, documentObject);
    let template = docCache.get(resolvedToken);
    if (!template) {
        const shapes = UI_ICON_SHAPES.get(resolvedToken);
        const built = uiDom.createSvgIcon(documentObject, shapes, {
            className: "sf-ui-icon",
            fill: "none",
            strokeWidth: "1.8",
        });
        if (typeof built.cloneNode !== "function") {
            NON_CLONABLE_DOCUMENTS.add(documentObject);
            if (className !== BASE_UI_ICON_CLASS) {
                built.setAttribute("class", className);
            }
            return built;
        }
        docCache.set(resolvedToken, built);
        template = built;
    }

    const cloned = /** @type {Element} */ (template.cloneNode(true));
    if (className !== BASE_UI_ICON_CLASS) {
        cloned.setAttribute("class", className);
    }
    return cloned;
}

/**
 * Appends a centered category-specific vector emblem inside the file placeholder card.
 * @param {(tag: string) => Element} createSvgNode SVG element factory.
 * @param {Element} svg Target SVG root.
 * @param {string} category File category token.
 */
function appendCategoryGlyph(createSvgNode, svg, category) {
    const group = createSvgNode("g");
    group.setAttribute("class", "sf-svg-card-glyph");
    group.setAttribute("transform", "translate(44, 22) scale(1.35)");
    const iconName = CATEGORY_TO_ICON[category] ?? "file";
    const shapes = UI_ICON_TUPLES.get(iconName) ?? UI_ICON_TUPLES.get("file");
    for (const [shapeTag, attributePairs] of shapes) {
        const node = createSvgNode(shapeTag);
        applySvgAttributes(node, attributePairs);
        group.appendChild(node);
    }
    svg.appendChild(group);
}

/**
 * Appends the crisp file-card placeholder silhouette, inner glyph, and uppercase extension badge.
 * @param {(tag: string) => Element} createSvgNode SVG element factory.
 * @param {Element} svg Target SVG root.
 * @param {string} category File category token.
 * @param {string} badgeText Uppercase extension badge label.
 */
function appendFileCardPlaceholder(createSvgNode, svg, category, badgeText) {
    const card = createSvgNode("rect");
    card.setAttribute("class", "sf-svg-card-body");
    card.setAttribute("x", "22");
    card.setAttribute("y", "8");
    card.setAttribute("width", "76");
    card.setAttribute("height", "80");
    card.setAttribute("rx", "4");
    svg.appendChild(card);

    appendCategoryGlyph(createSvgNode, svg, category);

    if (badgeText.length > 0) {
        const badgeRect = createSvgNode("rect");
        badgeRect.setAttribute("class", "sf-svg-badge-bg");
        badgeRect.setAttribute("x", "28");
        badgeRect.setAttribute("y", "62");
        badgeRect.setAttribute("width", computeBadgeWidth(badgeText));
        badgeRect.setAttribute("height", "18");
        badgeRect.setAttribute("rx", "2");
        svg.appendChild(badgeRect);

        const label = createSvgNode("text");
        label.setAttribute("class", "sf-svg-badge-text");
        label.setAttribute("x", "34");
        label.setAttribute("y", "75");
        label.textContent = badgeText;
        svg.appendChild(label);
    }
}

/**
 * Appends a clean Folio-style folder silhouette SVG matching the reference Grid screenshots.
 * @param {(tag: string) => Element} createSvgNode SVG element factory.
 * @param {Element} svg Target SVG root.
 */
function appendFolderSilhouette(createSvgNode, svg) {
    const path = createSvgNode("path");
    path.setAttribute("class", "sf-svg-folder-body");
    path.setAttribute(
        "d",
        "M12 22a4 4 0 0 1 4-4h28l8 8h52a4 4 0 0 1 4 4v50a4 4 0 0 1-4 4H16a4 4 0 0 1-4-4z"
    );
    svg.appendChild(path);
}

/**
 * Sets pre-flattened `[key, value]` SVG attributes onto `node` without allocating per call.
 * @param {Element} node Destination SVG element.
 * @param {ReadonlyArray<readonly [string, string]>} attributePairs Flattened attribute tuples.
 */
function applySvgAttributes(node, attributePairs) {
    for (const [key, value] of attributePairs) {
        node.setAttribute(key, value);
    }
}

/**
 * Builds one safe monochrome 24x24 SVG icon directly from pre-flattened static `UI_ICON_TUPLES`
 * when `documentObject` does not support `Node.prototype.cloneNode`.
 * @param {Document} documentObject DOM document factory.
 * @param {string} svgNamespace Canonical SVG XML namespace URI.
 * @param {string} resolvedToken Validated icon key inside `UI_ICON_TUPLES`.
 * @param {string} className Resolved SVG class attribute value.
 * @returns {Element}
 */
function buildFastUiIcon(documentObject, svgNamespace, resolvedToken, className) {
    const createSvgNode = createSvgNodeFactory(documentObject, svgNamespace);
    const svg = createSvgNode("svg");
    svg.setAttribute("class", className);
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke-width", "1.8");
    const shapes = UI_ICON_TUPLES.get(resolvedToken) ?? UI_ICON_TUPLES.get("file");
    for (let index = 0; index < shapes.length; index += 1) {
        const [shapeTag, attributePairs] = shapes[index];
        const node = createSvgNode(shapeTag);
        applySvgAttributes(node, attributePairs);
        svg.appendChild(node);
    }
    return svg;
}

/**
 * Pre-flattens icon attribute objects into frozen `[key, value]` tuple arrays once at module load.
 * @param {Map<string, ReadonlyArray<readonly [string, Readonly<Record<string, string>>]>>} shapeMap Source icon shape map.
 * @returns {Map<string, ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string]>]>>}
 */
function buildIconAttributeTuples(shapeMap) {
    /** @type {Map<string, ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string]>]>>} */
    const tupleMap = new Map();
    for (const [iconName, shapes] of shapeMap) {
        tupleMap.set(iconName, flattenShapeAttributes(shapes));
    }
    return tupleMap;
}

/**
 * Builds one full preview placeholder `<svg>` element from static safe primitives.
 * @param {Document} documentObject DOM document factory.
 * @param {string} svgNamespace Canonical SVG XML namespace URI.
 * @param {string} category Canonical entry file category.
 * @param {"preview" | "tile"} variant Visual sizing preset.
 * @param {string} badgeText Uppercase extension badge label (empty for folders).
 * @returns {Element}
 */
function buildPreviewPlaceholderElement(documentObject, svgNamespace, category, variant, badgeText) {
    const createSvgNode = createSvgNodeFactory(documentObject, svgNamespace);
    const svg = createSvgNode("svg");
    svg.setAttribute("class", `sf-placeholder-svg sf-placeholder-${variant} sf-cat-${category}`);
    svg.setAttribute("viewBox", "0 0 120 96");
    svg.setAttribute("aria-hidden", "true");
    if (category === "folder") {
        appendFolderSilhouette(createSvgNode, svg);
    } else {
        appendFileCardPlaceholder(createSvgNode, svg, category, badgeText);
    }
    return svg;
}

/**
 * Computes the badge background width for an extension label.
 * @param {string} badgeText Sanitized uppercase badge label.
 * @returns {string}
 */
function computeBadgeWidth(badgeText) {
    return String(Math.min(54, Math.max(28, badgeText.length * 8 + 12)));
}

/**
 * Returns an SVG node factory using `createElementNS` when supported by `documentObject`.
 * @param {Document} documentObject DOM document factory.
 * @param {string} svgNamespace Canonical SVG XML namespace URI.
 * @returns {(tag: string) => Element}
 */
function createSvgNodeFactory(documentObject, svgNamespace) {
    return typeof documentObject.createElementNS === "function"
        ? (tag) => documentObject.createElementNS(svgNamespace, tag)
        : (tag) => documentObject.createElement(tag);
}

/**
 * Converts one icon's shape definitions into frozen `[tag, attributeTuples]` entries.
 * @param {ReadonlyArray<readonly [string, Readonly<Record<string, string>>]>} shapes Icon primitive shapes.
 * @returns {ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string]>]>}
 */
function flattenShapeAttributes(shapes) {
    return Object.freeze(
        shapes.map(([shapeTag, attributes]) =>
            Object.freeze(/** @type {readonly [string, ReadonlyArray<readonly [string, string]>]} */ ([
                shapeTag,
                Object.freeze(Object.entries(attributes)),
            ]))
        )
    );
}

/**
 * Formats the combined SVG icon class attribute without `Set` allocation on common call sites.
 * @param {Readonly<StratomiconUiDomApi>} uiDom Host-provided `context.ui.dom` helpers.
 * @param {string} extraClass Optional extra CSS class names.
 * @param {"md" | "sm" | "xs" | undefined} size Optional size preset.
 * @returns {string}
 */
function formatUiIconClass(uiDom, extraClass, size) {
    const sizeClass =
        typeof size === "string" && Object.hasOwn(ICON_SIZE_CLASSES, size)
            ? ICON_SIZE_CLASSES[size]
            : "";
    const baseClass = sizeClass.length > 0 ? `skit-icon ${sizeClass} sf-ui-icon` : BASE_UI_ICON_CLASS;
    if (typeof extraClass !== "string" || extraClass.length === 0) {
        return baseClass;
    }
    const trimmed = extraClass.trim();
    if (trimmed.length === 0) {
        return baseClass;
    }
    if (
        !trimmed.includes("skit-icon") &&
        !trimmed.includes("sf-ui-icon") &&
        !trimmed.includes("  ")
    ) {
        return `${baseClass} ${trimmed}`;
    }
    return uiDom.composeClasses(baseClass, trimmed);
}

/**
 * Returns or initializes the per-`Document` SVG template map inside `cache`.
 * @param {WeakMap<Document, Map<string, Element>>} cache Backing WeakMap cache.
 * @param {Document} documentObject Target document instance.
 * @returns {Map<string, Element>}
 */
function getDocumentTemplateCache(cache, documentObject) {
    let docMap = cache.get(documentObject);
    if (!docMap) {
        docMap = new Map();
        cache.set(documentObject, docMap);
    }
    return docMap;
}

/**
 * Derives a short sanitized uppercase badge label (`ZIP`, `PNG`, `NOM`, `PDF`, `RS`) for the SVG placeholder card.
 * @param {{ extension?: unknown, name?: unknown }} entry Explorer entry.
 * @param {string} category File category token.
 * @returns {string}
 */
function resolveExtensionBadge(entry, category) {
    const rawExtension =
        typeof entry?.extension === "string"
            ? stripControlCharacters(entry.extension).trim().replace(/^\.+/, "")
            : "";
    const resolved =
        rawExtension.length > 0
            ? rawExtension
            : typeof entry?.name === "string"
              ? stripControlCharacters(extractLowercaseExtension(entry.name)).trim()
              : "";
    if (resolved.length > 0) {
        return resolved.slice(0, 5).toUpperCase();
    }
    return category === "generic" ? "FILE" : category.slice(0, 5).toUpperCase();
}

/**
 * Updates the cloned file-card placeholder badge `<rect width>` and `<text>.textContent` in place.
 * @param {Element} svg Cloned file-card placeholder `<svg>` element.
 * @param {string} badgeText Sanitized uppercase extension badge text.
 */
function updatePlaceholderBadge(svg, badgeText) {
    const badgeRect = svg.children[2];
    const badgeLabel = svg.children[3];
    if (badgeRect) {
        badgeRect.setAttribute("width", computeBadgeWidth(badgeText));
    }
    if (badgeLabel) {
        badgeLabel.textContent = badgeText;
    }
}
