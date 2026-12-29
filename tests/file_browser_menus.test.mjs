// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import {
    budgetContextMenuItems,
    buildEmptyPaneContextMenuContext,
    buildEntryContextMenuContext,
    buildSidebarPlaceContextMenuContext,
    MAX_HOST_CONTEXT_MENU_DEPTH,
    MAX_HOST_CONTEXT_MENU_ITEMS,
} from "../ui/domain/file_browser_menu_policy.js";
import { buildShortcutsCatalog } from "../ui/domain/file_browser_shortcuts_catalog.js";
import { resolveVaultActionNavigationTarget } from "../ui/shell/file_browser_commands.js";
import {
    buildEmptyPaneContextMenu,
    buildEntryContextMenu,
    buildSidebarPlaceContextMenu,
} from "../ui/views/file_browser_menus.js";

function makeEntry(overrides = {}) {
    const path = overrides.path ?? "/home/stefan/file.txt";
    const name = overrides.name ?? path.split(/[\\/]/).pop() ?? "file.txt";
    const isDir = Boolean(overrides.isDir);
    return {
        childCount: isDir ? 0 : null,
        createdAtMs: 1796550000000,
        documentId: null,
        extension: isDir ? "" : name.includes(".") ? name.split(".").pop().toLowerCase() : "",
        isDir,
        isExecutable: false,
        isHidden: name.startsWith("."),
        isNom: !isDir && name.endsWith(".nom"),
        isReadonly: false,
        isSymlink: false,
        mimeType: isDir ? "inode/directory" : "text/plain",
        modifiedAtMs: 1796551000000,
        name,
        originalPath: null,
        path,
        permissionsText: isDir ? "rwxr-xr-x" : "rw-r--r--",
        sizeBytes: isDir ? 0 : 64,
        symlinkTarget: null,
        trashId: null,
        ...overrides,
    };
}
function makeCapabilities(overrides = {}) {
    return {
        canChmod: true,
        canCompress: true,
        canCopy: true,
        canDeleteNonNom: true,
        canMoveFolder: true,
        canOpenTerminal: true,
        canOpenWith: true,
        canRecents: true,
        canReveal: false,
        canTrash: true,
        canWatch: true,
        canWrite: true,
        homeLabel: "~",
        homePath: "/home/stefan",
        mode: "system",
        pathSeparator: "/",
        platform: "linux",
        ...overrides,
    };
}
function createMenuActionRecorder() {
    const calls = [];
    const record = (name) => (...args) => calls.push({ args, name });
    return {
        actions: {
            compressEntries: record("compressEntries"),
            copyPath: record("copyPath"),
            copyToClipboard: record("copyToClipboard"),
            createFile: record("createFile"),
            createFolder: record("createFolder"),
            cutToClipboard: record("cutToClipboard"),
            deleteEntriesPermanently: record("deleteEntriesPermanently"),
            duplicateEntries: record("duplicateEntries"),
            emptyTrash: record("emptyTrash"),
            hidePlace: record("hidePlace"),
            openEntry: record("openEntry"),
            openEntryExternally: record("openEntryExternally"),
            openInNewWindow: record("openInNewWindow"),
            openTerminal: record("openTerminal"),
            paste: record("paste"),
            pasteIntoFolder: record("pasteIntoFolder"),
            previewEntry: record("previewEntry"),
            refreshPane: record("refreshPane"),
            renameEntries: record("renameEntries"),
            renameEntry: record("renameEntry"),
            renamePlace: record("renamePlace"),
            restoreTrashEntries: record("restoreTrashEntries"),
            revealInExplorer: record("revealInExplorer"),
            toggleExecutable: record("toggleExecutable"),
            togglePin: record("togglePin"),
            toggleShowHidden: record("toggleShowHidden"),
            trashEntries: record("trashEntries"),
            trashPlace: record("trashPlace"),
        },
        calls,
    };
}
function findMenuItem(items, label) {
    return items.find((item) => item.type !== "separator" && item.label === label) ?? null;
}
function assertSectionItemsFrozen(section) {
    assert.equal(Object.isFrozen(section), true, `section ${section.title} must be frozen`);
    assert.equal(Object.isFrozen(section.items), true, `section ${section.title} items must be frozen`);
    for (const item of section.items) {
        assert.equal(Object.isFrozen(item), true, `shortcut item "${item.description}" must be frozen`);
        assert.equal(Object.isFrozen(item.keys), true, `shortcut keys for "${item.description}" must be frozen`);
    }
}
function findShortcutItem(catalog, sectionTitle, description) {
    const section = catalog.find((candidate) => candidate.title === sectionTitle);
    assert.ok(section, `expected shortcut section "${sectionTitle}"`);
    const item = section.items.find((candidate) => candidate.description === description);
    assert.ok(item, `expected shortcut "${description}" in section "${sectionTitle}"`);
    return item;
}
function assertCopyPathMenuBehavior(entry, isTrashView, selectedPair) {
    const { actions, calls } = createMenuActionRecorder();
    const baseOptions = {
        actions,
        canPaste: false,
        capabilities: makeCapabilities(),
        isPinned: false,
        isSplit: false,
        isTrashView,
        openWithApps: [],
        paneId: "left",
    };

    const singleMenu = buildEntryContextMenu(entry, {
        ...baseOptions,
        selectedEntries: [entry],
    });
    const singleItem = findMenuItem(singleMenu, "Copy path");
    assert.ok(singleItem, `single-selection menu (trash=${isTrashView}, dir=${entry.isDir}) must show "Copy path"`);
    assert.equal(findMenuItem(singleMenu, "Copy paths"), null);
    assert.equal(singleItem.shortcut, "Ctrl+Shift+C");
    singleItem.onSelect();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, "copyPath");
    assert.strictEqual(calls[0].args[0], entry, "single-selection Copy path must pass the single entry object");

    calls.length = 0;
    const multiMenu = buildEntryContextMenu(entry, {
        ...baseOptions,
        selectedEntries: selectedPair,
    });
    const multiItem = findMenuItem(multiMenu, "Copy paths");
    assert.ok(multiItem, `multi-selection menu (trash=${isTrashView}, dir=${entry.isDir}) must show "Copy paths"`);
    assert.equal(findMenuItem(multiMenu, "Copy path"), null);
    assert.equal(multiItem.shortcut, "Ctrl+Shift+C");
    multiItem.onSelect();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, "copyPath");
    assert.strictEqual(
        calls[0].args[0],
        selectedPair,
        "multi-selection Copy paths must pass the selectedEntries array"
    );
}

test("buildShortcutsCatalog returns a deeply frozen, referentially stable catalog", () => {
    const first = buildShortcutsCatalog();
    const second = buildShortcutsCatalog();
    assert.strictEqual(first, second, "catalog must be hoisted at module scope");
    assert.equal(Object.isFrozen(first), true);
    assert.equal(first.length, 4);
    for (const section of first) {
        assert.equal(Object.isFrozen(section), true, `section ${section.title} must be frozen`);
        assert.equal(Object.isFrozen(section.items), true, `section ${section.title} items must be frozen`);
        for (const item of section.items) {
            assert.equal(Object.isFrozen(item), true);
            assert.equal(Object.isFrozen(item.keys), true);
        }
    }
});

test("buildEmptyPaneContextMenu enforces clipboard/capability paste rules and invokes every callback", () => {
    const { actions, calls } = createMenuActionRecorder();
    const fileEntry = makeEntry({ name: "doc.txt", path: "doc.txt" });
    const folderEntry = makeEntry({ isDir: true, name: "sub", path: "sub" });

    // Vault copy with folder in clipboard must disable Paste even when canCopy & canWrite are true.
    const vaultCaps = makeCapabilities({
        canCompress: false,
        canCopy: true,
        canDeleteNonNom: false,
        canMoveFolder: false,
        canOpenTerminal: false,
        canOpenWith: false,
        canTrash: false,
        canWrite: true,
        mode: "vault",
    });
    const vaultCopyFolderMenu = buildEmptyPaneContextMenu({
        actions,
        canPaste: true,
        canWrite: true,
        capabilities: vaultCaps,
        clipboard: { entries: [fileEntry, folderEntry], mode: "copy" },
        currentDirPath: "docs",
        isSplit: false,
        paneId: "left",
        showHidden: false,
    });
    assert.equal(findMenuItem(vaultCopyFolderMenu, "Paste")?.disabled, true);

    // Vault copy with file only enables Paste when canCopy is true.
    const vaultCopyFileMenu = buildEmptyPaneContextMenu({
        actions,
        canPaste: true,
        canWrite: true,
        capabilities: vaultCaps,
        clipboard: { entries: [fileEntry], mode: "copy" },
        currentDirPath: "docs",
        isSplit: false,
        paneId: "left",
        showHidden: false,
    });
    assert.equal(findMenuItem(vaultCopyFileMenu, "Paste")?.disabled, false);

    // Copy clipboard with canCopy: false disables Paste even when canWrite is true.
    const noCopyMenu = buildEmptyPaneContextMenu({
        actions,
        canPaste: true,
        canWrite: true,
        capabilities: makeCapabilities({ canCopy: false, canWrite: true }),
        clipboard: { entries: [fileEntry], mode: "copy" },
        currentDirPath: "/home/stefan",
        isSplit: false,
        paneId: "left",
        showHidden: false,
    });
    assert.equal(findMenuItem(noCopyMenu, "Paste")?.disabled, true);

    // Cut clipboard with folder requires canMoveFolder and canWrite.
    const cutFolderBlocked = buildEmptyPaneContextMenu({
        actions,
        canPaste: true,
        canWrite: true,
        capabilities: vaultCaps,
        clipboard: { entries: [folderEntry], mode: "cut" },
        currentDirPath: "docs",
        isSplit: false,
        paneId: "left",
        showHidden: false,
    });
    assert.equal(findMenuItem(cutFolderBlocked, "Paste")?.disabled, true);

    const cutFolderAllowed = buildEmptyPaneContextMenu({
        actions,
        canPaste: true,
        canWrite: true,
        capabilities: { ...vaultCaps, canMoveFolder: true },
        clipboard: { entries: [folderEntry], mode: "cut" },
        currentDirPath: "docs",
        isSplit: false,
        paneId: "left",
        showHidden: false,
    });
    assert.equal(findMenuItem(cutFolderAllowed, "Paste")?.disabled, false);

    // Cut clipboard with canWrite: false disables Paste.
    const cutReadOnly = buildEmptyPaneContextMenu({
        actions,
        canPaste: true,
        canWrite: false,
        capabilities: makeCapabilities({ canCopy: false, canMoveFolder: false, canWrite: false }),
        clipboard: { entries: [fileEntry], mode: "cut" },
        currentDirPath: "/home/stefan",
        isSplit: false,
        paneId: "left",
        showHidden: false,
    });
    assert.equal(findMenuItem(cutReadOnly, "Paste")?.disabled, true);

    // Non-directory view (currentDirPath: null) disables New folder, New file, Paste, and omits Open terminal here.
    const recentsMenu = buildEmptyPaneContextMenu({
        actions,
        canOpenTerminal: true,
        canPaste: true,
        canWrite: true,
        capabilities: makeCapabilities(),
        clipboard: { entries: [fileEntry], mode: "copy" },
        currentDirPath: null,
        isSplit: true,
        paneId: "right",
        showHidden: true,
    });
    assert.equal(findMenuItem(recentsMenu, "New folder")?.disabled, true);
    assert.equal(findMenuItem(recentsMenu, "New file")?.disabled, true);
    assert.equal(findMenuItem(recentsMenu, "Paste")?.disabled, true);
    assert.equal(findMenuItem(recentsMenu, "Open terminal here"), null);
    assert.equal(findMenuItem(recentsMenu, "Close split pane"), null);
    assert.equal(findMenuItem(recentsMenu, "Open in new window")?.label, "Open in new window");
    assert.equal(findMenuItem(recentsMenu, "Show hidden files")?.checked, true);

    // Full System-FS directory menu invokes every callback cleanly.
    const fullMenu = buildEmptyPaneContextMenu({
        actions,
        canOpenTerminal: true,
        canPaste: true,
        canWrite: true,
        capabilities: makeCapabilities(),
        clipboard: { entries: [folderEntry], mode: "copy" },
        currentDirPath: "/home/stefan",
        showHidden: false,
    });
    assert.equal(findMenuItem(fullMenu, "Paste")?.disabled, false);
    for (const item of fullMenu) {
        if (item.type !== "separator" && typeof item.onSelect === "function") {
            item.onSelect();
        }
    }
    assert.deepEqual(
        calls.map((call) => call.name),
        ["createFolder", "createFile", "paste", "openTerminal", "openInNewWindow", "toggleShowHidden", "refreshPane"]
    );
});

test("buildEntryContextMenu gates mixed file+folder selection, Copy, Delete, Paste into folder, and Trash Restore", () => {
    const { actions, calls } = createMenuActionRecorder();
    const fileEntry = makeEntry({ documentId: "doc-1", isNom: true, name: "note.nom", path: "note.nom" });
    const folderEntry = makeEntry({ isDir: true, name: "docs", path: "docs" });
    const vaultCaps = makeCapabilities({
        canChmod: false,
        canCompress: false,
        canCopy: true,
        canDeleteNonNom: false,
        canMoveFolder: false,
        canOpenTerminal: false,
        canOpenWith: false,
        canReveal: true,
        canTrash: false,
        canWrite: true,
        mode: "vault",
    });

    // Mixed file + folder selection right-clicked on the file in Vault mode must disable folder-blocked operations,
    // while enabling Rename... to invoke multi-entry batch rename.
    const mixedMenu = buildEntryContextMenu(fileEntry, {
        actions,
        canPaste: false,
        capabilities: vaultCaps,
        isPinned: false,
        isSplit: true,
        isTrashView: false,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [fileEntry, folderEntry],
    });
    const mixedRenameItem = findMenuItem(mixedMenu, "Rename...");
    assert.equal(mixedRenameItem?.disabled, false);
    mixedRenameItem?.onSelect();
    assert.equal(calls.at(-1)?.name, "renameEntries");
    assert.equal(calls.at(-1)?.args[0]?.length, 2);
    assert.equal(findMenuItem(mixedMenu, "Duplicate"), null, "standalone Duplicate must be removed");
    assert.equal(findMenuItem(mixedMenu, "Copy")?.disabled, true);
    assert.equal(findMenuItem(mixedMenu, "Cut")?.disabled, true);
    assert.equal(findMenuItem(mixedMenu, "Copy to opposite pane"), null);
    assert.equal(findMenuItem(mixedMenu, "Move to opposite pane"), null);
    assert.equal(findMenuItem(mixedMenu, "Delete...")?.disabled, true);

    // Vault mode with canCopyFolder enables folder Copy in context menus while keeping Duplicate removed.
    const vaultFolderCopyMenu = buildEntryContextMenu(folderEntry, {
        actions,
        canPaste: false,
        capabilities: makeCapabilities({ canCopy: true, canCopyFolder: true, canMoveFolder: true, mode: "vault" }),
        isPinned: false,
        isTrashView: false,
        openWithApps: [],
        selectedEntries: [folderEntry],
    });
    assert.equal(findMenuItem(vaultFolderCopyMenu, "Copy")?.disabled, false);
    assert.equal(findMenuItem(vaultFolderCopyMenu, "Duplicate"), null);

    // Empty selectedEntries must NEVER make Delete... vacuously enabled in Vault mode!
    const emptySelectionMenu = buildEntryContextMenu(fileEntry, {
        actions,
        canPaste: false,
        capabilities: vaultCaps,
        isPinned: false,
        isSplit: false,
        isTrashView: false,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [],
    });
    assert.equal(findMenuItem(emptySelectionMenu, "Delete...")?.disabled, true);

    // Single .nom document with documentId enables Delete... in Vault mode.
    const nomDeleteMenu = buildEntryContextMenu(fileEntry, {
        actions,
        canPaste: false,
        capabilities: vaultCaps,
        isPinned: false,
        isSplit: false,
        isTrashView: false,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [fileEntry],
    });
    assert.equal(findMenuItem(nomDeleteMenu, "Delete...")?.disabled, false);

    // File menu with canCopy: false disables Copy.
    const noCopyFileMenu = buildEntryContextMenu(fileEntry, {
        actions,
        canPaste: false,
        capabilities: makeCapabilities({ canCopy: false }),
        isPinned: false,
        isSplit: false,
        isTrashView: false,
        openWithApps: [
            { id: "nvim", isDefault: true, name: "Neovim" },
            { id: "code", isDefault: false, name: "VS Code" },
        ],
        paneId: "left",
        selectedEntries: [fileEntry],
    });
    assert.equal(findMenuItem(noCopyFileMenu, "Copy")?.disabled, true);

    // Invoke every callback in full Linux System-FS file menu + Open with submenu.
    const fullFileMenu = buildEntryContextMenu(makeEntry({ isExecutable: true }), {
        actions,
        canPaste: false,
        capabilities: makeCapabilities({ canReveal: true }),
        isPinned: false,
        isSplit: true,
        isTrashView: false,
        openWithApps: [
            { id: "nvim", isDefault: true, name: "Neovim" },
            { id: "code", isDefault: false, name: "VS Code" },
        ],
        paneId: "left",
        selectedEntries: [fileEntry],
    });
    assert.equal(findMenuItem(fullFileMenu, "Remove executable")?.checked, true);
    for (const item of fullFileMenu) {
        if (item.type === "separator") {
            continue;
        }
        if (typeof item.onSelect === "function") {
            item.onSelect();
        }
        for (const child of item.children ?? []) {
            child.onSelect?.();
        }
    }
    assert.ok(calls.some((call) => call.name === "openEntry" && call.args[1] === "code"));
    assert.ok(calls.some((call) => call.name === "toggleExecutable"));
    assert.ok(calls.some((call) => call.name === "revealInExplorer"));
    assert.ok(calls.some((call) => call.name === "trashEntries"));

    // Folder menu in Vault disables Copy and Paste into folder (when clipboard has folder in copy mode).
    const vaultFolderMenu = buildEntryContextMenu(folderEntry, {
        actions,
        canPaste: true,
        capabilities: vaultCaps,
        clipboard: { entries: [folderEntry], mode: "copy" },
        isPinned: true,
        isSplit: true,
        isTrashView: false,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [folderEntry],
    });
    assert.equal(findMenuItem(vaultFolderMenu, "Copy")?.disabled, true);
    assert.equal(findMenuItem(vaultFolderMenu, "Paste into folder")?.disabled, true);
    assert.equal(findMenuItem(vaultFolderMenu, "Unpin")?.label, "Unpin");

    // Folder menu in System-FS enables Copy and Paste into folder and invokes every callback.
    calls.length = 0;
    const systemFolderMenu = buildEntryContextMenu(folderEntry, {
        actions,
        canPaste: true,
        capabilities: makeCapabilities({ canReveal: true }),
        clipboard: { entries: [folderEntry], mode: "copy" },
        isPinned: false,
        isSplit: true,
        isTrashView: false,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [folderEntry],
    });
    assert.equal(findMenuItem(systemFolderMenu, "Copy")?.disabled, false);
    assert.equal(findMenuItem(systemFolderMenu, "Paste into folder")?.disabled, false);
    for (const item of systemFolderMenu) {
        if (item.type !== "separator" && typeof item.onSelect === "function") {
            item.onSelect();
        }
    }
    assert.ok(calls.some((call) => call.name === "openInNewWindow"));
    assert.ok(calls.some((call) => call.name === "pasteIntoFolder"));
    assert.ok(calls.some((call) => call.name === "openTerminal"));
    assert.ok(calls.some((call) => call.name === "togglePin"));

    // Trash entry menu disables Restore when selectedEntries is empty, enables when populated.
    const trashedEntry = makeEntry({
        name: "old.txt",
        originalPath: "/home/stefan/old.txt",
        path: "/trash/old.txt",
        trashId: "t-1",
    });
    const emptyTrashSelectionMenu = buildEntryContextMenu(trashedEntry, {
        actions,
        canPaste: false,
        capabilities: makeCapabilities(),
        isPinned: false,
        isSplit: false,
        isTrashView: true,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [],
    });
    assert.equal(findMenuItem(emptyTrashSelectionMenu, "Restore")?.disabled, true);

    calls.length = 0;
    const trashMenu = buildEntryContextMenu(trashedEntry, {
        actions,
        canPaste: false,
        capabilities: makeCapabilities(),
        isPinned: false,
        isSplit: false,
        isTrashView: true,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [trashedEntry],
    });
    assert.equal(findMenuItem(trashMenu, "Restore")?.disabled, false);
    for (const item of trashMenu) {
        if (item.type !== "separator" && typeof item.onSelect === "function") {
            item.onSelect();
        }
    }
    assert.deepEqual(
        calls.map((call) => call.name),
        ["restoreTrashEntries", "emptyTrash", "previewEntry", "copyPath"]
    );
});

test("buildSidebarPlaceContextMenu blocks Rename and Trash for filesystem/drive/vault roots and invokes callbacks", () => {
    const { actions, calls } = createMenuActionRecorder();
    const systemCaps = makeCapabilities();

    // Pinned POSIX root "/" must never get Rename... or Trash.
    const posixRootMenu = buildSidebarPlaceContextMenu(
        { icon: "pin", id: "pinned:/", kind: "pinned", label: "/", path: "/" },
        {
            actions,
            canTrash: true,
            canWrite: true,
            capabilities: systemCaps,
            isHome: false,
            isPinned: true,
        }
    );
    assert.equal(findMenuItem(posixRootMenu, "Rename..."), null);
    assert.equal(findMenuItem(posixRootMenu, "Trash"), null);
    assert.ok(findMenuItem(posixRootMenu, "Unpin"));

    // Pinned Windows drive root "D:\\" must never get Rename... or Trash (even without explicit capabilities).
    const winDriveMenu = buildSidebarPlaceContextMenu(
        { icon: "pin", id: "pinned:D:\\", kind: "pinned", label: "D:\\", path: "D:\\" },
        {
            actions,
            canTrash: true,
            canWrite: true,
            isHome: false,
            isPinned: true,
        }
    );
    assert.equal(findMenuItem(winDriveMenu, "Rename..."), null);
    assert.equal(findMenuItem(winDriveMenu, "Trash"), null);

    // Pinned Vault root "" must never get Rename... or Trash.
    const vaultRootMenu = buildSidebarPlaceContextMenu(
        { icon: "pin", id: "pinned:", kind: "pinned", label: "Vault", path: "" },
        {
            actions,
            canTrash: true,
            canWrite: true,
            capabilities: makeCapabilities({ mode: "vault" }),
            isHome: false,
            isPinned: true,
        }
    );
    assert.equal(findMenuItem(vaultRootMenu, "Rename..."), null);
    assert.equal(findMenuItem(vaultRootMenu, "Trash"), null);

    // Mutable user directory gets Rename..., Hide, Trash and invokes all callbacks.
    const projectsPlace = {
        icon: "folder",
        id: "projects",
        kind: "user_dir",
        label: "Projects",
        path: "/home/stefan/Projects",
    };
    const mutableMenu = buildSidebarPlaceContextMenu(projectsPlace, {
        actions,
        canTrash: true,
        canWrite: true,
        capabilities: systemCaps,
        isHome: false,
        isPinned: false,
    });
    for (const item of mutableMenu) {
        if (item.type !== "separator" && typeof item.onSelect === "function") {
            item.onSelect();
        }
    }
    assert.deepEqual(
        calls.map((call) => call.name),
        ["openInNewWindow", "renamePlace", "hidePlace", "trashPlace"]
    );
});

test("menus cover legacy paste options without capabilities, empty clipboard arrays, and explicit mode overrides", () => {
    const { actions } = createMenuActionRecorder();
    const fileEntry = makeEntry({ name: "doc.txt", path: "/home/stefan/doc.txt" });

    // Legacy call without capabilities/clipboard disables Paste when canPaste is false.
    const legacyDisabled = buildEmptyPaneContextMenu({
        actions,
        canPaste: false,
        canWrite: true,
        currentDirPath: "/home/stefan",
        isSplit: false,
        paneId: "left",
        showHidden: false,
    });
    assert.equal(findMenuItem(legacyDisabled, "Paste")?.disabled, true);

    // Clipboard with empty entries disables Paste even when canPaste is omitted.
    const emptyClipboardMenu = buildEmptyPaneContextMenu({
        actions,
        canWrite: true,
        clipboard: { entries: [], mode: "copy" },
        currentDirPath: "/home/stefan",
        isSplit: false,
        paneId: "left",
        showHidden: false,
    });
    assert.equal(findMenuItem(emptyClipboardMenu, "Paste")?.disabled, true);

    // Clipboard in copy mode without capabilities falls back to canPaste && canWrite.
    const fallbackCopyMenu = buildEmptyPaneContextMenu({
        actions,
        canPaste: true,
        canWrite: true,
        clipboard: { entries: [fileEntry], mode: "copy" },
        currentDirPath: "/home/stefan",
        isSplit: false,
        paneId: "left",
        showHidden: false,
    });
    assert.equal(findMenuItem(fallbackCopyMenu, "Paste")?.disabled, false);

    // Explicit `mode: "vault"` override on sidebar place menu works without `capabilities`.
    const vaultFolderPlace = buildSidebarPlaceContextMenu(
        { icon: "folder", id: "docs", kind: "user_dir", label: "docs", path: "docs" },
        {
            actions,
            canTrash: false,
            canWrite: true,
            isHome: false,
            isPinned: false,
            mode: "vault",
        }
    );
    assert.ok(findMenuItem(vaultFolderPlace, "Rename..."));
});

test("buildShortcutsCatalog includes newly added shortcuts and stays deeply frozen", () => {
    const catalog = buildShortcutsCatalog();
    assert.equal(Object.isFrozen(catalog), true);
    for (const section of catalog) {
        assertSectionItemsFrozen(section);
    }

    const inlineExpand = findShortcutItem(catalog, "MOVING AROUND", "Expand or collapse inline folder");
    assert.deepEqual(inlineExpand.keys, ["Shift", "→", "/", "←"]);

    const addressComplete = findShortcutItem(catalog, "MOVING AROUND", "Complete path in address bar");
    assert.deepEqual(addressComplete.keys, ["Tab"]);
    assert.equal(addressComplete.note, "while editing path");

    const typeAhead = findShortcutItem(catalog, "MOVING AROUND", "Jump to matching name");
    assert.deepEqual(typeAhead.keys, []);
    assert.equal(typeAhead.note, "type characters");

    const crossWindowDrag = findShortcutItem(catalog, "FILES", "Move or copy across windows");
    assert.deepEqual(crossWindowDrag.keys, ["Ctrl"]);

    const newFile = findShortcutItem(catalog, "FILES", "New file");
    assert.deepEqual(newFile.keys, ["Ctrl", "Alt", "N"]);

    const openTerminal = findShortcutItem(catalog, "FILES", "Open terminal here");
    assert.deepEqual(openTerminal.keys, ["Ctrl", "Shift", "↵"]);

    const openContextMenu = findShortcutItem(catalog, "FILES", "Open context menu");
    assert.deepEqual(openContextMenu.keys, ["Shift", "F10", "/", "Menu"]);

    const switchView = findShortcutItem(catalog, "VIEW", "Switch between list and grid view");
    assert.deepEqual(switchView.keys, ["Ctrl", "1", "/", "2"]);

    const refreshPane = findShortcutItem(catalog, "VIEW", "Refresh current window");
    assert.deepEqual(refreshPane.keys, ["Ctrl", "R"]);
    for (const section of catalog) {
        for (const item of section.items) {
            assert.equal(item.description.toLowerCase().includes("tab"), false, "no tab shortcuts should remain");
            assert.equal(item.description.toLowerCase().includes("split"), false, "no split shortcuts should remain");
            assert.equal(item.description.toLowerCase().includes("columns"), false, "no columns shortcuts should remain");
        }
    }
});

test("buildEmptyPaneContextMenu exposes shortcut hints for New file, Open terminal here, and Refresh", () => {
    const { actions } = createMenuActionRecorder();
    const menu = buildEmptyPaneContextMenu({
        actions,
        canOpenTerminal: true,
        canPaste: false,
        canWrite: true,
        capabilities: makeCapabilities(),
        currentDirPath: "/home/stefan",
        isSplit: false,
        paneId: "left",
        showHidden: false,
    });

    assert.equal(findMenuItem(menu, "New file")?.shortcut, "Ctrl+Alt+N");
    assert.equal(findMenuItem(menu, "Open terminal here")?.shortcut, "Ctrl+Shift+↵");
    assert.equal(findMenuItem(menu, "Refresh")?.shortcut, "Ctrl+R");
});

test("buildEntryContextMenu gates Open containing folder on flag, callback, and non-Trash views", () => {
    const { actions } = createMenuActionRecorder();
    const revealCalls = [];
    const actionsWithReveal = {
        ...actions,
        openContainingFolder: (entry) => revealCalls.push({ entry }),
    };
    const fileEntry = makeEntry({ name: "report.md", path: "/home/stefan/docs/report.md" });
    const folderEntry = makeEntry({ isDir: true, name: "specs", path: "/home/stefan/docs/specs" });
    const trashedFile = makeEntry({
        name: "deleted.md",
        originalPath: "/home/stefan/docs/deleted.md",
        path: "/trash/deleted.md",
        trashId: "trash-1",
    });
    const baseOptions = {
        canPaste: false,
        capabilities: makeCapabilities(),
        isPinned: false,
        isTrashView: false,
        openWithApps: [],
    };

    // File with flag + callback renders and invokes openContainingFolder.
    const fileWithReveal = buildEntryContextMenu(fileEntry, {
        ...baseOptions,
        actions: actionsWithReveal,
        selectedEntries: [fileEntry],
        showRevealContainingFolder: true,
    });
    const fileRevealItem = findMenuItem(fileWithReveal, "Open containing folder");
    assert.ok(fileRevealItem, "file menu must include Open containing folder when flag and callback are set");
    fileRevealItem.onSelect();
    assert.deepEqual(revealCalls, [{ entry: fileEntry }]);

    // Folder with flag + callback renders and invokes openContainingFolder.
    revealCalls.length = 0;
    const folderWithReveal = buildEntryContextMenu(folderEntry, {
        ...baseOptions,
        actions: actionsWithReveal,
        selectedEntries: [folderEntry],
        showRevealContainingFolder: true,
    });
    const folderRevealItem = findMenuItem(folderWithReveal, "Open containing folder");
    assert.ok(folderRevealItem, "folder menu must include Open containing folder when flag and callback are set");
    folderRevealItem.onSelect();
    assert.deepEqual(revealCalls, [{ entry: folderEntry }]);

    // Flag false or omitted omits Open containing folder for files and folders.
    const fileFlagFalse = buildEntryContextMenu(fileEntry, {
        ...baseOptions,
        actions: actionsWithReveal,
        selectedEntries: [fileEntry],
        showRevealContainingFolder: false,
    });
    const folderFlagOmitted = buildEntryContextMenu(folderEntry, {
        ...baseOptions,
        actions: actionsWithReveal,
        selectedEntries: [folderEntry],
    });
    assert.equal(findMenuItem(fileFlagFalse, "Open containing folder"), null);
    assert.equal(findMenuItem(folderFlagOmitted, "Open containing folder"), null);

    // Flag true without openContainingFolder callback omits the item.
    const fileNoCallback = buildEntryContextMenu(fileEntry, {
        ...baseOptions,
        actions,
        selectedEntries: [fileEntry],
        showRevealContainingFolder: true,
    });
    const folderNoCallback = buildEntryContextMenu(folderEntry, {
        ...baseOptions,
        actions,
        selectedEntries: [folderEntry],
        showRevealContainingFolder: true,
    });
    assert.equal(findMenuItem(fileNoCallback, "Open containing folder"), null);
    assert.equal(findMenuItem(folderNoCallback, "Open containing folder"), null);

    // Trash view always omits Open containing folder even with flag and callback present.
    const trashWithReveal = buildEntryContextMenu(trashedFile, {
        ...baseOptions,
        actions: actionsWithReveal,
        isTrashView: true,
        selectedEntries: [trashedFile],
        showRevealContainingFolder: true,
    });
    assert.equal(findMenuItem(trashWithReveal, "Open containing folder"), null);
});

test("buildEntryContextMenu switches between Copy path and Copy paths across file, folder, and Trash menus", () => {
    const fileA = makeEntry({ name: "a.txt", path: "/home/stefan/a.txt" });
    const fileB = makeEntry({ name: "b.txt", path: "/home/stefan/b.txt" });
    const folderA = makeEntry({ isDir: true, name: "dir-a", path: "/home/stefan/dir-a" });
    const folderB = makeEntry({ isDir: true, name: "dir-b", path: "/home/stefan/dir-b" });
    const trashA = makeEntry({
        name: "old-a.txt",
        originalPath: "/home/stefan/old-a.txt",
        path: "/trash/old-a.txt",
        trashId: "t-a",
    });
    const trashB = makeEntry({
        name: "old-b.txt",
        originalPath: "/home/stefan/old-b.txt",
        path: "/trash/old-b.txt",
        trashId: "t-b",
    });

    assertCopyPathMenuBehavior(fileA, false, [fileA, fileB]);
    assertCopyPathMenuBehavior(folderA, false, [folderA, folderB]);
    assertCopyPathMenuBehavior(trashA, true, [trashA, trashB]);
});

test("buildSidebarPlaceContextMenu omits trailing separator for Home and Vault places", () => {
    const { actions } = createMenuActionRecorder();
    const homeMenu = buildSidebarPlaceContextMenu(
        { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
        {
            actions,
            canTrash: true,
            canWrite: true,
            capabilities: makeCapabilities(),
            isHome: true,
            isPinned: false,
        }
    );
    assert.equal(homeMenu.length, 1);
    assert.notEqual(homeMenu[homeMenu.length - 1]?.type, "separator", "Home place menu must not end in separator");

    const vaultHomeMenu = buildSidebarPlaceContextMenu(
        { icon: "home", id: "vault-root", kind: "home", label: "Vault", path: "" },
        {
            actions,
            canTrash: false,
            canWrite: true,
            capabilities: makeCapabilities({ mode: "vault" }),
            isHome: true,
            isPinned: false,
        }
    );
    assert.equal(vaultHomeMenu.length, 1);
    assert.notEqual(
        vaultHomeMenu[vaultHomeMenu.length - 1]?.type,
        "separator",
        "Vault place menu must not end in separator"
    );
});

test("buildEntryContextMenu guards Copy paths, empty selection batch items, Open with submenu, and Reveal containing folder", () => {
    const { actions, calls } = createMenuActionRecorder();
    const actionsWithReveal = {
        ...actions,
        openContainingFolder: () => {},
    };
    const fileA = makeEntry({ name: "a.txt", path: "/home/stefan/a.txt" });
    const fileB = makeEntry({ name: "b.txt", path: "/home/stefan/b.txt" });
    const fileC = makeEntry({ name: "c.txt", path: "/home/stefan/c.txt" });

    // 1. Copy paths targets entry when right-clicked entry is NOT part of multi-selection.
    const unselectedRightClickMenu = buildEntryContextMenu(fileA, {
        actions,
        canPaste: false,
        capabilities: makeCapabilities(),
        isPinned: false,
        isSplit: false,
        isTrashView: false,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [fileB, fileC],
    });
    const copySingleItem = findMenuItem(unselectedRightClickMenu, "Copy path");
    assert.ok(copySingleItem, "right-clicking unselected entry must show Copy path, not Copy paths");
    assert.equal(findMenuItem(unselectedRightClickMenu, "Copy paths"), null);
    copySingleItem.onSelect();
    assert.strictEqual(calls[0].args[0], fileA);

    // Copy paths matches cloned entry objects by path equality.
    calls.length = 0;
    const clonedSelected = [{ ...fileA }, fileB];
    const matchedByPathMenu = buildEntryContextMenu(fileA, {
        actions,
        canPaste: false,
        capabilities: makeCapabilities(),
        isPinned: false,
        isSplit: false,
        isTrashView: false,
        openWithApps: [],
        paneId: "left",
        selectedEntries: clonedSelected,
    });
    const copyMultiItem = findMenuItem(matchedByPathMenu, "Copy paths");
    assert.ok(copyMultiItem, "matching entry path in multi-selection must show Copy paths");
    copyMultiItem.onSelect();
    assert.strictEqual(calls[0].args[0], clonedSelected);

    // 2. Empty selectedEntries disables Copy, Cut, Compress, and Trash (Duplicate is removed).
    const emptyBatchMenu = buildEntryContextMenu(fileA, {
        actions,
        canPaste: false,
        capabilities: makeCapabilities(),
        isPinned: false,
        isSplit: true,
        isTrashView: false,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [],
    });
    assert.equal(findMenuItem(emptyBatchMenu, "Duplicate"), null);
    assert.equal(findMenuItem(emptyBatchMenu, "Copy")?.disabled, true);
    assert.equal(findMenuItem(emptyBatchMenu, "Cut")?.disabled, true);
    assert.equal(findMenuItem(emptyBatchMenu, "Copy to opposite pane"), null);
    assert.equal(findMenuItem(emptyBatchMenu, "Move to opposite pane"), null);
    assert.equal(findMenuItem(emptyBatchMenu, "Compress")?.disabled, true);
    assert.equal(findMenuItem(emptyBatchMenu, "Trash")?.disabled, true);

    // 3. Open with submenu is disabled when canOpenWith is false in system mode.
    const openDisabledMenu = buildEntryContextMenu(fileA, {
        actions,
        canPaste: false,
        capabilities: makeCapabilities({ canOpenWith: false }),
        isPinned: false,
        isSplit: false,
        isTrashView: false,
        openWithApps: [{ id: "nvim", isDefault: true, name: "Neovim" }],
        paneId: "left",
        selectedEntries: [fileA],
    });
    assert.equal(findMenuItem(openDisabledMenu, "Open with Neovim")?.disabled, true);
    assert.equal(findMenuItem(openDisabledMenu, "Open with")?.disabled, true);

    // 4. Open containing folder rejects trashed entries (even outside Trash view) and rootless entries.
    const trashedOutsideTrashView = buildEntryContextMenu(
        makeEntry({ name: "old.txt", originalPath: "/home/stefan/old.txt", path: "/trash/old.txt", trashId: "t-9" }),
        {
            actions: actionsWithReveal,
            canPaste: false,
            capabilities: makeCapabilities(),
            isPinned: false,
            isSplit: false,
            isTrashView: false,
            openWithApps: [],
            paneId: "left",
            selectedEntries: [],
            showRevealContainingFolder: true,
        }
    );
    assert.equal(findMenuItem(trashedOutsideTrashView, "Open containing folder"), null);

    const posixRootReveal = buildEntryContextMenu(makeEntry({ isDir: true, name: "/", path: "/" }), {
        actions: actionsWithReveal,
        canPaste: false,
        capabilities: makeCapabilities(),
        isPinned: false,
        isSplit: false,
        isTrashView: false,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [],
        showRevealContainingFolder: true,
    });
    assert.equal(findMenuItem(posixRootReveal, "Open containing folder"), null);

    const winDriveReveal = buildEntryContextMenu(makeEntry({ isDir: true, name: "C:\\", path: "C:\\" }), {
        actions: actionsWithReveal,
        canPaste: false,
        capabilities: makeCapabilities({ pathSeparator: "\\", platform: "windows" }),
        isPinned: false,
        isSplit: false,
        isTrashView: false,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [],
        showRevealContainingFolder: true,
    });
    assert.equal(findMenuItem(winDriveReveal, "Open containing folder"), null);

    const vaultRootReveal = buildEntryContextMenu(makeEntry({ isDir: true, name: "Vault", path: "" }), {
        actions: actionsWithReveal,
        canPaste: false,
        capabilities: makeCapabilities({ mode: "vault" }),
        isPinned: false,
        isSplit: false,
        isTrashView: false,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [],
        showRevealContainingFolder: true,
    });
    assert.equal(findMenuItem(vaultRootReveal, "Open containing folder"), null);

    const vaultTopFileReveal = buildEntryContextMenu(makeEntry({ name: "note.md", path: "note.md" }), {
        actions: actionsWithReveal,
        canPaste: false,
        capabilities: makeCapabilities({ mode: "vault" }),
        isPinned: false,
        isSplit: false,
        isTrashView: false,
        openWithApps: [],
        paneId: "left",
        selectedEntries: [],
        showRevealContainingFolder: true,
    });
    assert.ok(findMenuItem(vaultTopFileReveal, "Open containing folder"), "Vault root file still has parent ''");
});

test("budgetContextMenuItems enforces 32-item depth-4 bridge cap without truncating top-level actions on large Open with lists", () => {
    let openedDetails = 0;
    const openedApps = [];
    const actions = {
        ...createMenuActionRecorder().actions,
        openContainingFolder: () => {},
        openDetailsInspector: () => {
            openedDetails += 1;
        },
        openEntry: (_entry, appId) => {
            openedApps.push(appId);
        },
    };
    const fileEntry = makeEntry({
        extension: "md",
        mimeType: "text/markdown",
        name: "notes.md",
        path: "/home/stefan/Vault/docs/notes.md",
    });
    const largeOpenWithApps = Array.from({ length: 40 }, (_, idx) => ({
        id: `app-${idx}.desktop`,
        isDefault: idx === 25,
        name: `App ${idx}`,
    }));
    const rawItems = buildEntryContextMenu(fileEntry, {
        actions,
        canPaste: true,
        capabilities: makeCapabilities({
            canChmod: true,
            canCompress: true,
            canOpenExternally: true,
            canOpenWith: true,
            canReveal: true,
            canTrash: true,
            mode: "system",
            platform: "linux",
        }),
        isPinned: false,
        isTrashView: false,
        openWithApps: largeOpenWithApps,
        selectedEntries: [fileEntry],
        showRevealContainingFolder: true,
        useFileHandling: true,
    });
    const budgeted = budgetContextMenuItems(rawItems);
    const countNodes = (list, depth = 1) => {
        let count = 0;
        let maxSeenDepth = depth;
        for (const item of list) {
            count += 1;
            if (Array.isArray(item.children) && item.children.length > 0) {
                const nested = countNodes(item.children, depth + 1);
                count += nested.count;
                if (nested.maxSeenDepth > maxSeenDepth) {
                    maxSeenDepth = nested.maxSeenDepth;
                }
            }
        }
        return { count, maxSeenDepth };
    };
    const stats = countNodes(budgeted);
    assert.equal(stats.count <= MAX_HOST_CONTEXT_MENU_ITEMS, true, `budgeted count ${stats.count} must be <= 32`);
    assert.equal(stats.maxSeenDepth <= MAX_HOST_CONTEXT_MENU_DEPTH, true, "depth must stay <= 4");

    const topLabels = budgeted.filter((item) => item.type !== "separator").map((item) => item.label);
    for (const required of [
        "Open",
        "Open externally",
        "Open with",
        "Open containing folder",
        "Preview",
        "Rename...",
        "Copy",
        "Cut",
        "Copy path",
        "Compress",
        "Make executable",
        "Reveal in system explorer",
        "Trash",
    ]) {
        assert.equal(topLabels.includes(required), true, `top-level action "${required}" must survive budgeting`);
    }

    const openWithSubmenu = budgeted.find((entry) => entry.label === "Open with");
    assert.ok(openWithSubmenu && Array.isArray(openWithSubmenu.children));
    assert.equal(openWithSubmenu.children[0].label, "App 25 (default)", "default app must be prioritized first");
    const overflowEntry = openWithSubmenu.children[openWithSubmenu.children.length - 1];
    assert.equal(String(overflowEntry.label), "More apps in Details...");
    overflowEntry.onSelect?.();
    assert.equal(openedDetails, 1, "overflow item must open Right Details Inspector drawer");

    const externallyEntry = budgeted.find((entry) => entry.label === "Open externally");
    assert.equal(
        String(externallyEntry?.icon ?? ""),
        "external-link",
        "Open externally must use Stratomicon-canonical external-link icon"
    );
    assert.equal(typeof externallyEntry?.shortLabel, "string");
    assert.equal(typeof externallyEntry?.actionId, "string");

    // Deeply nested trees beyond depth 4 are pruned cleanly without exceeding cap.
    const deep = [{
        children: [{
            children: [{
                children: [{
                    children: [{ label: "Depth 5 dropped", onSelect() {} }],
                    label: "Depth 4 leaf",
                    onSelect() {},
                }],
                label: "Depth 3",
            }],
            label: "Depth 2",
        }],
        label: "Depth 1",
    }];
    const deepBudgeted = budgetContextMenuItems(deep);
    assert.equal(countNodes(deepBudgeted).maxSeenDepth <= 4, true);
});

test("context menu context builders emit vault-file/vault-folder within 128-char bridge cap and plugin-namespaced contexts otherwise", () => {
    const vaultFile = makeEntry({ extension: "md", name: "readme.md", path: "docs/readme.md" });
    assert.deepEqual(
        buildEntryContextMenuContext(vaultFile, {
            activeVaultPath: "/home/stefan/Vault",
            isPinned: false,
            isTrashView: false,
            mode: "vault",
            selectedEntries: [vaultFile],
        }),
        {
            data: { extension: "md", mode: "vault", relativePath: "docs/readme.md" },
            kind: "vault-file",
        }
    );

    const systemInVaultFile = makeEntry({
        extension: "png",
        name: "cover.png",
        path: "/home/stefan/Vault/assets/cover.png",
    });
    assert.deepEqual(
        buildEntryContextMenuContext(systemInVaultFile, {
            activeVaultPath: "/home/stefan/Vault",
            isPinned: false,
            isTrashView: false,
            mode: "system",
            selectedEntries: [systemInVaultFile],
        }),
        {
            data: { extension: "png", mode: "system", relativePath: "assets/cover.png" },
            kind: "vault-file",
        }
    );

    // Paths > 128 chars must NOT emit truncated vault-file/vault-folder paths over plugin-bridge/1.
    const longPath = `${"a".repeat(70)}/${"b".repeat(70)}.md`;
    const longFile = makeEntry({ extension: "md", name: `${"b".repeat(70)}.md`, path: longPath });
    const longCtx = buildEntryContextMenuContext(longFile, {
        activeVaultPath: "/home/stefan/Vault",
        isPinned: false,
        isTrashView: false,
        mode: "vault",
        selectedEntries: [longFile],
    });
    assert.equal(longCtx.kind, "stratomicon-files:file");

    // Symlink inside vault and out-of-vault files stay namespaced under stratomicon-files:file.
    const symlinkInVault = makeEntry({
        extension: "png",
        isSymlink: true,
        name: "link.png",
        path: "/home/stefan/Vault/link.png",
    });
    assert.equal(
        buildEntryContextMenuContext(symlinkInVault, {
            activeVaultPath: "/home/stefan/Vault",
            isPinned: false,
            isTrashView: false,
            mode: "system",
            selectedEntries: [symlinkInVault],
        }).kind,
        "stratomicon-files:file"
    );

    const inVaultFolder = makeEntry({
        isDir: true,
        name: "notes",
        path: "/home/stefan/Vault/notes",
    });
    assert.deepEqual(
        buildEntryContextMenuContext(inVaultFolder, {
            activeVaultPath: "/home/stefan/Vault",
            isPinned: true,
            isTrashView: false,
            mode: "system",
            selectedEntries: [inVaultFolder],
        }),
        {
            data: { folderPath: "notes", mode: "system" },
            kind: "vault-folder",
        }
    );

    // Control characters and overly long extensions are sanitized in context.data.
    const dirtyExtFile = makeEntry({
        extension: `\u0007\u202E${"x".repeat(60)}`,
        name: "weird.ext",
        path: "docs/weird.ext",
    });
    const dirtyCtx = buildEntryContextMenuContext(dirtyExtFile, {
        activeVaultPath: "/home/stefan/Vault",
        isPinned: false,
        isTrashView: false,
        mode: "vault",
        selectedEntries: [dirtyExtFile],
    });
    assert.equal(dirtyCtx.kind, "vault-file");
    assert.equal(dirtyCtx.data?.extension, "x".repeat(32));

    assert.equal(
        buildEmptyPaneContextMenuContext({
            canWrite: true,
            locationKind: "directory",
            mode: "vault",
            showHidden: false,
        }).kind,
        "stratomicon-files:empty-pane"
    );
    assert.equal(
        buildSidebarPlaceContextMenuContext(
            { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
            { isHome: true, isPinned: false }
        ).kind,
        "stratomicon-files:sidebar-place"
    );
});

test("resolveVaultActionNavigationTarget validates vault-file, vault-folder, and nom-entity contexts and rejects traversal", () => {
    assert.deepEqual(
        resolveVaultActionNavigationTarget(
            { data: { relativePath: "docs/sub/guide.md" }, kind: "vault-file" },
            { activeVaultPath: "/home/stefan/Vault", mode: "vault", pathSeparator: "/" }
        ),
        { directoryPath: "docs/sub", focusPath: "docs/sub/guide.md" }
    );
    assert.deepEqual(
        resolveVaultActionNavigationTarget(
            { data: { relativePath: "docs/sub/guide.nom" }, kind: "nom-entity" },
            { activeVaultPath: "/home/stefan/Vault", mode: "system", pathSeparator: "/" }
        ),
        {
            directoryPath: "/home/stefan/Vault/docs/sub",
            focusPath: "/home/stefan/Vault/docs/sub/guide.nom",
        }
    );
    assert.deepEqual(
        resolveVaultActionNavigationTarget(
            { data: { folderPath: "" }, kind: "vault-folder" },
            { activeVaultPath: "C:\\Users\\Stefan\\Vault", mode: "system", pathSeparator: "\\" }
        ),
        { directoryPath: "C:\\Users\\Stefan\\Vault", focusPath: null }
    );
    assert.deepEqual(
        resolveVaultActionNavigationTarget(
            { data: { folderPath: "projects/2026" }, kind: "vault-folder" },
            { activeVaultPath: "C:\\Users\\Stefan\\Vault", mode: "system", pathSeparator: "\\" }
        ),
        { directoryPath: "C:\\Users\\Stefan\\Vault\\projects\\2026", focusPath: null }
    );

    // Reject prototype-inherited folderPath / relativePath properties fail-closed.
    const inheritedFileData = Object.create({ relativePath: "docs/inherited.md" });
    const inheritedFolderData = Object.create({ folderPath: "docs" });
    assert.equal(
        resolveVaultActionNavigationTarget(
            { data: inheritedFileData, kind: "vault-file" },
            { activeVaultPath: "/home/stefan/Vault", mode: "vault", pathSeparator: "/" }
        ),
        null,
        "inherited relativePath must be rejected fail-closed"
    );
    assert.equal(
        resolveVaultActionNavigationTarget(
            { data: inheritedFolderData, kind: "vault-folder" },
            { activeVaultPath: "/home/stefan/Vault", mode: "vault", pathSeparator: "/" }
        ),
        null,
        "inherited folderPath must be rejected fail-closed"
    );

    // Reject traversal, hidden .stratomicon, encoded separators, BiDi/control chars, and wrong kinds fail-closed.
    const invalidInputs = [
        null,
        { data: { relativePath: "../secret.txt" }, kind: "vault-file" },
        { data: { relativePath: ".stratomicon/config.nom" }, kind: "vault-file" },
        { data: { relativePath: "docs%2Fnote.md" }, kind: "vault-file" },
        { data: { relativePath: "docs\\note.md" }, kind: "vault-file" },
        { data: { relativePath: "docs/evil\u202Etxt" }, kind: "vault-file" },
        { data: { folderPath: ".." }, kind: "vault-folder" },
        { data: { folderPath: "/etc/passwd" }, kind: "vault-folder" },
        { data: { relativePath: "" }, kind: "vault-file" },
        { data: { relativePath: "docs/a.md" }, kind: "text-input" },
    ];
    for (const candidate of invalidInputs) {
        assert.equal(
            resolveVaultActionNavigationTarget(candidate, {
                activeVaultPath: "/home/stefan/Vault",
                mode: "system",
                pathSeparator: "/",
            }),
            null,
            `invalid context ${JSON.stringify(candidate)} must fail closed`
        );
    }
});
