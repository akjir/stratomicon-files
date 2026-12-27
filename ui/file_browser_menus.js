// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Context menu item builders and Folio/Norton Commander keyboard shortcut catalog
 * for `stratomicon-files`.
 */

import { getParentPath } from "./file_browser_paths.js";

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
                { description: "Switch active split pane", keys: ["Tab", "/", "Shift", "Tab"] },
                { description: "Next or previous tab", keys: ["Ctrl", "Tab", "/", "Ctrl", "Shift", "Tab"] },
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
                { description: "Copy / move to opposite pane", keys: ["F5", "/", "F6"] },
                { description: "Copy selected path(s) as text", keys: ["Ctrl", "Shift", "C"] },
                { description: "Rename", keys: ["F2"] },
                { description: "Duplicate", keys: ["Ctrl", "Shift", "D"] },
                { description: "New folder", keys: ["Ctrl", "Shift", "N", "/", "F7"] },
                { description: "New file", keys: ["Ctrl", "Alt", "N"] },
                { description: "Preview the selected file", keys: ["Space"] },
                { description: "Move to Trash", keys: ["Delete", "/", "F8"] },
                { description: "Delete permanently (asks first)", keys: ["Shift", "Delete"] },
                { description: "Undo / redo", keys: ["Ctrl", "Z", "/", "Ctrl", "Shift", "Z"] },
                { description: "Pin or unpin the folder", keys: ["Ctrl", "P"] },
                { description: "Open terminal here", keys: ["Ctrl", "Shift", "↵"] },
                { description: "Stop active search or edit", keys: ["Escape"] },
            ],
            title: "FILES",
        },
        {
            items: [
                { description: "Toggle vertical dual-pane split", keys: ["Ctrl", "\\"] },
                { description: "New tab / close tab", keys: ["Ctrl", "T", "/", "Ctrl", "W"] },
                { description: "Cycle list, grid, and columns view", keys: ["Ctrl", "1", "/", "2", "/", "3"] },
                { description: "Toggle hidden files", keys: ["Ctrl", "H"] },
                { description: "Refresh current pane", keys: ["Ctrl", "R"] },
                { description: "Keyboard shortcuts", keys: ["?"] },
            ],
            title: "VIEW",
        },
    ].map(freezeShortcutSection)
);
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:/;

/**
 * Builds the context menu when right-clicking empty space inside a directory pane.
 * @param {{
 *   actions: MenuActionHandlers,
 *   canOpenTerminal?: boolean,
 *   canPaste?: boolean,
 *   canWrite: boolean,
 *   capabilities?: import("./fs_adapter.js").ExplorerCapabilities,
 *   clipboard?: ClipboardMenuState,
 *   currentDirPath?: string | null,
 *   isSplit: boolean,
 *   paneId: ViewportPaneId,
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
        isSplit,
        paneId,
        showHidden,
    } = options;
    const hasDirTarget = typeof currentDirPath === "string";
    const canMutateDir = canWrite && hasDirTarget;
    const pasteAllowed = hasDirTarget && canExecutePaste(canPaste, clipboard, capabilities, canWrite);
    /** @type {Array<ContextMenuItem>} */
    const items = [
        {
            disabled: !canMutateDir,
            icon: "folder-plus",
            label: "New folder",
            onSelect: () => actions.createFolder(paneId),
            shortcut: "Ctrl+Shift+N",
        },
        {
            disabled: !canMutateDir,
            icon: "file-plus",
            label: "New file",
            onSelect: () => actions.createFile(paneId),
            shortcut: "Ctrl+Alt+N",
        },
        {
            disabled: !pasteAllowed,
            icon: "paste",
            label: "Paste",
            onSelect: () => actions.paste(paneId),
            shortcut: "Ctrl+V",
        },
    ];
    if (canOpenTerminal && hasDirTarget && currentDirPath.length > 0) {
        items.push(
            { type: "separator" },
            {
                icon: "terminal",
                label: "Open terminal here",
                onSelect: () => actions.openTerminal(currentDirPath),
                shortcut: "Ctrl+Shift+↵",
            }
        );
    }
    items.push(
        { type: "separator" },
        {
            icon: "split-vertical",
            label: isSplit ? "Close split pane" : "Split right",
            onSelect: () => actions.toggleSplit(),
            shortcut: "Ctrl+\\",
        },
        {
            checked: showHidden,
            label: "Show hidden files",
            onSelect: () => actions.toggleShowHidden(),
        },
        {
            icon: "refresh",
            label: "Refresh",
            onSelect: () => actions.refreshPane(paneId),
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
 * Builds the sidebar place context menu matching Folio screenshot `10-49-09` (`Rename...`, `Hide`, `Trash`).
 * @param {SystemPlaceEntry} place Sidebar place descriptor.
 * @param {SidebarPlaceMenuOptions} options Place menu state.
 * @returns {Array<ContextMenuItem>}
 */
export function buildSidebarPlaceContextMenu(place, options) {
    const { actions } = options;
    /** @type {Array<ContextMenuItem>} */
    const items = [
        {
            label: "Open in new tab",
            onSelect: () => actions.openInNewTab(place.path),
        },
        {
            label: "Open in opposite pane",
            onSelect: () => actions.openInOppositePane(place.path),
        },
    ];
    const managementItems = buildSidebarManagementItems(place, options);
    if (managementItems.length > 0) {
        items.push({ type: "separator" }, ...managementItems);
    }
    return items;
}

/**
 * Builds the Shell Titlebar tab context menu supporting split, cross-pane move, and close actions.
 * @param {ViewportPaneId} paneId Owning pane identifier.
 * @param {string} tabId Target tab identifier.
 * @param {{
 *   actions: MenuActionHandlers,
 *   isSplit: boolean,
 *   tabCount: number,
 * }} options Tab state and handlers.
 * @returns {Array<ContextMenuItem>}
 */
export function buildTabContextMenu(paneId, tabId, options) {
    const { actions, isSplit, tabCount } = options;
    /** @type {Array<ContextMenuItem>} */
    const items = [
        {
            label: "New tab",
            onSelect: () => actions.newTab(paneId),
            shortcut: "Ctrl+T",
        },
        { type: "separator" },
    ];
    if (!isSplit) {
        items.push({
            icon: "split-vertical",
            label: "Split right",
            onSelect: () => actions.splitFromTab(paneId, tabId),
            shortcut: "Ctrl+\\",
        });
    } else {
        const targetPane = paneId === "left" ? "right" : "left";
        items.push(
            {
                label: targetPane === "right" ? "Move to right pane" : "Move to left pane",
                onSelect: () => actions.moveTabToPane(paneId, tabId, targetPane),
            },
            {
                label: "Close pane",
                onSelect: () => actions.closeSplitPane(paneId),
            }
        );
    }
    items.push(
        { type: "separator" },
        {
            label: "Close tab",
            onSelect: () => actions.closeTab(paneId, tabId),
            shortcut: "Ctrl+W",
        },
        {
            disabled: tabCount <= 1,
            label: "Close other tabs",
            onSelect: () => actions.closeOtherTabs(paneId, tabId),
        }
    );
    return items;
}

/**
 * Builds the trailing Compress, platform-specific executable/terminal, Reveal, and Trash/Delete items.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Right-clicked file or folder entry.
 * @param {EntryMenuOptions} options Entry menu options.
 * @returns {Array<ContextMenuItem>}
 */
function buildArchiveAndRevealItems(entry, options) {
    const { actions, capabilities, paneId, selectedEntries } = options;
    /** @type {Array<ContextMenuItem>} */
    const items = [
        { type: "separator" },
        {
            disabled: !capabilities.canCompress || selectedEntries.length === 0,
            label: "Compress",
            onSelect: () => actions.compressEntries(paneId, selectedEntries),
        },
    ];
    if (entry.isDir) {
        items.push({
            disabled: !capabilities.canOpenTerminal,
            label: "Open terminal here",
            onSelect: () => actions.openTerminal(entry.path),
            shortcut: "Ctrl+Shift+↵",
        });
    } else if (capabilities.platform === "linux") {
        items.push({
            checked: entry.isExecutable,
            disabled: !capabilities.canChmod || entry.isSymlink,
            label: entry.isExecutable ? "Remove executable" : "Make executable",
            onSelect: () => actions.toggleExecutable(paneId, entry),
        });
    }
    if (capabilities.canReveal) {
        items.push({
            label: "Reveal in system explorer",
            onSelect: () => actions.revealInExplorer(entry),
        });
    }
    items.push({ type: "separator" }, buildDeleteMenuItem(paneId, selectedEntries, capabilities, actions));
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
    const includesEntry =
        selectedEntries.length > 1 &&
        selectedEntries.some(
            (item) => item === entry || (typeof item?.path === "string" && item.path === entry.path)
        );
    const copyTargets = includesEntry ? selectedEntries : [entry];
    return {
        label: copyTargets.length > 1 ? "Copy paths" : "Copy path",
        onSelect: () => actions.copyPath(copyTargets.length > 1 ? copyTargets : entry),
        shortcut: "Ctrl+Shift+C",
    };
}

/**
 * Chooses Trash vs Permanent Delete item depending on active host capabilities.
 * @param {ViewportPaneId} paneId Owning pane ID.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} selectedEntries Selected entries.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active adapter capabilities.
 * @param {MenuActionHandlers} actions Menu action handlers.
 * @returns {ContextMenuItem}
 */
function buildDeleteMenuItem(paneId, selectedEntries, capabilities, actions) {
    if (capabilities.canTrash) {
        return {
            danger: true,
            disabled: selectedEntries.length === 0,
            label: "Trash",
            onSelect: () => actions.trashEntries(paneId, selectedEntries),
            shortcut: "Delete",
        };
    }
    const canDelete =
        selectedEntries.length > 0 &&
        (capabilities.canDeleteNonNom ||
            selectedEntries.every((item) => !item.isDir && Boolean(item.documentId)));
    return {
        danger: true,
        disabled: !canDelete,
        label: "Delete...",
        onSelect: () => actions.deleteEntriesPermanently(paneId, selectedEntries),
        shortcut: "Shift+Delete",
    };
}

/**
 * Builds the shared Rename, Duplicate, Copy, Cut, optional Paste into folder, and Copy path items.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Right-clicked file or folder entry.
 * @param {EntryMenuOptions} options Entry menu options.
 * @param {{ canCopySelection: boolean, canCutOrMoveSelection: boolean }} flags Selection capability gates.
 * @returns {Array<ContextMenuItem>}
 */
function buildEditClipboardItems(entry, options, flags) {
    const { actions, canPaste, capabilities, clipboard, paneId, selectedEntries } = options;
    /** @type {Array<ContextMenuItem>} */
    const items = [
        { type: "separator" },
        {
            disabled: !capabilities.canWrite || selectedEntries.length > 1,
            label: "Rename...",
            onSelect: () => actions.renameEntry(paneId, entry),
            shortcut: "F2",
        },
        {
            disabled: !flags.canCopySelection,
            label: "Duplicate",
            onSelect: () => actions.duplicateEntries(paneId, selectedEntries),
            shortcut: "Ctrl+Shift+D",
        },
        {
            disabled: !flags.canCopySelection,
            label: "Copy",
            onSelect: () => actions.copyToClipboard(selectedEntries),
            shortcut: "Ctrl+C",
        },
        {
            disabled: !flags.canCutOrMoveSelection,
            label: "Cut",
            onSelect: () => actions.cutToClipboard(selectedEntries),
            shortcut: "Ctrl+X",
        },
    ];
    if (entry.isDir) {
        const pasteAllowed = canExecutePaste(canPaste, clipboard, capabilities, capabilities.canWrite);
        items.push({
            disabled: !pasteAllowed,
            label: "Paste into folder",
            onSelect: () => actions.pasteIntoFolder(paneId, entry.path),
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
    const { actions, capabilities, openWithApps, paneId, selectedEntries } = options;
    const defaultApp = openWithApps.find((app) => app.isDefault) ?? openWithApps[0] ?? null;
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
            disabled: openDisabled,
            label: openLabel,
            onSelect: () => actions.openEntry(paneId, entry, useFileHandling ? null : (defaultApp?.id ?? null)),
            shortcut: "↵",
        },
    ];
    if (useFileHandling && capabilities.canOpenExternally && typeof actions.openEntryExternally === "function") {
        items.push({
            icon: "external",
            label: "Open externally",
            onSelect: () => actions.openEntryExternally(entry),
        });
    }
    if (!isVaultMode && openWithApps.length > 0) {
        items.push({
            children: openWithApps.map((app) => ({
                disabled: openWithDisabled,
                label: app.isDefault ? `${app.name} (default)` : app.name,
                onSelect: () => actions.openEntry(paneId, entry, app.id),
            })),
            disabled: openWithDisabled,
            label: "Open with",
        });
    }
    items.push(
        ...buildRevealContainingFolderItems(entry, options),
        {
            label: "Preview",
            onSelect: () => actions.previewEntry(paneId, entry),
            shortcut: "Space",
        },
        ...buildEditClipboardItems(entry, options, flags),
        ...buildSplitTransferItems(options, flags),
        ...buildArchiveAndRevealItems(entry, options)
    );
    return items;
}

/**
 * Builds the folder context menu matching Folio screenshot `10-48-15`.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Folder entry.
 * @param {EntryMenuOptions} options Menu options.
 * @returns {Array<ContextMenuItem>}
 */
function buildFolderEntryMenu(entry, options) {
    const { actions, capabilities, isPinned, isSplit, paneId, selectedEntries } = options;
    const flags = resolveSelectionCapabilities(entry, selectedEntries, capabilities);
    return [
        {
            label: "Open folder",
            onSelect: () => actions.openEntry(paneId, entry, null),
            shortcut: "↵",
        },
        {
            label: "Open in new tab",
            onSelect: () => actions.openInNewTab(entry.path),
        },
        {
            label: isSplit ? "Open in opposite pane" : "Open to the right",
            onSelect: () => actions.openInOppositePane(entry.path),
        },
        ...buildRevealContainingFolderItems(entry, options),
        {
            label: "Preview",
            onSelect: () => actions.previewEntry(paneId, entry),
            shortcut: "Space",
        },
        {
            label: isPinned ? "Unpin" : "Pin",
            onSelect: () => actions.togglePin(entry.path),
            shortcut: "Ctrl+P",
        },
        ...buildEditClipboardItems(entry, options, flags),
        ...buildSplitTransferItems(options, flags),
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
    const { actions, capabilities, paneId, showRevealContainingFolder } = options;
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
            label: "Open containing folder",
            onSelect: () => actions.openContainingFolder?.(paneId, entry),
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
        managementItems.push({ label: "Rename...", onSelect: () => actions.renamePlace(place) });
    }
    if (isPinned) {
        managementItems.push({ label: "Unpin", onSelect: () => actions.togglePin(place.path) });
    } else if (!isHome) {
        managementItems.push({ label: "Hide", onSelect: () => actions.hidePlace(place.path) });
    }
    if (isMutablePlace && canTrash) {
        if (managementItems.length > 0) {
            managementItems.push({ type: "separator" });
        }
        managementItems.push({ danger: true, label: "Trash", onSelect: () => actions.trashPlace(place) });
    }
    return managementItems;
}

/**
 * Builds Norton Commander split-pane transfer items (`F5` / `F6`) when dual-pane split is open.
 * @param {EntryMenuOptions} options Entry menu options.
 * @param {{ canCopySelection: boolean, canCutOrMoveSelection: boolean }} flags Selection capability gates.
 * @returns {Array<ContextMenuItem>}
 */
function buildSplitTransferItems(options, flags) {
    const { actions, isSplit, paneId } = options;
    if (!isSplit) {
        return [];
    }
    return [
        { type: "separator" },
        {
            disabled: !flags.canCopySelection,
            label: "Copy to opposite pane",
            onSelect: () => actions.copyToOppositePane(paneId),
            shortcut: "F5",
        },
        {
            disabled: !flags.canCutOrMoveSelection,
            label: "Move to opposite pane",
            onSelect: () => actions.moveToOppositePane(paneId),
            shortcut: "F6",
        },
    ];
}

/**
 * Builds the Trash view entry menu matching Folio screenshot `10-49-02`.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Trashed entry.
 * @param {EntryMenuOptions} options Menu options.
 * @returns {Array<ContextMenuItem>}
 */
function buildTrashEntryMenu(entry, options) {
    const { actions, capabilities, paneId, selectedEntries } = options;
    return [
        {
            disabled: !capabilities.canTrash || selectedEntries.length === 0,
            label: "Restore",
            onSelect: () => actions.restoreTrashEntries(paneId, selectedEntries),
        },
        {
            disabled: !capabilities.canTrash,
            label: "Empty Trash...",
            onSelect: () => actions.emptyTrash(paneId),
        },
        { type: "separator" },
        {
            label: "Preview",
            onSelect: () => actions.previewEntry(paneId, entry),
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
            return capabilities.canCopy && !(hasFolders && capabilities.mode === "vault");
        }
        return Boolean(canPaste && fallbackCanWrite);
    }
    if (!canPaste) {
        return false;
    }
    return capabilities ? capabilities.canWrite : Boolean(fallbackCanWrite);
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
 * Resolves copy/duplicate and cut/move capability gates for single or mixed file+folder selections.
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
            hasSelection && capabilities.canCopy && !(hasSelectedFolders && capabilities.mode === "vault"),
        canCutOrMoveSelection:
            hasSelection && capabilities.canWrite && (!hasSelectedFolders || capabilities.canMoveFolder),
    };
}

/**
 * @typedef {{
 *   entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   mode: "copy" | "cut",
 * }} ClipboardMenuState
 */

/**
 * @typedef {{
 *   closeOtherTabs: (paneId: ViewportPaneId, tabId: string) => void,
 *   closeSplitPane: (paneId: ViewportPaneId) => void,
 *   closeTab: (paneId: ViewportPaneId, tabId: string) => void,
 *   compressEntries: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   copyPath: (entryOrEntries: import("./fs_adapter.js").ExplorerEntry | ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   copyToClipboard: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   copyToOppositePane: (paneId: ViewportPaneId) => void,
 *   createFile: (paneId: ViewportPaneId) => void,
 *   createFolder: (paneId: ViewportPaneId) => void,
 *   cutToClipboard: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   deleteEntriesPermanently: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   duplicateEntries: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   emptyTrash: (paneId: ViewportPaneId) => void,
 *   hidePlace: (path: string) => void,
 *   moveTabToPane: (sourcePaneId: ViewportPaneId, tabId: string, targetPaneId: ViewportPaneId) => void,
 *   moveToOppositePane: (paneId: ViewportPaneId) => void,
 *   newTab: (paneId: ViewportPaneId) => void,
 *   openContainingFolder?: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry) => void,
 *   openEntry: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry, appId: string | null) => void,
 *   openEntryExternally?: (entry: import("./fs_adapter.js").ExplorerEntry) => void,
 *   openInNewTab: (path: string) => void,
 *   openInOppositePane: (path: string) => void,
 *   openTerminal: (path: string) => void,
 *   paste: (paneId: ViewportPaneId) => void,
 *   pasteIntoFolder: (paneId: ViewportPaneId, targetDir: string) => void,
 *   previewEntry: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry) => void,
 *   refreshPane: (paneId: ViewportPaneId) => void,
 *   renameEntry: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry) => void,
 *   renamePlace: (place: SystemPlaceEntry) => void,
 *   restoreTrashEntries: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   revealInExplorer: (entry: import("./fs_adapter.js").ExplorerEntry) => void,
 *   splitFromTab: (paneId: ViewportPaneId, tabId: string) => void,
 *   toggleExecutable: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry) => void,
 *   togglePin: (path: string) => void,
 *   toggleShowHidden: () => void,
 *   toggleSplit: () => void,
 *   trashEntries: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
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
 *   isSplit: boolean,
 *   isTrashView: boolean,
 *   openWithApps: ReadonlyArray<SystemAppInfo>,
 *   paneId: ViewportPaneId,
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
