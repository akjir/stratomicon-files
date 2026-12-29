// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";
import { resolveVaultActionNavigationTarget } from "../ui/file_browser_commands.js";
import { createInitialExplorerState } from "../ui/file_browser_controller.js";
import { createPaneLoader } from "../ui/file_browser_loader.js";
import {
    budgetContextMenuItems,
    buildEmptyPaneContextMenu,
    buildEmptyPaneContextMenuContext,
    buildEntryContextMenu,
    buildEntryContextMenuContext,
    buildShortcutsCatalog,
    buildSidebarPlaceContextMenu,
    buildSidebarPlaceContextMenuContext,
    MAX_HOST_CONTEXT_MENU_DEPTH,
    MAX_HOST_CONTEXT_MENU_ITEMS,
} from "../ui/file_browser_menus.js";
import { createExplorerLocation, getExplorerViewState } from "../ui/file_browser_model.js";
import { createFileOperations } from "../ui/file_browser_ops.js";
import {
    collectOpenSiblingPaths,
    copyPathText,
    createMoveUndoAction,
    deduplicateValidSystemPaths,
} from "../ui/file_browser_ops_helpers.js";
import {
    clearRefreshTimer,
    createPaneRuntimeState,
    resetPaneRuntimeState,
    trimPaneRuntimeCaches,
} from "../ui/file_browser_state.js";
import {
    buildStubEntry,
    buildUndoMoveRecords,
    formatTransferStatus,
    partitionTransferEntries,
    runTransferBatch,
} from "../ui/file_browser_transfer.js";
import { navigateLocation } from "../ui/file_browser_workspace.js";

const { createOverlayService } = STRATOMICON_UI.overlays;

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
    state.navigation.defaultLocation = defaultLocation;
    navigateLocation(state.navigation, defaultLocation, { replaceHistory: true });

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

    const ops = createFileOperations({
        adapter,
        documentObject,
        globalObject,
        lifecycleSignal: lifecycleController.signal,
        navigatePane: async (location) => {
            navigated.push({ location });
            navigateLocation(state.navigation, location);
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
    await harness.ops.renameEntry(renamed);
    assert.equal(harness.state.undoStack.length, 30, "undoStack must be capped at MAX_UNDO_HISTORY");
    const firstToastUndo = harness.statuses[harness.statuses.length - 1].undoHandler;
    assert.equal(typeof firstToastUndo, "function");

    // Push a second rename so firstToastUndo is now stale!
    harness.overlays.prompt = async () => "third.txt";
    await harness.ops.renameEntry(makeEntry({ name: "second.txt", path: "/home/stefan/second.txt" }));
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
    harness.state.pane.entries = [
        makeEntry({ name: "Notes.txt", path: "docs/Notes.txt" }),
    ];

    // 1. Validate rejects existing sibling case-insensitively AND post-prompt guard blocks non-validating host prompt!
    harness.overlays.prompt = async (spec) => {
        promptSpec = spec;
        return "notes.txt";
    };
    await harness.ops.createFile();
    assert.ok(promptSpec.validate("notes.txt"), "validate must reject case-insensitive duplicate in Vault");
    assert.equal(createdFiles.length, 0, "createFile must NEVER truncate existing file even if prompt bypasses validate");
    assert.equal(harness.statuses[harness.statuses.length - 1].tone, "error");

    // 2. Capturing targetDir before prompt preserves original target even if window navigates during prompt.
    harness.overlays.prompt = async () => {
        navigateLocation(
            harness.state.navigation,
            createExplorerLocation({ kind: "directory", path: "other", title: "other" }, "Vault")
        );
        return "fresh.txt";
    };
    await harness.ops.createFile();
    assert.deepEqual(createdFiles, [{ name: "fresh.txt", parent: "docs" }]);

    // 3. createFolder rejects path traversal returned from non-validating host prompt.
    harness.overlays.prompt = async () => "../escape";
    await harness.ops.createFolder();
    assert.equal(createdDirs.length, 0);
    assert.equal(harness.statuses[harness.statuses.length - 1].tone, "error");
});

test("createFileOperations omits standalone duplicateEntries and copyPathText translates clipboard:write permission_denied", async () => {
    const harness = createOpsHarness({
        capabilities: makeCapabilities({ mode: "vault" }),
        initialPath: "docs",
    });
    assert.equal("duplicateEntries" in harness.ops, false, "fileOps must omit removed duplicateEntries");

    const deniedStatuses = [];
    const abort = new AbortController();
    await copyPathText({
        globalObject: undefined,
        lifecycleSignal: abort.signal,
        notifyStatus: (message, tone) => deniedStatuses.push({ message, tone }),
        shell: {
            async copyText() {
                throw Object.assign(new Error("Plugin lacks clipboard:write"), { code: "permission_denied" });
            },
        },
        text: "/home/stefan/note.txt",
    });
    assert.equal(deniedStatuses.length, 1);
    assert.equal(deniedStatuses[0].tone, "error");
    assert.match(deniedStatuses[0].message, /clipboard:write.*Settings -> Plugins/);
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
    await vaultHarness.ops.deletePermanently([nomDoc, nonNom]);
    assert.equal(confirmCalls, 0, "must reject non-.nom Vault selection before confirmation");
    assert.equal(deletedCalls, 0);

    await vaultHarness.ops.deletePermanently([nomDoc]);
    assert.equal(confirmCalls, 1);
    assert.equal(deletedCalls, 1);

    // 2. emptyTrash & trashEntries gate !canTrash before confirm/IPC, and trashEntries filters trashed entries.
    await vaultHarness.ops.emptyTrash();
    assert.equal(confirmCalls, 1, "emptyTrash must gate !canTrash before confirmation");
    await vaultHarness.ops.trashEntries([nomDoc]);
    assert.equal(vaultHarness.statuses[vaultHarness.statuses.length - 1].tone, "error");

    const sysHarness = createOpsHarness({
        adapter: {
            async compressEntries(entries, archiveName, targetDir, options) {
                compressedCalls.push({
                    archiveName,
                    entries: entries.map((e) => e.path),
                    format: options?.format ?? null,
                    targetDir,
                });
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

    await sysHarness.ops.trashEntries([activeFile, trashedFile]);
    assert.deepEqual(trashedBatches, [["/home/stefan/a.txt"]]);

    sysHarness.overlays.confirm = async () => true;
    await sysHarness.ops.emptyTrash();
    assert.equal(emptiedTrash, true);

    // 3. compressEntries validates via Compress dialog, supports .zip and .tar.gz format selection, and gates canCompress.
    const invalidCompressRun = sysHarness.ops.compressEntries([activeFile, trashedFile]);
    const invalidNameInput = sysHarness.documentObject.body.querySelector('[data-sf-compress-name="true"]');
    const invalidConfirm = sysHarness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    const invalidCancel = sysHarness.documentObject.body.querySelector('[data-sf-compress-cancel="true"]');
    assert.equal(Boolean(invalidNameInput), true);
    invalidNameInput.value = "../../evil.zip";
    invalidConfirm.click();
    assert.equal(compressedCalls.length, 0, "unsafe archiveName must be rejected inline by Compress dialog");
    assert.equal(sysHarness.overlays.isModalOpen(), true, "dialog stays open after invalid archiveName");
    invalidCancel.click();
    await invalidCompressRun;
    assert.equal(compressedCalls.length, 0);

    const zipCompressRun = sysHarness.ops.compressEntries([activeFile, trashedFile]);
    const zipNameInput = sysHarness.documentObject.body.querySelector('[data-sf-compress-name="true"]');
    const zipConfirm = sysHarness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    zipNameInput.value = "  bundle.zip  ";
    zipConfirm.click();
    await zipCompressRun;
    assert.deepEqual(compressedCalls, [
        { archiveName: "bundle.zip", entries: ["/home/stefan/a.txt"], format: "zip", targetDir: "/home/stefan" },
    ]);
    assert.equal(sysHarness.state.pane.pendingFocusPath, "/home/stefan/bundle.zip");

    const tarCompressRun = sysHarness.ops.compressEntries([activeFile, trashedFile]);
    const tarNameInput = sysHarness.documentObject.body.querySelector('[data-sf-compress-name="true"]');
    const tarFormatSelect = sysHarness.documentObject.body.querySelector('[data-sf-compress-format="true"]');
    const tarConfirm = sysHarness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    tarFormatSelect.value = "tar.gz";
    tarFormatSelect.dispatchEvent({ type: "change" });
    assert.equal(tarNameInput.value, "a.txt.tar.gz");
    tarConfirm.click();
    await tarCompressRun;
    assert.deepEqual(compressedCalls[1], {
        archiveName: "a.txt.tar.gz",
        entries: ["/home/stefan/a.txt"],
        format: "tar.gz",
        targetDir: "/home/stefan",
    });
    assert.equal(sysHarness.state.pane.pendingFocusPath, "/home/stefan/a.txt.tar.gz");

    sysHarness.state.capabilities.canCompress = false;
    await sysHarness.ops.compressEntries([activeFile]);
    assert.equal(compressedCalls.length, 2);

    // 4. openEntry in System mode gates non-dir on canOpenWith.
    await sysHarness.ops.openEntry(activeFile, null);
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
    sysHarness.ops.previewEntry(trashedDir);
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
    sysHarness.ops.previewEntry(activeFile);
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

    await harness.ops.importExternalDrop(droppedPaths);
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
    await harness.ops.paste("/dest");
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
    await raceHarness.ops.paste("/dest");
    assert.equal(raceHarness.state.clipboard.mode, "copy");
    assert.deepEqual(raceHarness.state.clipboard.entries.map((e) => e.path), [newCopyFile.path]);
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
    await roHarness.ops.deletePermanently([]);
    await roHarness.ops.deletePermanently([doc]);
    assert.equal(roHarness.statuses[roHarness.statuses.length - 1].tone, "error");
    await roHarness.ops.importExternalDrop([]);
    await roHarness.ops.importExternalDrop(["/tmp/a.txt"]);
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
    await failingHarness.ops.deletePermanently([doc]);
    assert.equal(failingHarness.getRefreshCount(), refreshBeforeDelErr + 1);

    const refreshBeforeTrashErr = failingHarness.getRefreshCount();
    await failingHarness.ops.trashEntries([doc]);
    assert.equal(failingHarness.getRefreshCount(), refreshBeforeTrashErr + 1);

    await failingHarness.ops.emptyTrash();
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "empty boom");

    const failingCompressRun = failingHarness.ops.compressEntries([doc]);
    const failingNameInput = failingHarness.documentObject.body.querySelector('[data-sf-compress-name="true"]');
    const failingConfirm = failingHarness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    failingNameInput.value = "bad.zip";
    failingConfirm.click();
    await failingCompressRun;
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "zip error");

    failingHarness.overlays.prompt = async () => "newdir";
    await failingHarness.ops.createFolder();
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "mkdir boom");

    failingHarness.overlays.prompt = async () => "renamed.txt";
    await failingHarness.ops.renameEntry(doc);
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "rename boom");

    await failingHarness.ops.openEntry(doc);
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "launch boom");
    await failingHarness.ops.openEntry(folder);
    assert.equal(failingHarness.navigated.length, 1);

    await failingHarness.ops.copyPath(null);
    await failingHarness.ops.copyPath(doc);
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "clipboard denied");

    // 3. Vault importExternalDrop reports info; Windows external drop deduplicates case-insensitively and strips backslashes.
    const vaultDropHarness = createOpsHarness({ capabilities: makeCapabilities({ mode: "vault" }) });
    await vaultDropHarness.ops.importExternalDrop(["/tmp/a.txt"]);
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
    await winHarness.ops.importExternalDrop(["C:\\Drop\\Folder\\", "c:/drop/folder", "../unsafe"]);
    assert.deepEqual(winCopied, [{ entries: ["Folder"], targetDir: "C:\\Users\\Stefan" }]);

    // 4. renameEntry Undo & Redo + Copy paste preserves clipboard.
    const renameCalls = [];
    const opsHarness = createOpsHarness({
        adapter: {
            async renameEntry(entry, newName) {
                renameCalls.push({ newName, path: entry.path });
                return null;
            },
        },
    });
    opsHarness.overlays.prompt = async () => "beta.txt";
    await opsHarness.ops.renameEntry(doc);
    await opsHarness.ops.runUndo();
    await opsHarness.ops.runRedo();
    assert.deepEqual(renameCalls, [
        { newName: "beta.txt", path: "/home/stefan/alpha.txt" },
        { newName: "alpha.txt", path: "/home/stefan/beta.txt" },
        { newName: "beta.txt", path: "/home/stefan/alpha.txt" },
    ]);

    // Copy paste preserves clipboard entries, while empty clipboard or Recents view is a no-op.
    opsHarness.state.clipboard = { clipboardId: null, entries: [doc], mode: "copy", paths: [] };
    await opsHarness.ops.paste("/dest");
    assert.equal(opsHarness.state.clipboard.entries.length, 1);
    navigateLocation(opsHarness.state.navigation, createExplorerLocation({ kind: "recents", title: "Recents" }));
    const refreshesBeforeRecentsPaste = opsHarness.getRefreshCount();
    await opsHarness.ops.paste();
    assert.equal(opsHarness.getRefreshCount(), refreshesBeforeRecentsPaste);
});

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

test("fileOps.copyPath handles single entry, multi-entry arrays, Trash originalPath, and empty/null inputs", async () => {
    const harness = createOpsHarness();
    const fileA = makeEntry({ name: "alpha.txt", path: "/home/stefan/alpha.txt" });
    const fileB = makeEntry({ name: "beta.txt", path: "/home/stefan/beta.txt" });
    const trashedWithOrigin = makeEntry({
        name: "gone.txt",
        originalPath: "/home/stefan/docs/gone.txt",
        path: "/trash/gone.txt",
        trashId: "t-1",
    });
    const trashedWithoutOrigin = makeEntry({
        name: "orphan.txt",
        originalPath: null,
        path: "/trash/orphan.txt",
        trashId: "t-2",
    });

    // Empty, null, undefined, and invalid array inputs are no-ops.
    await harness.ops.copyPath(null);
    await harness.ops.copyPath(undefined);
    await harness.ops.copyPath([]);
    await harness.ops.copyPath(/** @type {any} */ ([null, undefined, "invalid", []]));
    assert.equal(harness.clipboardWritten.length, 0);
    assert.equal(harness.statuses.length, 0);

    // Single entry copies path and emits "Copied path: <path>".
    await harness.ops.copyPath(fileA);
    assert.equal(harness.clipboardWritten[0], "/home/stefan/alpha.txt");
    assert.equal(harness.statuses[0].message, "Copied path: /home/stefan/alpha.txt");
    assert.equal(harness.statuses[0].tone, "info");

    // Multi-entry array joins resolved paths with "\n" (resolving Trash entries via originalPath) and emits count toast.
    await harness.ops.copyPath([fileA, fileB, trashedWithOrigin]);
    assert.equal(
        harness.clipboardWritten[1],
        "/home/stefan/alpha.txt\n/home/stefan/beta.txt\n/home/stefan/docs/gone.txt"
    );
    assert.equal(harness.statuses[1].message, "Copied 3 paths.");
    assert.equal(harness.statuses[1].tone, "info");

    // Single Trash entry resolves originalPath when present and falls back to entry.path when absent.
    await harness.ops.copyPath(trashedWithOrigin);
    assert.equal(harness.clipboardWritten[2], "/home/stefan/docs/gone.txt");
    assert.equal(harness.statuses[2].message, "Copied path: /home/stefan/docs/gone.txt");

    await harness.ops.copyPath(trashedWithoutOrigin);
    assert.equal(harness.clipboardWritten[3], "/trash/orphan.txt");
    assert.equal(harness.statuses[3].message, "Copied path: /trash/orphan.txt");
});

test("copyPathText honors custom successMessage across shell.copyText and navigator.clipboard.writeText", async () => {
    const lifecycleController = new AbortController();

    // 1. shell.copyText path with custom successMessage, default fallback, and false return.
    const shellStatuses = [];
    const shellCopies = [];
    let shellCopyReturn = true;
    const shellMock = {
        async copyText(text) {
            shellCopies.push(text);
            return shellCopyReturn;
        },
    };
    await copyPathText({
        globalObject: undefined,
        lifecycleSignal: lifecycleController.signal,
        notifyStatus: (message, tone) => shellStatuses.push({ message, tone }),
        shell: shellMock,
        successMessage: "Copied 3 paths.",
        text: "/a\n/b\n/c",
    });
    assert.deepEqual(shellCopies, ["/a\n/b\n/c"]);
    assert.deepEqual(shellStatuses, [{ message: "Copied 3 paths.", tone: "info" }]);

    await copyPathText({
        globalObject: undefined,
        lifecycleSignal: lifecycleController.signal,
        notifyStatus: (message, tone) => shellStatuses.push({ message, tone }),
        shell: shellMock,
        text: "/solo",
    });
    assert.deepEqual(shellStatuses[1], { message: "Copied path: /solo", tone: "info" });

    shellCopyReturn = false;
    await copyPathText({
        globalObject: undefined,
        lifecycleSignal: lifecycleController.signal,
        notifyStatus: (message, tone) => shellStatuses.push({ message, tone }),
        shell: shellMock,
        successMessage: "Copied 3 paths.",
        text: "/a\n/b\n/c",
    });
    assert.deepEqual(shellStatuses[2], {
        message: "Clipboard is unavailable in this environment.",
        tone: "warn",
    });

    // 2. navigator.clipboard.writeText fallback path with custom successMessage and default fallback.
    const navigatorStatuses = [];
    const navigatorCopies = [];
    const navigatorGlobal = {
        navigator: {
            clipboard: {
                async writeText(text) {
                    navigatorCopies.push(text);
                },
            },
        },
    };
    await copyPathText({
        globalObject: navigatorGlobal,
        lifecycleSignal: lifecycleController.signal,
        notifyStatus: (message, tone) => navigatorStatuses.push({ message, tone }),
        shell: null,
        successMessage: "Copied 2 paths.",
        text: "/x\n/y",
    });
    assert.deepEqual(navigatorCopies, ["/x\n/y"]);
    assert.deepEqual(navigatorStatuses, [{ message: "Copied 2 paths.", tone: "info" }]);

    await copyPathText({
        globalObject: navigatorGlobal,
        lifecycleSignal: lifecycleController.signal,
        notifyStatus: (message, tone) => navigatorStatuses.push({ message, tone }),
        shell: null,
        successMessage: "",
        text: "/only",
    });
    assert.deepEqual(navigatorStatuses[1], { message: "Copied path: /only", tone: "info" });
});

// --- Section D: Wave 6A Track 6A-3 Regression Tests ---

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

test("copyPath strips control/BiDi chars, deduplicates originalPath, rejects {}, bounds toast; copyPathText honors pre-abort", async () => {
    const harness = createOpsHarness();

    // 1. Malformed {} entry is ignored instead of copying homeLabel.
    await harness.ops.copyPath(/** @type {any} */ ({}));
    await harness.ops.copyPath(/** @type {any} */ ([{}, { path: 123 }]));
    assert.equal(harness.clipboardWritten.length, 0);
    assert.equal(harness.statuses.length, 0);

    // 2. Genuine Vault root folder preserves homeLabel.
    const vaultHarness = createOpsHarness({
        capabilities: makeCapabilities({ homeLabel: "Vault", mode: "vault" }),
    });
    await vaultHarness.ops.copyPath(makeEntry({ isDir: true, name: "Vault", path: "" }));
    assert.deepEqual(vaultHarness.clipboardWritten, ["Vault"]);

    // 3. Strips control/BiDi chars and deduplicates shared originalPath.
    const dirtyTrashedA = makeEntry({
        name: "doc.txt",
        originalPath: "/home/stefan/\u202edoc\u0007.txt\n",
        path: "/trash/1",
        trashId: "t-1",
    });
    const dirtyTrashedB = makeEntry({
        name: "doc.txt",
        originalPath: "/home/stefan/doc.txt",
        path: "/trash/2",
        trashId: "t-2",
    });
    await harness.ops.copyPath([dirtyTrashedA, dirtyTrashedB, /** @type {any} */ ({})]);
    assert.equal(harness.clipboardWritten[0], "/home/stefan/doc.txt");
    assert.equal(harness.statuses[0].message, "Copied path: /home/stefan/doc.txt");

    // 4. Long single path keeps full clipboard text (up to 4096) while bounding toast preview to <= 200 chars.
    const longPath = `/home/stefan/${"a".repeat(300)}.txt`;
    await harness.ops.copyPath(makeEntry({ name: "long.txt", path: longPath }));
    assert.equal(harness.clipboardWritten[1], longPath);
    assert.equal(harness.statuses[1].message.length <= 200, true, "single-path toast must stay <= 200 chars");
    assert.ok(harness.statuses[1].message.startsWith("Copied path: /home/stefan/"));

    // 5. Caps count at 2000 paths and total joined text at 262,144 chars.
    const hugeBatch = Array.from({ length: 2050 }, (_, index) =>
        makeEntry({ name: `f-${index}.txt`, path: `/p/${index}` })
    );
    await harness.ops.copyPath(hugeBatch);
    assert.equal(harness.clipboardWritten[2].split("\n").length, 2000);
    assert.equal(harness.statuses[2].message, "Copied 2000 paths.");

    const longBatch = Array.from({ length: 100 }, (_, index) =>
        makeEntry({ name: `big-${index}.txt`, path: `/long/${index}/${"z".repeat(3000)}` })
    );
    await harness.ops.copyPath(longBatch);
    assert.equal(harness.clipboardWritten[3].length <= 262_144, true, "joined clipboard text must stay <= 262,144 chars");
    assert.equal(harness.clipboardWritten[3].split("\n").length < 100, true);

    // 6. copyPathText returns immediately when pre-aborted (no clipboard write, no status toast) and sanitizes message.
    const abortedController = new AbortController();
    abortedController.abort();
    let abortedShellCalled = false;
    const abortedStatuses = [];
    await copyPathText({
        globalObject: {},
        lifecycleSignal: abortedController.signal,
        notifyStatus: (message, tone) => abortedStatuses.push({ message, tone }),
        shell: {
            async copyText() {
                abortedShellCalled = true;
                return true;
            },
        },
        text: "/never",
    });
    await copyPathText({
        globalObject: {},
        lifecycleSignal: abortedController.signal,
        notifyStatus: (message, tone) => abortedStatuses.push({ message, tone }),
        shell: null,
        text: "/never",
    });
    assert.equal(abortedShellCalled, false);
    assert.equal(abortedStatuses.length, 0);

    const cleanStatuses = [];
    await copyPathText({
        globalObject: undefined,
        lifecycleSignal: new AbortController().signal,
        notifyStatus: (message, tone) => cleanStatuses.push({ message, tone }),
        shell: { async copyText() { return true; } },
        successMessage: `Copied\u202e\u0007 ${"x".repeat(300)}`,
        text: "/ok",
    });
    assert.equal(cleanStatuses[0].message.includes("\u202e"), false);
    assert.equal(cleanStatuses[0].message.includes("\u0007"), false);
    assert.equal(cleanStatuses[0].message.length <= 240, true);
});

test("operations abort cleanly when state.historyEpoch changes across await (mid-modal Vault switch)", async () => {
    const fileA = makeEntry({ name: "a.txt", path: "/home/stefan/a.txt" });
    let renameCalls = 0;
    let createCalls = 0;
    let deleteCalls = 0;
    let compressCalls = 0;
    let onBeforeRefreshCalled = false;

    const harness = createOpsHarness({
        adapter: {
            async compressEntries() {
                compressCalls += 1;
            },
            async createFile() {
                createCalls += 1;
            },
            async deletePermanently() {
                deleteCalls += 1;
            },
            async moveEntries(entries, targetDir) {
                harness.state.historyEpoch += 1;
                const ok = entries.map((entry) => ({
                    destinationPath: `${targetDir}/${entry.name}`,
                    errorCode: null,
                    sourcePath: entry.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async renameEntry() {
                renameCalls += 1;
                harness.state.historyEpoch += 1;
                return null;
            },
        },
    });

    // 1. executeTransfer mid-await epoch change skips undo push, onBeforeRefresh, status, and refresh.
    await harness.ops.executeTransfer([fileA], "/dest", "move", {
        onBeforeRefresh: () => {
            onBeforeRefreshCalled = true;
        },
    });
    assert.equal(harness.state.undoStack.length, 0);
    assert.equal(onBeforeRefreshCalled, false);
    assert.equal(harness.statuses.length, 0);
    assert.equal(harness.getRefreshCount(), 0);

    // 2. renameEntry epoch change during prompt skips adapter.renameEntry; during renameEntry skips undo/focus/refresh.
    harness.overlays.prompt = async () => {
        harness.state.historyEpoch += 1;
        return "renamed.txt";
    };
    assert.equal(await harness.ops.renameEntry(fileA), null);
    assert.equal(renameCalls, 0);

    harness.overlays.prompt = async () => "renamed.txt";
    assert.equal(await harness.ops.renameEntry(fileA), null);
    assert.equal(renameCalls, 1);
    assert.equal(harness.state.undoStack.length, 0);
    assert.equal(harness.state.pane.pendingFocusPath, null);
    assert.equal(harness.getRefreshCount(), 0);

    // 3. createFile epoch change during prompt OR statPath probe skips adapter.createFile.
    harness.overlays.prompt = async () => {
        harness.state.historyEpoch += 1;
        return "fresh.txt";
    };
    await harness.ops.createFile();
    assert.equal(createCalls, 0);

    const statEpochHarness = createOpsHarness({
        adapter: {
            async createFile() {
                createCalls += 1;
            },
            async listDirectory() {
                statEpochHarness.state.historyEpoch += 1;
                return { entries: [], parentPath: null, path: "docs", truncated: false };
            },
            async statPath() {
                statEpochHarness.state.historyEpoch += 1;
                return null;
            },
        },
        capabilities: makeCapabilities({ mode: "vault" }),
        initialPath: "docs",
    });
    statEpochHarness.overlays.prompt = async () => "after-stat.txt";
    await statEpochHarness.ops.createFile();
    assert.equal(createCalls, 0, "epoch change during statPath must abort before createFile");

    // 4. deletePermanently epoch change during confirm skips adapter.deletePermanently.
    harness.overlays.confirm = async () => {
        harness.state.historyEpoch += 1;
        return true;
    };
    await harness.ops.deletePermanently([fileA]);
    assert.equal(deleteCalls, 0);

    // 5. compressEntries epoch change or mid-modal permission revocation skips adapter.compressEntries.
    const epochCompressRun = harness.ops.compressEntries([fileA]);
    const epochConfirm = harness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    assert.equal(Boolean(epochConfirm), true);
    harness.state.historyEpoch += 1;
    epochConfirm.click();
    await epochCompressRun;
    assert.equal(compressCalls, 0);

    const revokedCompressRun = harness.ops.compressEntries([fileA]);
    const revokedConfirm = harness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    assert.equal(Boolean(revokedConfirm), true);
    harness.state.capabilities.canCompress = false;
    revokedConfirm.click();
    await revokedCompressRun;
    assert.equal(compressCalls, 0, "revoking canCompress mid-modal must skip adapter.compressEntries");
    harness.state.capabilities.canCompress = true;

    // 6. createMoveUndoAction stops between parentDir groups when shouldContinue returns false.
    const undoMoveBatches = [];
    let allowContinue = true;
    const moveUndoAction = createMoveUndoAction(
        /** @type {any} */ ({
            async moveEntries(entries, targetDir) {
                undoMoveBatches.push({ entries: entries.map((item) => item.path), targetDir });
                allowContinue = false;
                const ok = entries.map((item) => ({
                    destinationPath: `${targetDir}/${item.name}`,
                    errorCode: null,
                    sourcePath: item.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
        }),
        [
            { entry: makeEntry({ name: "a.txt", path: "/s1/a.txt" }), movedPath: "/d/a.txt", parentDir: "/s1" },
            { entry: makeEntry({ name: "b.txt", path: "/s2/b.txt" }), movedPath: "/d/b.txt", parentDir: "/s2" },
        ],
        "/d",
        () => allowContinue
    );
    await moveUndoAction.undo();
    assert.equal(undoMoveBatches.length, 1, "undo must abort before second parentDir batch when shouldContinue is false");

    // 7. Undo catch suppresses stale error toast when historyEpoch changed before rejection.
    const statusCountBeforeUndoError = harness.statuses.length;
    harness.state.undoStack.push({
        label: "failing-stale",
        redo: async () => {},
        undo: async () => {
            harness.state.historyEpoch += 1;
            throw new Error("old vault error");
        },
    });
    await harness.ops.runUndo();
    assert.equal(harness.statuses.length, statusCountBeforeUndoError, "stale epoch undo error must not emit toast");
});

test("Vault createFile rejects hidden .env via statPath probe and avoids search false collision", async () => {
    const createdFiles = [];
    const hiddenEnv = makeEntry({ isHidden: true, name: ".env", path: "docs/.env" });
    const visibleNote = makeEntry({ name: "note.txt", path: "docs/note.txt" });

    const harness = createOpsHarness({
        adapter: {
            async createFile(parent, name) {
                createdFiles.push({ name, parent });
            },
            async statPath(candidatePath) {
                return candidatePath === "docs/.env" ? hiddenEnv : null;
            },
        },
        capabilities: makeCapabilities({ mode: "vault" }),
        initialPath: "docs",
    });

    // 1. Hidden .env is absent from paneState.entries (showHidden: false), yet statPath probe blocks overwrite.
    harness.state.config.showHidden = false;
    harness.state.pane.entries = [visibleNote];
    harness.overlays.prompt = async () => ".env";
    await harness.ops.createFile();
    assert.equal(createdFiles.length, 0, "createFile must not overwrite hidden sibling .env");
    assert.equal(harness.statuses[harness.statuses.length - 1].message, '".env" already exists in this folder.');
    assert.equal(harness.statuses[harness.statuses.length - 1].tone, "error");

    // 2. Active search showing sub/report.txt in root "" must NOT block creating root report.txt.
    navigateLocation(
        harness.state.navigation,
        createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault")
    );
    getExplorerViewState(harness.state.navigation).searchQuery = "report";
    harness.state.pane.entries = [makeEntry({ name: "report.txt", path: "sub/report.txt" })];
    let validateError = "not-called";
    harness.overlays.prompt = async (spec) => {
        validateError = spec.validate("report.txt");
        return "report.txt";
    };
    await harness.ops.createFile();
    assert.equal(validateError, null, "search result in subfolder must not trigger false collision in root");
    assert.deepEqual(createdFiles, [{ name: "report.txt", parent: "" }]);
});

test("state timers clear searchTimerId and trimPaneRuntimeCaches reports accurate cleared status and prunes mismatched apps", () => {
    const state = createInitialExplorerState(STRATOMICON_UI);
    let searchFired = false;
    let fsFired = false;
    const searchTimer = setTimeout(() => {
        searchFired = true;
    }, 60_000);
    searchTimer.unref?.();
    const fsTimer = setTimeout(() => {
        fsFired = true;
    }, 60_000);
    fsTimer.unref?.();
    state.pane.searchTimerId = searchTimer;
    state.pane.fsRefreshTimerId = fsTimer;

    try {
        clearRefreshTimer(state);
        assert.equal(state.pane.searchTimerId === null, true, "clearRefreshTimer must clear searchTimerId");
        assert.equal(state.pane.fsRefreshTimerId === null, true);
        assert.equal(searchFired, false);
        assert.equal(fsFired, false);
    } finally {
        clearTimeout(searchTimer);
        clearTimeout(fsTimer);
    }

    // resetPaneRuntimeState clears both fsRefreshTimerId and searchTimerId.
    const pane = createPaneRuntimeState(STRATOMICON_UI);
    const paneSearchTimer = setTimeout(() => {}, 60_000);
    paneSearchTimer.unref?.();
    const paneFsTimer = setTimeout(() => {}, 60_000);
    paneFsTimer.unref?.();
    pane.searchTimerId = paneSearchTimer;
    pane.fsRefreshTimerId = paneFsTimer;
    try {
        resetPaneRuntimeState(pane, STRATOMICON_UI.selection.clearSelection);
        assert.equal(pane.searchTimerId === null, true, "resetPaneRuntimeState must clear searchTimerId");
        assert.equal(pane.fsRefreshTimerId === null, true, "resetPaneRuntimeState must clear fsRefreshTimerId");
    } finally {
        clearTimeout(paneSearchTimer);
        clearTimeout(paneFsTimer);
    }

    // trimPaneRuntimeCaches returns false when already empty on inactive pane, true when clearing cache.
    assert.equal(trimPaneRuntimeCaches(pane, state.navigation, false), false, "empty inactive pane must return false");

    pane.expandedChildren.set("/dir", [makeEntry({ path: "/dir/a.txt" })]);
    assert.equal(trimPaneRuntimeCaches(pane, state.navigation, false), true, "populated inactive pane must return true");
    assert.equal(pane.expandedChildren.size, 0);
    assert.equal(trimPaneRuntimeCaches(pane, state.navigation, false), false, "second trim on empty inactive pane must return false");

    // Active pane prunes openWithApps* when openWithAppsPath does not match selectedIds, preserves when matching.
    pane.selection.selectedIds.add("/home/stefan/selected.txt");
    pane.openWithApps = [{ id: "nvim", isDefault: true, name: "Neovim" }];
    pane.openWithAppsPath = "/home/stefan/other.txt";
    pane.selectedOpenWithAppId = "nvim";
    assert.equal(trimPaneRuntimeCaches(pane, state.navigation, true), true, "mismatched openWithAppsPath must be pruned");
    assert.equal(pane.openWithApps.length, 0);
    assert.equal(pane.openWithAppsPath, null);
    assert.equal(pane.selectedOpenWithAppId, null);

    pane.openWithApps = [{ id: "nvim", isDefault: true, name: "Neovim" }];
    pane.openWithAppsPath = "/home/stefan/selected.txt";
    assert.equal(trimPaneRuntimeCaches(pane, state.navigation, true), false, "matching single-selection apps cache must remain");
    assert.equal(pane.openWithAppsPath, "/home/stefan/selected.txt");

    // Dead pendingRestoreSplit field is removed from initial explorer state.
    assert.equal(Object.hasOwn(state, "pendingRestoreSplit"), false);
});

test("createPaneLoader keeps pinned places overlapping host places, filters cross-mode pins, folds Windows case, and aligns MAX_TREE_DEPTH", async () => {
    // 1. Places: pinning Documents (overlapping rawPlaces), filtering Vault pins in System mode, Windows case-folding.
    const sysState = createInitialExplorerState(STRATOMICON_UI);
    sysState.capabilities = makeCapabilities({
        homeLabel: "Stefan",
        homePath: "C:\\Users\\Stefan",
        mode: "system",
        pathSeparator: "\\",
        platform: "windows",
    });
    sysState.config.hiddenPlaces = ["c:/users/stefan/music"];
    sysState.config.pinnedPaths = [
        "C:\\Users\\Stefan\\Documents",
        "c:/users/stefan/documents",
        "vault-only-folder",
    ];
    const sysListedDirs = [];
    const sysLoader = createPaneLoader({
        adapter: /** @type {any} */ ({
            async cancelJob() {
                return false;
            },
            async listDirectory(dirPath) {
                sysListedDirs.push(dirPath);
                if (dirPath === "C:\\Users\\Stefan") {
                    return {
                        entries: [makeEntry({ isDir: true, name: "Docs", path: "C:\\Users\\Stefan\\Docs" })],
                        parentPath: "C:\\Users",
                        path: dirPath,
                        truncated: false,
                    };
                }
                return {
                    entries: [makeEntry({ name: "readme.txt", path: `${dirPath}\\readme.txt` })],
                    parentPath: "C:\\Users\\Stefan",
                    path: dirPath,
                    truncated: false,
                };
            },
            async listOpenWithApps() {
                return [];
            },
            async listPlaces() {
                return [
                    { icon: "home", id: "home", kind: "home", label: "Stefan", path: "C:\\Users\\Stefan" },
                    { icon: "documents", id: "docs", kind: "user_dir", label: "Documents", path: "C:\\Users\\Stefan\\Documents" },
                    { icon: "music", id: "music", kind: "user_dir", label: "Music", path: "C:\\Users\\Stefan\\Music" },
                ];
            },
            async unwatchDirectory() {},
            async watchDirectory() {
                return null;
            },
        }),
        getSelected: () => [],
        isActiveOwner: () => true,
        isInitialized: () => true,
        lifecycleSignal: new AbortController().signal,
        logWarning: () => {},
        notifyStatus: () => {},
        renderPaneOnly: () => {},
        resolveViewMode: () => "list",
        state: sysState,
        syncSelectionView: () => {},
    });

    await sysLoader.refreshPlaces();
    assert.equal(
        sysState.places.some((place) => place.id === "music"),
        false,
        "hiddenPlaces must fold Windows drive casing"
    );
    const pinnedPlaces = sysState.places.filter((place) => place.kind === "pinned");
    assert.deepEqual(
        pinnedPlaces.map((place) => place.path),
        ["C:\\Users\\Stefan\\Documents"],
        "pinned Documents must still appear as pinned, deduped case-insensitively, with cross-mode Vault pin filtered out"
    );

    // Vault mode: pinning a top-level Vault folder still emits kind: "pinned" and filters System pins.
    const vaultState = createInitialExplorerState(STRATOMICON_UI);
    vaultState.capabilities = makeCapabilities({ homeLabel: "Vault", homePath: "", mode: "vault" });
    vaultState.config.pinnedPaths = ["docs", "/home/stefan/Documents"];
    const vaultLoader = createPaneLoader({
        adapter: /** @type {any} */ ({
            async cancelJob() { return false; },
            async listDirectory() { return { entries: [], parentPath: null, path: "", truncated: false }; },
            async listOpenWithApps() { return []; },
            async listPlaces() {
                return [
                    { icon: "home", id: "vault-root", kind: "home", label: "Vault", path: "" },
                    { icon: "folder", id: "folder:docs", kind: "user_dir", label: "docs", path: "docs" },
                ];
            },
            async unwatchDirectory() {},
            async watchDirectory() { return null; },
        }),
        getSelected: () => [],
        isActiveOwner: () => true,
        isInitialized: () => true,
        lifecycleSignal: new AbortController().signal,
        logWarning: () => {},
        notifyStatus: () => {},
        renderPaneOnly: () => {},
        resolveViewMode: () => "list",
        state: vaultState,
        syncSelectionView: () => {},
    });
    await vaultLoader.refreshPlaces();
    assert.deepEqual(
        vaultState.places.filter((place) => place.kind === "pinned").map((place) => place.path),
        ["docs"],
        "pinned Vault top-level folder must emit kind: pinned and filter cross-mode System pin"
    );

    // Windows drive case-folding in collectReachableExpandedDirs + isAncestryExpanded.
    navigateLocation(
        sysState.navigation,
        createExplorerLocation({ kind: "directory", path: "C:\\Users\\Stefan", title: "Stefan" }, "Stefan"),
        { replaceHistory: true }
    );
    getExplorerViewState(sysState.navigation).expandedDirs.add("c:/users/stefan/docs");
    await sysLoader.refreshPane();
    assert.ok(
        sysListedDirs.includes("c:/users/stefan/docs"),
        "expanded Windows subtree with differing case must stay reachable"
    );

    // 2. MAX_TREE_DEPTH (8): folder at depth 8 is NOT fetched and NOT marked expanded: true.
    const depthState = createInitialExplorerState(STRATOMICON_UI);
    depthState.capabilities = makeCapabilities({ mode: "vault" });
    const depthListed = [];
    const depthSegments = ["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8"];
    const depthPaths = depthSegments.map((_, index) => depthSegments.slice(0, index + 1).join("/"));
    const depthLoader = createPaneLoader({
        adapter: /** @type {any} */ ({
            async cancelJob() {
                return false;
            },
            async listDirectory(dirPath) {
                depthListed.push(dirPath);
                if (dirPath === "") {
                    return { entries: [makeEntry({ isDir: true, name: "d0", path: "d0" })], parentPath: null, path: "", truncated: false };
                }
                const idx = depthPaths.indexOf(dirPath);
                if (idx >= 0 && idx + 1 < depthPaths.length) {
                    const nextName = depthSegments[idx + 1];
                    return {
                        entries: [makeEntry({ isDir: true, name: nextName, path: depthPaths[idx + 1] })],
                        parentPath: idx === 0 ? "" : depthPaths[idx - 1],
                        path: dirPath,
                        truncated: false,
                    };
                }
                return { entries: [], parentPath: null, path: dirPath, truncated: false };
            },
            async listOpenWithApps() {
                return [];
            },
            async listPlaces() {
                return [];
            },
            async unwatchDirectory() {},
            async watchDirectory() {
                return null;
            },
        }),
        getSelected: () => [],
        isActiveOwner: () => true,
        isInitialized: () => true,
        lifecycleSignal: new AbortController().signal,
        logWarning: () => {},
        notifyStatus: () => {},
        renderPaneOnly: () => {},
        resolveViewMode: () => "list",
        state: depthState,
        syncSelectionView: () => {},
    });
    for (const path of depthPaths) {
        getExplorerViewState(depthState.navigation).expandedDirs.add(path);
    }
    await depthLoader.refreshPane();
    assert.equal(depthListed.includes(depthPaths[7]), true, "depth 7 folder should still expand");
    assert.equal(depthListed.includes(depthPaths[8]), false, "depth 8 folder must NOT fetch children beyond MAX_TREE_DEPTH");
    const depth8Row = depthState.pane.visibleRows.find((row) => row.entry.path === depthPaths[8]);
    assert.ok(depth8Row, "depth 8 row should render");
    assert.equal(depth8Row.depth, 8);
    assert.equal(depth8Row.expanded, false, "depth 8 row must NOT be marked expanded: true");
});

test("file_browser_transfer handles all conflict error codes, guards Windows case-variant self-deletion, pre-stats vanished source, and notes Trash on post-trash failure", async () => {
    // 1. already_exists, folder_already_exists, target_path_exists all trigger conflict prompts.
    for (const conflictCode of ["already_exists", "folder_already_exists", "target_path_exists"]) {
        const fileEntry = makeEntry({ name: "doc.txt", path: "/src/doc.txt" });
        let prompted = false;
        const result = await runTransferBatch({
            adapter: {
                async copyEntries(entries, targetDir, opts) {
                    if (opts.conflictPolicy === "fail") {
                        const failed = [
                            { destinationPath: null, errorCode: conflictCode, sourcePath: entries[0].path, status: "error" },
                        ];
                        return { failed, outcomes: failed, skipped: [], succeeded: [] };
                    }
                    const ok = [
                        { destinationPath: `${targetDir}/doc (copy).txt`, errorCode: null, sourcePath: entries[0].path, status: "ok" },
                    ];
                    return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
                },
                async statPath(candidatePath) {
                    return makeEntry({ name: "doc.txt", path: candidatePath });
                },
            },
            capabilities: makeCapabilities(),
            crossDirEntries: [fileEntry],
            entryByPath: new Map([[fileEntry.path, fileEntry]]),
            lifecycleSignal: new AbortController().signal,
            mode: "copy",
            overlays: {
                async choose() {
                    prompted = true;
                    return { actionId: "rename", applyToAll: false };
                },
            },
            sameParentEntries: [],
            targetDir: "/dest",
        });
        assert.equal(prompted, true, `errorCode ${conflictCode} must trigger conflict resolution dialog`);
        assert.equal(result.succeeded.length, 1);
    }

    // 2. partitionTransferEntries treats Windows case-variant parent directory as same-parent.
    const winCaps = makeCapabilities({
        homeLabel: "Stefan",
        homePath: "C:\\Users\\Stefan",
        pathSeparator: "\\",
        platform: "windows",
    });
    const winFile = makeEntry({ name: "note.txt", path: "C:\\Users\\Stefan\\Docs\\note.txt" });
    const winMovePartition = partitionTransferEntries([winFile], "c:\\users\\stefan\\docs", "move", winCaps);
    assert.equal(winMovePartition.crossDirEntries.length, 0, "Windows case-variant move into same dir must be a no-op");
    assert.equal(winMovePartition.sameParentEntries.length, 0);

    const winCopyPartition = partitionTransferEntries([winFile], "c:\\users\\stefan\\docs", "copy", winCaps);
    assert.equal(winCopyPartition.crossDirEntries.length, 0);
    assert.deepEqual(winCopyPartition.sameParentEntries.map((item) => item.path), [winFile.path]);

    // 3. replaceConflictingEntry blocks Windows case-variant self-path BEFORE trashEntries or deletePermanently.
    let selfTrashed = false;
    let selfDeleted = false;
    const selfGuardResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                const failed = [
                    { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" },
                ];
                return { failed, outcomes: failed, skipped: [], succeeded: [] };
            },
            async deletePermanently() {
                selfDeleted = true;
            },
            async statPath(candidatePath) {
                return makeEntry({ name: "note.txt", path: candidatePath });
            },
            async trashEntries() {
                selfTrashed = true;
            },
        },
        capabilities: winCaps,
        crossDirEntries: [winFile],
        entryByPath: new Map([[winFile.path, winFile]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "c:\\users\\stefan\\docs",
    });
    assert.equal(selfTrashed, false, "self-path guard must prevent trashing Windows case-variant source");
    assert.equal(selfDeleted, false, "self-path guard must prevent permanently deleting Windows case-variant source");
    assert.equal(selfGuardResult.failed.length, 1);

    // 4. Vanished source fails pre-stat cleanly without trashing/deleting the existing target.
    const vanishedSource = makeEntry({ name: "vanished.txt", path: "/src/vanished.txt" });
    let trashedExisting = false;
    const vanishedResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                const failed = [
                    { destinationPath: null, errorCode: "already_exists", sourcePath: entries[0].path, status: "error" },
                ];
                return { failed, outcomes: failed, skipped: [], succeeded: [] };
            },
            async statPath(candidatePath) {
                if (candidatePath === "/src/vanished.txt") {
                    return null;
                }
                return makeEntry({ name: "vanished.txt", path: candidatePath });
            },
            async trashEntries() {
                trashedExisting = true;
            },
        },
        capabilities: makeCapabilities({ canTrash: true }),
        crossDirEntries: [vanishedSource],
        entryByPath: new Map([[vanishedSource.path, vanishedSource]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(trashedExisting, false, "vanished source must NOT destroy existing destination target");
    assert.equal(vanishedResult.failed.length, 1);

    // 5. Post-trash follow-up transfer failure surfaces clear status note that previous target was moved to Trash.
    const flakySource = makeEntry({ name: "flaky.txt", path: "/src/flaky.txt" });
    let trashCount = 0;
    const postTrashFailResult = await runTransferBatch({
        adapter: {
            async moveEntries(entries) {
                if (trashCount === 0) {
                    const failed = [
                        { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entries[0].path, status: "error" },
                    ];
                    return { failed, outcomes: failed, skipped: [], succeeded: [] };
                }
                const failed = [
                    { destinationPath: null, errorCode: "eacces", sourcePath: entries[0].path, status: "error" },
                ];
                return { failed, outcomes: failed, skipped: [], succeeded: [] };
            },
            async statPath(candidatePath) {
                return makeEntry({ name: "flaky.txt", path: candidatePath });
            },
            async trashEntries() {
                trashCount += 1;
            },
        },
        capabilities: makeCapabilities({ canTrash: true }),
        crossDirEntries: [flakySource],
        entryByPath: new Map([[flakySource.path, flakySource]]),
        lifecycleSignal: new AbortController().signal,
        mode: "move",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(trashCount, 1);
    const failNotice = formatTransferStatus("Moved", postTrashFailResult);
    assert.equal(failNotice.tone, "error");
    assert.match(failNotice.message, /Trash/, "failed follow-up transfer after Trash must tell user target is in Trash");

    // 6. Post-trash thrown error in follow-up transfer also surfaces Trash recovery note.
    let throwTrashCount = 0;
    const postTrashThrowResult = await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                if (throwTrashCount === 0) {
                    const failed = [
                        { destinationPath: null, errorCode: "target_path_exists", sourcePath: entries[0].path, status: "error" },
                    ];
                    return { failed, outcomes: failed, skipped: [], succeeded: [] };
                }
                throw Object.assign(new Error("Disk full"), { code: "enospc" });
            },
            async statPath(candidatePath) {
                return makeEntry({ name: "flaky.txt", path: candidatePath });
            },
            async trashEntries() {
                throwTrashCount += 1;
            },
        },
        capabilities: makeCapabilities({ canTrash: true }),
        crossDirEntries: [flakySource],
        entryByPath: new Map([[flakySource.path, flakySource]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(postTrashThrowResult.failed[0].errorCode, "enospc");
    const throwNotice = formatTransferStatus("Copied", postTrashThrowResult);
    assert.equal(throwNotice.tone, "error");
    assert.match(throwNotice.message, /Trash/);

    // 7. Non-Trash System-FS type mismatch handles folder_already_exists AND skips deletePermanently if source vanished.
    const dirSource = makeEntry({ isDir: true, name: "dir", path: "/src/dir" });
    let permanentDeletes = 0;
    const nonTrashVanished = await runTransferBatch({
        adapter: {
            async copyEntries(entries) {
                const failed = [
                    { destinationPath: null, errorCode: "folder_already_exists", sourcePath: entries[0].path, status: "error" },
                ];
                return { failed, outcomes: failed, skipped: [], succeeded: [] };
            },
            async deletePermanently() {
                permanentDeletes += 1;
            },
            async statPath(candidatePath) {
                if (candidatePath === "/src/dir") {
                    return null;
                }
                return makeEntry({ isDir: false, name: "dir", path: candidatePath });
            },
        },
        capabilities: makeCapabilities({ canDeleteNonNom: true, canTrash: false }),
        crossDirEntries: [dirSource],
        entryByPath: new Map([[dirSource.path, dirSource]]),
        lifecycleSignal: new AbortController().signal,
        mode: "copy",
        overlays: { async choose() { return { actionId: "replace", applyToAll: false }; } },
        sameParentEntries: [],
        targetDir: "/dest",
    });
    assert.equal(permanentDeletes, 0, "vanished source must not permanently delete existing destination");
    assert.equal(nonTrashVanished.failed[0].errorCode, "source_not_found");
});

test("deduplicateValidSystemPaths rejects tilde shorthands and Quick Preview preserves Open With choice without duplicate click listeners", async () => {
    // 1. deduplicateValidSystemPaths rejects ~, ~/..., ~\... while keeping strict absolute deduplication.
    assert.deepEqual(
        deduplicateValidSystemPaths([
            "~",
            "~/Documents/a.txt",
            "~\\Documents\\b.txt",
            "C:\\Users\\Stefan\\Doc.txt",
            "c:/users/stefan/doc.txt",
            "/tmp/ok.txt",
        ]),
        ["C:\\Users\\Stefan\\Doc.txt", "/tmp/ok.txt"],
        "deduplicateValidSystemPaths must reject tilde shorthands and fold Windows drive case"
    );

    // 2. Quick Preview modal preserves selectedAppId across async inspectEntryPreview re-render and fires open ONCE.
    const openCalls = [];
    let resolvePreview = null;
    const harness = createOpsHarness({
        adapter: {
            async listOpenWithApps() {
                return [
                    { id: "nvim", isDefault: true, name: "Neovim" },
                    { id: "code", isDefault: false, name: "VS Code" },
                ];
            },
            async openEntry(entry, appId) {
                openCalls.push({ appId, path: entry.path });
            },
        },
        capabilities: makeCapabilities({ canOpenWith: true }),
    });
    harness.state.thumbnailService = /** @type {any} */ ({
        bindInspectorStage() {
            return { dispose() {} };
        },
        hasPreviews: true,
        hasThumbnails: false,
        inspectEntryPreview() {
            return new Promise((resolve) => {
                resolvePreview = resolve;
            });
        },
    });
    const fileEntry = makeEntry({ name: "readme.md", path: "/home/stefan/readme.md" });
    harness.ops.previewEntry(fileEntry);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const selectEl = harness.documentObject.body.querySelector("[data-sf-opens-with]");
    const openBtn = harness.documentObject.body.querySelector("[data-sf-inspector-open]");
    assert.ok(selectEl !== null && openBtn !== null);
    selectEl.value = "code";
    selectEl.dispatchEvent({ type: "change" });
    assert.equal(openBtn.textContent.includes("Open with VS Code"), true);

    // Async Tier B preview resolves -> must preserve selectEl.value === "code" and NOT attach a duplicate click listener.
    resolvePreview({
        animated: false,
        coverRelativePath: null,
        excerptLines: ["Line 1", "Line 2"],
        height: null,
        kind: "text",
        metadata: [{ key: "lines", label: "Lines", value: "2" }],
        thumbnailSupported: false,
        title: "readme.md",
        width: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const selectAfter = harness.documentObject.body.querySelector("[data-sf-opens-with]");
    const openBtnAfter = harness.documentObject.body.querySelector("[data-sf-inspector-open]");
    assert.ok(selectAfter !== null && openBtnAfter !== null);
    assert.equal(selectAfter.value, "code", "async preview re-render must preserve chosen Open With app");
    assert.equal(openBtnAfter.textContent.includes("Open with VS Code"), true);
    openBtnAfter.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(
        openCalls,
        [{ appId: "code", path: "/home/stefan/readme.md" }],
        "re-rendered Quick Preview openButton must invoke onOpenEntry exactly once"
    );

    // 3. Rejected inspectEntryPreview must not trigger an unhandled rejection.
    harness.state.thumbnailService = /** @type {any} */ ({
        bindInspectorStage() {
            return { dispose() {} };
        },
        hasPreviews: true,
        hasThumbnails: false,
        inspectEntryPreview() {
            return Promise.reject(new Error("preview unavailable"));
        },
    });
    harness.ops.previewEntry(fileEntry);
    await new Promise((resolve) => setTimeout(resolve, 0));
    harness.overlays.closeAll();
});

test("createFileOperations renameEntries executes batch rename with Undo/Redo, single-entry delegation, cap, and epoch guard", async () => {
    const renameCalls = [];
    const disk = new Map([
        ["/home/stefan/alpha.txt", makeEntry({ name: "alpha.txt", path: "/home/stefan/alpha.txt" })],
        ["/home/stefan/beta.txt", makeEntry({ name: "beta.txt", path: "/home/stefan/beta.txt" })],
    ]);
    const harness = createOpsHarness({
        adapter: {
            async listDirectory() {
                return { entries: [...disk.values()], parentPath: "/home", path: "/home/stefan", truncated: false };
            },
            async renameEntry(entry, newName) {
                renameCalls.push({ from: entry.path, toName: newName });
                const stored = disk.get(entry.path);
                assert.ok(stored, `expected ${entry.path} on disk`);
                const nextPath = `/home/stefan/${newName}`;
                assert.equal(disk.has(nextPath), false, `unexpected collision at ${nextPath}`);
                disk.delete(entry.path);
                const updated = { ...stored, name: newName, path: nextPath };
                disk.set(nextPath, updated);
                return updated;
            },
        },
        capabilities: { canWrite: true, mode: "system" },
        initialPath: "/home/stefan",
    });

    const entries = [...disk.values()];
    const batchPromise = harness.ops.renameEntries(entries);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const submitBtn = harness.documentObject.body.querySelector("[data-sf-batch-submit]");
    assert.ok(submitBtn !== null, "renameEntries must open batch rename modal");
    assert.equal(submitBtn.disabled, false);
    submitBtn.click();

    const changedCount = await batchPromise;
    assert.equal(changedCount, 2);
    assert.deepEqual([...disk.keys()].sort(), ["/home/stefan/alpha-01.txt", "/home/stefan/beta-02.txt"]);
    assert.equal(harness.state.pane.pendingFocusPath, "/home/stefan/alpha-01.txt");
    assert.equal(harness.statuses.at(-1)?.message, "Renamed 2 items.");
    assert.equal(typeof harness.statuses.at(-1)?.undoHandler, "function");

    // Undo and Redo replay the entire batch atomically.
    await harness.ops.runUndo();
    assert.deepEqual([...disk.keys()].sort(), ["/home/stefan/alpha.txt", "/home/stefan/beta.txt"]);
    await harness.ops.runRedo();
    assert.deepEqual([...disk.keys()].sort(), ["/home/stefan/alpha-01.txt", "/home/stefan/beta-02.txt"]);

    // Exceeding MAX_BATCH_RENAME_ENTRIES fails closed with error status.
    const tooMany = Array.from({ length: 2001 }, (_, idx) =>
        makeEntry({ name: `f${idx}.txt`, path: `/home/stefan/f${idx}.txt` })
    );
    const overLimit = await harness.ops.renameEntries(tooMany);
    assert.equal(overLimit, 0);
    assert.equal(harness.statuses.at(-1)?.tone, "error");
    assert.match(harness.statuses.at(-1)?.message ?? "", /2000/);

    // Vault/history epoch switch while modal is open must discard submit cleanly.
    const callsBeforeEpoch = renameCalls.length;
    const stalePromise = harness.ops.renameEntries([...disk.values()]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    harness.state.historyEpoch += 1;
    const staleSubmit = harness.documentObject.body.querySelector("[data-sf-batch-submit]");
    assert.ok(staleSubmit !== null);
    staleSubmit.click();
    assert.equal(await stalePromise, 0);
    assert.equal(renameCalls.length, callsBeforeEpoch);
    harness.overlays.dispose();
    harness.lifecycleController.abort();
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

test("createFileOperations passes jobId, updates activeOperations, and handles cancellation for copy, move, compress, and deletePermanently", async () => {
    const captured = [];
    const cancelledJobIds = [];
    const gates = new Map();
    const waitGate = (key) =>
        new Promise((resolve, reject) => {
            gates.set(key, { reject, resolve });
        });
    let chromeRenders = 0;

    const harness = createOpsHarness({
        adapter: {
            async cancelJob(jobId) {
                cancelledJobIds.push(jobId);
                const pending = gates.get(jobId);
                if (pending) {
                    gates.delete(jobId);
                    pending.reject(Object.assign(new Error("Job cancelled"), { code: "system_fs_job_cancelled" }));
                }
                return Boolean(pending);
            },
            async compressEntries(entries, archiveName, parentDir, options) {
                captured.push({
                    archiveName,
                    format: options?.format ?? null,
                    jobId: options?.jobId ?? null,
                    op: "compress",
                    parentDir,
                });
                await waitGate(options?.jobId);
            },
            async copyEntries(entries, targetDir, options) {
                captured.push({
                    conflictPolicy: options?.conflictPolicy,
                    jobId: options?.jobId ?? null,
                    op: "copy",
                    targetDir,
                });
                await waitGate(options?.jobId);
                return { failed: [], outcomes: [], skipped: [], succeeded: [] };
            },
            async deletePermanently(entries, options) {
                captured.push({ count: entries.length, jobId: options?.jobId ?? null, op: "delete" });
                await waitGate(options?.jobId);
            },
            async moveEntries(entries, targetDir, options) {
                captured.push({
                    conflictPolicy: options?.conflictPolicy,
                    jobId: options?.jobId ?? null,
                    op: "move",
                    targetDir,
                });
                await waitGate(options?.jobId);
                return { failed: [], outcomes: [], skipped: [], succeeded: [] };
            },
        },
        overlays: {
            async choose() {
                return null;
            },
            closeAll() {},
            closePopover() {},
            async confirm() {
                return true;
            },
            dispose() {},
            isModalOpen: () => false,
            isPopoverOpen: () => false,
            async prompt() {
                return "bundle.zip";
            },
            showCustomModal() {
                return { close() {} };
            },
            showPopover() {
                return { close() {} };
            },
            showShortcutsModal() {
                return { close() {} };
            },
        },
    });
    const jobOverlays = createOverlayService({ documentObject: harness.documentObject, shell: {} });
    jobOverlays.confirm = async () => true;
    // Also verify createFileOperations accepts renderChromeOnly via direct construction.
    const directOps = createFileOperations({
        adapter: harness.adapter,
        documentObject: harness.documentObject,
        globalObject: undefined,
        lifecycleSignal: harness.lifecycleController.signal,
        navigatePane: async () => {},
        notifyStatus: (message, tone = "info", undoHandler = null) => {
            harness.statuses.push({ message, tone, undoHandler });
        },
        overlays: jobOverlays,
        refreshAllPanes: async () => {},
        renderChromeOnly: () => {
            chromeRenders += 1;
        },
        shell: null,
        state: harness.state,
    });

    const alpha = makeEntry({ name: "alpha.bin", path: "/home/stefan/alpha.bin" });

    // 1. Copy cancellation passes jobId, returns cancelled: true, clears activeOperations, and emits info status.
    const copyTask = directOps.executeTransfer([alpha], "/home/stefan/dest", "copy");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(harness.state.activeOperations.length, 1, "active copy must be tracked on state.activeOperations");
    assert.equal(directOps.hasCancelableOperation(), true);
    assert.ok(typeof captured.at(-1)?.jobId === "string" && captured.at(-1).jobId.length > 0);
    assert.equal(directOps.cancelActiveOperation(), true);
    const copyResult = await copyTask;
    assert.equal(copyResult.cancelled, true, "cancelled copy must return cancelled: true");
    assert.equal(harness.state.activeOperations.length, 0, "finished copy must clear activeOperations");
    assert.equal(harness.statuses.at(-1)?.message, "Copy cancelled.");
    assert.equal(harness.statuses.at(-1)?.tone, "info");

    // 2. Move cancellation returns cancelled: true and emits Move cancelled info status without pushing Undo.
    const moveTask = directOps.executeTransfer([alpha], "/home/stefan/dest", "move");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(harness.state.activeOperations.length, 1);
    assert.ok(typeof captured.at(-1)?.jobId === "string" && captured.at(-1).jobId.length > 0);
    assert.equal(directOps.cancelActiveOperation(), true);
    const moveResult = await moveTask;
    assert.equal(moveResult.cancelled, true, "cancelled move must return cancelled: true");
    assert.equal(harness.state.undoStack.length, 0, "cancelled move with zero succeeded items must not push Undo");
    assert.equal(harness.statuses.at(-1)?.message, "Move cancelled.");
    assert.equal(harness.statuses.at(-1)?.tone, "info");

    // 3. Compress cancellation passes format + jobId and emits Compression cancelled info status (not error).
    const compressTask = directOps.compressEntries([alpha]);
    const jobCompressConfirm = harness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    assert.equal(Boolean(jobCompressConfirm), true);
    jobCompressConfirm.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(harness.state.activeOperations.length, 1);
    assert.equal(captured.at(-1)?.op, "compress");
    assert.equal(captured.at(-1)?.format, "zip");
    assert.ok(typeof captured.at(-1)?.jobId === "string" && captured.at(-1).jobId.length > 0);
    assert.equal(directOps.cancelActiveOperation(), true);
    await compressTask;
    assert.equal(harness.state.activeOperations.length, 0);
    assert.equal(harness.statuses.at(-1)?.message, "Compression cancelled.");
    assert.equal(harness.statuses.at(-1)?.tone, "info");

    // 4. Permanent delete cancellation passes jobId and emits Deletion cancelled info status without error.
    const deleteTask = directOps.deletePermanently([alpha]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(harness.state.activeOperations.length, 1);
    assert.equal(captured.at(-1)?.op, "delete");
    assert.ok(typeof captured.at(-1)?.jobId === "string" && captured.at(-1).jobId.length > 0);
    assert.equal(directOps.cancelActiveOperation(), true);
    await deleteTask;
    assert.equal(harness.state.activeOperations.length, 0);
    assert.equal(harness.statuses.at(-1)?.message, "Deletion cancelled.");
    assert.equal(harness.statuses.at(-1)?.tone, "info");
    assert.equal(cancelledJobIds.length, 4, "each cancelled operation must invoke adapter.cancelJob once");
    assert.ok(chromeRenders >= 4, "operation start/cancel/finish must trigger renderChromeOnly");
    jobOverlays.dispose();
});

test("runTransferBatch preserves trashedBeforeFailureCount and stops remaining conflicts when Replace follow-up is cancelled", async () => {
    const lifecycleController = new AbortController();
    const conflictA = makeEntry({ name: "a.bin", path: "/home/stefan/src/a.bin" });
    const conflictB = makeEntry({ name: "b.bin", path: "/home/stefan/src/b.bin" });
    const chooseCalls = [];
    const jobIdsSeen = [];
    let trashedCount = 0;

    const adapter = {
        async cancelJob() {
            return true;
        },
        async copyEntries(entries, targetDir, options) {
            jobIdsSeen.push(options?.jobId ?? null);
            if (entries.length === 2) {
                const conflicts = entries.map((entry) => ({
                    destinationPath: null,
                    errorCode: "system_fs_conflict",
                    sourcePath: entry.path,
                    status: "error",
                }));
                return { failed: conflicts, outcomes: conflicts, skipped: [], succeeded: [] };
            }
            throw Object.assign(new Error("Cancelled during replace"), { code: "system_fs_job_cancelled" });
        },
        async statPath(entryPath) {
            return makeEntry({ name: entryPath.split("/").pop(), path: entryPath });
        },
        async trashEntries() {
            trashedCount += 1;
        },
    };

    let stepSeq = 0;
    const fakeOperation = {
        allocateJobId() {
            stepSeq += 1;
            return `sf-test-replace-${stepSeq}`;
        },
        cancel() {},
        clearCurrentJobId() {},
        finish() {},
        isCancelled: () => false,
    };

    const summary = await runTransferBatch({
        adapter: /** @type {any} */ (adapter),
        capabilities: makeCapabilities({ canTrash: true, mode: "system" }),
        crossDirEntries: [conflictA, conflictB],
        entryByPath: new Map([
            [conflictA.path, conflictA],
            [conflictB.path, conflictB],
        ]),
        lifecycleSignal: lifecycleController.signal,
        mode: "copy",
        operation: /** @type {any} */ (fakeOperation),
        overlays: /** @type {any} */ ({
            async choose(spec) {
                chooseCalls.push(spec.lead);
                return { actionId: "replace", applyToAll: false };
            },
        }),
        sameParentEntries: [],
        targetDir: "/home/stefan/dest",
    });

    assert.equal(summary.cancelled, true, "cancellation during replace must mark summary cancelled");
    assert.equal(summary.trashedBeforeFailureCount, 1, "post-trash cancellation must still report previous target trashed");
    assert.equal(chooseCalls.length, 1, "remaining conflicts must not prompt after cancellation");
    assert.deepEqual(jobIdsSeen, ["sf-test-replace-1", "sf-test-replace-2"]);
    assert.equal(trashedCount, 1);
    const notice = formatTransferStatus("Copied", summary);
    assert.equal(notice.message.includes("Previous target was moved to Trash."), true);
});

test("runTransferBatch checks cancellation before trashing target during Replace and filters system_fs_job_cancelled outcomes", async () => {
    const lifecycleController = new AbortController();
    const entryA = makeEntry({ name: "a.bin", path: "/home/stefan/src/a.bin" });
    let cancelled = false;
    let trashCalls = 0;

    // 1. Cancellation arriving while pre-statting source must abort BEFORE trashEntries runs.
    const preTrashSummary = await runTransferBatch({
        adapter: /** @type {any} */ ({
            async copyEntries() {
                const conflict = {
                    destinationPath: null,
                    errorCode: "system_fs_conflict",
                    sourcePath: entryA.path,
                    status: "error",
                };
                return { failed: [conflict], outcomes: [conflict], skipped: [], succeeded: [] };
            },
            async statPath(entryPath) {
                if (entryPath === entryA.path) {
                    cancelled = true;
                }
                return makeEntry({ name: "a.bin", path: entryPath });
            },
            async trashEntries() {
                trashCalls += 1;
            },
        }),
        capabilities: makeCapabilities({ canTrash: true, mode: "system" }),
        crossDirEntries: [entryA],
        entryByPath: new Map([[entryA.path, entryA]]),
        lifecycleSignal: lifecycleController.signal,
        mode: "copy",
        operation: /** @type {any} */ ({
            allocateJobId: () => "sf-pre-trash-1",
            cancel: () => {
                cancelled = true;
                return true;
            },
            clearCurrentJobId() {},
            finish() {},
            isCancelled: () => cancelled,
        }),
        overlays: /** @type {any} */ ({
            async choose() {
                return { actionId: "replace", applyToAll: false };
            },
        }),
        sameParentEntries: [],
        targetDir: "/home/stefan/dest",
    });

    assert.equal(preTrashSummary.cancelled, true);
    assert.equal(trashCalls, 0, "cancellation during source pre-stat must never trash existing destination");
    assert.equal(preTrashSummary.trashedBeforeFailureCount, 0);

    // 2. Host returning system_fs_job_cancelled inside failed outcomes during Replace must mark cancelled with 0 failed.
    let copyStep = 0;
    const outcomeCancelSummary = await runTransferBatch({
        adapter: /** @type {any} */ ({
            async copyEntries() {
                copyStep += 1;
                if (copyStep === 1) {
                    const conflict = {
                        destinationPath: null,
                        errorCode: "system_fs_conflict",
                        sourcePath: entryA.path,
                        status: "error",
                    };
                    return { failed: [conflict], outcomes: [conflict], skipped: [], succeeded: [] };
                }
                const cancelledOutcome = {
                    destinationPath: null,
                    errorCode: "system_fs_job_cancelled",
                    sourcePath: entryA.path,
                    status: "error",
                };
                return { failed: [cancelledOutcome], outcomes: [cancelledOutcome], skipped: [], succeeded: [] };
            },
            async statPath(entryPath) {
                return makeEntry({ name: "a.bin", path: entryPath });
            },
        }),
        capabilities: makeCapabilities({ canTrash: false, mode: "system" }),
        crossDirEntries: [entryA],
        entryByPath: new Map([[entryA.path, entryA]]),
        lifecycleSignal: lifecycleController.signal,
        mode: "copy",
        operation: /** @type {any} */ ({
            allocateJobId: () => `sf-outcome-cancel-${copyStep + 1}`,
            cancel: () => true,
            clearCurrentJobId() {},
            finish() {},
            isCancelled: () => false,
        }),
        overlays: /** @type {any} */ ({
            async choose() {
                return { actionId: "replace", applyToAll: false };
            },
        }),
        sameParentEntries: [],
        targetDir: "/home/stefan/dest",
    });

    assert.equal(outcomeCancelSummary.cancelled, true);
    assert.equal(outcomeCancelSummary.failed.length, 0, "system_fs_job_cancelled outcome must not remain in failed");
});

test("collectOpenSiblingPaths and fileOps.openEntry forward category-matched visible siblings only for File handling opens", async () => {
    const dirEntry = makeEntry({ isDir: true, name: "sub", path: "/home/stefan/Pictures/sub" });
    const nomEntry = makeEntry({ extension: "nom", isNom: true, name: "notes.nom", path: "/home/stefan/Pictures/notes.nom" });
    const pdfEntry = makeEntry({ extension: "pdf", mimeType: "application/pdf", name: "deck.pdf", path: "/home/stefan/Pictures/deck.pdf" });
    const imgNew = makeEntry({ extension: "webp", mimeType: "image/webp", name: "newest.webp", path: "/home/stefan/Pictures/newest.webp" });
    const imgLink = makeEntry({ extension: "png", isSymlink: true, mimeType: "image/png", name: "link.png", path: "/home/stefan/Pictures/link.png" });
    const imgTreeChild = makeEntry({ extension: "jpg", mimeType: "image/jpeg", name: "nested.jpg", path: "/home/stefan/Pictures/sub/nested.jpg" });
    const imgMimeOnly = makeEntry({ extension: "qoi", mimeType: "image/qoi", name: "custom.qoi", path: "/home/stefan/Pictures/custom.qoi" });
    const imgTrash = makeEntry({ extension: "png", mimeType: "image/png", name: "old.png", path: "/trash/old.png", trashId: "t-1" });
    const genericA = makeEntry({ extension: "xyz", mimeType: "", name: "alpha.xyz", path: "/home/stefan/Pictures/alpha.xyz" });
    const genericB = makeEntry({ extension: "abc", mimeType: "", name: "beta.abc", path: "/home/stefan/Pictures/beta.abc" });

    const visibleRows = [
        { depth: 0, entry: dirEntry, expanded: true },
        { depth: 1, entry: imgTreeChild, expanded: false },
        { depth: 0, entry: nomEntry, expanded: false },
        { depth: 0, entry: imgNew, expanded: false },
        { depth: 0, entry: imgLink, expanded: false },
        { depth: 0, entry: pdfEntry, expanded: false },
        { depth: 0, entry: imgMimeOnly, expanded: false },
        { depth: 0, entry: imgTrash, expanded: false },
        { depth: 0, entry: genericA, expanded: false },
        { depth: 0, entry: genericB, expanded: false },
    ];

    // 1. Image open keeps all regular image formats (extension + image/* MIME) in exact visible order,
    // excluding folders, symlinks, trash items, and non-image files.
    assert.deepEqual(collectOpenSiblingPaths(visibleRows, imgNew), [
        "/home/stefan/Pictures/sub/nested.jpg",
        "/home/stefan/Pictures/newest.webp",
        "/home/stefan/Pictures/custom.qoi",
    ]);

    // 2. Single matching PDF returns 1-element sibling array so viewers honor filtered views.
    assert.deepEqual(collectOpenSiblingPaths(visibleRows, pdfEntry), ["/home/stefan/Pictures/deck.pdf"]);

    // 3. Generic extension retains all regular non-dir non-symlink non-trash files for unknown third-party handlers.
    assert.deepEqual(collectOpenSiblingPaths(visibleRows, genericA), [
        "/home/stefan/Pictures/sub/nested.jpg",
        "/home/stefan/Pictures/notes.nom",
        "/home/stefan/Pictures/newest.webp",
        "/home/stefan/Pictures/deck.pdf",
        "/home/stefan/Pictures/custom.qoi",
        "/home/stefan/Pictures/alpha.xyz",
        "/home/stefan/Pictures/beta.abc",
    ]);

    // 4. Missing target entry (stale preview after background refresh) returns null so host falls back cleanly.
    const missingImg = makeEntry({ extension: "png", name: "gone.png", path: "/home/stefan/Pictures/gone.png" });
    assert.equal(collectOpenSiblingPaths(visibleRows, missingImg), null);

    // 5. fileOps.openEntry passes { activeVaultPath, siblings } for default File handling opens and omits options for explicit appId.
    const openCalls = [];
    const harness = createOpsHarness({
        adapter: {
            async openEntry(entry, appId, openOptions) {
                openCalls.push({ appId, openOptions, path: entry.path });
            },
        },
        capabilities: makeCapabilities({ canOpenSystemFile: true, canOpenWith: true }),
    });
    harness.state.activeVaultPath = "/home/stefan/Vault";
    harness.state.pane.visibleRows = visibleRows;

    await harness.ops.openEntry(imgNew, null);
    assert.deepEqual(openCalls[0], {
        appId: null,
        openOptions: {
            activeVaultPath: "/home/stefan/Vault",
            siblings: [
                "/home/stefan/Pictures/sub/nested.jpg",
                "/home/stefan/Pictures/newest.webp",
                "/home/stefan/Pictures/custom.qoi",
            ],
        },
        path: "/home/stefan/Pictures/newest.webp",
    });

    await harness.ops.openEntry(imgNew, "gimp.desktop");
    assert.deepEqual(openCalls[1], {
        appId: "gimp.desktop",
        openOptions: undefined,
        path: "/home/stefan/Pictures/newest.webp",
    });
});

