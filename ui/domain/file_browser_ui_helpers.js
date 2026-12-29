// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Shared pure UI micro-helpers for `stratomicon-files`: `WeakMap`-cached plugin style scope,
 * cross-environment first-element lookup, bounding-rect hit testing, and frozen empty sets.
 */

/** @type {WeakMap<Readonly<StratomiconUiApi>, Readonly<UiStyleScope>>} */
const STYLE_SCOPE_CACHE = new WeakMap();

/**
 * Immutable empty `Set<string>` preventing accidental mutation of shared sentinel state.
 * @extends {Set<string>}
 */
class ReadonlyEmptyStringSet extends Set {
    /**
     * Rejects insertion into the shared empty sentinel set.
     * @returns {never}
     */
    add() {
        throw new TypeError("EMPTY_STRING_SET is immutable.");
    }

    /**
     * Rejects clearing the shared empty sentinel set.
     * @returns {never}
     */
    clear() {
        throw new TypeError("EMPTY_STRING_SET is immutable.");
    }

    /**
     * Rejects deletion from the shared empty sentinel set.
     * @returns {never}
     */
    delete() {
        throw new TypeError("EMPTY_STRING_SET is immutable.");
    }
}

Object.freeze(ReadonlyEmptyStringSet.prototype);

/** @type {ReadonlySet<string>} */
export const EMPTY_STRING_SET = Object.freeze(new ReadonlyEmptyStringSet());

/**
 * Returns the cached `"sf"` `UiStyleScope` for `ui`, allocating at most once per host UI instance.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {Readonly<UiStyleScope>}
 */
export function getExplorerStyleScope(ui) {
    const cached = STYLE_SCOPE_CACHE.get(ui);
    if (cached) {
        return cached;
    }
    const created = ui.theme.createStyleScope("sf");
    STYLE_SCOPE_CACHE.set(ui, created);
    return created;
}

/**
 * Returns the first element child of `container` across browser DOM and minimal test DOM mocks.
 * @param {Element} container Parent element.
 * @returns {Element | null}
 */
export function getFirstElementChild(container) {
    if (container.firstElementChild !== undefined) {
        return container.firstElementChild;
    }
    return container.children[0] ?? null;
}

/**
 * Checks whether `(x, y)` lies inside a positive-area bounding rectangle.
 * @param {{ bottom: number, height: number, left: number, right: number, top: number, width: number } | null} rect Candidate bounding rect.
 * @param {number} x Viewport X coordinate.
 * @param {number} y Viewport Y coordinate.
 * @returns {boolean}
 */
export function isPointInPositiveRect(rect, x, y) {
    return Boolean(
        rect &&
            rect.width > 0 &&
            rect.height > 0 &&
            x >= rect.left &&
            x <= rect.right &&
            y >= rect.top &&
            y <= rect.bottom
    );
}

/**
 * Resolves an event target to its nearest DOM `Element` (unwrapping `Text` nodes safely).
 * @param {EventTarget | null | undefined} rawTarget Incoming event target.
 * @returns {Element | null}
 */
export function resolveEventElement(rawTarget) {
    if (!rawTarget || typeof rawTarget !== "object") {
        return null;
    }
    const node = /** @type {Node} */ (rawTarget);
    if (node.nodeType === 1) {
        return /** @type {Element} */ (node);
    }
    const parent = node.parentNode;
    return parent && parent.nodeType === 1 ? /** @type {Element} */ (parent) : null;
}
