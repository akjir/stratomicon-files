// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Active-viewport and modal-guarded keyboard shortcut matcher and dispatcher.
 */

import { isEditableTarget } from "./dom_helpers.js";

const KEY_DISPLAY_LABELS = Object.freeze({
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    ArrowUp: "↑",
    Backspace: "Backspace",
    Delete: "Delete",
    Enter: "↵",
    Escape: "Escape",
    PageDown: "Page Down",
    PageUp: "Page Up",
    Space: "Space",
});

/**
 * Creates a declarative keyboard shortcut manager respecting active-viewport and modal guards.
 * @param {{
 *   bindings: ReadonlyArray<ShortcutBinding>,
 *   isActive: () => boolean,
 *   isSuspended: () => boolean,
 * }} options Shortcut registry configuration.
 * @returns {ShortcutManager}
 */
export function createShortcutManager(options) {
    const parsedBindings = options.bindings.map((binding) => ({
        allowInInput: Boolean(binding.allowInInput),
        binding,
        spec: parseCombo(binding.combo),
    }));

    const handleKeyDown = (event) => {
        if (event.defaultPrevented || !options.isActive() || options.isSuspended()) {
            return false;
        }
        const inEditable = isEditableTarget(event.target);
        for (const entry of parsedBindings) {
            if (inEditable && !entry.allowInInput) {
                continue;
            }
            if (typeof entry.binding.when === "function" && !entry.binding.when()) {
                continue;
            }
            if (matchesSpec(event, entry.spec)) {
                event.preventDefault();
                event.stopPropagation();
                entry.binding.action(event);
                return true;
            }
        }
        return false;
    };

    return {
        attach(documentObject, signal) {
            documentObject.addEventListener("keydown", handleKeyDown, { signal });
        },
        handleKeyDown,
    };
}

/**
 * Converts a DOM key name into a compact Folio-style keycap display string.
 * @param {string} keyName Canonical key identifier.
 * @returns {string}
 */
export function formatShortcutKey(keyName) {
    return Object.hasOwn(KEY_DISPLAY_LABELS, keyName) ? KEY_DISPLAY_LABELS[keyName] : keyName;
}

/**
 * Checks whether a keyboard event matches a normalized shortcut spec.
 * @param {KeyboardEvent} event Incoming keyboard event.
 * @param {ParsedShortcutSpec} spec Parsed modifier and key expectation.
 * @returns {boolean}
 */
function matchesSpec(event, spec) {
    const ctrlPressed = Boolean(event.ctrlKey || event.metaKey);
    const rawKey = typeof event.key === "string" ? event.key : "";
    const ignoreLayoutShift =
        !spec.ctrl &&
        !spec.alt &&
        !spec.shift &&
        spec.key.length === 1 &&
        isNonLetterCharacter(spec.key) &&
        rawKey === spec.key;
    if (
        ctrlPressed !== spec.ctrl ||
        Boolean(event.altKey) !== spec.alt ||
        (!ignoreLayoutShift && Boolean(event.shiftKey) !== spec.shift)
    ) {
        return false;
    }
    if (spec.key === "space") {
        return rawKey === " " || rawKey.toLowerCase() === "spacebar";
    }
    return rawKey.toLowerCase() === spec.key;
}

/**
 * Returns true when a single-character shortcut token is punctuation/symbol (not an ASCII letter)
 * whose production may require holding Shift depending on the user's keyboard layout (`?`, `/`).
 * @param {string} character Single character key token.
 * @returns {boolean}
 */
function isNonLetterCharacter(character) {
    return character.toLowerCase() === character.toUpperCase();
}

/**
 * Parses a combo string such as `"Ctrl+Shift+N"` or `"Alt+ArrowLeft"` into normalized flags.
 * @param {string} combo Shortcut combination string.
 * @returns {ParsedShortcutSpec}
 */
function parseCombo(combo) {
    const tokens = String(combo ?? "")
        .split("+")
        .map((part) => part.trim())
        .filter(Boolean);
    let alt = false;
    let ctrl = false;
    let shift = false;
    let key = "";
    for (const token of tokens) {
        const lower = token.toLowerCase();
        if (lower === "ctrl" || lower === "cmd" || lower === "mod") {
            ctrl = true;
        } else if (lower === "alt") {
            alt = true;
        } else if (lower === "shift") {
            shift = true;
        } else {
            key = lower;
        }
    }
    return { alt, ctrl, key, shift };
}

/**
 * @typedef {{
 *   action: (event: KeyboardEvent) => void,
 *   allowInInput?: boolean,
 *   combo: string,
 *   description: string,
 *   section: string,
 *   when?: () => boolean,
 * }} ShortcutBinding
 */

/**
 * @typedef {{
 *   alt: boolean,
 *   ctrl: boolean,
 *   key: string,
 *   shift: boolean,
 * }} ParsedShortcutSpec
 */

/**
 * @typedef {{
 *   attach: (documentObject: Document, signal: AbortSignal) => void,
 *   handleKeyDown: (event: KeyboardEvent) => boolean,
 * }} ShortcutManager
 */
