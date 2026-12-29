// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Deeply frozen Folio-aligned keyboard shortcut reference catalog rendered in the `?`
 * Keyboard shortcuts modal for `stratomicon-files`.
 */

const SHORTCUTS_CATALOG = Object.freeze(
    [
        {
            items: [
                { description: "Move the selection", keys: ["←", "↑", "→", "↓"] },
                { description: "Into a folder / back out", keys: ["→", "/", "←"] },
                { description: "Expand or collapse inline folder", keys: ["Shift", "→", "/", "←"] },
                { description: "A screenful up or down", keys: ["Page Up", "/", "Page Down"] },
                { description: "First or last item", keys: ["Home", "/", "End"] },
                { description: "Open", keys: ["↵"] },
                { description: "Go to the parent folder", keys: ["Backspace"] },
                { description: "Back / forward", keys: ["Ctrl", "[", "/", "Ctrl", "]"] },
                { description: "Go home", keys: ["Alt", "Home"] },
                { description: "Type a path or location", keys: ["Ctrl", "L"] },
                { description: "Complete path in address bar", keys: ["Tab"], note: "while editing path" },
                { description: "Search this folder and below", keys: ["/"] },
                { description: "Search by extension, alone or after a name", keys: ["/"], note: "ext:jpg,png" },
                { description: "Jump to matching name", keys: [], note: "type characters" },
            ],
            title: "MOVING AROUND",
        },
        {
            items: [
                { description: "Select a range", keys: ["Shift", "↑↓"], note: "or Shift click" },
                { description: "Add or remove one", keys: ["Ctrl", "Space"], note: "or Ctrl click" },
                { description: "Move without changing the selection", keys: ["Ctrl", "↑↓"] },
                { description: "Select with a rectangle", keys: [], note: "drag on empty space" },
                { description: "Select everything", keys: ["Ctrl", "A"] },
            ],
            title: "SELECTING",
        },
        {
            items: [
                { description: "Copy, cut, paste", keys: ["Ctrl", "C", "/", "Ctrl", "X", "/", "Ctrl", "V"] },
                { description: "Move or copy across windows", keys: ["Ctrl"], note: "drag items; hold Ctrl to copy" },
                { description: "Copy selected path(s) as text", keys: ["Ctrl", "Shift", "C"] },
                { description: "Rename", keys: ["F2"] },
                { description: "New folder", keys: ["Ctrl", "Shift", "N", "/", "F7"] },
                { description: "New file", keys: ["Ctrl", "Alt", "N"] },
                { description: "Preview the selected file", keys: ["Space"] },
                { description: "Open context menu", keys: ["Shift", "F10", "/", "Menu"] },
                { description: "Move to Trash", keys: ["Delete", "/", "F8"] },
                { description: "Delete permanently (asks first)", keys: ["Shift", "Delete"] },
                { description: "Undo / redo", keys: ["Ctrl", "Z", "/", "Ctrl", "Shift", "Z"] },
                { description: "Pin or unpin the folder", keys: ["Ctrl", "P"] },
                { description: "Open terminal here", keys: ["Ctrl", "Shift", "↵"] },
                { description: "Cancel active operation, search, or edit", keys: ["Escape"] },
            ],
            title: "FILES",
        },
        {
            items: [
                { description: "Switch between list and grid view", keys: ["Ctrl", "1", "/", "2"] },
                { description: "Toggle hidden files", keys: ["Ctrl", "H"] },
                { description: "Refresh current window", keys: ["Ctrl", "R"] },
                { description: "Keyboard shortcuts", keys: ["?"] },
            ],
            title: "VIEW",
        },
    ].map(freezeShortcutSection)
);

/**
 * Returns the deeply frozen Folio keyboard shortcuts reference catalog shown in the `?` modal.
 * @returns {ReadonlyArray<Readonly<{ items: ReadonlyArray<Readonly<{ description: string, keys: ReadonlyArray<string>, note?: string }>>, title: string }>>}
 */
export function buildShortcutsCatalog() {
    return SHORTCUTS_CATALOG;
}

/**
 * Deeply freezes one keyboard shortcut item descriptor and its keys array.
 * @param {{ description: string, keys: ReadonlyArray<string>, note?: string }} item Raw item.
 * @returns {Readonly<{ description: string, keys: ReadonlyArray<string>, note?: string }>}
 */
function freezeShortcutItem(item) {
    return Object.freeze({
        ...item,
        keys: Object.freeze([...item.keys]),
    });
}

/**
 * Deeply freezes one categorized shortcut section and all its items.
 * @param {{ items: ReadonlyArray<{ description: string, keys: ReadonlyArray<string>, note?: string }>, title: string }} section Raw section.
 * @returns {Readonly<{ items: ReadonlyArray<Readonly<{ description: string, keys: ReadonlyArray<string>, note?: string }>>, title: string }>}
 */
function freezeShortcutSection(section) {
    return Object.freeze({
        items: Object.freeze(section.items.map(freezeShortcutItem)),
        title: section.title,
    });
}
