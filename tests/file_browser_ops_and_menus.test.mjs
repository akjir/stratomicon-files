// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";
import { createInitialExplorerState } from "../ui/file_browser_controller.js";
import {
    buildEmptyPaneContextMenu,
    buildEntryContextMenu,
    buildShortcutsCatalog,
    buildSidebarPlaceContextMenu,
    buildTabContextMenu,
} from "../ui/file_browser_menus.js";
import { createExplorerLocation } from "../ui/file_browser_model.js";
import { createFileOperations } from "../ui/file_browser_ops.js";
import {
    buildStubEntry,
    buildUndoMoveRecords,
    formatTransferStatus,
    partitionTransferEntries,
    runTransferBatch,
} from "../ui/file_browser_transfer.js";

const { createOverlayService } = STRATOMICON_UI.overlays;
const { navigateTab, openSplit } = STRATOMICON_UI.splitWorkspace;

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
            closeOtherTabs: record("closeOtherTabs"),
            closeSplitPane: record("closeSplitPane"),
            closeTab: record("closeTab"),
            compressEntries: record("compressEntries"),
            copyPath: record("copyPath"),
            copyToClipboard: record("copyToClipboard"),
            copyToOppositePane: record("copyToOppositePane"),
            createFile: record("createFile"),
            createFolder: record("createFolder"),
            cutToClipboard: record("cutToClipboard"),
            deleteEntriesPermanently: record("deleteEntriesPermanently"),
            duplicateEntries: record("duplicateEntries"),
            emptyTrash: record("emptyTrash"),
            hidePlace: record("hidePlace"),
            moveTabToPane: record("moveTabToPane"),
            moveToOppositePane: record("moveToOppositePane"),
            newTab: record("newTab"),
            openEntry: record("openEntry"),
            openInNewTab: record("openInNewTab"),
            openInOppositePane: record("openInOppositePane"),
            openTerminal: record("openTerminal"),
            paste: record("paste"),
            pasteIntoFolder: record("pasteIntoFolder"),
            previewEntry: record("previewEntry"),
            refreshPane: record("refreshPane"),
            renameEntry: record("renameEntry"),
            renamePlace: record("renamePlace"),
            restoreTrashEntries: record("restoreTrashEntries"),
            revealInExplorer: record("revealInExplorer"),
            splitFromTab: record("splitFromTab"),
            toggleExecutable: record("toggleExecutable"),
            togglePin: record("togglePin"),
            toggleShowHidden: record("toggleShowHidden"),
            toggleSplit: record("toggleSplit"),
            trashEntries: record("trashEntries"),
            trashPlace: record("trashPlace"),
        },
        calls,
    };
}

function findMenuItem(items, label) {
    return items.find((item) => item.type !== "separator" && item.label === label) ?? null;
}

function createOpsHarness(options = {}) {
    const documentObject = new MockDocument();
    const lifecycleController = new AbortController();
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.capabilities = makeCapabilities(options.capabilities);
    const initialPath = options.initialPath ?? (state.capabilities.mode === "vault" ? "" : "/home/stefan");
    const defaultLocation = createExplorerLocation(
        {
            kind: "directory",
            path: initialPath,
            title: state.capabilities.homeLabel,
            tooltip: initialPath || state.capabilities.homeLabel,
        },
        state.capabilities.homeLabel
    );
    state.workspace.defaultLocation = defaultLocation;
    navigateTab(state.workspace, "left", defaultLocation, { replaceHistory: true });

    const statuses = [];
    const navigated = [];
    let refreshCount = 0;
    const clipboardWritten = [];

    const adapter = {
        async cancelJob() {
            return false;
        },
        async compressEntries() {},
        async copyEntries(entries, targetDir) {
            const ok = entries.map((entry) => ({
                destinationPath: `${targetDir ? `${targetDir}/` : ""}${entry.name}`,
                errorCode: null,
                sourcePath: entry.path,
                status: "ok",
            }));
            return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
        },
        async createDirectory() {},
        async createFile() {},
        async deletePermanently() {},
        async duplicateEntries(entries) {
            return entries.map((entry) => `${entry.name} copy`);
        },
        async emptyTrash() {},
        async getCapabilities() {
            return state.capabilities;
        },
        async listDirectory(path) {
            return { entries: [], parentPath: null, path, truncated: false };
        },
        async listOpenWithApps() {
            return [];
        },
        async listPlaces() {
            return [];
        },
        async listRecents() {
            return [];
        },
        async listTrash() {
            return [];
        },
        async moveEntries(entries, targetDir) {
            const ok = entries.map((entry) => ({
                destinationPath: `${targetDir ? `${targetDir}/` : ""}${entry.name}`,
                errorCode: null,
                sourcePath: entry.path,
                status: "ok",
            }));
            return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
        },
        async openEntry() {},
        async openTerminal() {},
        async renameEntry() {
            return null;
        },
        async restoreTrashEntries() {},
        async revealInExplorer() {},
        async searchDirectory() {
            return [];
        },
        async setExecutable() {},
        async statPath() {
            return null;
        },
        async trashEntries() {},
        async unwatchDirectory() {},
        async watchDirectory() {
            return null;
        },
        ...options.adapter,
    };

    const overlays = options.overlays ?? createOverlayService({ documentObject, shell: options.shell ?? {} });
    const globalObject =
        "globalObject" in options
            ? options.globalObject
            : {
                  navigator: {
                      clipboard: {
                          async writeText(text) {
                              clipboardWritten.push(text);
                          },
                      },
                  },
              };

    const selectedByPane = { left: [], right: [] };
    const ops = createFileOperations({
        adapter,
        documentObject,
        getSelected: (paneId) => selectedByPane[paneId],
        globalObject,
        lifecycleSignal: lifecycleController.signal,
        navigatePane: async (paneId, location) => {
            navigated.push({ location, paneId });
            navigateTab(state.workspace, paneId, location);
        },
        notifyStatus: (message, tone = "info", undoHandler = null) => {
            statuses.push({ message, tone, undoHandler });
        },
        overlays,
        refreshAllPanes: async () => {
            refreshCount += 1;
            if (typeof options.onRefresh === "function") {
                await options.onRefresh();
            }
        },
        shell: options.shell ?? null,
        state,
    });

    return {
        adapter,
        clipboardWritten,
        documentObject,
        getRefreshCount: () => refreshCount,
        lifecycleController,
        navigated,
        ops,
        overlays,
        selectedByPane,
        state,
        statuses,
    };
}

// --- Section A: file_browser_menus.js ---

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
    assert.equal(findMenuItem(recentsMenu, "Close split pane")?.label, "Close split pane");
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
        isSplit: false,
        paneId: "left",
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
        ["createFolder", "createFile", "paste", "openTerminal", "toggleSplit", "toggleShowHidden", "refreshPane"]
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

    // Mixed file + folder selection right-clicked on the file in Vault mode must disable folder-blocked operations.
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
    assert.equal(findMenuItem(mixedMenu, "Rename...")?.disabled, true);
    assert.equal(findMenuItem(mixedMenu, "Duplicate")?.disabled, true);
    assert.equal(findMenuItem(mixedMenu, "Copy")?.disabled, true);
    assert.equal(findMenuItem(mixedMenu, "Cut")?.disabled, true);
    assert.equal(findMenuItem(mixedMenu, "Copy to opposite pane")?.disabled, true);
    assert.equal(findMenuItem(mixedMenu, "Move to opposite pane")?.disabled, true);
    assert.equal(findMenuItem(mixedMenu, "Delete...")?.disabled, true);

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
    assert.ok(calls.some((call) => call.name === "openEntry" && call.args[2] === "code"));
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
        ["openInNewTab", "openInOppositePane", "renamePlace", "hidePlace", "trashPlace"]
    );
});

test("buildTabContextMenu handles single vs split modes, tabCount <= 1, and invokes all callbacks", () => {
    const { actions, calls } = createMenuActionRecorder();

    const singleTabMenu = buildTabContextMenu("left", "tab-1", {
        actions,
        isSplit: false,
        tabCount: 1,
    });
    assert.equal(findMenuItem(singleTabMenu, "Close other tabs")?.disabled, true);
    for (const item of singleTabMenu) {
        if (item.type !== "separator" && typeof item.onSelect === "function") {
            item.onSelect();
        }
    }
    assert.deepEqual(
        calls.map((call) => call.name),
        ["newTab", "splitFromTab", "closeTab", "closeOtherTabs"]
    );

    calls.length = 0;
    const splitRightMenu = buildTabContextMenu("right", "tab-2", {
        actions,
        isSplit: true,
        tabCount: 3,
    });
    assert.equal(findMenuItem(splitRightMenu, "Move to left pane")?.label, "Move to left pane");
    assert.equal(findMenuItem(splitRightMenu, "Close other tabs")?.disabled, false);
    for (const item of splitRightMenu) {
        if (item.type !== "separator" && typeof item.onSelect === "function") {
            item.onSelect();
        }
    }
    assert.deepEqual(
        calls.map((call) => call.name),
        ["newTab", "moveTabToPane", "closeSplitPane", "closeTab", "closeOtherTabs"]
    );
    assert.deepEqual(calls[1].args, ["right", "tab-2", "left"]);
});

// --- Section B: file_browser_transfer.js ---

test("partitionTransferEntries catches self/descendant paths even on stub entries with isDir: false", () => {
    const caps = makeCapabilities();
    const stubFolder = buildStubEntry("/home/stefan/docs", "docs", false);
    const regularFile = makeEntry({ name: "readme.md", path: "/home/stefan/readme.md" });
    const sameParentFile = makeEntry({ name: "inside.txt", path: "/home/stefan/docs/sub/inside.txt" });

    const copyPartition = partitionTransferEntries(
        [stubFolder, regularFile, sameParentFile],
        "/home/stefan/docs/sub",
        "copy",
        caps
    );
    assert.equal(copyPartition.selfTargetCount, 1, "stub entry targeting descendant must be caught");
    assert.deepEqual(copyPartition.sameParentEntries.map((item) => item.path), [sameParentFile.path]);
    assert.deepEqual(copyPartition.crossDirEntries.map((item) => item.path), [regularFile.path]);

    const movePartition = partitionTransferEntries([sameParentFile], "/home/stefan/docs/sub", "move", caps);
    assert.equal(movePartition.sameParentEntries.length, 0);
    assert.equal(movePartition.crossDirEntries.length, 0);
});

test("buildUndoMoveRecords excludes replaced duplicates, Keep-both renames, and rootless system entries", () => {
    const item1 = makeEntry({ name: "a.txt", path: "/src1/a.txt" });
    const item2 = makeEntry({ name: "a.txt", path: "/src2/a.txt" });
    const renamed = makeEntry({ name: "b.txt", path: "/src1/b.txt" });
    const valid = makeEntry({ name: "c.txt", path: "/src1/c.txt" });
    const rootless = makeEntry({ name: "/", path: "/" });
    const entryByPath = new Map([
        [item1.path, item1],
        [item2.path, item2],
        [renamed.path, renamed],
        [valid.path, valid],
        [rootless.path, rootless],
    ]);

    const succeeded = [
        { destinationPath: "/dest/a.txt", errorCode: null, sourcePath: "/src1/a.txt", status: "ok" },
        { destinationPath: "/dest/a.txt", errorCode: null, sourcePath: "/src2/a.txt", status: "ok" },
        { destinationPath: "/dest/b (copy).txt", errorCode: null, sourcePath: "/src1/b.txt", status: "ok" },
        { destinationPath: "/dest/c.txt", errorCode: null, sourcePath: "/src1/c.txt", status: "ok" },
        { destinationPath: "/dest/", errorCode: null, sourcePath: "/", status: "ok" },
    ];
    const records = buildUndoMoveRecords(
        succeeded,
        entryByPath,
        new Set(["/src2/a.txt"]),
        "system",
        new Set(["/dest/a.txt"])
    );
    assert.deepEqual(
        records.map((record) => ({ movedPath: record.movedPath, parentDir: record.parentDir })),
        [{ movedPath: "/dest/c.txt", parentDir: "/src1" }]
    );

    // Vault root parent ("") remains valid and must NOT be skipped.
    const vaultItem = makeEntry({ name: "root.nom", path: "root.nom" });
    const vaultRecords = buildUndoMoveRecords(
        [{ destinationPath: "docs/root.nom", errorCode: null, sourcePath: "root.nom", status: "ok" }],
        new Map([[vaultItem.path, vaultItem]]),
        new Set(),
        "vault",
        new Set()
    );
    assert.deepEqual(vaultRecords, [{ entry: vaultItem, movedPath: "docs/root.nom", parentDir: "" }]);
});

test("formatTransferStatus guards okCount === 0 and covers every status branch", () => {
    const empty = { cancelled: false, failed: [], outcomes: [], replacedSourcePaths: new Set(), skipped: [], succeeded: [] };
    assert.deepEqual(formatTransferStatus("Copied", empty), {
        message: "No items transferred.",
        tone: "info",
    });
    assert.deepEqual(formatTransferStatus("Moved", empty), {
        message: "No items transferred.",
        tone: "info",
    });

    const okItem = { destinationPath: "/d/a", errorCode: null, sourcePath: "/s/a", status: "ok" };
    const skipItem = { destinationPath: null, errorCode: null, sourcePath: "/s/b", status: "skipped" };
    const failItem = { destinationPath: null, errorCode: "eacces", sourcePath: "/s/c", status: "error" };

    assert.deepEqual(formatTransferStatus("Copied", { ...empty, cancelled: true }), {
        message: "Copy cancelled.",
        tone: "info",
    });
    assert.deepEqual(formatTransferStatus("Moved", { ...empty, cancelled: true, skipped: [skipItem] }), {
        message: "Skipped 1 item (remaining cancelled).",
        tone: "info",
    });
    assert.deepEqual(formatTransferStatus("Copied", { ...empty, skipped: [skipItem, skipItem] }), {
        message: "Skipped 2 items.",
        tone: "info",
    });
    assert.deepEqual(formatTransferStatus("Moved", { ...empty, failed: [failItem] }), {
        message: "Move failed (eacces).",
        tone: "error",
    });
    assert.deepEqual(
        formatTransferStatus("Moved", {
            ...empty,
            cancelled: true,
            failed: [failItem],
            skipped: [skipItem],
            succeeded: [okItem, okItem],
        }),
        {
            message: "Moved 2 items (1 failed, 1 skipped, remaining cancelled).",
            tone: "error",
        }
    );
    assert.deepEqual(formatTransferStatus("Copied", { ...empty, skipped: [skipItem], succeeded: [okItem] }), {
        message: "Copied 1 item (1 skipped).",
        tone: "info",
    });
    assert.deepEqual(formatTransferStatus("Copied", { ...empty, succeeded: [okItem] }), {
        message: "Copied 1 item.",
        tone: "success",
    });
});

test("runTransferBatch skips statPath during Skip all / Keep both all, handles aborts, and falls through unreplaceable Replace all", async () => {
    const fileA = makeEntry({ name: "a.txt", path: "/src/a.txt" });
    const fileB = makeEntry({ name: "b.txt", path: "/src/b.txt" });
    const fileC = makeEntry({ name: "c.txt", path: "/src/c.txt" });
    const entryByPath = new Map([
        [fileA.path, fileA],
        [fileB.path, fileB],
        [fileC.path, fileC],
    ]);

    // 1. Skip all calls statPath ONLY for the first conflict, not remaining conflicts.
    let statCalls = 0;
    const skipAllResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries, _targetDir, opts) {
                if (opts.conflictPolicy === "fail") {
                    const conflicts = entries.map((e) => ({
                        destinationPath: null,
                        errorCode: "system_fs_conflict",
                        sourcePath: e.path,
                        status: "error",
                    }));
                    return { failed: conflicts, outcomes: conflicts, skipped: [], succeeded: [] };
                }
                return { failed: [], outcomes: [], skipped: [], succeeded: [] };
            },
            async statPath(destPath) {
                statCalls += 1;
                return makeEntry({ path: destPath });
            },
        },
        capabilities: makeCapabilities(),
        crossDirEntries: [fileA, fileB, fileC],
        entryByPath,
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: {
            async choose() {
                return { actionId: "skip", applyToAll: true };
            },
        },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(skipAllResult.skipped.length, 3);
    assert.equal(statCalls, 1, "Skip all must not call statPath on subsequent conflicts");

    // 2. Abort between sameParentEntries and crossDirEntries stops before crossDirEntries.
    const midBatchController = new AbortController();
    let crossDirCalled = false;
    const midBatchResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries, targetDir, opts) {
                if (opts.conflictPolicy === "rename") {
                    midBatchController.abort();
                    const ok = entries.map((e) => ({
                        destinationPath: `${targetDir}/${e.name} copy`,
                        errorCode: null,
                        sourcePath: e.path,
                        status: "ok",
                    }));
                    return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
                }
                crossDirCalled = true;
                return { failed: [], outcomes: [], skipped: [], succeeded: [] };
            },
        },
        capabilities: makeCapabilities(),
        crossDirEntries: [fileB],
        entryByPath,
        lifecycleSignal: midBatchController.signal,
        mode: "copy",
        overlays: { async choose() { return null; } },
        sameParentEntries: [fileA],
        targetDir: "/dest",
    });
    assert.equal(crossDirCalled, false, "must not start crossDirEntries after abort");
    assert.equal(midBatchResult.cancelled, true);

    // 3. Abort during initial crossDir transfer with conflicts must set cancelled = true (not drop conflicts silently).
    const conflictAbortController = new AbortController();
    const droppedConflictResult = await runTransferBatch({
        adapter: {
            async moveEntries(entries) {
                conflictAbortController.abort();
                const failed = entries.map((e) => ({
                    destinationPath: null,
                    errorCode: "system_fs_conflict",
                    sourcePath: e.path,
                    status: "error",
                }));
                return { failed, outcomes: failed, skipped: [], succeeded: [] };
            },
        },
        capabilities: makeCapabilities(),
        crossDirEntries: [fileA],
        entryByPath,
        lifecycleSignal: conflictAbortController.signal,
        mode: "move",
        overlays: { async choose() { throw new Error("must not prompt when aborted"); } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(droppedConflictResult.cancelled, true);

    // 4. Abort immediately after statPath cancels without opening conflict dialog.
    const postStatController = new AbortController();
    let promptCalled = false;
    const postStatResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                const failed = entries.map((e) => ({
                    destinationPath: null,
                    errorCode: "system_fs_conflict",
                    sourcePath: e.path,
                    status: "error",
                }));
                return { failed, outcomes: failed, skipped: [], succeeded: [] };
            },
            async statPath(destPath) {
                postStatController.abort();
                return makeEntry({ path: destPath });
            },
        },
        capabilities: makeCapabilities(),
        crossDirEntries: [fileA],
        entryByPath,
        lifecycleSignal: postStatController.signal,
        mode: "copy",
        overlays: {
            async choose() {
                promptCalled = true;
                return { actionId: "skip", applyToAll: false };
            },
        },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(promptCalled, false);
    assert.equal(postStatResult.cancelled, true);

    // 5. Replace all encountering a non-replaceable target falls through to prompt with Replace disabled.
    const vaultNom = makeEntry({ documentId: "doc-1", isNom: true, name: "a.nom", path: "src/a.nom" });
    const vaultTxt = makeEntry({ documentId: null, isNom: false, name: "b.txt", path: "src/b.txt" });
    const promptSpecs = [];
    const fallthroughResult = await runTransferBatch({
        adapter: {
            async moveEntries(entries, targetDir, opts) {
                if (opts.conflictPolicy === "fail") {
                    const failed = entries.map((e) => ({
                        destinationPath: null,
                        errorCode: "system_fs_conflict",
                        sourcePath: e.path,
                        status: "error",
                    }));
                    return { failed, outcomes: failed, skipped: [], succeeded: [] };
                }
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}/${opts.conflictPolicy === "rename" ? `${e.name} copy` : e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async statPath(destPath) {
                if (destPath === "dest/a.nom") {
                    return makeEntry({ documentId: "doc-existing", isNom: true, name: "a.nom", path: destPath });
                }
                return makeEntry({ documentId: null, isNom: false, name: "b.txt", path: destPath });
            },
        },
        capabilities: makeCapabilities({
            canDeleteNonNom: false,
            canTrash: false,
            mode: "vault",
        }),
        crossDirEntries: [vaultNom, vaultTxt],
        entryByPath: new Map([
            [vaultNom.path, vaultNom],
            [vaultTxt.path, vaultTxt],
        ]),
        lifecycleSignal: new AbortController().signal,
        mode: "move",
        overlays: {
            async choose(spec) {
                promptSpecs.push(spec);
                if (promptSpecs.length === 1) {
                    return { actionId: "replace", applyToAll: true };
                }
                return { actionId: "rename", applyToAll: false };
            },
        },
        sameParentEntries: [],
        targetDir: "dest",
    });
    assert.equal(promptSpecs.length, 2, "unreplaceable item under Replace all must re-prompt user");
    assert.equal(promptSpecs[0].choices.find((c) => c.id === "replace")?.disabled, false);
    assert.equal(promptSpecs[1].choices.find((c) => c.id === "replace")?.disabled, true);
    assert.equal(fallthroughResult.succeeded.length, 2);
});

test("runTransferBatch replacement handles type mismatches, preserves error codes, and gates Vault case-differing copies", async () => {
    const fileEntry = makeEntry({ isDir: false, name: "item", path: "/src/item" });

    // 1. Trash-capable System-FS passes existingTarget.isDir (true) instead of entry.isDir (false) to trashEntries.
    const trashedStubs = [];
    const trashReplaceResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries, targetDir, opts) {
                if (trashedStubs.length === 0 && opts.conflictPolicy === "fail") {
                    const f = [{ destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" }];
                    return { failed: f, outcomes: f, skipped: [], succeeded: [] };
                }
                const ok = [{ destinationPath: `${targetDir}/item`, errorCode: null, sourcePath: entries[0].path, status: "ok" }];
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async statPath(destPath) {
                return makeEntry({ isDir: true, name: "item", path: destPath });
            },
            async trashEntries(entries) {
                trashedStubs.push(...entries);
            },
        },
        capabilities: makeCapabilities({ canTrash: true }),
        crossDirEntries: [fileEntry],
        entryByPath: new Map([[fileEntry.path, fileEntry]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(trashReplaceResult.succeeded.length, 1);
    assert.equal(trashedStubs[0].isDir, true, "trash stub must use existingTarget.isDir");

    // 2. Non-Trash System-FS deletes colliding target on file-replacing-dir OR dir-replacing-file type mismatch before retry.
    const dirEntry = makeEntry({ isDir: true, name: "item", path: "/src/item" });
    const deletedTargets = [];
    const retryPolicies = [];
    const nonTrashMismatch = await runTransferBatch({
        adapter: {
            async copyEntries(entries, targetDir, opts) {
                retryPolicies.push(opts.conflictPolicy);
                if (deletedTargets.length === 0) {
                    const f = [{ destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" }];
                    return { failed: f, outcomes: f, skipped: [], succeeded: [] };
                }
                const ok = [{ destinationPath: `${targetDir}/item`, errorCode: null, sourcePath: entries[0].path, status: "ok" }];
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async deletePermanently(entries) {
                deletedTargets.push(...entries);
            },
            async statPath(destPath) {
                return makeEntry({ isDir: false, name: "item", path: destPath });
            },
        },
        capabilities: makeCapabilities({ canDeleteNonNom: true, canTrash: false }),
        crossDirEntries: [dirEntry],
        entryByPath: new Map([[dirEntry.path, dirEntry]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(deletedTargets.length, 1, "dir replacing file must delete colliding file target");
    assert.equal(nonTrashMismatch.succeeded.length, 1);
    assert.equal(retryPolicies[retryPolicies.length - 1], "overwrite");

    // 3. Thrown error with structured `.code` preserves that errorCode instead of generic replace_failed.
    const codedErrorResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                const f = [{ destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" }];
                return { failed: f, outcomes: f, skipped: [], succeeded: [] };
            },
            async statPath(destPath) {
                return makeEntry({ path: destPath });
            },
            async trashEntries() {
                throw Object.assign(new Error("Denied"), { code: "permission_denied" });
            },
        },
        capabilities: makeCapabilities({ canTrash: true }),
        crossDirEntries: [fileEntry],
        entryByPath: new Map([[fileEntry.path, fileEntry]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(codedErrorResult.failed[0].errorCode, "permission_denied");

    // 4. Vault case-differing non-.nom copy conflict (src/note.md -> dest/Note.md) disables Replace when !canDeleteNonNom.
    const lowerNote = makeEntry({ documentId: null, isNom: false, name: "note.md", path: "src/note.md" });
    let capturedSpec = null;
    await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                const f = [{ destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" }];
                return { failed: f, outcomes: f, skipped: [], succeeded: [] };
            },
            async statPath() {
                return makeEntry({ documentId: null, isNom: false, name: "Note.md", path: "dest/Note.md" });
            },
        },
        capabilities: makeCapabilities({ canCopy: true, canDeleteNonNom: false, canTrash: false, mode: "vault" }),
        crossDirEntries: [lowerNote],
        entryByPath: new Map([[lowerNote.path, lowerNote]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: {
            async choose(spec) {
                capturedSpec = spec;
                return { actionId: "skip", applyToAll: false };
            },
        },
        sameParentEntries: [],
        targetDir: "dest",
    });
    assert.equal(
        capturedSpec?.choices.find((choice) => choice.id === "replace")?.disabled,
        true,
        "case-differing Vault non-.nom copy requires deleteVaultFile"
    );
});

// --- Section C: file_browser_ops.js ---

test("executeTransfer groups move Undo by parentDir, validates Undo/Redo failure, and surfaces mixed selfTargetCount", async () => {
    const moveCalls = [];
    let failNextMove = false;
    const harness = createOpsHarness({
        adapter: {
            async moveEntries(entries, targetDir, options) {
                moveCalls.push({ entries: entries.map((e) => e.path), options, targetDir });
                if (failNextMove) {
                    const f = entries.map((e) => ({
                        destinationPath: null,
                        errorCode: "system_fs_conflict",
                        sourcePath: e.path,
                        status: "error",
                    }));
                    return { failed: f, outcomes: f, skipped: [], succeeded: [] };
                }
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}/${e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
        },
    });

    const a1 = makeEntry({ name: "a1.txt", path: "/srcA/a1.txt" });
    const a2 = makeEntry({ name: "a2.txt", path: "/srcA/a2.txt" });
    const b1 = makeEntry({ name: "b1.txt", path: "/srcB/b1.txt" });
    const selfDir = makeEntry({ isDir: true, name: "dest", path: "/dest" });

    await harness.ops.executeTransfer([a1, a2, b1, selfDir], "/dest", "move");
    assert.equal(moveCalls.length, 1);
    const moveNotice = harness.statuses[harness.statuses.length - 1];
    assert.equal(moveNotice.tone, "warn");
    assert.ok(moveNotice.message.includes("Moved 3 items"), `expected moved count, got ${moveNotice.message}`);
    assert.ok(moveNotice.message.includes("targeting"), `expected self-target warning, got ${moveNotice.message}`);
    assert.equal(typeof moveNotice.undoHandler, "function");

    // Undo groups a1 & a2 into ONE call for /srcA and ONE call for /srcB, passing conflictPolicy: "fail".
    moveCalls.length = 0;
    await harness.ops.runUndo();
    assert.equal(moveCalls.length, 2, "must batch Undo moveEntries by unique parentDir");
    assert.deepEqual(moveCalls[0], {
        entries: ["/dest/a1.txt", "/dest/a2.txt"],
        options: { conflictPolicy: "fail" },
        targetDir: "/srcA",
    });
    assert.deepEqual(moveCalls[1], {
        entries: ["/dest/b1.txt"],
        options: { conflictPolicy: "fail" },
        targetDir: "/srcB",
    });

    // Redo fails when host reports conflict and must NOT push back to undoStack or claim "Redid".
    failNextMove = true;
    await harness.ops.runRedo();
    assert.equal(harness.state.undoStack.length, 0);
    assert.equal(harness.statuses[harness.statuses.length - 1].tone, "error");
    assert.ok(harness.statuses[harness.statuses.length - 1].message.includes("system_fs_conflict"));
});

test("runUndo/runRedo enforce re-entrancy lock, historyEpoch guard, stack caps, and stale toast isolation", async () => {
    const harness = createOpsHarness();
    let releaseFirstUndo = null;
    let undoExecutions = 0;

    // 1. Push 35 actions -> undoStack capped at 30.
    for (let index = 0; index < 35; index += 1) {
        harness.state.undoStack.push({
            label: `op-${index}`,
            redo: async () => {},
            undo: async () => {},
        });
    }
    // Push via renameEntry to trigger pushUndoAction cap and bind toast Undo handler.
    const renamed = makeEntry({ name: "first.txt", path: "/home/stefan/first.txt" });
    harness.overlays.prompt = async () => "second.txt";
    await harness.ops.renameEntry("left", renamed);
    assert.equal(harness.state.undoStack.length, 30, "undoStack must be capped at MAX_UNDO_HISTORY");
    const firstToastUndo = harness.statuses[harness.statuses.length - 1].undoHandler;
    assert.equal(typeof firstToastUndo, "function");

    // Push a second rename so firstToastUndo is now stale!
    harness.overlays.prompt = async () => "third.txt";
    await harness.ops.renameEntry("left", makeEntry({ name: "second.txt", path: "/home/stefan/second.txt" }));
    const stackBeforeStaleClick = harness.state.undoStack.length;
    firstToastUndo();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
        harness.state.undoStack.length,
        stackBeforeStaleClick,
        "clicking an older toast Undo must NOT undo a newer operation"
    );

    // 2. Re-entrancy lock: second concurrent runUndo while first is awaiting is ignored.
    harness.state.undoStack.push({
        label: "slow-op",
        redo: async () => {},
        undo: () =>
            new Promise((resolve) => {
                undoExecutions += 1;
                releaseFirstUndo = resolve;
            }),
    });
    const firstRun = harness.ops.runUndo();
    const secondRun = harness.ops.runUndo();
    assert.equal(undoExecutions, 1, "concurrent runUndo must be ignored while undoInProgress");
    releaseFirstUndo();
    await Promise.all([firstRun, secondRun]);
    assert.equal(harness.state.redoStack.length, 1);

    // 3. historyEpoch change mid-await prevents pushing stale action to redoStack and skips refresh.
    const refreshBeforeEpoch = harness.getRefreshCount();
    harness.state.historyEpoch = 1;
    harness.state.undoStack.push({
        label: "vault-switched-op",
        redo: async () => {},
        undo: async () => {
            harness.state.historyEpoch = 2;
        },
    });
    const redoLenBefore = harness.state.redoStack.length;
    await harness.ops.runUndo();
    assert.equal(harness.state.redoStack.length, redoLenBefore, "stale epoch must not push onto redoStack");
    assert.equal(harness.getRefreshCount(), refreshBeforeEpoch, "stale epoch must skip refreshAllPanes");

    // 4. redoStack is also capped at 30.
    harness.state.redoStack.length = 0;
    for (let index = 0; index < 30; index += 1) {
        harness.state.redoStack.push({ label: `r-${index}`, redo: async () => {}, undo: async () => {} });
    }
    harness.state.undoStack.push({ label: "overflow-redo", redo: async () => {}, undo: async () => {} });
    await harness.ops.runUndo();
    assert.equal(harness.state.redoStack.length, 30, "redoStack must be capped at MAX_UNDO_HISTORY");
});

test("createFile prevents Vault 0-byte truncation (case-insensitively), captures targetDir, and createFolder validates post-prompt", async () => {
    const createdFiles = [];
    const createdDirs = [];
    let promptSpec = null;
    const harness = createOpsHarness({
        adapter: {
            async createDirectory(parent, name) {
                createdDirs.push({ name, parent });
            },
            async createFile(parent, name) {
                createdFiles.push({ name, parent });
            },
        },
        capabilities: makeCapabilities({ mode: "vault" }),
        initialPath: "docs",
    });
    harness.state.panes.left.entries = [
        makeEntry({ name: "Notes.txt", path: "docs/Notes.txt" }),
    ];

    // 1. Validate rejects existing sibling case-insensitively AND post-prompt guard blocks non-validating host prompt!
    harness.overlays.prompt = async (spec) => {
        promptSpec = spec;
        return "notes.txt";
    };
    await harness.ops.createFile("left");
    assert.ok(promptSpec.validate("notes.txt"), "validate must reject case-insensitive duplicate in Vault");
    assert.equal(createdFiles.length, 0, "createFile must NEVER truncate existing file even if prompt bypasses validate");
    assert.equal(harness.statuses[harness.statuses.length - 1].tone, "error");

    // 2. Capturing targetDir before prompt preserves original target even if tab navigates during prompt.
    harness.overlays.prompt = async () => {
        navigateTab(
            harness.state.workspace,
            "left",
            createExplorerLocation({ kind: "directory", path: "other", title: "other" }, "Vault")
        );
        return "fresh.txt";
    };
    await harness.ops.createFile("left");
    assert.deepEqual(createdFiles, [{ name: "fresh.txt", parent: "docs" }]);

    // 3. createFolder rejects path traversal returned from non-validating host prompt.
    harness.overlays.prompt = async () => "../escape";
    await harness.ops.createFolder("left");
    assert.equal(createdDirs.length, 0);
    assert.equal(harness.statuses[harness.statuses.length - 1].tone, "error");
});

test("duplicateEntries groups expanded tree children by actual parentDir and refreshes panes on partial failure", async () => {
    const duplicateCalls = [];
    let shouldFail = false;
    const harness = createOpsHarness({
        adapter: {
            async duplicateEntries(entries, parentDir, siblingNames) {
                duplicateCalls.push({ entries: entries.map((e) => e.path), parentDir, siblingNames });
                if (shouldFail) {
                    throw new Error("Disk full");
                }
                return entries.map((e) => `${e.name} copy`);
            },
        },
        capabilities: makeCapabilities({ mode: "vault" }),
        initialPath: "docs",
    });

    const rootFile = makeEntry({ name: "top.txt", path: "docs/top.txt" });
    const nestedFile = makeEntry({ name: "inner.txt", path: "docs/sub/inner.txt" });
    const nestedSibling = makeEntry({ name: "other.txt", path: "docs/sub/other.txt" });
    harness.state.panes.left.entries = [rootFile, makeEntry({ isDir: true, name: "sub", path: "docs/sub" })];
    harness.state.panes.left.expandedChildren.set("docs/sub", [nestedFile, nestedSibling]);

    await harness.ops.duplicateEntries("left", [rootFile, nestedFile]);
    assert.equal(duplicateCalls.length, 2);
    assert.deepEqual(duplicateCalls[0], {
        entries: ["docs/top.txt"],
        parentDir: "docs",
        siblingNames: ["top.txt", "sub"],
    });
    assert.deepEqual(duplicateCalls[1], {
        entries: ["docs/sub/inner.txt"],
        parentDir: "docs/sub",
        siblingNames: ["inner.txt", "other.txt"],
    });

    // Partial/thrown error still triggers refreshAllPanes to prevent stale UI.
    shouldFail = true;
    const refreshesBefore = harness.getRefreshCount();
    await harness.ops.duplicateEntries("left", [rootFile]);
    assert.equal(harness.getRefreshCount(), refreshesBefore + 1);
});

test("deletePermanently, trashEntries, emptyTrash, compressEntries, openEntry, copyPath, and previewEntry enforce safety guards", async () => {
    let confirmCalls = 0;
    let deletedCalls = 0;
    let emptiedTrash = false;
    let trashedBatches = [];
    let compressedCalls = [];
    let openCalls = [];

    // 1. Vault deletePermanently pre-checks non-.nom files before confirmation.
    const vaultHarness = createOpsHarness({
        adapter: {
            async deletePermanently() {
                deletedCalls += 1;
            },
        },
        capabilities: makeCapabilities({ canDeleteNonNom: false, canTrash: false, mode: "vault" }),
    });
    vaultHarness.overlays.confirm = async () => {
        confirmCalls += 1;
        return true;
    };
    const nonNom = makeEntry({ documentId: null, isNom: false, name: "pic.png", path: "pic.png" });
    const nomDoc = makeEntry({ documentId: "doc-1", isNom: true, name: "note.nom", path: "note.nom" });
    await vaultHarness.ops.deletePermanently("left", [nomDoc, nonNom]);
    assert.equal(confirmCalls, 0, "must reject non-.nom Vault selection before confirmation");
    assert.equal(deletedCalls, 0);

    await vaultHarness.ops.deletePermanently("left", [nomDoc]);
    assert.equal(confirmCalls, 1);
    assert.equal(deletedCalls, 1);

    // 2. emptyTrash & trashEntries gate !canTrash before confirm/IPC, and trashEntries filters trashed entries.
    await vaultHarness.ops.emptyTrash();
    assert.equal(confirmCalls, 1, "emptyTrash must gate !canTrash before confirmation");
    await vaultHarness.ops.trashEntries("left", [nomDoc]);
    assert.equal(vaultHarness.statuses[vaultHarness.statuses.length - 1].tone, "error");

    const sysHarness = createOpsHarness({
        adapter: {
            async compressEntries(entries, archiveName, targetDir) {
                compressedCalls.push({ archiveName, entries: entries.map((e) => e.path), targetDir });
            },
            async emptyTrash() {
                emptiedTrash = true;
            },
            async listOpenWithApps() {
                return [
                    { id: "nvim", isDefault: true, name: "Neovim" },
                    { id: "code", isDefault: false, name: "VS Code" },
                ];
            },
            async openEntry(entry, appId) {
                openCalls.push({ appId, path: entry.path });
            },
            async trashEntries(entries) {
                trashedBatches.push(entries.map((e) => e.path));
            },
        },
        capabilities: makeCapabilities({ canOpenWith: false }),
        globalObject: {},
    });

    const activeFile = makeEntry({ name: "a.txt", path: "/home/stefan/a.txt" });
    const trashedFile = makeEntry({
        name: "old.txt",
        originalPath: "/home/stefan/old.txt",
        path: "/trash/old.txt",
        trashId: "t-1",
    });
    const trashedDir = makeEntry({
        isDir: true,
        name: "old-dir",
        originalPath: "/home/stefan/old-dir",
        path: "/trash/old-dir",
        trashId: "t-2",
    });

    await sysHarness.ops.trashEntries("left", [activeFile, trashedFile]);
    assert.deepEqual(trashedBatches, [["/home/stefan/a.txt"]]);

    sysHarness.overlays.confirm = async () => true;
    await sysHarness.ops.emptyTrash();
    assert.equal(emptiedTrash, true);

    // 3. compressEntries blocks path injection when host prompt ignores validate, and gates canCompress.
    sysHarness.overlays.prompt = async () => "../../evil.zip";
    await sysHarness.ops.compressEntries("left", [activeFile, trashedFile]);
    assert.equal(compressedCalls.length, 0, "unsafe archiveName must be rejected after prompt");
    sysHarness.overlays.prompt = async () => "  bundle.zip  ";
    await sysHarness.ops.compressEntries("left", [activeFile, trashedFile]);
    assert.deepEqual(compressedCalls, [
        { archiveName: "bundle.zip", entries: ["/home/stefan/a.txt"], targetDir: "/home/stefan" },
    ]);

    sysHarness.state.capabilities.canCompress = false;
    await sysHarness.ops.compressEntries("left", [activeFile]);
    assert.equal(compressedCalls.length, 1);

    // 4. openEntry in System mode gates non-dir on canOpenWith.
    await sysHarness.ops.openEntry("left", activeFile, null);
    assert.equal(openCalls.length, 0);
    assert.equal(sysHarness.statuses[sysHarness.statuses.length - 1].tone, "error");

    // 5. copyPath without clipboard warns instead of false "Copied path".
    await sysHarness.ops.copyPath(trashedFile);
    assert.equal(sysHarness.statuses[sysHarness.statuses.length - 1].message, "Clipboard is unavailable in this environment.");
    assert.equal(sysHarness.statuses[sysHarness.statuses.length - 1].tone, "warn");

    // copyPath with clipboard prefers originalPath for trashed entries, and prefers shell.copyText when available.
    const clipHarness = createOpsHarness();
    await clipHarness.ops.copyPath(trashedFile);
    assert.deepEqual(clipHarness.clipboardWritten, ["/home/stefan/old.txt"]);

    const shellCopied = [];
    const shellClipHarness = createOpsHarness({
        shell: {
            async copyText(text) {
                shellCopied.push(text);
                return true;
            },
        },
    });
    await shellClipHarness.ops.copyPath(trashedFile);
    assert.deepEqual(shellCopied, ["/home/stefan/old.txt"]);
    assert.deepEqual(shellClipHarness.clipboardWritten, []);

    // 6. previewEntry on trashed folder must NOT re-open preview modal infinitely when CTA is clicked.
    sysHarness.ops.previewEntry("left", trashedDir);
    const previewModalsBefore = sysHarness.documentObject.body.querySelectorAll(".skit-modal-backdrop").length;
    const ctaBtn = sysHarness.documentObject.body.querySelector("[data-sf-inspector-open]");
    assert.ok(ctaBtn);
    ctaBtn.dispatchEvent({ type: "click" });
    assert.equal(
        sysHarness.documentObject.body.querySelectorAll(".skit-modal-backdrop").length,
        previewModalsBefore,
        "clicking CTA on a trashed folder must not re-open Quick Preview"
    );
    sysHarness.overlays.closeAll();

    // 7. previewEntry loads async openWithApps, updates CTA on select change, and opens with chosen app.
    sysHarness.state.capabilities.canOpenWith = true;
    sysHarness.ops.previewEntry("left", activeFile);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const selectEl = sysHarness.documentObject.body.querySelector("[data-sf-opens-with]");
    const fileOpenBtn = sysHarness.documentObject.body.querySelector("[data-sf-inspector-open]");
    assert.ok(selectEl && fileOpenBtn);
    selectEl.value = "code";
    selectEl.dispatchEvent({ type: "change" });
    assert.ok(fileOpenBtn.textContent.includes("Open with VS Code"));
    fileOpenBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(openCalls, [{ appId: "code", path: "/home/stefan/a.txt" }]);
});

test("importExternalDrop strips trailing slashes, deduplicates paths, chunks statPath by 16, and aborts cleanly", async () => {
    let activeStat = 0;
    let peakStatConcurrency = 0;
    const copiedBatches = [];
    const harness = createOpsHarness({
        adapter: {
            async copyEntries(entries, targetDir) {
                copiedBatches.push({
                    entries: entries.map((e) => ({ name: e.name, path: e.path })),
                    targetDir,
                });
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}/${e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async statPath() {
                activeStat += 1;
                peakStatConcurrency = Math.max(peakStatConcurrency, activeStat);
                await new Promise((resolve) => setTimeout(resolve, 0));
                activeStat -= 1;
                return null;
            },
        },
    });

    const droppedPaths = [];
    for (let index = 0; index < 20; index += 1) {
        droppedPaths.push(`/tmp/dir-${index}/`);
    }
    // Add duplicate with and without trailing slash.
    droppedPaths.push("/tmp/dir-0", "/tmp/dir-0/");

    await harness.ops.importExternalDrop("left", droppedPaths);
    assert.equal(peakStatConcurrency <= 16, true, `expected chunk concurrency <= 16, got ${peakStatConcurrency}`);
    assert.equal(copiedBatches.length, 1);
    assert.equal(copiedBatches[0].entries.length, 20, "duplicate drop paths must be deduplicated");
    assert.equal(copiedBatches[0].entries[0].name, "dir-0", "trailing slash must not yield empty fallback basename");

    // Abort mid-chunking prevents executeTransfer from running.
    let transferAfterAbort = false;
    const abortHarness = createOpsHarness({
        adapter: {
            async copyEntries() {
                transferAfterAbort = true;
                return { failed: [], outcomes: [], skipped: [], succeeded: [] };
            },
            async statPath(candidate) {
                if (candidate === "/tmp/item-0") {
                    abortHarness.lifecycleController.abort();
                }
                return null;
            },
        },
    });
    await abortHarness.ops.importExternalDrop(
        "left",
        Array.from({ length: 20 }, (_, i) => `/tmp/item-${i}`)
    );
    assert.equal(transferAfterAbort, false);
});

test("paste performs a single refreshAllPanes on Cut and preserves clipboard if overwritten mid-transfer", async () => {
    const cutFile = makeEntry({ name: "cut.txt", path: "/src/cut.txt" });
    const newCopyFile = makeEntry({ name: "fresh.txt", path: "/src/fresh.txt" });

    // 1. Normal Cut paste calls refreshAllPanes exactly ONCE and clears cut clipboard.
    const harness = createOpsHarness();
    harness.state.clipboard = { entries: [cutFile], mode: "cut" };
    await harness.ops.paste("left", "/dest");
    assert.equal(harness.getRefreshCount(), 1, "Cut paste must call refreshAllPanes once, not twice");
    assert.equal(harness.state.clipboard.entries.length, 0);
    assert.equal(harness.state.clipboard.mode, "copy");

    // 2. If clipboard changes to "copy" while Cut is awaiting conflict resolution, Cut must NOT wipe the new clipboard!
    const raceHarness = createOpsHarness({
        adapter: {
            async moveEntries(entries, targetDir) {
                raceHarness.state.clipboard = { entries: [newCopyFile], mode: "copy" };
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}/${e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
        },
    });
    raceHarness.state.clipboard = { entries: [cutFile], mode: "cut" };
    await raceHarness.ops.paste("left", "/dest");
    assert.equal(raceHarness.state.clipboard.mode, "copy");
    assert.deepEqual(raceHarness.state.clipboard.entries.map((e) => e.path), [newCopyFile.path]);
});

test("transferToOppositePane validates split state, opposite directory, and transfers selection", async () => {
    const transferred = [];
    const harness = createOpsHarness({
        adapter: {
            async copyEntries(entries, targetDir) {
                transferred.push({ entries: entries.map((e) => e.path), targetDir });
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}/${e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
        },
    });
    const doc = makeEntry({ name: "a.txt", path: "/home/stefan/a.txt" });
    harness.selectedByPane.left = [doc];

    // Not split -> info toast.
    await harness.ops.transferToOppositePane("left", "copy");
    assert.equal(transferred.length, 0);
    assert.equal(harness.statuses[harness.statuses.length - 1].tone, "info");

    // Split with opposite pane on Recents -> error toast.
    openSplit(harness.state.workspace, createExplorerLocation({ kind: "recents", title: "Recents" }));
    await harness.ops.transferToOppositePane("left", "copy");
    assert.equal(transferred.length, 0);
    assert.equal(harness.statuses[harness.statuses.length - 1].tone, "error");

    // Opposite pane on directory -> transfers cleanly.
    navigateTab(
        harness.state.workspace,
        "right",
        createExplorerLocation({ kind: "directory", path: "/dest", title: "dest" }, "Home")
    );
    await harness.ops.transferToOppositePane("left", "copy");
    assert.deepEqual(transferred, [{ entries: ["/home/stefan/a.txt"], targetDir: "/dest" }]);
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

test("transfer batch covers pre-aborted sameParent, non-conflict errors, missing entries, duplicate-basename batch replace, and non-coded errors", async () => {
    const fileA = makeEntry({ name: "a.txt", path: "/src1/a.txt" });
    const fileA2 = makeEntry({ name: "a.txt", path: "/src2/a.txt" });
    const fileB = makeEntry({ name: "b.txt", path: "/src1/b.txt" });

    // 1. Pre-aborted signal before sameParentEntries returns cancelled immediately.
    const preAborted = new AbortController();
    preAborted.abort();
    const abortedSame = await runTransferBatch({
        adapter: {
            async copyEntries() {
                throw new Error("must not invoke adapter when pre-aborted");
            },
        },
        capabilities: makeCapabilities(),
        crossDirEntries: [],
        entryByPath: new Map([[fileA.path, fileA]]),
        lifecycleSignal: preAborted.signal,
        mode: "copy",
        overlays: { async choose() { return null; } },
        sameParentEntries: [fileA],
        targetDir: "/src1",
    });
    assert.equal(abortedSame.cancelled, true);

    // 2. Non-conflict failures and missing entryByPath conflict outcomes stay in failed; duplicate-basename Replace populates replacedDestinationPaths.
    const moved = new Set();
    const batchResult = await runTransferBatch({
        adapter: {
            async moveEntries(entries, targetDir, opts) {
                if (opts.conflictPolicy === "fail" && entries.length > 1) {
                    moved.add(`${targetDir}/a.txt`);
                    return {
                        failed: [
                            { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: fileA2.path, status: "error" },
                            { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: "/missing/ghost.txt", status: "error" },
                            { destinationPath: null, errorCode: "eacces", sourcePath: fileB.path, status: "error" },
                        ],
                        outcomes: [],
                        skipped: [],
                        succeeded: [
                            { destinationPath: `${targetDir}/a.txt`, errorCode: null, sourcePath: fileA.path, status: "ok" },
                        ],
                    };
                }
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}/${e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async statPath(destPath) {
                return makeEntry({ name: "a.txt", path: destPath });
            },
            async trashEntries() {},
        },
        capabilities: makeCapabilities({ canTrash: true }),
        crossDirEntries: [fileA, fileA2, fileB],
        entryByPath: new Map([
            [fileA.path, fileA],
            [fileA2.path, fileA2],
            [fileB.path, fileB],
        ]),
        lifecycleSignal: new AbortController().signal,
        mode: "move",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(batchResult.failed.length, 2);
    assert.equal(batchResult.replacedDestinationPaths?.has("/dest/a.txt"), true);
    const undoRecords = buildUndoMoveRecords(
        batchResult.succeeded,
        new Map([[fileA.path, fileA], [fileA2.path, fileA2]]),
        batchResult.replacedSourcePaths,
        "system",
        batchResult.replacedDestinationPaths
    );
    assert.equal(undoRecords.length, 0, "earlier batch item overwritten by later duplicate must not be undoable");

    // 3. Vault conflict with null statPath, directory target, and non-coded error fallback ("replace_failed").
    const vaultFile = makeEntry({ name: "x.txt", path: "src/x.txt" });
    const nonCodedErrorResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries, _targetDir, opts) {
                if (opts.conflictPolicy === "fail") {
                    const f = [{ destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" }];
                    return { failed: f, outcomes: f, skipped: [], succeeded: [] };
                }
                throw new Error("plain failure without code");
            },
            async statPath() {
                return null;
            },
        },
        capabilities: makeCapabilities({ canCopy: true, canDeleteNonNom: false, canTrash: false, mode: "vault" }),
        crossDirEntries: [vaultFile],
        entryByPath: new Map([[vaultFile.path, vaultFile]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "dest",
    });
    assert.equal(nonCodedErrorResult.failed[0].errorCode, "replace_failed");

    let dirTargetSpec = null;
    await runTransferBatch({
        adapter: {
            async moveEntries(entries) {
                const f = [{ destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" }];
                return { failed: f, outcomes: f, skipped: [], succeeded: [] };
            },
            async statPath(destPath) {
                return makeEntry({ isDir: true, name: "x.txt", path: destPath });
            },
        },
        capabilities: makeCapabilities({ canDeleteNonNom: false, canTrash: false, mode: "vault" }),
        crossDirEntries: [vaultFile],
        entryByPath: new Map([[vaultFile.path, vaultFile]]),
        lifecycleSignal: new AbortController().signal,
        mode: "move",
        overlays: {
            async choose(spec) {
                dirTargetSpec = spec;
                return { actionId: "skip", applyToAll: false };
            },
        },
        sameParentEntries: [],
        targetDir: "dest",
    });
    assert.equal(dirTargetSpec?.choices.find((c) => c.id === "replace")?.disabled, true);
});

test("file operations cover error catches, aborts, empty/read-only guards, Windows drops, and search-result duplicate", async () => {
    const doc = makeEntry({ name: "alpha.txt", path: "/home/stefan/alpha.txt" });
    const folder = makeEntry({ isDir: true, name: "docs", path: "/home/stefan/docs" });

    // 1. Read-only / capability-blocked paths in executeTransfer, deletePermanently, importExternalDrop.
    const roHarness = createOpsHarness({
        capabilities: makeCapabilities({
            canCopy: false,
            canDeleteNonNom: false,
            canTrash: false,
            canWrite: false,
        }),
    });
    await roHarness.ops.executeTransfer([], "/dest", "copy");
    await roHarness.ops.executeTransfer([doc], "/dest", "copy");
    assert.equal(roHarness.statuses[roHarness.statuses.length - 1].tone, "error");
    await roHarness.ops.executeTransfer([doc], "/dest", "move");
    assert.equal(roHarness.statuses[roHarness.statuses.length - 1].tone, "error");
    await roHarness.ops.deletePermanently("left", []);
    await roHarness.ops.deletePermanently("left", [doc]);
    assert.equal(roHarness.statuses[roHarness.statuses.length - 1].tone, "error");
    await roHarness.ops.importExternalDrop("left", []);
    await roHarness.ops.importExternalDrop("left", ["/tmp/a.txt"]);
    assert.equal(roHarness.statuses[roHarness.statuses.length - 1].tone, "error");
    await roHarness.ops.runUndo();
    await roHarness.ops.runRedo();

    // 2. Self-target-only copy & move report explicit error; error catches refresh panes.
    const failingHarness = createOpsHarness({
        adapter: {
            async compressEntries() {
                throw new Error("zip error");
            },
            async copyEntries() {
                throw new Error("copy boom");
            },
            async createDirectory() {
                throw new Error("mkdir boom");
            },
            async deletePermanently() {
                throw new Error("rm boom");
            },
            async emptyTrash() {
                throw new Error("empty boom");
            },
            async openEntry() {
                throw new Error("launch boom");
            },
            async renameEntry() {
                throw new Error("rename boom");
            },
            async trashEntries() {
                throw new Error("trash boom");
            },
        },
        globalObject: {
            navigator: {
                clipboard: {
                    async writeText() {
                        throw new Error("clipboard denied");
                    },
                },
            },
        },
    });
    await failingHarness.ops.executeTransfer([folder], "/home/stefan/docs/sub", "copy");
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "Cannot copy a folder into itself.");
    await failingHarness.ops.executeTransfer([folder], "/home/stefan/docs/sub", "move");
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "Cannot move a folder into itself.");

    const refreshBeforeTransferErr = failingHarness.getRefreshCount();
    await failingHarness.ops.executeTransfer([doc], "/dest", "copy");
    assert.equal(failingHarness.getRefreshCount(), refreshBeforeTransferErr + 1);

    failingHarness.overlays.confirm = async () => true;
    const refreshBeforeDelErr = failingHarness.getRefreshCount();
    await failingHarness.ops.deletePermanently("left", [doc]);
    assert.equal(failingHarness.getRefreshCount(), refreshBeforeDelErr + 1);

    const refreshBeforeTrashErr = failingHarness.getRefreshCount();
    await failingHarness.ops.trashEntries("left", [doc]);
    assert.equal(failingHarness.getRefreshCount(), refreshBeforeTrashErr + 1);

    await failingHarness.ops.emptyTrash();
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "empty boom");

    failingHarness.overlays.prompt = async () => "bad.zip";
    await failingHarness.ops.compressEntries("left", [doc]);
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "zip error");

    failingHarness.overlays.prompt = async () => "newdir";
    await failingHarness.ops.createFolder("left");
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "mkdir boom");

    failingHarness.overlays.prompt = async () => "renamed.txt";
    await failingHarness.ops.renameEntry("left", doc);
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "rename boom");

    await failingHarness.ops.openEntry("left", doc);
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "launch boom");
    await failingHarness.ops.openEntry("left", folder);
    assert.equal(failingHarness.navigated.length, 1);

    await failingHarness.ops.copyPath(null);
    await failingHarness.ops.copyPath(doc);
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "clipboard denied");

    // 3. Vault importExternalDrop reports info; Windows external drop deduplicates case-insensitively and strips backslashes.
    const vaultDropHarness = createOpsHarness({ capabilities: makeCapabilities({ mode: "vault" }) });
    await vaultDropHarness.ops.importExternalDrop("left", ["/tmp/a.txt"]);
    assert.equal(vaultDropHarness.statuses[vaultDropHarness.statuses.length - 1].tone, "info");

    const winCopied = [];
    const winHarness = createOpsHarness({
        adapter: {
            async copyEntries(entries, targetDir) {
                winCopied.push({ entries: entries.map((e) => e.name), targetDir });
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}\\${e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
        },
        capabilities: makeCapabilities({ homePath: "C:\\Users\\Stefan", pathSeparator: "\\", platform: "windows" }),
        initialPath: "C:\\Users\\Stefan",
    });
    await winHarness.ops.importExternalDrop("left", ["C:\\Drop\\Folder\\", "c:/drop/folder", "../unsafe"]);
    assert.deepEqual(winCopied, [{ entries: ["Folder"], targetDir: "C:\\Users\\Stefan" }]);

    // 4. renameEntry Undo & Redo + duplicateEntries for unexpanded search results + Copy paste preserves clipboard.
    const renameCalls = [];
    const dupCalls = [];
    const opsHarness = createOpsHarness({
        adapter: {
            async duplicateEntries(entries, parentDir, siblingNames) {
                dupCalls.push({ entries: entries.map((e) => e.path), parentDir, siblingNames });
                return ["hit copy.txt"];
            },
            async renameEntry(entry, newName) {
                renameCalls.push({ newName, path: entry.path });
                return null;
            },
        },
    });
    opsHarness.overlays.prompt = async () => "beta.txt";
    await opsHarness.ops.renameEntry("left", doc);
    await opsHarness.ops.runUndo();
    await opsHarness.ops.runRedo();
    assert.deepEqual(renameCalls, [
        { newName: "beta.txt", path: "/home/stefan/alpha.txt" },
        { newName: "alpha.txt", path: "/home/stefan/beta.txt" },
        { newName: "beta.txt", path: "/home/stefan/alpha.txt" },
    ]);

    // Unexpanded search result entry in a subfolder resolves matching siblings from paneState.entries.
    const searchHit = makeEntry({ name: "hit.txt", path: "/home/stefan/sub/hit.txt" });
    const searchPeer = makeEntry({ name: "peer.txt", path: "/home/stefan/sub/peer.txt" });
    opsHarness.state.panes.left.entries = [searchHit, searchPeer];
    await opsHarness.ops.duplicateEntries("left", [searchHit]);
    assert.deepEqual(dupCalls, [
        { entries: ["/home/stefan/sub/hit.txt"], parentDir: "/home/stefan/sub", siblingNames: ["hit.txt", "peer.txt"] },
    ]);

    // Copy paste preserves clipboard entries, while empty clipboard or Recents view is a no-op.
    opsHarness.state.clipboard = { entries: [doc], mode: "copy" };
    await opsHarness.ops.paste("left", "/dest");
    assert.equal(opsHarness.state.clipboard.entries.length, 1);
    navigateTab(opsHarness.state.workspace, "left", createExplorerLocation({ kind: "recents", title: "Recents" }));
    const refreshesBeforeRecentsPaste = opsHarness.getRefreshCount();
    await opsHarness.ops.paste("left");
    assert.equal(opsHarness.getRefreshCount(), refreshesBeforeRecentsPaste);
});

