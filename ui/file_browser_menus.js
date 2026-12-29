// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Context menu item builders and Folio-aligned keyboard shortcut catalog for `stratomicon-files`.
 * Explicitly re-exports `STRAT-PLUGIN-023` budgeting and context builders from `file_browser_menu_policy.js`.
 */

import {
    budgetContextMenuItems,
    buildEmptyPaneContextMenuContext,
    buildEntryContextMenuContext,
    buildSidebarPlaceContextMenuContext,
    MAX_HOST_CONTEXT_MENU_DEPTH,
    MAX_HOST_CONTEXT_MENU_ITEMS,
    registerSubmenuOverflowTail,
} from "./file_browser_menu_policy.js";
import { getParentPath } from "./file_browser_paths.js";

const PLUGIN_ID_PREFIX = "stratomicon-files";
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
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:/;

export {
    budgetContextMenuItems,
    buildEmptyPaneContextMenuContext,
    buildEntryContextMenuContext,
    buildSidebarPlaceContextMenuContext,
    MAX_HOST_CONTEXT_MENU_DEPTH,
    MAX_HOST_CONTEXT_MENU_ITEMS,
};

/**
 * Builds the context menu when right-clicking empty space inside a directory window.
 * @param {{
 *   actions: MenuActionHandlers,
 *   canOpenTerminal?: boolean,
 *   canPaste?: boolean,
 *   canWrite: boolean,
 *   capabilities?: import("./fs_adapter.js").ExplorerCapabilities,
 *   clipboard?: ClipboardMenuState,
 *   currentDirPath?: string | null,
 *   showHidden: boolean,
 * }} options Menu state and callbacks.
 * @returns {Array<ContextMenuItem>}
 */
export function buildEmptyPaneContextMenu(options) {
    const {
        actions,
        canOpenTerminal = false,
        canPaste,
        canWrite,
        capabilities,
        clipboard,
        currentDirPath = null,
        showHidden,
    } = options;
    const hasDirTarget = typeof currentDirPath === "string";
    const canMutateDir = canWrite && hasDirTarget;
    const pasteAllowed = hasDirTarget && canExecutePaste(canPaste, clipboard, capabilities, canWrite);
    /** @type {Array<ContextMenuItem>} */
    const items = [
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-new-folder`,
            disabled: !canMutateDir,
            icon: "folder-plus",
            label: "New folder",
            onSelect: () => actions.createFolder(),
            shortLabel: "New folder",
            shortcut: "Ctrl+Shift+N",
        },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-new-file`,
            disabled: !canMutateDir,
            icon: "file-plus",
            label: "New file",
            onSelect: () => actions.createFile(),
            shortLabel: "New file",
            shortcut: "Ctrl+Alt+N",
        },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-paste`,
            disabled: !pasteAllowed,
            icon: "paste",
            label: "Paste",
            onSelect: () => actions.paste(),
            shortLabel: "Paste",
            shortcut: "Ctrl+V",
        },
    ];
    if (canOpenTerminal && hasDirTarget && currentDirPath.length > 0) {
        items.push(
            { type: "separator" },
            {
                actionId: `${PLUGIN_ID_PREFIX}:menu-open-terminal`,
                icon: "terminal",
                label: "Open terminal here",
                onSelect: () => actions.openTerminal(currentDirPath),
                shortLabel: "Terminal",
                shortcut: "Ctrl+Shift+↵",
            }
        );
    }
    items.push(
        { type: "separator" },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-new-window`,
            icon: "plus",
            label: "Open in new window",
            onSelect: () => actions.openInNewWindow(hasDirTarget ? currentDirPath : null),
            shortLabel: "New window",
        },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-toggle-hidden`,
            checked: showHidden,
            icon: showHidden ? "eye" : "eye-off",
            label: "Show hidden files",
            onSelect: () => actions.toggleShowHidden(),
            shortLabel: "Hidden",
        },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-refresh`,
            icon: "refresh",
            label: "Refresh",
            onSelect: () => actions.refreshPane(),
            shortLabel: "Refresh",
            shortcut: "Ctrl+R",
        }
    );
    return items;
}

/**
 * Builds the context menu for a file, folder, or Trash entry matching the Folio reference screenshots.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Right-clicked entry.
 * @param {EntryMenuOptions} options Context menu options.
 * @returns {Array<ContextMenuItem>}
 */
export function buildEntryContextMenu(entry, options) {
    if (options.isTrashView) {
        return buildTrashEntryMenu(entry, options);
    }
    if (entry.isDir) {
        return buildFolderEntryMenu(entry, options);
    }
    return buildFileEntryMenu(entry, options);
}

/**
 * Returns the deeply frozen Folio-aligned categorized keyboard shortcuts catalog for the `?` help modal.
 * @returns {ReadonlyArray<{
 *   items: ReadonlyArray<{ description: string, keys: ReadonlyArray<string>, note?: string }>,
 *   title: string,
 * }>}
 */
export function buildShortcutsCatalog() {
    return SHORTCUTS_CATALOG;
}

/**
 * Builds the sidebar place context menu matching Folio (`Open in new window`, `Rename...`, `Hide`, `Trash`).
 * @param {SystemPlaceEntry} place Sidebar place descriptor.
 * @param {SidebarPlaceMenuOptions} options Place menu state.
 * @returns {Array<ContextMenuItem>}
 */
export function buildSidebarPlaceContextMenu(place, options) {
    const { actions } = options;
    /** @type {Array<ContextMenuItem>} */
    const items = [
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-new-window`,
            icon: "plus",
            label: "Open in new window",
            onSelect: () => actions.openInNewWindow(place.path),
            shortLabel: "New window",
        },
    ];
    const managementItems = buildSidebarManagementItems(place, options);
    if (managementItems.length > 0) {
        items.push({ type: "separator" }, ...managementItems);
    }
    return items;
}

/**
 * Builds the trailing Compress, platform-specific executable/terminal, Reveal, and Trash/Delete items.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Right-clicked file or folder entry.
 * @param {EntryMenuOptions} options Entry menu options.
 * @returns {Array<ContextMenuItem>}
 */
function buildArchiveAndRevealItems(entry, options) {
    const { actions, capabilities, selectedEntries } = options;
    /** @type {Array<ContextMenuItem>} */
    const items = [
        { type: "separator" },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-compress`,
            disabled: !capabilities.canCompress || selectedEntries.length === 0,
            icon: "archive",
            label: "Compress",
            onSelect: () => actions.compressEntries(selectedEntries),
            shortLabel: "Compress",
        },
    ];
    if (entry.isDir) {
        items.push({
            actionId: `${PLUGIN_ID_PREFIX}:menu-open-terminal`,
            disabled: !capabilities.canOpenTerminal,
            icon: "terminal",
            label: "Open terminal here",
            onSelect: () => actions.openTerminal(entry.path),
            shortLabel: "Terminal",
            shortcut: "Ctrl+Shift+↵",
        });
    } else if (capabilities.platform === "linux") {
        items.push({
            actionId: `${PLUGIN_ID_PREFIX}:menu-toggle-executable`,
            checked: entry.isExecutable,
            disabled: !capabilities.canChmod || entry.isSymlink,
            icon: "code",
            label: entry.isExecutable ? "Remove executable" : "Make executable",
            onSelect: () => actions.toggleExecutable(entry),
            shortLabel: "Executable",
        });
    }
    if (capabilities.canReveal) {
        items.push({
            actionId: `${PLUGIN_ID_PREFIX}:menu-reveal`,
            icon: "folder-open",
            label: "Reveal in system explorer",
            onSelect: () => actions.revealInExplorer(entry),
            shortLabel: "Reveal",
        });
    }
    items.push({ type: "separator" }, buildDeleteMenuItem(selectedEntries, capabilities, actions));
    return items;
}

/**
 * Builds the single- or multi-selection Copy path(s) menu item.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Right-clicked entry.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} selectedEntries Active selection.
 * @param {MenuActionHandlers} actions Menu action handlers.
 * @returns {ContextMenuItem}
 */
function buildCopyPathItem(entry, selectedEntries, actions) {
    const copyTargets = resolveMultiActionTargets(entry, selectedEntries);
    const label = copyTargets.length > 1 ? "Copy paths" : "Copy path";
    return {
        actionId: `${PLUGIN_ID_PREFIX}:menu-copy-path`,
        icon: "copy",
        label,
        onSelect: () => actions.copyPath(copyTargets.length > 1 ? copyTargets : entry),
        shortLabel: label,
        shortcut: "Ctrl+Shift+C",
    };
}

/**
 * Chooses Trash vs Permanent Delete item depending on active host capabilities.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} selectedEntries Selected entries.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active adapter capabilities.
 * @param {MenuActionHandlers} actions Menu action handlers.
 * @returns {ContextMenuItem}
 */
function buildDeleteMenuItem(selectedEntries, capabilities, actions) {
    if (capabilities.canTrash) {
        return {
            actionId: `${PLUGIN_ID_PREFIX}:menu-delete`,
            danger: true,
            disabled: selectedEntries.length === 0,
            icon: "trash",
            label: "Trash",
            onSelect: () => actions.trashEntries(selectedEntries),
            shortLabel: "Trash",
            shortcut: "Delete",
        };
    }
    const canDelete =
        selectedEntries.length > 0 &&
        (capabilities.canDeleteNonNom ||
            selectedEntries.every((item) => !item.isDir && Boolean(item.documentId)));
    return {
        actionId: `${PLUGIN_ID_PREFIX}:menu-delete`,
        danger: true,
        disabled: !canDelete,
        icon: "trash",
        label: "Delete...",
        onSelect: () => actions.deleteEntriesPermanently(selectedEntries),
        shortLabel: "Delete",
        shortcut: "Shift+Delete",
    };
}

/**
 * Builds the shared Rename, Copy, Cut, optional Paste into folder, and Copy path items.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Right-clicked file or folder entry.
 * @param {EntryMenuOptions} options Entry menu options.
 * @param {{ canCopySelection: boolean, canCutOrMoveSelection: boolean }} flags Selection capability gates.
 * @returns {Array<ContextMenuItem>}
 */
function buildEditClipboardItems(entry, options, flags) {
    const { actions, canPaste, capabilities, clipboard, selectedEntries } = options;
    const renameTargets = resolveMultiActionTargets(entry, selectedEntries);
    const isMultiRename = renameTargets.length > 1;
    /** @type {Array<ContextMenuItem>} */
    const items = [
        { type: "separator" },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-rename`,
            disabled: !capabilities.canWrite || (isMultiRename && typeof actions.renameEntries !== "function"),
            icon: "edit",
            label: "Rename...",
            onSelect: () => (isMultiRename ? actions.renameEntries?.(renameTargets) : actions.renameEntry(entry)),
            shortLabel: "Rename",
            shortcut: "F2",
        },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-copy`,
            disabled: !flags.canCopySelection,
            icon: "copy",
            label: "Copy",
            onSelect: () => actions.copyToClipboard(selectedEntries),
            shortLabel: "Copy",
            shortcut: "Ctrl+C",
        },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-cut`,
            disabled: !flags.canCutOrMoveSelection,
            icon: "cut",
            label: "Cut",
            onSelect: () => actions.cutToClipboard(selectedEntries),
            shortLabel: "Cut",
            shortcut: "Ctrl+X",
        },
    ];
    if (entry.isDir) {
        const pasteAllowed = canExecutePaste(canPaste, clipboard, capabilities, capabilities.canWrite);
        items.push({
            actionId: `${PLUGIN_ID_PREFIX}:menu-paste-into`,
            disabled: !pasteAllowed,
            icon: "paste",
            label: "Paste into folder",
            onSelect: () => actions.pasteIntoFolder(entry.path),
            shortLabel: "Paste here",
        });
    }
    items.push(buildCopyPathItem(entry, selectedEntries, actions));
    return items;
}

/**
 * Builds the file context menu matching Folio screenshot `10-48-44`.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry File entry.
 * @param {EntryMenuOptions} options Menu options.
 * @returns {Array<ContextMenuItem>}
 */
function buildFileEntryMenu(entry, options) {
    const { actions, capabilities, openWithApps, selectedEntries } = options;
    const orderedApps = orderOpenWithAppsDefaultFirst(openWithApps);
    const defaultApp = orderedApps.find((app) => app.isDefault) ?? orderedApps[0] ?? null;
    const isVaultMode = capabilities.mode === "vault";
    const useFileHandling = options.useFileHandling === true || isVaultMode;
    const openLabel = useFileHandling
        ? "Open"
        : defaultApp
          ? `Open with ${defaultApp.name}`
          : "Open externally";
    const openWithDisabled = capabilities.mode === "system" && !capabilities.canOpenWith;
    const openDisabled = !useFileHandling && openWithDisabled;
    const flags = resolveSelectionCapabilities(entry, selectedEntries, capabilities);

    /** @type {Array<ContextMenuItem>} */
    const items = [
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-open`,
            disabled: openDisabled,
            icon: useFileHandling ? "file-text" : "external-link",
            label: openLabel,
            onSelect: () => actions.openEntry(entry, useFileHandling ? null : (defaultApp?.id ?? null)),
            shortLabel: "Open",
            shortcut: "↵",
        },
    ];
    if (useFileHandling && capabilities.canOpenExternally && typeof actions.openEntryExternally === "function") {
        items.push({
            actionId: `${PLUGIN_ID_PREFIX}:menu-open-externally`,
            icon: "external-link",
            label: "Open externally",
            onSelect: () => actions.openEntryExternally(entry),
            shortLabel: "External",
        });
    }
    if (!isVaultMode && orderedApps.length > 0) {
        /** @type {ContextMenuItem} */
        const openWithSubmenu = {
            actionId: `${PLUGIN_ID_PREFIX}:menu-open-with`,
            children: orderedApps.map((app) => ({
                disabled: openWithDisabled,
                icon: "external-link",
                label: app.isDefault ? `${app.name} (default)` : app.name,
                onSelect: () => actions.openEntry(entry, app.id),
                shortLabel: app.name,
            })),
            disabled: openWithDisabled,
            icon: "external-link",
            label: "Open with",
            shortLabel: "Open with",
        };
        const hasDetailsOpener = typeof actions.openDetailsInspector === "function";
        registerSubmenuOverflowTail(openWithSubmenu, {
            actionId: `${PLUGIN_ID_PREFIX}:menu-open-with-more`,
            disabled: !hasDetailsOpener,
            icon: "panel-right",
            label: "More apps in Details...",
            onSelect: hasDetailsOpener ? () => actions.openDetailsInspector?.() : undefined,
            shortLabel: "More apps",
        });
        items.push(openWithSubmenu);
    }
    items.push(
        ...buildRevealContainingFolderItems(entry, options),
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-preview`,
            icon: "eye",
            label: "Preview",
            onSelect: () => actions.previewEntry(entry),
            shortLabel: "Preview",
            shortcut: "Space",
        },
        ...buildEditClipboardItems(entry, options, flags),
        ...buildArchiveAndRevealItems(entry, options)
    );
    return items;
}

/**
 * Builds the folder context menu matching Folio (`Open folder`, `Open in new window`, `Preview`, `Pin`, etc.).
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Folder entry.
 * @param {EntryMenuOptions} options Menu options.
 * @returns {Array<ContextMenuItem>}
 */
function buildFolderEntryMenu(entry, options) {
    const { actions, capabilities, isPinned, selectedEntries } = options;
    const flags = resolveSelectionCapabilities(entry, selectedEntries, capabilities);
    return [
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-open-folder`,
            icon: "folder-open",
            label: "Open folder",
            onSelect: () => actions.openEntry(entry, null),
            shortLabel: "Open",
            shortcut: "↵",
        },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-new-window`,
            icon: "plus",
            label: "Open in new window",
            onSelect: () => actions.openInNewWindow(entry.path),
            shortLabel: "New window",
        },
        ...buildRevealContainingFolderItems(entry, options),
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-preview`,
            icon: "eye",
            label: "Preview",
            onSelect: () => actions.previewEntry(entry),
            shortLabel: "Preview",
            shortcut: "Space",
        },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-toggle-pin`,
            icon: "pin",
            label: isPinned ? "Unpin" : "Pin",
            onSelect: () => actions.togglePin(entry.path),
            shortLabel: isPinned ? "Unpin" : "Pin",
            shortcut: "Ctrl+P",
        },
        ...buildEditClipboardItems(entry, options, flags),
        ...buildArchiveAndRevealItems(entry, options),
    ];
}

/**
 * Builds the optional search/recents "Open containing folder" menu item.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Right-clicked file or folder entry.
 * @param {EntryMenuOptions} options Entry menu options.
 * @returns {Array<ContextMenuItem>}
 */
function buildRevealContainingFolderItems(entry, options) {
    const { actions, capabilities, showRevealContainingFolder } = options;
    if (
        showRevealContainingFolder !== true ||
        typeof actions.openContainingFolder !== "function" ||
        (entry.trashId !== null && entry.trashId !== undefined)
    ) {
        return [];
    }
    const pathMode = resolvePlacePathMode(entry.path, capabilities, undefined);
    if (getParentPath(entry.path, pathMode) === null) {
        return [];
    }
    return [
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-open-containing`,
            icon: "folder-open",
            label: "Open containing folder",
            onSelect: () => actions.openContainingFolder?.(entry),
            shortLabel: "Containing",
        },
    ];
}

/**
 * Builds the optional Rename, Unpin/Hide, and Trash management items for a sidebar place menu.
 * @param {SystemPlaceEntry} place Sidebar place descriptor.
 * @param {SidebarPlaceMenuOptions} options Place menu state.
 * @returns {Array<ContextMenuItem>}
 */
function buildSidebarManagementItems(place, options) {
    const { actions, canTrash, canWrite, capabilities, isHome, isPinned, mode } = options;
    const pathMode = resolvePlacePathMode(place.path, capabilities, mode);
    const hasParent = getParentPath(place.path, pathMode) !== null;
    const isMutablePlace = !isHome && place.kind !== "drive" && place.kind !== "mount" && hasParent;
    /** @type {Array<ContextMenuItem>} */
    const managementItems = [];
    if (isMutablePlace && canWrite) {
        managementItems.push({
            actionId: `${PLUGIN_ID_PREFIX}:menu-rename`,
            icon: "edit",
            label: "Rename...",
            onSelect: () => actions.renamePlace(place),
            shortLabel: "Rename",
        });
    }
    if (isPinned) {
        managementItems.push({
            actionId: `${PLUGIN_ID_PREFIX}:menu-toggle-pin`,
            icon: "pin",
            label: "Unpin",
            onSelect: () => actions.togglePin(place.path),
            shortLabel: "Unpin",
        });
    } else if (!isHome) {
        managementItems.push({
            actionId: `${PLUGIN_ID_PREFIX}:menu-hide-place`,
            icon: "eye-off",
            label: "Hide",
            onSelect: () => actions.hidePlace(place.path),
            shortLabel: "Hide",
        });
    }
    if (isMutablePlace && canTrash) {
        if (managementItems.length > 0) {
            managementItems.push({ type: "separator" });
        }
        managementItems.push({
            actionId: `${PLUGIN_ID_PREFIX}:menu-delete`,
            danger: true,
            icon: "trash",
            label: "Trash",
            onSelect: () => actions.trashPlace(place),
            shortLabel: "Trash",
        });
    }
    return managementItems;
}

/**
 * Builds the Trash view entry menu matching Folio screenshot `10-49-02`.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Trashed entry.
 * @param {EntryMenuOptions} options Menu options.
 * @returns {Array<ContextMenuItem>}
 */
function buildTrashEntryMenu(entry, options) {
    const { actions, capabilities, selectedEntries } = options;
    return [
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-restore`,
            disabled: !capabilities.canTrash || selectedEntries.length === 0,
            icon: "restore",
            label: "Restore",
            onSelect: () => actions.restoreTrashEntries(selectedEntries),
            shortLabel: "Restore",
        },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-empty-trash`,
            disabled: !capabilities.canTrash,
            icon: "trash",
            label: "Empty Trash...",
            onSelect: () => actions.emptyTrash(),
            shortLabel: "Empty Trash",
        },
        { type: "separator" },
        {
            actionId: `${PLUGIN_ID_PREFIX}:menu-preview`,
            icon: "eye",
            label: "Preview",
            onSelect: () => actions.previewEntry(entry),
            shortLabel: "Preview",
            shortcut: "Space",
        },
        { type: "separator" },
        buildCopyPathItem(entry, selectedEntries, actions),
    ];
}

/**
 * Evaluates whether Paste / Paste into folder is permitted given clipboard mode, folder entries, and capabilities.
 * @param {boolean | undefined} canPaste Explicit caller paste flag.
 * @param {ClipboardMenuState | undefined} clipboard Optional active clipboard snapshot.
 * @param {import("./fs_adapter.js").ExplorerCapabilities | undefined} capabilities Optional adapter capabilities.
 * @param {boolean} fallbackCanWrite Fallback write flag when `capabilities` is omitted.
 * @returns {boolean}
 */
function canExecutePaste(canPaste, clipboard, capabilities, fallbackCanWrite) {
    if (canPaste === false) {
        return false;
    }
    if (clipboard) {
        if (!Array.isArray(clipboard.entries) || clipboard.entries.length === 0) {
            return false;
        }
        const hasFolders = clipboard.entries.some((item) => Boolean(item?.isDir));
        if (clipboard.mode === "cut") {
            const canWrite = capabilities ? capabilities.canWrite : fallbackCanWrite;
            if (!canWrite) {
                return false;
            }
            return !hasFolders || !capabilities || capabilities.canMoveFolder;
        }
        if (capabilities) {
            return capabilities.canCopy && (!hasFolders || supportsFolderCopy(capabilities));
        }
        return Boolean(canPaste && fallbackCanWrite);
    }
    if (!canPaste) {
        return false;
    }
    return capabilities ? Boolean(capabilities.canWrite || capabilities.canCopy) : Boolean(fallbackCanWrite);
}

/**
 * Deeply freezes one keyboard shortcut descriptor item.
 * @param {{ description: string, keys: ReadonlyArray<string>, note?: string }} item Raw shortcut item.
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

/**
 * Returns `openWithApps` with default app(s) ordered first while preserving relative order otherwise.
 * @param {ReadonlyArray<SystemAppInfo>} openWithApps Raw OS applications list.
 * @returns {Array<SystemAppInfo>}
 */
function orderOpenWithAppsDefaultFirst(openWithApps) {
    if (!Array.isArray(openWithApps) || openWithApps.length <= 1) {
        return Array.isArray(openWithApps) ? [...openWithApps] : [];
    }
    /** @type {Array<SystemAppInfo>} */
    const defaults = [];
    /** @type {Array<SystemAppInfo>} */
    const others = [];
    for (const app of openWithApps) {
        if (!app || typeof app !== "object") {
            continue;
        }
        if (app.isDefault) {
            defaults.push(app);
        } else {
            others.push(app);
        }
    }
    return [...defaults, ...others];
}

/**
 * Resolves the effective target list for multi-entry menu actions (`Rename...`, `Copy paths`),
 * using `selectedEntries` when it contains more than one entry including `entry`, otherwise `[entry]`.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Right-clicked entry.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} selectedEntries Active selection.
 * @returns {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>}
 */
function resolveMultiActionTargets(entry, selectedEntries) {
    const includesEntry =
        selectedEntries.length > 1 &&
        selectedEntries.some(
            (item) => item === entry || (typeof item?.path === "string" && item.path === entry.path)
        );
    return includesEntry ? selectedEntries : [entry];
}

/**
 * Resolves the path mode (`"system"` or `"vault"`) used to detect root paths in sidebar place menus.
 * @param {string} placePath Sidebar place path.
 * @param {import("./fs_adapter.js").ExplorerCapabilities | undefined} capabilities Optional capabilities.
 * @param {"system" | "vault" | undefined} mode Optional explicit mode override.
 * @returns {"system" | "vault"}
 */
function resolvePlacePathMode(placePath, capabilities, mode) {
    if (capabilities?.mode === "system" || capabilities?.mode === "vault") {
        return capabilities.mode;
    }
    if (mode === "system" || mode === "vault") {
        return mode;
    }
    if (typeof placePath === "string" && (placePath.startsWith("/") || WINDOWS_DRIVE_PREFIX_PATTERN.test(placePath))) {
        return "system";
    }
    return "vault";
}

/**
 * Resolves copy and cut/move capability gates for single or mixed file+folder selections.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Right-clicked entry.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} selectedEntries Selected entries.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active adapter capabilities.
 * @returns {{ canCopySelection: boolean, canCutOrMoveSelection: boolean }}
 */
function resolveSelectionCapabilities(entry, selectedEntries, capabilities) {
    const hasSelection = selectedEntries.length > 0;
    const hasSelectedFolders = entry.isDir || selectedEntries.some((item) => Boolean(item?.isDir));
    return {
        canCopySelection:
            hasSelection && capabilities.canCopy && (!hasSelectedFolders || supportsFolderCopy(capabilities)),
        canCutOrMoveSelection:
            hasSelection && capabilities.canWrite && (!hasSelectedFolders || capabilities.canMoveFolder),
    };
}

/**
 * Returns true when `capabilities` supports copying folders.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active adapter capabilities.
 * @returns {boolean}
 */
function supportsFolderCopy(capabilities) {
    return typeof capabilities.canCopyFolder === "boolean"
        ? capabilities.canCopyFolder
        : capabilities.mode !== "vault";
}

/**
 * @typedef {{
 *   entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   mode: "copy" | "cut",
 * }} ClipboardMenuState
 */

/**
 * @typedef {{
 *   compressEntries: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   copyPath: (entryOrEntries: import("./fs_adapter.js").ExplorerEntry | ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   copyToClipboard: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   createFile: () => void,
 *   createFolder: () => void,
 *   cutToClipboard: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   deleteEntriesPermanently: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   emptyTrash: () => void,
 *   hidePlace: (path: string) => void,
 *   openContainingFolder?: (entry: import("./fs_adapter.js").ExplorerEntry) => void,
 *   openDetailsInspector?: () => void,
 *   openEntry: (entry: import("./fs_adapter.js").ExplorerEntry, appId: string | null) => void,
 *   openEntryExternally?: (entry: import("./fs_adapter.js").ExplorerEntry) => void,
 *   openInNewWindow: (path?: string | null) => void,
 *   openTerminal: (path: string) => void,
 *   paste: () => void,
 *   pasteIntoFolder: (targetDir: string) => void,
 *   previewEntry: (entry: import("./fs_adapter.js").ExplorerEntry) => void,
 *   refreshPane: () => void,
 *   renameEntries?: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   renameEntry: (entry: import("./fs_adapter.js").ExplorerEntry) => void,
 *   renamePlace: (place: SystemPlaceEntry) => void,
 *   restoreTrashEntries: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   revealInExplorer: (entry: import("./fs_adapter.js").ExplorerEntry) => void,
 *   toggleExecutable: (entry: import("./fs_adapter.js").ExplorerEntry) => void,
 *   togglePin: (path: string) => void,
 *   toggleShowHidden: () => void,
 *   trashEntries: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   trashPlace: (place: SystemPlaceEntry) => void,
 * }} MenuActionHandlers
 */

/**
 * @typedef {{
 *   actions: MenuActionHandlers,
 *   canPaste?: boolean,
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   clipboard?: ClipboardMenuState,
 *   isPinned: boolean,
 *   isTrashView: boolean,
 *   openWithApps: ReadonlyArray<SystemAppInfo>,
 *   selectedEntries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   showRevealContainingFolder?: boolean,
 *   useFileHandling?: boolean,
 * }} EntryMenuOptions
 */

/**
 * @typedef {{
 *   actions: MenuActionHandlers,
 *   canTrash: boolean,
 *   canWrite: boolean,
 *   capabilities?: import("./fs_adapter.js").ExplorerCapabilities,
 *   isHome: boolean,
 *   isPinned: boolean,
 *   mode?: "system" | "vault",
 * }} SidebarPlaceMenuOptions
 */
