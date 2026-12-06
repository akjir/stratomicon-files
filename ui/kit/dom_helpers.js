// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe DOM element, SVG namespace icon, keyboard badge, and layout geometry utilities
 * shared across Stratomicon UI kit modules and plugins.
 */

const EDITABLE_TAG_NAMES = Object.freeze(new Set(["INPUT", "SELECT", "TEXTAREA"]));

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
    const element = documentObject.createElement(tagName);
    if (typeof options.className === "string" && options.className.length > 0) {
        element.className = options.className;
    }
    if (typeof options.type === "string" && options.type.length > 0) {
        /** @type {HTMLButtonElement | HTMLInputElement} */ (element).type = options.type;
    }
    if (typeof options.textContent === "string") {
        element.textContent = options.textContent;
    }
    if (typeof options.placeholder === "string") {
        /** @type {HTMLInputElement} */ (element).placeholder = options.placeholder;
    }
    if (typeof options.title === "string") {
        element.title = options.title;
    }
    if (options.hidden === true) {
        element.hidden = true;
    }
    if (options.disabled === true) {
        /** @type {HTMLButtonElement | HTMLInputElement} */ (element).disabled = true;
    }
    if (options.attrs && typeof options.attrs === "object") {
        applyAttributes(element, options.attrs);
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
    const createSvgNode =
        typeof documentObject.createElementNS === "function"
            ? (tag) => documentObject.createElementNS(SVG_NAMESPACE, tag)
            : (tag) => documentObject.createElement(tag);

    const svg = createSvgNode("svg");
    const className = options.className ? `skit-icon ${options.className}` : "skit-icon";
    svg.setAttribute("class", className);
    svg.setAttribute("viewBox", options.viewBox ?? "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    if (typeof options.fill === "string") {
        svg.setAttribute("fill", options.fill);
    }
    if (typeof options.strokeWidth === "string") {
        svg.setAttribute("stroke-width", options.strokeWidth);
    }

    for (const [shapeTag, attributes] of shapes) {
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
 * Copies own string attributes from `attributes` onto `element`.
 * @param {Element} element Destination DOM or SVG element.
 * @param {Readonly<Record<string, string>>} attributes Attribute map.
 */
function applyAttributes(element, attributes) {
    for (const [key, value] of Object.entries(attributes)) {
        if (typeof value === "string") {
            element.setAttribute(key, value);
        }
    }
}
