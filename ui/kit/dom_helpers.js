// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe DOM element, SVG namespace icon, keyboard badge, and layout geometry utilities
 * shared across Stratomicon UI kit modules and plugins.
 */

const BLOCKED_ATTR_NAMES = Object.freeze(
    new Set(["action", "formaction", "href", "src", "srcdoc", "xlink:href"])
);
const EDITABLE_TAG_NAMES = Object.freeze(new Set(["INPUT", "SELECT", "TEXTAREA"]));
const SAFE_SVG_SHAPE_TAGS = Object.freeze(
    new Set(["circle", "ellipse", "g", "line", "path", "polygon", "polyline", "rect"])
);

export const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/**
 * Clamps a finite numeric value between `minimum` and `maximum`.
 * @param {number} value Candidate number.
 * @param {number} minimum Lower inclusive bound.
 * @param {number} maximum Upper inclusive bound.
 * @returns {number}
 */
export function clampNumber(value, minimum, maximum) {
    if (!Number.isFinite(value)) {
        return minimum;
    }
    return Math.max(minimum, Math.min(maximum, value));
}

/**
 * Creates a DOM element using strictly safe properties (`textContent`, `setAttribute`, `className`).
 * @param {Document} documentObject DOM document factory.
 * @param {string} tagName HTML element tag name.
 * @param {{
 *   attrs?: Record<string, string>,
 *   className?: string,
 *   disabled?: boolean,
 *   hidden?: boolean,
 *   placeholder?: string,
 *   textContent?: string,
 *   title?: string,
 *   type?: string,
 * }} [options] Optional safe element attributes and properties.
 * @returns {HTMLElement}
 */
export function createElement(documentObject, tagName, options = {}) {
    const safeOptions = options ?? {};
    const element = documentObject.createElement(tagName);
    if (typeof safeOptions.className === "string" && safeOptions.className.length > 0) {
        element.className = safeOptions.className;
    }
    if (typeof safeOptions.type === "string" && safeOptions.type.length > 0) {
        /** @type {HTMLButtonElement | HTMLInputElement} */ (element).type = safeOptions.type;
    }
    if (typeof safeOptions.textContent === "string") {
        element.textContent = safeOptions.textContent;
    }
    if (typeof safeOptions.placeholder === "string") {
        /** @type {HTMLInputElement} */ (element).placeholder = safeOptions.placeholder;
    }
    if (typeof safeOptions.title === "string") {
        element.title = safeOptions.title;
    }
    if (safeOptions.hidden === true) {
        element.hidden = true;
    }
    if (safeOptions.disabled === true) {
        /** @type {HTMLButtonElement | HTMLInputElement} */ (element).disabled = true;
    }
    if (safeOptions.attrs && typeof safeOptions.attrs === "object") {
        applyAttributes(element, safeOptions.attrs);
    }
    return element;
}

/**
 * Creates a styled `<kbd>` keycap badge for keyboard shortcut references.
 * @param {Document} documentObject DOM document factory.
 * @param {string} keyLabel Display label for the keycap.
 * @returns {HTMLElement}
 */
export function createKbdBadge(documentObject, keyLabel) {
    return createElement(documentObject, "kbd", {
        className: "skit-kbd",
        textContent: keyLabel,
    });
}

/**
 * Builds an inline SVG element strictly via `createElementNS` and explicit attribute tuples.
 * @param {Document} documentObject DOM document factory.
 * @param {ReadonlyArray<readonly [string, Readonly<Record<string, string>>]>} shapes Primitive SVG descriptors.
 * @param {{
 *   className?: string,
 *   fill?: string,
 *   strokeWidth?: string,
 *   viewBox?: string,
 * }} [options] Optional SVG presentation attributes.
 * @returns {Element}
 */
export function createSvgIcon(documentObject, shapes, options = {}) {
    const safeOptions = options ?? {};
    const createSvgNode =
        typeof documentObject.createElementNS === "function"
            ? (tag) => documentObject.createElementNS(SVG_NAMESPACE, tag)
            : (tag) => documentObject.createElement(tag);

    const svg = createSvgNode("svg");
    const className = safeOptions.className ? `skit-icon ${safeOptions.className}` : "skit-icon";
    svg.setAttribute("class", className);
    svg.setAttribute("viewBox", safeOptions.viewBox ?? "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    if (typeof safeOptions.fill === "string") {
        svg.setAttribute("fill", safeOptions.fill);
    }
    if (typeof safeOptions.strokeWidth === "string") {
        svg.setAttribute("stroke-width", safeOptions.strokeWidth);
    }

    for (const [shapeTag, attributes] of shapes) {
        if (typeof shapeTag !== "string" || !SAFE_SVG_SHAPE_TAGS.has(shapeTag)) {
            continue;
        }
        const node = createSvgNode(shapeTag);
        applyAttributes(node, attributes);
        svg.appendChild(node);
    }
    return svg;
}

/**
 * Returns true when `target` is an interactive text/form editing control.
 * @param {unknown} target Event target node.
 * @returns {boolean}
 */
export function isEditableTarget(target) {
    if (!target || typeof target !== "object") {
        return false;
    }
    const element = /** @type {{ isContentEditable?: boolean, tagName?: string }} */ (target);
    if (element.isContentEditable === true) {
        return true;
    }
    const tagName = typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
    return EDITABLE_TAG_NAMES.has(tagName);
}

/**
 * Reads an element's viewport bounding rectangle safely, returning `null` if unavailable.
 * @param {Element | null | undefined} element Target DOM element.
 * @returns {{ bottom: number, height: number, left: number, right: number, top: number, width: number } | null}
 */
export function readBoundingRect(element) {
    if (!element || typeof element.getBoundingClientRect !== "function") {
        return null;
    }
    const rect = element.getBoundingClientRect();
    if (
        !rect ||
        !Number.isFinite(rect.left) ||
        !Number.isFinite(rect.top) ||
        !Number.isFinite(rect.right) ||
        !Number.isFinite(rect.bottom)
    ) {
        return null;
    }
    return {
        bottom: rect.bottom,
        height: Number.isFinite(rect.height) ? rect.height : rect.bottom - rect.top,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        width: Number.isFinite(rect.width) ? rect.width : rect.right - rect.left,
    };
}

/**
 * Copies safe own string attributes from `attributes` onto `element`, rejecting event handlers,
 * blocked executable URL/srcdoc attributes, and prototype property names.
 * @param {Element} element Destination DOM or SVG element.
 * @param {Readonly<Record<string, string>> | null | undefined} attributes Attribute map.
 */
function applyAttributes(element, attributes) {
    if (!attributes || typeof attributes !== "object") {
        return;
    }
    for (const key of Object.keys(attributes)) {
        if (!Object.hasOwn(attributes, key)) {
            continue;
        }
        const value = attributes[key];
        if (typeof value !== "string") {
            continue;
        }
        const normalizedName = key.trim().toLowerCase();
        if (isBlockedAttributeName(normalizedName)) {
            continue;
        }
        element.setAttribute(key, value);
    }
}

/**
 * Returns true when a trimmed lowercase attribute name is blocked for security or prototype safety.
 * @param {string} normalizedName Trimmed lowercase attribute name.
 * @returns {boolean}
 */
function isBlockedAttributeName(normalizedName) {
    return (
        normalizedName.length === 0 ||
        normalizedName.startsWith("on") ||
        BLOCKED_ATTR_NAMES.has(normalizedName) ||
        normalizedName === "__proto__" ||
        normalizedName === "constructor" ||
        normalizedName === "prototype"
    );
}
