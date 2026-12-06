// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Context menu item builders and Folio/Norton Commander keyboard shortcut catalog
 * for `stratomicon-files`.
 */

/**
 * Builds the context menu when right-clicking empty space inside a directory pane.
 * @param {{
 *   actions: MenuActionHandlers,
 *   canOpenTerminal?: boolean,
 *   canPaste: boolean,
 *   canWrite: boolean,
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
        currentDirPath = null,
        isSplit,
        paneId,
        showHidden,
    } = options;
    const canMutateDir = canWrite && typeof currentDirPath === "string";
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
        },
        {
            disabled: !canPaste || !canMutateDir,
            icon: "paste",
            label: "Paste",
            onSelect: () => actions.paste(paneId),
            shortcut: "Ctrl+V",
        },
    ];
    if (canOpenTerminal && typeof currentDirPath === "string" && currentDirPath.length > 0) {
        items.push(
            { type: "separator" },
            {
                icon: "terminal",
                label: "Open terminal here",
                onSelect: () => actions.openTerminal(currentDirPath),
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
        }
    );
    return items;
}

/**
 * Builds the context menu for a file, folder, or Trash entry matching the Folio reference screenshots.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Right-clicked entry.
 * @param {{
 *   actions: MenuActionHandlers,
 *   canPaste: boolean,
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   isPinned: boolean,
 *   isSplit: boolean,
 *   isTrashView: boolean,
 *   openWithApps: ReadonlyArray<SystemAppInfo>,
 *   paneId: ViewportPaneId,
 *   selectedEntries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 * }} options Context menu options.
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
 * Builds the Folio-aligned categorized keyboard shortcuts catalog for the `?` help modal.
 * @returns {ReadonlyArray<{
 *   items: ReadonlyArray<{ description: string, keys: ReadonlyArray<string>, note?: string }>,
 *   title: string,
 * }>}
 */
export function buildShortcutsCatalog() {
    return Object.freeze([
        {
            items: [
                { description: "Move the selection", keys: ["←", "↑", "→", "↓"] },
                { description: "Into a folder / back out", keys: ["→", "/", "←"] },
                { description: "A screenful up or down", keys: ["Page Up", "/", "Page Down"] },
                { description: "First or last item", keys: ["Home", "/", "End"] },
                { description: "Open", keys: ["↵"] },
                { description: "Go to the parent folder", keys: ["Backspace"] },
                { description: "Back / forward", keys: ["Alt", "←", "/", "Alt", "→"] },
                { description: "Go home", keys: ["Alt", "Home"] },
                { description: "Type a path or location", keys: ["Ctrl", "L", "/", "Alt", "D"] },
                { description: "Search this folder and below", keys: ["/"] },
                { description: "Search by extension, alone or after a name", keys: ["/"], note: "ext:jpg,png" },
                { description: "Switch active split pane", keys: ["Tab", "/", "Shift", "Tab"] },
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
                { description: "Copy the path as text", keys: ["Ctrl", "Shift", "C"] },
                { description: "Rename", keys: ["F2"] },
                { description: "Duplicate", keys: ["Ctrl", "Shift", "D"] },
                { description: "New folder", keys: ["Ctrl", "Shift", "N", "/", "F7"] },
                { description: "Preview the selected file", keys: ["Space"] },
                { description: "Move to Trash", keys: ["Delete", "/", "F8"] },
                { description: "Delete permanently (asks first)", keys: ["Shift", "Delete"] },
                { description: "Undo / redo", keys: ["Ctrl", "Z", "/", "Ctrl", "Shift", "Z"] },
                { description: "Pin or unpin the folder", keys: ["Ctrl", "P"] },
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
                { description: "Keyboard shortcuts", keys: ["?"] },
            ],
            title: "VIEW",
        },
    ]);
}

/**
 * Builds the sidebar place context menu matching Folio screenshot `10-49-09` (`Rename...`, `Hide`, `Trash`).
 * @param {SystemPlaceEntry} place Sidebar place descriptor.
 * @param {{
 *   actions: MenuActionHandlers,
 *   canTrash: boolean,
 *   canWrite: boolean,
 *   isHome: boolean,
 *   isPinned: boolean,
 * }} options Place menu state.
 * @returns {Array<ContextMenuItem>}
 */
export function buildSidebarPlaceContextMenu(place, options) {
    const { actions, canTrash, canWrite, isHome, isPinned } = options;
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
        { type: "separator" },
    ];
    const isMutablePlace = !isHome && place.kind !== "drive" && place.kind !== "mount";
    if (isMutablePlace && canWrite) {
        items.push({
            label: "Rename...",
            onSelect: () => actions.renamePlace(place),
        });
    }
    if (isPinned) {
        items.push({
            label: "Unpin",
            onSelect: () => actions.togglePin(place.path),
        });
    } else if (!isHome) {
        items.push({
            label: "Hide",
            onSelect: () => actions.hidePlace(place.path),
        });
    }
    if (isMutablePlace && canTrash) {
        items.push(
            { type: "separator" },
            {
                danger: true,
                label: "Trash",
                onSelect: () => actions.trashPlace(place),
            }
        );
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
 * Builds the file context menu matching Folio screenshot `10-48-44`.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry File entry.
 * @param {EntryMenuOptions} options Menu options.
 * @returns {Array<ContextMenuItem>}
 */
function buildFileEntryMenu(entry, options) {
    const { actions, capabilities, isSplit, openWithApps, paneId, selectedEntries } = options;
    const defaultApp = openWithApps.find((app) => app.isDefault) ?? openWithApps[0] ?? null;
    const openLabel = defaultApp ? `Open with ${defaultApp.name}` : "Open externally";

    const openDisabled = capabilities.mode === "system" && !capabilities.canOpenWith;

    /** @type {Array<ContextMenuItem>} */
    const items = [
        {
            disabled: openDisabled,
            label: openLabel,
            onSelect: () => actions.openEntry(paneId, entry, defaultApp?.id ?? null),
            shortcut: "↵",
        },
    ];
    if (openWithApps.length > 0) {
        items.push({
            children: openWithApps.map((app) => ({
                label: app.isDefault ? `${app.name} (default)` : app.name,
                onSelect: () => actions.openEntry(paneId, entry, app.id),
            })),
            label: "Open with",
        });
    }
    items.push(
        {
            label: "Preview",
            onSelect: () => actions.previewEntry(paneId, entry),
            shortcut: "Space",
        },
        { type: "separator" },
        {
            disabled: !capabilities.canWrite || selectedEntries.length > 1,
            label: "Rename...",
            onSelect: () => actions.renameEntry(paneId, entry),
            shortcut: "F2",
        },
        {
            disabled: !capabilities.canCopy,
            label: "Duplicate",
            onSelect: () => actions.duplicateEntries(paneId, selectedEntries),
            shortcut: "Ctrl+Shift+D",
        },
        {
            label: "Copy",
            onSelect: () => actions.copyToClipboard(selectedEntries),
            shortcut: "Ctrl+C",
        },
        {
            disabled: !capabilities.canWrite,
            label: "Cut",
            onSelect: () => actions.cutToClipboard(selectedEntries),
            shortcut: "Ctrl+X",
        },
        {
            label: "Copy path",
            onSelect: () => actions.copyPath(entry),
            shortcut: "Ctrl+Shift+C",
        }
    );

    if (isSplit) {
        items.push(
            { type: "separator" },
            {
                disabled: !capabilities.canCopy,
                label: "Copy to opposite pane",
                onSelect: () => actions.copyToOppositePane(paneId),
                shortcut: "F5",
            },
            {
                disabled: !capabilities.canWrite,
                label: "Move to opposite pane",
                onSelect: () => actions.moveToOppositePane(paneId),
                shortcut: "F6",
            }
        );
    }

    items.push(
        { type: "separator" },
        {
            disabled: !capabilities.canCompress,
            label: "Compress",
            onSelect: () => actions.compressEntries(paneId, selectedEntries),
        }
    );
    if (capabilities.platform === "linux") {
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
 * Builds the folder context menu matching Folio screenshot `10-48-15`.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Folder entry.
 * @param {EntryMenuOptions} options Menu options.
 * @returns {Array<ContextMenuItem>}
 */
function buildFolderEntryMenu(entry, options) {
    const { actions, canPaste, capabilities, isPinned, isSplit, paneId, selectedEntries } = options;
    /** @type {Array<ContextMenuItem>} */
    const items = [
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
        { type: "separator" },
        {
            disabled: !capabilities.canWrite || selectedEntries.length > 1,
            label: "Rename...",
            onSelect: () => actions.renameEntry(paneId, entry),
            shortcut: "F2",
        },
        {
            disabled: !capabilities.canCopy || capabilities.mode === "vault",
            label: "Duplicate",
            onSelect: () => actions.duplicateEntries(paneId, selectedEntries),
            shortcut: "Ctrl+Shift+D",
        },
        {
            label: "Copy",
            onSelect: () => actions.copyToClipboard(selectedEntries),
            shortcut: "Ctrl+C",
        },
        {
            disabled: !capabilities.canMoveFolder,
            label: "Cut",
            onSelect: () => actions.cutToClipboard(selectedEntries),
            shortcut: "Ctrl+X",
        },
        {
            disabled: !canPaste || !capabilities.canWrite,
            label: "Paste into folder",
            onSelect: () => actions.pasteIntoFolder(paneId, entry.path),
        },
        {
            label: "Copy path",
            onSelect: () => actions.copyPath(entry),
            shortcut: "Ctrl+Shift+C",
        },
    ];
    if (isSplit) {
        items.push(
            { type: "separator" },
            {
                disabled: !capabilities.canCopy || capabilities.mode === "vault",
                label: "Copy to opposite pane",
                onSelect: () => actions.copyToOppositePane(paneId),
                shortcut: "F5",
            },
            {
                disabled: !capabilities.canMoveFolder,
                label: "Move to opposite pane",
                onSelect: () => actions.moveToOppositePane(paneId),
                shortcut: "F6",
            }
        );
    }
    items.push(
        { type: "separator" },
        {
            disabled: !capabilities.canCompress,
            label: "Compress",
            onSelect: () => actions.compressEntries(paneId, selectedEntries),
        },
        {
            disabled: !capabilities.canOpenTerminal,
            label: "Open terminal here",
            onSelect: () => actions.openTerminal(entry.path),
        }
    );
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
 * Builds the Trash view entry menu matching Folio screenshot `10-49-02`.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Trashed entry.
 * @param {EntryMenuOptions} options Menu options.
 * @returns {Array<ContextMenuItem>}
 */
function buildTrashEntryMenu(entry, options) {
    const { actions, capabilities, paneId, selectedEntries } = options;
    return [
        {
            disabled: !capabilities.canTrash,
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
        {
            label: "Copy path",
            onSelect: () => actions.copyPath(entry),
            shortcut: "Ctrl+Shift+C",
        },
    ];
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
            label: "Trash",
            onSelect: () => actions.trashEntries(paneId, selectedEntries),
            shortcut: "Delete",
        };
    }
    const canDelete =
        capabilities.canDeleteNonNom ||
        selectedEntries.every((item) => !item.isDir && Boolean(item.documentId));
    return {
        danger: true,
        disabled: !canDelete,
        label: "Delete...",
        onSelect: () => actions.deleteEntriesPermanently(paneId, selectedEntries),
        shortcut: "Shift+Delete",
    };
}

/**
 * @typedef {{
 *   closeOtherTabs: (paneId: ViewportPaneId, tabId: string) => void,
 *   closeSplitPane: (paneId: ViewportPaneId) => void,
 *   closeTab: (paneId: ViewportPaneId, tabId: string) => void,
 *   compressEntries: (paneId: ViewportPaneId, entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => void,
 *   copyPath: (entry: import("./fs_adapter.js").ExplorerEntry) => void,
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
 *   openEntry: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry, appId: string | null) => void,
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
 *   canPaste: boolean,
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   isPinned: boolean,
 *   isSplit: boolean,
 *   isTrashView: boolean,
 *   openWithApps: ReadonlyArray<SystemAppInfo>,
 *   paneId: ViewportPaneId,
 *   selectedEntries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 * }} EntryMenuOptions
 */
