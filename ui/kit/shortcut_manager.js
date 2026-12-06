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
    /** @type {Map<string, Array<CompiledShortcutBinding>>} */
    const bindingsByKey = new Map();
    for (const binding of options.bindings) {
        const spec = parseCombo(binding.combo);
        if (spec.key.length === 0) {
            continue;
        }
        const entry = {
            allowInInput: Boolean(binding.allowInInput),
            binding,
            spec,
        };
        let bucket = bindingsByKey.get(spec.key);
        if (!bucket) {
            bucket = [];
            bindingsByKey.set(spec.key, bucket);
        }
        bucket.push(entry);
    }

    const handleKeyDown = (event) => {
        if (event.isComposing || event.key === "Process") {
            return false;
        }
        if (event.defaultPrevented || !options.isActive() || options.isSuspended()) {
            return false;
        }
        const bucket = bindingsByKey.get(normalizeEventKey(event.key));
        if (!bucket) {
            return false;
        }
        const inEditable = isEditableTarget(event.target);
        for (const entry of bucket) {
            if (inEditable && !entry.allowInInput) {
                continue;
            }
            if (!matchesSpec(event, entry.spec)) {
                continue;
            }
            if (typeof entry.binding.when === "function" && !entry.binding.when(event)) {
                continue;
            }
            event.preventDefault();
            event.stopPropagation();
            entry.binding.action(event);
            return true;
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
 * Returns true when a single-character shortcut token is punctuation/symbol (not an ASCII letter)
 * whose production may require holding Shift depending on the user's keyboard layout (`?`, `/`).
 * @param {string} character Single character key token.
 * @returns {boolean}
 */
function isNonLetterCharacter(character) {
    return character.toLowerCase() === character.toUpperCase();
}

/**
 * Checks whether a keyboard event matches a normalized shortcut spec.
 * @param {KeyboardEvent} event Incoming keyboard event.
 * @param {ParsedShortcutSpec} spec Parsed modifier and key expectation.
 * @returns {boolean}
 */
function matchesSpec(event, spec) {
    if (spec.key.length === 0) {
        return false;
    }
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
 * Normalizes a DOM keyboard event key string into the bucket lookup key.
 * @param {unknown} rawKey Incoming `event.key` value.
 * @returns {string}
 */
function normalizeEventKey(rawKey) {
    if (typeof rawKey !== "string" || rawKey.length === 0) {
        return "";
    }
    if (rawKey === " ") {
        return "space";
    }
    const lower = rawKey.toLowerCase();
    return lower === "spacebar" ? "space" : lower;
}

/**
 * Parses a combo string such as `"Ctrl+Shift+N"`, `"Ctrl++"`, `"plus"`, `" "`, or `"Alt+ArrowLeft"`.
 * @param {string} combo Shortcut combination string.
 * @returns {ParsedShortcutSpec}
 */
function parseCombo(combo) {
    const raw = String(combo ?? "");
    if (raw === " ") {
        return { alt: false, ctrl: false, key: "space", shift: false };
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        return { alt: false, ctrl: false, key: "", shift: false };
    }
    if (trimmed === "+") {
        return { alt: false, ctrl: false, key: "+", shift: false };
    }

    const parts = raw.split("+");
    let key = "";
    let prefixParts = parts;
    if (
        parts.length >= 2 &&
        parts[parts.length - 1].trim() === "" &&
        parts[parts.length - 2].trim() === ""
    ) {
        key = "+";
        prefixParts = parts.slice(0, -2);
    } else if (parts[parts.length - 1] === " ") {
        key = "space";
        prefixParts = parts.slice(0, -1);
    }

    let alt = false;
    let ctrl = false;
    let shift = false;
    for (const part of prefixParts) {
        const lower = part.trim().toLowerCase();
        if (lower.length === 0) {
            continue;
        }
        if (lower === "ctrl" || lower === "cmd" || lower === "mod") {
            ctrl = true;
        } else if (lower === "alt") {
            alt = true;
        } else if (lower === "shift") {
            shift = true;
        } else if (lower === "plus") {
            key = "+";
        } else {
            key = lower;
        }
    }
    return { alt, ctrl, key, shift };
}

/**
 * @typedef {{
 *   allowInInput: boolean,
 *   binding: ShortcutBinding,
 *   spec: ParsedShortcutSpec,
 * }} CompiledShortcutBinding
 */

/**
 * @typedef {{
 *   action: (event: KeyboardEvent) => void,
 *   allowInInput?: boolean,
 *   combo: string,
 *   description: string,
 *   section: string,
 *   when?: (event?: KeyboardEvent) => boolean,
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
