// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { activate } from "../ui/stratomicon-files.js";
import { createMockPluginContext } from "./helpers/mock_dom.mjs";

async function flushMicrotasks() {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
}
function getPane(harness, windowId = null) {
    return harness.getPaneRoot(windowId === "left" ? null : windowId);
}
function getCurrentTitle(harness, windowId = null) {
    const resolvedId = windowId === "left" ? null : windowId;
    const crumbs = getPane(harness, resolvedId)?.querySelectorAll(".sf-crumb") ?? [];
    if (crumbs.length > 0) {
        return crumbs[crumbs.length - 1].textContent;
    }
    return harness.getHeaderState(resolvedId)?.title ?? "";
}
function getStatusSummaryText(harness, windowId = null) {
    const resolvedId = windowId === "left" ? null : windowId;
    return harness.getWindowContainer(resolvedId)?.querySelector('[data-sf-status-summary="true"]')?.textContent ?? "";
}
function getStatusUndoButton(harness, windowId = null) {
    const resolvedId = windowId === "left" ? null : windowId;
    return harness.getWindowContainer(resolvedId)?.querySelector('[data-sf-status-undo="true"]') ?? null;
}
function getContextMenuButtons(harness) {
    const root = harness.getContextMenuRoot();
    return root ? root.querySelectorAll(".sf-context-menu-item") : [];
}
function getContextMenuLabels(harness) {
    return getContextMenuButtons(harness).map(
        (button) => button.querySelector(".sf-context-menu-label")?.textContent ?? button.textContent
    );
}
function findContextMenuButton(harness, label) {
    return (
        getContextMenuButtons(harness).find(
            (button) => (button.querySelector(".sf-context-menu-label")?.textContent ?? button.textContent) === label
        ) ?? null
    );
}
function getSubmenuButtons(harness) {
    const submenu = harness.context.documentObject.body.querySelector('[data-sf-context-submenu="true"]');
    return submenu ? submenu.querySelectorAll(".sf-context-menu-item") : [];
}
async function simulateRealisticDoubleClick(targetNode, documentObject, modifiers = {}) {
    const baseEvent = {
        altKey: Boolean(modifiers.altKey),
        button: 0,
        clientX: 40,
        clientY: 40,
        ctrlKey: Boolean(modifiers.ctrlKey),
        metaKey: Boolean(modifiers.metaKey),
        pointerId: 3,
        shiftKey: Boolean(modifiers.shiftKey),
    };
    targetNode.dispatchEvent({ ...baseEvent, type: "pointerdown" });
    documentObject.dispatchEvent({ ...baseEvent, type: "pointerup" });
    targetNode.dispatchEvent({ ...baseEvent, detail: 1, type: "click" });
    await flushMicrotasks();

    targetNode.dispatchEvent({ ...baseEvent, pointerId: 4, type: "pointerdown" });
    documentObject.dispatchEvent({ ...baseEvent, pointerId: 4, type: "pointerup" });
    targetNode.dispatchEvent({ ...baseEvent, detail: 2, type: "click" });
    targetNode.dispatchEvent({ ...baseEvent, detail: 2, type: "dblclick" });
    await flushMicrotasks();
}
function createShellEntry(parentPath, name, overrides = {}) {
    const isDir = Boolean(overrides.isDir);
    const dotIndex = !isDir ? name.lastIndexOf(".") : -1;
    const extension = dotIndex > 0 ? name.slice(dotIndex + 1) : "";
    return {
        childCount: isDir ? 0 : null,
        createdAtMs: 1796550000000,
        extension,
        isDir,
        isExecutable: false,
        isHidden: false,
        isReadonly: false,
        isSymlink: false,
        mimeType: isDir ? "inode/directory" : "text/plain",
        modifiedAtMs: 1796551000000,
        name,
        path: parentPath === "/" ? `/${name}` : `${parentPath}/${name}`,
        permissionsText: isDir ? "rwxr-xr-x" : "rw-r--r--",
        sizeBytes: isDir ? 0 : 128,
        symlinkTarget: null,
        ...overrides,
    };
}
function createDesktopFsMock(options = {}) {
    const directories = options.directories ?? new Map();
    const listDirCalls = [];
    const createdFiles = [];
    const openedTerminals = [];
    const recents = options.recents ?? [];
    const searchResults = options.searchResults ?? [];
    const homePath = options.homePath ?? "/home/stefan";
    const places = options.places ?? [{ icon: "home", id: "home", kind: "home", label: "Home", path: homePath }];
    const appsByPath = options.appsByPath ?? null;

    return {
        createdFiles,
        directories,
        listDirCalls,
        openedTerminals,
        systemFs: {
            async createFile(parentPath, fileName) {
                createdFiles.push({ fileName, parentPath });
                const list = directories.get(parentPath) ?? [];
                list.push(createShellEntry(parentPath, fileName, { sizeBytes: 0 }));
                directories.set(parentPath, list);
            },
            getCapabilities() {
                return {
                    canChmod: true,
                    canCompress: true,
                    canOpenTerminal: true,
                    canOpenWith: true,
                    canRead: true,
                    canRecents: true,
                    canTrash: true,
                    canWatch: false,
                    canWrite: true,
                    pathSeparator: "/",
                    platform: "linux",
                };
            },
            async listDirectory(dirPath) {
                listDirCalls.push(dirPath);
                const parentPath = dirPath === "/" ? null : dirPath.slice(0, dirPath.lastIndexOf("/")) || "/";
                return {
                    entries: [...(directories.get(dirPath) ?? [])],
                    parentPath,
                    path: dirPath,
                    truncated: false,
                };
            },
            async listOpenWithApps(entryPath) {
                if (appsByPath instanceof Map) {
                    return [...(appsByPath.get(entryPath) ?? [])];
                }
                return [{ id: "nvim.desktop", isDefault: true, name: "Neovim" }];
            },
            async listPlaces() {
                return [...places];
            },
            async listRecents() {
                return [...recents];
            },
            async listTrash() {
                return [];
            },
            async openTerminal(dirPath) {
                openedTerminals.push(dirPath);
            },
            async renameEntry(entryPath, newName) {
                const slashIndex = entryPath.lastIndexOf("/");
                const parentDir = slashIndex <= 0 ? "/" : entryPath.slice(0, slashIndex);
                const list = directories.get(parentDir) ?? [];
                const targetIndex = list.findIndex((item) => item.path === entryPath);
                if (targetIndex < 0) {
                    throw new Error(`Missing source: ${entryPath}`);
                }
                const nextPath = parentDir === "/" ? `/${newName}` : `${parentDir}/${newName}`;
                if (nextPath !== entryPath && list.some((item) => item.path === nextPath)) {
                    throw new Error(`Conflict: ${nextPath}`);
                }
                const current = list[targetIndex];
                const updated = createShellEntry(parentDir, newName, {
                    isDir: current.isDir,
                    sizeBytes: current.sizeBytes,
                });
                list[targetIndex] = updated;
                directories.set(parentDir, list);
                return updated;
            },
            async searchDirectory() {
                return [...searchResults];
            },
        },
    };
}

test("2D Grid keyboard navigation jumps by column stride and PageDown/PageUp scale dynamically with clientHeight", async () => {
    const entries = [];
    for (let index = 1; index <= 12; index += 1) {
        entries.push(createShellEntry("/home/stefan", `item-${index}.txt`, { sizeBytes: index * 100 }));
    }
    const mock = createDesktopFsMock({ directories: new Map([["/home/stefan", entries]]) });
    const harness = createMockPluginContext({ systemFs: mock.systemFs });
    const handle = await activate(harness.context);
    const documentObject = harness.context.documentObject;
    harness.mountWindow();
    await flushMicrotasks();

    // Switch to Grid view and configure pane body width = 520px (3 columns: floor((520 - 40 + 14) / 158) = 3).
    documentObject.dispatchEvent({ ctrlKey: true, key: "2", type: "keydown" });
    await flushMicrotasks();
    const paneBody = getPane(harness, "left").querySelector('[data-sf-pane-body="main"]');
    assert.ok(paneBody);
    paneBody.clientWidth = 520;
    paneBody.clientHeight = 400;

    const getSelectedPaths = () =>
        getPane(harness, "left")
            .querySelectorAll(".sf-item-selected")
            .map((node) => node.getAttribute("data-sf-entry-path"));
    const getCursorPath = () =>
        getPane(harness, "left").querySelector(".sf-item-cursor")?.getAttribute("data-sf-entry-path") ?? null;

    // Select item-1.txt (index 0); ArrowDown jumps +3 (index 3 -> item-4.txt), ArrowDown again -> index 6 (item-7.txt).
    const firstTile = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/item-1.txt"]');
    assert.ok(firstTile);
    firstTile.click();
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-1.txt"]);

    documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-4.txt"], "Grid ArrowDown must advance by 3 columns");
    assert.equal(getCursorPath(), "/home/stefan/item-4.txt");

    documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-7.txt"]);

    documentObject.dispatchEvent({ key: "ArrowUp", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-4.txt"], "Grid ArrowUp must step back by 3 columns");

    documentObject.dispatchEvent({ key: "ArrowDown", shiftKey: true, type: "keydown" });
    assert.deepEqual(
        getSelectedPaths(),
        [
            "/home/stefan/item-4.txt",
            "/home/stefan/item-5.txt",
            "/home/stefan/item-6.txt",
            "/home/stefan/item-7.txt",
        ],
        "Grid Shift+ArrowDown must extend selection across rows"
    );
    assert.equal(getCursorPath(), "/home/stefan/item-7.txt");

    firstTile.click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ ctrlKey: true, key: "ArrowDown", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-1.txt"], "Grid Ctrl+ArrowDown must preserve selection");
    assert.equal(getCursorPath(), "/home/stefan/item-4.txt", "Grid Ctrl+ArrowDown must move focus cursor down by 3 items");

    firstTile.click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ key: "PageDown", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-7.txt"], "Grid PageDown at clientHeight 400 must advance 6 items");
    documentObject.dispatchEvent({ key: "PageUp", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-1.txt"], "Grid PageUp at clientHeight 400 must step back 6 items");

    paneBody.clientHeight = 600;
    documentObject.dispatchEvent({ key: "PageDown", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-10.txt"], "Grid PageDown at clientHeight 600 must scale dynamically to 9 items");
    documentObject.dispatchEvent({ key: "PageUp", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-1.txt"]);

    documentObject.dispatchEvent({ ctrlKey: true, key: "1", type: "keydown" });
    await flushMicrotasks();
    paneBody.clientHeight = 187;
    getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/item-1.txt"]').click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ key: "PageDown", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-6.txt"], "List PageDown at clientHeight 187 must advance 5 rows");

    handle.dispose();
});

test("List inline tree keyboard expand/collapse and clickable Name/Size/Modified column headers work with natural sort", async () => {
    const directories = new Map([
        [
            "/home/stefan",
            [
                createShellEntry("/home/stefan", "alpha-dir", { childCount: 2, isDir: true, modifiedAtMs: 1_700_000_050_000 }),
                createShellEntry("/home/stefan", "file10.txt", { modifiedAtMs: 1_700_000_300_000, sizeBytes: 50 }),
                createShellEntry("/home/stefan", "file2.txt", { modifiedAtMs: 1_700_000_100_000, sizeBytes: 300 }),
                createShellEntry("/home/stefan", "file1.txt", { modifiedAtMs: 1_700_000_200_000, sizeBytes: 150 }),
            ],
        ],
        [
            "/home/stefan/alpha-dir",
            [
                createShellEntry("/home/stefan/alpha-dir", "child-a.txt", { sizeBytes: 20 }),
                createShellEntry("/home/stefan/alpha-dir", "child-b.txt", { sizeBytes: 40 }),
            ],
        ],
    ]);
    const mock = createDesktopFsMock({ directories });
    const harness = createMockPluginContext({ systemFs: mock.systemFs });
    const handle = await activate(harness.context);
    const documentObject = harness.context.documentObject;
    harness.mountWindow();
    await flushMicrotasks();

    const getVisibleNames = () =>
        getPane(harness, "left")
            .querySelectorAll("[data-sf-entry-path]")
            .map((node) => node.getAttribute("data-sf-entry-path")?.split("/").pop());
    const getSelectedPaths = () =>
        getPane(harness, "left")
            .querySelectorAll(".sf-item-selected")
            .map((node) => node.getAttribute("data-sf-entry-path"));
    const getCursorPath = () =>
        getPane(harness, "left").querySelector(".sf-item-cursor")?.getAttribute("data-sf-entry-path") ?? null;

    assert.deepEqual(
        getVisibleNames(),
        ["alpha-dir", "file1.txt", "file2.txt", "file10.txt"],
        "default natural sort must place file2.txt before file10.txt"
    );

    getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha-dir"]').click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ key: "ArrowRight", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(
        getVisibleNames(),
        ["alpha-dir", "child-a.txt", "child-b.txt", "file1.txt", "file2.txt", "file10.txt"],
        "Shift+ArrowRight must expand selected folder inline"
    );

    documentObject.dispatchEvent({ key: "ArrowLeft", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(
        getVisibleNames(),
        ["alpha-dir", "file1.txt", "file2.txt", "file10.txt"],
        "Shift+ArrowLeft on expanded folder must collapse it"
    );

    documentObject.dispatchEvent({ key: "ArrowRight", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    assert.equal(getCursorPath(), "/home/stefan/alpha-dir/child-a.txt");

    documentObject.dispatchEvent({ key: "ArrowLeft", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file1.txt", "file2.txt", "file10.txt"]);
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/alpha-dir"], "collapsing from child must select parent");
    assert.equal(getCursorPath(), "/home/stefan/alpha-dir", "collapsing from child must focus parent");

    getPane(harness, "left").querySelector('[data-sf-sort-column="name"]').click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "name");
    assert.equal(harness.configStore.get("sort_direction"), "desc");
    assert.equal(
        getPane(harness, "left").querySelector('[data-sf-sort-column="name"]').getAttribute("aria-sort"),
        "descending"
    );
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file10.txt", "file2.txt", "file1.txt"]);

    getPane(harness, "left").querySelector('[data-sf-sort-column="name"]').click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "name");
    assert.equal(harness.configStore.get("sort_direction"), "asc");
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file1.txt", "file2.txt", "file10.txt"]);

    getPane(harness, "left").querySelector('[data-sf-sort-column="size"]').click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "size");
    assert.equal(harness.configStore.get("sort_direction"), "desc");
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file2.txt", "file1.txt", "file10.txt"]);

    getPane(harness, "left").querySelector('[data-sf-sort-column="size"]').click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "size");
    assert.equal(harness.configStore.get("sort_direction"), "asc");
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file10.txt", "file1.txt", "file2.txt"]);

    getPane(harness, "left").querySelector('[data-sf-sort-column="modified"]').click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "newest");
    assert.equal(harness.configStore.get("sort_direction"), "desc");
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file10.txt", "file1.txt", "file2.txt"]);

    getPane(harness, "left").querySelector('[data-sf-sort-column="modified"]').click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "oldest");
    assert.equal(harness.configStore.get("sort_direction"), "asc");
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file2.txt", "file1.txt", "file10.txt"]);

    handle.dispose();
});

test("new keyboard shortcuts cover Ctrl+R, Ctrl+Alt+N, Ctrl+Shift+Enter, removed tab/split shortcuts, and Ctrl+Shift+C", async () => {
    const directories = new Map([
        [
            "/home/stefan",
            [
                createShellEntry("/home/stefan", "projects", { isDir: true }),
                createShellEntry("/home/stefan", "alpha.txt", { sizeBytes: 120 }),
                createShellEntry("/home/stefan", "notes.md", { sizeBytes: 240 }),
            ],
        ],
    ]);
    const mock = createDesktopFsMock({ directories });
    const harness = createMockPluginContext({ systemFs: mock.systemFs });
    const handle = await activate(harness.context);
    const documentObject = harness.context.documentObject;
    harness.mountWindow();
    await flushMicrotasks();

    // 1. Ctrl+R refreshes the active pane and picks up newly added entries.
    const listCountBeforeRefresh = mock.listDirCalls.length;
    directories.get("/home/stefan").push(createShellEntry("/home/stefan", "synced.txt", { sizeBytes: 64 }));
    documentObject.dispatchEvent({ ctrlKey: true, key: "r", type: "keydown" });
    await flushMicrotasks();
    assert.ok(mock.listDirCalls.length > listCountBeforeRefresh, "Ctrl+R must re-list focused pane");
    assert.ok(getPane(harness, "left").textContent.includes("synced.txt"));

    // 2. Ctrl+Alt+N opens New file prompt and creates the entered file.
    documentObject.dispatchEvent({ altKey: true, ctrlKey: true, key: "n", type: "keydown" });
    const promptInput = documentObject.body.querySelector("[data-skit-prompt-input]");
    const confirmButton = documentObject.body.querySelector("[data-skit-dialog-confirm]");
    assert.ok(promptInput && confirmButton, "Ctrl+Alt+N must open New file prompt dialog");
    assert.ok(documentObject.body.textContent.includes("New file"));
    assert.equal(promptInput.value, "untitled.txt");
    promptInput.value = "scratch.txt";
    confirmButton.click();
    await flushMicrotasks();
    assert.deepEqual(mock.createdFiles[0], { fileName: "scratch.txt", parentPath: "/home/stefan" });

    // 3. Ctrl+Shift+Enter opens terminal in selected folder, or current directory for file/empty selection.
    getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/projects"]').click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ ctrlKey: true, key: "Enter", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.equal(mock.openedTerminals[0], "/home/stefan/projects");

    getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]').click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ ctrlKey: true, key: "Enter", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.equal(mock.openedTerminals[1], "/home/stefan");

    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    documentObject.dispatchEvent({ ctrlKey: true, key: "Enter", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.equal(mock.openedTerminals[2], "/home/stefan");

    // 4. Removed tab and split shortcuts (Ctrl+T, Ctrl+W, Ctrl+Tab, Ctrl+\, F5, F6) are no longer intercepted.
    for (const removedEvent of [
        { ctrlKey: true, key: "t" },
        { ctrlKey: true, key: "w" },
        { ctrlKey: true, key: "Tab" },
        { ctrlKey: true, key: "\\" },
        { key: "F5" },
        { key: "F6" },
    ]) {
        let prevented = false;
        documentObject.dispatchEvent({
            ...removedEvent,
            preventDefault() {
                prevented = true;
            },
            type: "keydown",
        });
        assert.equal(prevented, false, `removed shortcut ${removedEvent.key} must not call preventDefault`);
    }

    // 5. Ctrl+Shift+C copies newline-separated paths for multi-selection.
    getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]').click();
    await flushMicrotasks();
    getPane(harness, "left")
        .querySelector('[data-sf-entry-path="/home/stefan/notes.md"]')
        .dispatchEvent({ button: 0, ctrlKey: true, type: "click" });
    await flushMicrotasks();
    documentObject.dispatchEvent({ ctrlKey: true, key: "C", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.equal(
        harness.copiedClipboard[harness.copiedClipboard.length - 1],
        "/home/stefan/alpha.txt\n/home/stefan/notes.md",
        "Ctrl+Shift+C must copy newline-separated selected paths"
    );
    assert.equal(harness.statusHistory[harness.statusHistory.length - 1].message, "Copied 2 paths.");

    handle.dispose();
});

test("Open containing folder works from search results and Recents, and in-window status bar shows selected file byte totals only", async () => {
    const deepReport = createShellEntry("/home/stefan/projects", "deep-report.md", { sizeBytes: 2048 });
    const recentGuide = createShellEntry("/home/stefan/docs", "recent-guide.pdf", { sizeBytes: 4096 });
    const directories = new Map([
        [
            "/home/stefan",
            [
                createShellEntry("/home/stefan", "docs", { childCount: 1, isDir: true }),
                createShellEntry("/home/stefan", "projects", { childCount: 1, isDir: true }),
                createShellEntry("/home/stefan", "alpha.txt", { sizeBytes: 1536 }),
                createShellEntry("/home/stefan", "beta.txt", { sizeBytes: 1024 }),
            ],
        ],
        ["/home/stefan/projects", [deepReport]],
        ["/home/stefan/docs", [recentGuide]],
    ]);
    const mock = createDesktopFsMock({
        directories,
        recents: [recentGuide],
        searchResults: [deepReport],
    });
    const harness = createMockPluginContext({ systemFs: mock.systemFs });
    const handle = await activate(harness.context);
    const documentObject = harness.context.documentObject;
    harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = harness.getDrawerHost("left");

    // 1. In-window status bar shows total byte size for file selections and omits bytes for folder-only selection.
    assert.equal(getStatusSummaryText(harness), "Files (System): 4 items");

    getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]').click();
    await flushMicrotasks();
    getPane(harness, "left")
        .querySelector('[data-sf-entry-path="/home/stefan/beta.txt"]')
        .dispatchEvent({ button: 0, ctrlKey: true, type: "click" });
    await flushMicrotasks();
    assert.equal(
        getStatusSummaryText(harness),
        "Files (System): 2 selected (2.5 KB) / 4 items",
        "multi-file selection must display formatted byte total in status bar"
    );

    getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/docs"]').click();
    await flushMicrotasks();
    getPane(harness, "left")
        .querySelector('[data-sf-entry-path="/home/stefan/projects"]')
        .dispatchEvent({ button: 0, ctrlKey: true, type: "click" });
    await flushMicrotasks();
    assert.equal(
        getStatusSummaryText(harness),
        "Files (System): 2 selected / 4 items",
        "folder-only selection must omit byte totals from status bar"
    );

    // Normal unfiltered directory entry context menu must NOT show Open containing folder.
    getPane(harness, "left")
        .querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]')
        .dispatchEvent({ clientX: 20, clientY: 20, type: "contextmenu" });
    await flushMicrotasks();
    assert.equal(
        getContextMenuLabels(harness).includes("Open containing folder"),
        false,
        "regular directory listing must omit Open containing folder"
    );
    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });

    // 2. Search result right-click shows Open containing folder, navigating to parent and focusing entry.
    documentObject.dispatchEvent({ key: "/", type: "keydown" });
    const searchInput = getPane(harness, "left").querySelector('[data-sf-search-input="main"]');
    assert.ok(searchInput);
    searchInput.value = "deep";
    searchInput.dispatchEvent({ type: "input" });
    await new Promise((resolve) => setTimeout(resolve, 110));

    const searchRow = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/projects/deep-report.md"]');
    assert.ok(searchRow);
    searchRow.dispatchEvent({ clientX: 30, clientY: 30, type: "contextmenu" });
    await flushMicrotasks();
    const searchOpenFolder = findContextMenuButton(harness, "Open containing folder");
    assert.ok(searchOpenFolder, "search result context menu must expose Open containing folder");
    searchOpenFolder.click();
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness), "projects");
    assert.equal(
        getPane(harness, "left").querySelector(".sf-item-cursor")?.getAttribute("data-sf-entry-path"),
        "/home/stefan/projects/deep-report.md",
        "Open containing folder from search must focus the matched entry"
    );

    // 3. Recents entry right-click shows Open containing folder, navigating to parent and focusing entry.
    leftDrawer.querySelector('[data-sf-view-kind="recents"]').click();
    await flushMicrotasks();
    const recentRow = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/docs/recent-guide.pdf"]');
    assert.ok(recentRow);
    recentRow.dispatchEvent({ clientX: 35, clientY: 35, type: "contextmenu" });
    await flushMicrotasks();
    const recentsOpenFolder = findContextMenuButton(harness, "Open containing folder");
    assert.ok(recentsOpenFolder, "Recents context menu must expose Open containing folder");
    recentsOpenFolder.click();
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness), "docs");
    assert.equal(
        getPane(harness, "left").querySelector(".sf-item-cursor")?.getAttribute("data-sf-entry-path"),
        "/home/stefan/docs/recent-guide.pdf",
        "Open containing folder from Recents must focus the target entry"
    );

    handle.dispose();
});

test("virtualized pane mounts a bounded subset for 320 items, End scrolls to item-320.txt, and dispose cleans up listeners", async () => {
    const entries = [];
    for (let index = 1; index <= 320; index += 1) {
        entries.push(createShellEntry("/home/stefan", `item-${index}.txt`, { sizeBytes: index * 10 }));
    }
    const mock = createDesktopFsMock({ directories: new Map([["/home/stefan", entries]]) });
    const harness = createMockPluginContext({ systemFs: mock.systemFs });

    let activeResizeObservers = 0;
    class TrackingResizeObserver {
        constructor(callback) {
            this.callback = callback;
        }
        observe() {
            activeResizeObservers += 1;
        }
        disconnect() {
            activeResizeObservers -= 1;
        }
    }
    harness.context.globalObject.ResizeObserver = TrackingResizeObserver;

    const handle = await activate(harness.context);
    const documentObject = harness.context.documentObject;
    harness.mountWindow();
    await flushMicrotasks();

    const paneBody = getPane(harness, "left").querySelector('[data-sf-pane-body="main"]');
    assert.ok(paneBody);
    const initialMounted = getPane(harness, "left").querySelectorAll("[data-sf-entry-path]");
    assert.ok(
        initialMounted.length > 0 && initialMounted.length < 80,
        `expected bounded virtualized subset (< 80 of 320), mounted ${initialMounted.length}`
    );
    assert.ok(getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/item-1.txt"]'));
    const unmountedLastItem = getPane(harness, "left").querySelector(
        '[data-sf-entry-path="/home/stefan/item-320.txt"]'
    );
    assert.equal(
        unmountedLastItem === null,
        true,
        "last item must not be mounted before scrolling"
    );
    assert.ok(getPane(harness, "left").querySelector("[data-sf-virtual-bottom]"));
    assert.equal(paneBody.listeners.get("scroll")?.size, 1, "virtualizer must register scroll listener");
    assert.equal(activeResizeObservers, 1, "exactly one active ResizeObserver must be bound while mounted");

    // Focus first item, then press End to scroll to the bottom and mount item-320.txt as selected and focused.
    getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/item-1.txt"]').click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ key: "End", type: "keydown" });
    assert.ok(paneBody.scrollTop > 0, "End key must scroll virtualized pane container");
    const lastRow = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/item-320.txt"]');
    assert.ok(lastRow, "End key must mount item-320.txt into the virtualized slice");
    assert.equal(lastRow.classList.contains("sf-item-selected"), true);
    assert.equal(lastRow.classList.contains("sf-item-cursor"), true);
    assert.ok(getPane(harness, "left").querySelector("[data-sf-virtual-top]"));
    const scrolledOffFirstItem = getPane(harness, "left").querySelector(
        '[data-sf-entry-path="/home/stefan/item-1.txt"]'
    );
    assert.equal(scrolledOffFirstItem === null, true);
    const bottomMountedCount = getPane(harness, "left").querySelectorAll("[data-sf-entry-path]").length;
    assert.ok(bottomMountedCount > 0 && bottomMountedCount < 80);

    // Pressing Home scrolls back to the top and remounts item-1.txt.
    documentObject.dispatchEvent({ key: "Home", type: "keydown" });
    const firstRowAgain = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/item-1.txt"]');
    assert.ok(firstRowAgain, "Home key must scroll back and remount item-1.txt");
    assert.equal(firstRowAgain.classList.contains("sf-item-selected"), true);

    // dispose() removes virtualizer scroll listeners and disconnects ResizeObserver without error.
    assert.doesNotThrow(() => handle.dispose());
    assert.equal(
        paneBody.listeners.get("scroll")?.size ?? 0,
        0,
        "dispose() must remove virtualizer scroll listener"
    );
    assert.equal(activeResizeObservers, 0, "dispose() must disconnect all virtualizer ResizeObservers");
    assert.doesNotThrow(() => paneBody.dispatchEvent({ type: "scroll" }));
});

test("System-FS honors Stratomicon File handling across double-click, Enter, context menu, and Inspector", async () => {
    const launched = [];
    const openedSystemFiles = [];
    const vaultImage = createShellEntry("/home/stefan/Vault", "hero.webp", {
        extension: "webp",
        mimeType: "image/webp",
        sizeBytes: 4096,
    });
    const externalImage = createShellEntry("/home/stefan/Pictures", "sunset.webp", {
        extension: "webp",
        mimeType: "image/webp",
        sizeBytes: 8192,
    });
    const mock = createDesktopFsMock({
        appsByPath: new Map([
            [
                vaultImage.path,
                [
                    { id: "loupe.desktop", isDefault: true, name: "Image Viewer" },
                    { id: "gimp.desktop", isDefault: false, name: "GIMP" },
                ],
            ],
            [
                externalImage.path,
                [{ id: "loupe.desktop", isDefault: true, name: "Image Viewer" }],
            ],
        ]),
        directories: new Map([
            ["/home/stefan", [createShellEntry("/home/stefan", "Vault", { isDir: true }), createShellEntry("/home/stefan", "Pictures", { isDir: true })]],
            ["/home/stefan/Vault", [vaultImage]],
            ["/home/stefan/Pictures", [externalImage]],
        ]),
        places: [
            { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
            { icon: "folder", id: "vault", kind: "user_dir", label: "Vault", path: "/home/stefan/Vault" },
            { icon: "image", id: "pictures", kind: "user_dir", label: "Pictures", path: "/home/stefan/Pictures" },
        ],
    });
    mock.systemFs.openWithApp = async (filePath, appId) => {
        launched.push({ appId, filePath });
    };

    const harness = createMockPluginContext({
        systemFs: mock.systemFs,
        vaultPath: "/home/stefan/Vault",
    });
    const handle = await activate(harness.context);
    const documentObject = harness.context.documentObject;
    harness.mountWindow();
    await flushMicrotasks();

    // Navigate into /home/stefan/Vault in System-FS mode.
    const leftDrawer = harness.getDrawerHost("left");
    const rightDrawer = harness.getDrawerHost("right");
    leftDrawer.querySelector('[data-sf-place-path="/home/stefan/Vault"]').click();
    await flushMicrotasks();

    // 1. Double-clicking hero.webp inside Vault routes to shell.openVaultFile (Stratomicon File handling -> Images).
    const webpRow = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/Vault/hero.webp"]');
    assert.ok(webpRow);
    await simulateRealisticDoubleClick(webpRow, documentObject);
    assert.deepEqual(harness.openedVaultFiles, ["hero.webp"]);
    assert.deepEqual(launched, []);

    // 2. Pressing Enter on hero.webp also routes through shell.openVaultFile.
    documentObject.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(harness.openedVaultFiles, ["hero.webp", "hero.webp"]);
    assert.deepEqual(launched, []);

    // 3. Context menu shows "Open" (Stratomicon File handling), "Open externally", and "Open with >".
    webpRow.dispatchEvent({ clientX: 40, clientY: 50, type: "contextmenu" });
    await flushMicrotasks();
    const labels = getContextMenuLabels(harness);
    assert.equal(labels[0], "Open");
    assert.ok(labels.includes("Open externally"));
    assert.ok(labels.includes("Open with"));
    findContextMenuButton(harness, "Open").click();
    await flushMicrotasks();
    assert.equal(harness.openedVaultFiles.length, 3);
    assert.equal(launched.length, 0);

    // 4. Context menu "Open externally" launches OS default app directly without shell.openVaultFile.
    webpRow.dispatchEvent({ clientX: 40, clientY: 50, type: "contextmenu" });
    await flushMicrotasks();
    findContextMenuButton(harness, "Open externally").click();
    await flushMicrotasks();
    assert.deepEqual(launched, [{ appId: null, filePath: "/home/stefan/Vault/hero.webp" }]);

    // 5. Right Inspector defaults Opens with to Stratomicon File handling ("Open") and allows overriding to GIMP.
    const opensWithSelect = rightDrawer.querySelector("[data-sf-opens-with]");
    const openCtaBtn = rightDrawer.querySelector("[data-sf-inspector-open]");
    assert.ok(opensWithSelect && openCtaBtn);
    assert.equal(opensWithSelect.value, "");
    assert.ok(openCtaBtn.textContent.startsWith("Open"));
    assert.equal(openCtaBtn.textContent.includes("Open with"), false);
    openCtaBtn.click();
    await flushMicrotasks();
    assert.equal(harness.openedVaultFiles.length, 4);

    opensWithSelect.value = "gimp.desktop";
    opensWithSelect.dispatchEvent({ type: "change" });
    assert.ok(rightDrawer.querySelector("[data-sf-inspector-open]")?.textContent.includes("Open with GIMP"));
    rightDrawer.querySelector("[data-sf-inspector-open]").click();
    await flushMicrotasks();
    assert.deepEqual(launched[1], { appId: "gimp.desktop", filePath: "/home/stefan/Vault/hero.webp" });

    handle.dispose();

    // 6. When host exposes shell.openSystemFile, regular out-of-vault .webp routes through shell.openSystemFile,
    // while symlinks bypass File handling and show OS launch controls directly.
    const symlinkImage = createShellEntry("/home/stefan/Pictures", "link.webp", {
        extension: "webp",
        isSymlink: true,
        mimeType: "image/webp",
        sizeBytes: 8192,
        symlinkTarget: "/home/stefan/Pictures/sunset.webp",
    });
    const hostMock = createDesktopFsMock({
        appsByPath: new Map([
            [externalImage.path, [{ id: "loupe.desktop", isDefault: true, name: "Image Viewer" }]],
            [symlinkImage.path, [{ id: "loupe.desktop", isDefault: true, name: "Image Viewer" }]],
        ]),
        directories: new Map([
            ["/home/stefan", [createShellEntry("/home/stefan", "Pictures", { isDir: true })]],
            ["/home/stefan/Pictures", [externalImage, symlinkImage]],
        ]),
        places: [
            { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
            { icon: "image", id: "pictures", kind: "user_dir", label: "Pictures", path: "/home/stefan/Pictures" },
        ],
    });
    hostMock.systemFs.openWithApp = async (filePath, appId) => {
        launched.push({ appId, filePath });
    };
    const hostHarness = createMockPluginContext({
        systemFs: hostMock.systemFs,
        vaultPath: "/home/stefan/Vault",
    });
    const settingsCallOrder = [];
    hostHarness.context.shell.closeSettings = async () => {
        settingsCallOrder.push("closeSettings");
        return true;
    };
    hostHarness.context.shell.spawnWindow = async (typeId) => {
        settingsCallOrder.push(`spawnWindow:${typeId}`);
        return "win-files-1";
    };
    hostHarness.context.shell.openSystemFile = async (absolutePath, openOptions) => {
        openedSystemFiles.push({ absolutePath, openOptions });
        return true;
    };
    const hostHandle = await activate(hostHarness.context);
    const unmountSettings = hostHarness.mountSettings();
    await flushMicrotasks();
    const launchBtn = hostHarness.settingsHost.querySelector('[data-sf-settings-open-files="true"]');
    assert.ok(launchBtn, "Settings card must render Open Files launcher");
    assert.equal(launchBtn.textContent, "Open Files");
    launchBtn.click();
    await flushMicrotasks();
    assert.deepEqual(
        settingsCallOrder,
        ["spawnWindow:stratomicon-files:files-browser", "closeSettings"],
        "Settings launcher must call spawnWindow while Settings tab is still active before closeSettings"
    );
    unmountSettings();

    hostHarness.mountWindow();
    await flushMicrotasks();
    hostHarness.getDrawerHost("left").querySelector('[data-sf-place-path="/home/stefan/Pictures"]').click();
    await flushMicrotasks();
    const externalRow = getPane(hostHarness, "left").querySelector('[data-sf-entry-path="/home/stefan/Pictures/sunset.webp"]');
    assert.ok(externalRow);
    await simulateRealisticDoubleClick(externalRow, hostHarness.context.documentObject);
    assert.deepEqual(openedSystemFiles, [
        {
            absolutePath: "/home/stefan/Pictures/sunset.webp",
            openOptions: {
                mimeType: "image/webp",
                siblings: ["/home/stefan/Pictures/sunset.webp"],
            },
        },
    ]);

    const symlinkRow = getPane(hostHarness, "left").querySelector('[data-sf-entry-path="/home/stefan/Pictures/link.webp"]');
    assert.ok(symlinkRow);
    symlinkRow.dispatchEvent({ clientX: 40, clientY: 50, type: "contextmenu" });
    await flushMicrotasks();
    assert.equal(
        getContextMenuLabels(hostHarness)[0],
        "Open with Image Viewer",
        "symlink context menu must not claim Stratomicon File handling"
    );
    const launchedBeforeSymlink = launched.length;
    await simulateRealisticDoubleClick(symlinkRow, hostHarness.context.documentObject);
    assert.equal(openedSystemFiles.length, 1, "symlink double-click must skip shell.openSystemFile");
    assert.equal(launched.length, launchedBeforeSymlink + 1);
    assert.deepEqual(launched[launched.length - 1], { appId: null, filePath: "/home/stefan/Pictures/link.webp" });
    hostHandle.dispose();
});

test("windowShell title tracks current folder across System-FS navigation, Recents, Trash, hidden-workspace restore, and deduplicates RPCs", async () => {
    const devDir = createShellEntry("/home/stefan", "Development", { isDir: true });
    const repoDir = createShellEntry("/home/stefan/Development", "stratomicon-files", { isDir: true });
    const readmeFile = createShellEntry("/home/stefan/Development/stratomicon-files", "README.md", { isDir: false });
    const hostMock = createDesktopFsMock({
        directories: new Map([
            ["/home/stefan", [devDir]],
            ["/home/stefan/Development", [repoDir]],
            ["/home/stefan/Development/stratomicon-files", [readmeFile]],
        ]),
        places: [
            { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
            { icon: "folder", id: "dev", kind: "user_dir", label: "Development", path: "/home/stefan/Development" },
        ],
    });
    const harness = createMockPluginContext({
        enableHostState: true,
        systemFs: hostMock.systemFs,
        vaultPath: "/home/stefan/Vault",
    });

    const handle = await activate(harness.context);
    const { windowId } = harness.mountWindow();
    // Before async initialize() completes, header must NOT flash a bogus Vault title or Vault badge on System-FS.
    assert.equal(harness.getHeaderState(windowId)?.title, "Files");
    assert.equal(harness.getHeaderState(windowId)?.badge, null);

    await flushMicrotasks();
    assert.equal(harness.getHeaderState(windowId)?.title, "Home");
    assert.equal(harness.getHeaderState(windowId)?.subtitle, "/home/stefan");
    assert.equal(harness.getHeaderState(windowId)?.badge, null);

    // Navigate Home -> Development -> stratomicon-files.
    const leftDrawer = harness.getDrawerHost("left", windowId);
    leftDrawer.querySelector('[data-sf-place-path="/home/stefan/Development"]').click();
    await flushMicrotasks();
    assert.equal(harness.getHeaderState(windowId)?.title, "Development");
    assert.equal(harness.getHeaderState(windowId)?.subtitle, "/home/stefan/Development");

    const repoRow = getPane(harness, windowId).querySelector('[data-sf-entry-path="/home/stefan/Development/stratomicon-files"]');
    assert.ok(repoRow);
    await simulateRealisticDoubleClick(repoRow, harness.context.documentObject);
    await flushMicrotasks();
    assert.equal(harness.getHeaderState(windowId)?.title, "stratomicon-files");
    assert.equal(harness.getHeaderState(windowId)?.subtitle, "/home/stefan/Development/stratomicon-files");

    // Navigate to Recents and Trash virtual views -> title reflects view name and subtitle clears.
    leftDrawer.querySelector('[data-sf-view-kind="recents"]').click();
    await flushMicrotasks();
    assert.equal(harness.getHeaderState(windowId)?.title, "Recents");
    assert.equal(harness.getHeaderState(windowId)?.subtitle, null);

    leftDrawer.querySelector('[data-sf-view-kind="trash"]').click();
    await flushMicrotasks();
    assert.equal(harness.getHeaderState(windowId)?.title, "Trash");
    assert.equal(harness.getHeaderState(windowId)?.subtitle, null);

    // Verify toggling hidden files on the same view does not alter title/subtitle or re-bind actions.
    const actionsSnapshot = harness.getHeaderState(windowId)?.actions;
    harness.context.documentObject.dispatchEvent({ bubbles: true, ctrlKey: true, key: "h", type: "keydown" });
    await flushMicrotasks();
    assert.equal(harness.getHeaderState(windowId)?.title, "Trash");
    assert.equal(harness.getHeaderState(windowId)?.subtitle, null);
    assert.equal(harness.getHeaderState(windowId)?.actions, actionsSnapshot, "header actions must stay deduplicated");

    // Background/hidden-workspace restore must still update windowShell.setTitle for Fast Window Switcher (All workspaces).
    harness.context.documentObject.visibilityState = "hidden";
    const savedState = {
        data: {
            defaultWindow: null,
            mode: "system",
            windows: {
                [windowId]: {
                    history: [
                        {
                            data: { path: "/home/stefan/Development/stratomicon-files" },
                            icon: null,
                            key: "/home/stefan/Development/stratomicon-files",
                            kind: "directory",
                            title: "stratomicon-files",
                            tooltip: "/home/stefan/Development/stratomicon-files",
                        },
                    ],
                    historyIndex: 0,
                    location: {
                        data: { path: "/home/stefan/Development/stratomicon-files" },
                        icon: null,
                        key: "/home/stefan/Development/stratomicon-files",
                        kind: "directory",
                        title: "stratomicon-files",
                        tooltip: "/home/stefan/Development/stratomicon-files",
                    },
                    state: { viewMode: null },
                    version: 1,
                },
            },
        },
        version: 2,
    };
    await harness.context.state.save(savedState.data, { version: savedState.version });
    const restoreResult = await harness.context.state.runRestore();
    assert.equal(restoreResult, true);
    assert.equal(harness.getHeaderState(windowId)?.title, "stratomicon-files");
    assert.equal(harness.getHeaderState(windowId)?.subtitle, "/home/stefan/Development/stratomicon-files");

    // Reset while hidden also updates the Fast Switcher title back to Home immediately.
    harness.context.documentObject.visibilityState = "hidden";
    await harness.context.state.clear();
    await harness.context.state.runRestore();
    assert.equal(harness.getHeaderState(windowId)?.title, "Home");
    assert.equal(harness.getHeaderState(windowId)?.subtitle, "/home/stefan");

    handle.dispose();
});

test("unified Shell clipboard dims cut items across sibling and newly opened windows, bridges app-docs/OS pastes, registers window targets, and removes Duplicate", async () => {
    const movedBatches = [];
    const copiedBatches = [];
    const diskFiles = new Map([
        ["/home/stefan/Vault/docs/report.md", "report-body"],
        ["/home/stefan/Vault/docs/keep.txt", "keep-body"],
        ["/home/stefan/External/photo.png", "png-bytes"],
    ]);

    const buildListingEntries = (dirPath) => {
        const prefix = `${dirPath}/`;
        const entries = [];
        for (const fullPath of diskFiles.keys()) {
            if (!fullPath.startsWith(prefix)) {
                continue;
            }
            const rest = fullPath.slice(prefix.length);
            if (!rest.includes("/")) {
                entries.push(createShellEntry(dirPath, rest, { sizeBytes: diskFiles.get(fullPath).length }));
            }
        }
        return entries;
    };

    const systemFs = {
        async copyEntries(sourcePaths, targetDir) {
            copiedBatches.push({ sourcePaths: [...sourcePaths], targetDir });
            const outcomes = [];
            for (const sourcePath of sourcePaths) {
                const name = sourcePath.split("/").pop();
                const dest = `${targetDir}/${name}`;
                diskFiles.set(dest, diskFiles.get(sourcePath) ?? "copied");
                outcomes.push({ destinationPath: dest, errorCode: null, sourcePath, status: "ok" });
            }
            return outcomes;
        },
        getCapabilities() {
            return {
                canChmod: false,
                canCompress: false,
                canOpenTerminal: false,
                canOpenWith: true,
                canRead: true,
                canRecents: false,
                canTrash: true,
                canWatch: false,
                canWrite: true,
                pathSeparator: "/",
                platform: "linux",
            };
        },
        async listDirectory(dirPath) {
            if (dirPath === "/home/stefan/Vault") {
                return {
                    entries: [
                        createShellEntry("/home/stefan/Vault", "docs", { isDir: true }),
                        createShellEntry("/home/stefan/Vault", "archive", { isDir: true }),
                    ],
                    parentPath: "/home/stefan",
                    path: dirPath,
                    truncated: false,
                };
            }
            return {
                entries: buildListingEntries(dirPath),
                parentPath: "/home/stefan/Vault",
                path: dirPath,
                truncated: false,
            };
        },
        async listOpenWithApps() {
            return [];
        },
        async listPlaces() {
            return [
                { icon: "home", id: "home", kind: "home", label: "Vault", path: "/home/stefan/Vault" },
                { icon: "folder", id: "docs", kind: "user_dir", label: "docs", path: "/home/stefan/Vault/docs" },
                { icon: "folder", id: "archive", kind: "user_dir", label: "archive", path: "/home/stefan/Vault/archive" },
            ];
        },
        async moveEntries(sourcePaths, targetDir) {
            movedBatches.push({ sourcePaths: [...sourcePaths], targetDir });
            const outcomes = [];
            for (const sourcePath of sourcePaths) {
                const name = sourcePath.split("/").pop();
                const dest = `${targetDir}/${name}`;
                diskFiles.set(dest, diskFiles.get(sourcePath) ?? "moved");
                diskFiles.delete(sourcePath);
                outcomes.push({ destinationPath: dest, errorCode: null, sourcePath, status: "ok" });
            }
            return outcomes;
        },
        async statPath(candidatePath) {
            if (!diskFiles.has(candidatePath)) {
                return null;
            }
            const slash = candidatePath.lastIndexOf("/");
            return createShellEntry(candidatePath.slice(0, slash), candidatePath.slice(slash + 1), {
                sizeBytes: diskFiles.get(candidatePath).length,
            });
        },
    };

    const harness = createMockPluginContext({
        enableVaultFilesV3: true,
        fileContents: {
            "docs/keep.txt": "keep-body",
            "docs/report.md": "report-body",
        },
        files: [
            { documentId: null, fileName: "report.md", isNom: false, relativePath: "docs/report.md", sizeBytes: 11 },
            { documentId: null, fileName: "keep.txt", isNom: false, relativePath: "docs/keep.txt", sizeBytes: 9 },
        ],
        folders: ["archive", "docs"],
        systemFs,
        vaultPath: "/home/stefan/Vault",
    });

    const handle = await activate(harness.context);
    const unmountSettings = harness.mountSettings();
    await flushMicrotasks();
    const settingsNote = harness.settingsHost.querySelector('[data-sf-settings-mode="true"]')?.textContent ?? "";
    assert.ok(settingsNote.includes("Clipboard read"), "Settings card must report approved clipboard:read");
    assert.ok(settingsNote.includes("Clipboard write"), "Settings card must report approved clipboard:write");
    unmountSettings();

    const win1 = harness.mountWindow({ launchParams: { kind: "directory", path: "/home/stefan/Vault/docs" } });
    const win2 = harness.mountWindow({ launchParams: { kind: "directory", path: "/home/stefan/Vault/docs" } });
    await flushMicrotasks();

    // 1. Entry context menu omits Duplicate, and Cut in Window 1 dims the row in Window 1, Window 2, AND newly spawned Window 3.
    const rowInWin1 = win1.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/Vault/docs/report.md"]');
    assert.ok(rowInWin1);
    rowInWin1.dispatchEvent({ clientX: 20, clientY: 20, type: "contextmenu" });
    await flushMicrotasks();
    const menuLabels = getContextMenuLabels(harness);
    assert.equal(menuLabels.includes("Duplicate"), false, "context menu must omit removed Duplicate");
    const cutBtn = harness.getContextMenuRoot().querySelectorAll('[role="menuitem"]').find((node) => node.textContent.includes("Cut"));
    assert.ok(cutBtn);
    cutBtn.click();
    await flushMicrotasks();

    assert.equal(
        win1.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/Vault/docs/report.md"]')?.classList.contains("sf-item-cut"),
        true,
        "Cut item must dim in originating window"
    );
    assert.equal(
        win2.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/Vault/docs/report.md"]')?.classList.contains("sf-item-cut"),
        true,
        "Cut item must dim in sibling window viewing the same folder"
    );
    const clipInfo = harness.getHostClipboardInfo();
    assert.equal(clipInfo.effect, "cut");
    assert.deepEqual(clipInfo.types, ["stratomicon/system-fs-entries", "stratomicon/vault-files", "text/plain"]);

    const win3 = harness.mountWindow({ launchParams: { kind: "directory", path: "/home/stefan/Vault/docs" } });
    await flushMicrotasks();
    assert.equal(
        win3.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/Vault/docs/report.md"]')?.classList.contains("sf-item-cut"),
        true,
        "Newly spawned sibling window must inherit active cut dimming"
    );

    // 2. Paste into Window 4 (archive folder) via registered windowShell clipboard target consumes Cut and clears dimming everywhere.
    const win4 = harness.mountWindow({ launchParams: { kind: "directory", path: "/home/stefan/Vault/archive" } });
    await flushMicrotasks();
    assert.equal(win4.clipboardTargets.length, 1, "window must register one clipboard target");
    const pasteResult = await harness.dispatchClipboardPaste({ surface: "global" }, win4.windowId);
    await flushMicrotasks();
    assert.equal(pasteResult.accepted, true);
    assert.equal(pasteResult.consumeCut, true);
    assert.equal(harness.getHostClipboardInfo().hasContent, false, "Cut must be consumed after move");
    assert.deepEqual(harness.movedFiles, [{ newPath: "archive/report.md", oldPath: "docs/report.md" }]);
    assert.equal(
        win2.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/Vault/docs/report.md"]')?.classList.contains("sf-item-cut") ?? false,
        false,
        "Sibling cut dimming must clear once cut is consumed"
    );

    // 3. Copy in OS file manager (sourceOrigin: "os") pastes directly into Desktop Files window.
    harness.setExternalClipboard(
        {
            dataByType: {
                "stratomicon/system-fs-entries": {
                    entries: [{ isDir: false, name: "photo.png", path: "/home/stefan/External/photo.png" }],
                },
            },
            effect: "copy",
            types: ["stratomicon/system-fs-entries"],
        },
        { sourceOrigin: "os", sourcePluginId: null, sourceWindowId: null }
    );
    const osPaste = await harness.dispatchClipboardPaste({ surface: "global" }, win4.windowId);
    await flushMicrotasks();
    assert.equal(osPaste.accepted, true);
    assert.equal(copiedBatches.length, 1);
    assert.deepEqual(copiedBatches[0], {
        sourcePaths: ["/home/stefan/External/photo.png"],
        targetDir: "/home/stefan/Vault/archive",
    });

    // 4. Copy in app-docs (stratomicon/vault-files) pastes into Desktop Files window via Vault bridge.
    harness.setExternalClipboard(
        {
            dataByType: {
                "stratomicon/vault-files": {
                    entries: [{ isDir: false, name: "keep.txt", relativePath: "docs/keep.txt" }],
                },
            },
            effect: "copy",
            types: ["stratomicon/vault-files"],
        },
        { sourceOrigin: "internal", sourcePluginId: "app-docs", sourceWindowId: "win-docs-1" }
    );
    const docsPaste = await harness.dispatchClipboardPaste({ surface: "global" }, win4.windowId);
    await flushMicrotasks();
    assert.equal(docsPaste.accepted, true);
    assert.deepEqual(harness.copiedVaultFiles, [
        { destinationPath: "archive/keep.txt", sourcePath: "docs/keep.txt" },
    ]);

    handle.dispose();
});

test("central thumbnails and Tier B previews work across List, Grid, Right Inspector, Quick Preview xl, Ctrl+R retry, vault switch, and trimPluginMemory", async () => {
    const requestedThumbs = [];
    const previewCalls = [];
    const releasedUrls = [];
    let failFirstPdf = true;
    let blobSeq = 0;

    const harness = createMockPluginContext({
        files: [
            {
                documentId: null,
                fileName: "photo.png",
                isNom: false,
                mimeType: "image/png",
                modifiedAtMs: 1796551000000,
                relativePath: "photo.png",
                sizeBytes: 2048,
            },
            {
                documentId: null,
                fileName: "report.pdf",
                isNom: false,
                mimeType: "application/pdf",
                modifiedAtMs: 1796551000000,
                relativePath: "report.pdf",
                sizeBytes: 4096,
            },
            {
                documentId: "ent-1",
                fileName: "notes.nom",
                isNom: true,
                mimeType: "text/plain",
                modifiedAtMs: 1796551000000,
                relativePath: "notes.nom",
                sizeBytes: 512,
            },
        ],
        folders: [],
        previews: {
            async inspect({ target }) {
                previewCalls.push(target);
                if (target.relativePath === "photo.png") {
                    return {
                        animated: false,
                        coverRelativePath: null,
                        excerptLines: [],
                        fileName: "photo.png",
                        height: 600,
                        kind: "image",
                        metadata: [{ key: "dimensions", label: "Dimensions", value: "800 × 600" }],
                        mimeType: "image/png",
                        sizeBytes: 2048,
                        thumbnailSupported: true,
                        title: "photo",
                        width: 800,
                    };
                }
                return {
                    animated: false,
                    coverRelativePath: "photo.png",
                    excerptLines: ["Hello from notes"],
                    fileName: "notes.nom",
                    height: null,
                    kind: "document",
                    metadata: [{ key: "blocks", label: "Blocks", value: "2" }],
                    mimeType: "text/plain",
                    sizeBytes: 512,
                    thumbnailSupported: false,
                    title: "Notes",
                    width: null,
                };
            },
        },
        thumbnails: {
            async request(options) {
                requestedThumbs.push({
                    preserveAnimation: Boolean(options.preserveAnimation),
                    relativePath: options.target.relativePath,
                    size: options.size,
                });
                if (options.target.relativePath === "report.pdf" && failFirstPdf) {
                    const err = new Error("PDF thumbnailer timeout");
                    err.code = "thumbnail_timeout";
                    throw err;
                }
                blobSeq += 1;
                const url = `blob:null/lifecycle-thumb-${blobSeq}`;
                return {
                    animated: false,
                    cacheHit: false,
                    contentType: "image/png",
                    etag: `"${blobSeq}"`,
                    height: 128,
                    providerId: "os:linux:glycin",
                    release() {
                        releasedUrls.push(url);
                    },
                    sourceHeight: 600,
                    sourceWidth: 800,
                    status: "ready",
                    url,
                    width: 192,
                };
            },
        },
    });

    const handle = await activate(harness.context);
    const { windowId } = harness.mountWindow();
    await flushMicrotasks(20);

    // 1. List view loads sm thumbnail for photo.png and surfaces timeout error on report.pdf.
    const photoRow = getPane(harness, windowId).querySelector('[data-sf-entry-path="photo.png"]');
    const photoRowImg = photoRow?.querySelector(".sf-row-thumb-img");
    assert.equal(photoRowImg?.tagName, "IMG");
    assert.ok(photoRowImg?.src.startsWith("blob:null/lifecycle-thumb-"));
    const pdfRow = getPane(harness, windowId).querySelector('[data-sf-entry-path="report.pdf"]');
    assert.equal(pdfRow?.querySelector(".sf-row-thumb-slot")?.getAttribute("data-sf-thumb-error-code"), "thumbnail_timeout");

    // 2. Select photo.png -> Right drawer Inspector loads lg thumbnail and Tier B dimensions chip.
    photoRow.click();
    await flushMicrotasks(20);
    const rightDrawer = harness.getDrawerHost("right", windowId);
    const inspectorImg = rightDrawer.querySelector(".sf-inspector-thumb-img");
    assert.equal(inspectorImg?.tagName, "IMG");
    assert.ok(inspectorImg?.src.startsWith("blob:null/lifecycle-thumb-"));
    assert.ok(rightDrawer.querySelector('[data-sf-preview-chip="dimensions"]')?.textContent.includes("800 × 600"));
    assert.ok(requestedThumbs.some((req) => req.relativePath === "photo.png" && req.size === "lg" && req.preserveAnimation));

    // 3. Space opens Quick Preview modal requesting xl thumbnail and cleans up on Escape.
    harness.context.documentObject.dispatchEvent({ bubbles: true, key: " ", type: "keydown" });
    await flushMicrotasks(20);
    assert.ok(requestedThumbs.some((req) => req.relativePath === "photo.png" && req.size === "xl" && req.preserveAnimation));
    const quickPreviewStage = harness.context.documentObject.body.querySelector(".sf-inspector-stage-quick-preview");
    assert.ok(quickPreviewStage?.querySelector(".sf-inspector-thumb-img"));
    harness.context.documentObject.dispatchEvent({ bubbles: true, key: "Escape", type: "keydown" });
    await flushMicrotasks(10);

    // 4. Switch to Grid view and verify Ctrl+R clears cached PDF error and retries successfully.
    harness.getDrawerHost("left", windowId).querySelector('[data-sf-footer-view-mode="true"]').click();
    await flushMicrotasks(20);
    const pdfTileBefore = getPane(harness, windowId).querySelector('[data-sf-entry-path="report.pdf"]');
    assert.ok(pdfTileBefore?.querySelector('[data-sf-thumb-error-badge="thumbnail_timeout"]'));

    failFirstPdf = false;
    harness.context.documentObject.dispatchEvent({ bubbles: true, ctrlKey: true, key: "r", type: "keydown" });
    await flushMicrotasks(20);
    const pdfTileAfter = getPane(harness, windowId).querySelector('[data-sf-entry-path="report.pdf"]');
    assert.equal(pdfTileAfter?.querySelector("[data-sf-thumb-error-badge]") === null, true);
    assert.ok(pdfTileAfter?.querySelector(".sf-grid-thumb-img")?.src.startsWith("blob:null/lifecycle-thumb-"));

    // 5. trimPluginMemory() detaches thumbnails and revokes blob URLs; returning visible restores them.
    const releasedBeforeTrim = releasedUrls.length;
    handle.trimMemory();
    assert.ok(releasedUrls.length > releasedBeforeTrim, "trimMemory must revoke active thumbnail blob URLs");
    assert.equal(
        getPane(harness, windowId)
            .querySelector('[data-sf-entry-path="photo.png"]')
            ?.querySelector(".sf-grid-thumb-img")?.hidden,
        true
    );

    harness.context.documentObject.visibilityState = "visible";
    harness.context.documentObject.dispatchEvent({ type: "visibilitychange" });
    await flushMicrotasks(20);
    assert.equal(
        getPane(harness, windowId)
            .querySelector('[data-sf-entry-path="photo.png"]')
            ?.querySelector(".sf-grid-thumb-img")?.hidden,
        false,
        "returning to visible must restore trimmed thumbnails"
    );

    // 6. Vault switch clears cached previews and revokes previous vault thumbnails.
    const previewCountBeforeSwitch = previewCalls.length;
    harness.setVaultContext({ vaultEpoch: 2, vaultPath: "/home/stefan/OtherVault" });
    harness.emitEvent("core:vault:opened", { vaultEpoch: 2, vaultPath: "/home/stefan/OtherVault" });
    await new Promise((resolve) => setTimeout(resolve, 90));
    await flushMicrotasks(20);
    const nextPhotoTile = getPane(harness, windowId).querySelector('[data-sf-entry-path="photo.png"]');
    assert.ok(nextPhotoTile, "vault switch refresh must repopulate photo.png");
    nextPhotoTile.click();
    await flushMicrotasks(20);
    assert.ok(previewCalls.length > previewCountBeforeSwitch, "vault switch must flush preview cache");

    handle.dispose();
    assert.equal(releasedUrls.length, blobSeq, "dispose must revoke every allocated thumbnail blob URL");
});

test("navigation clears pending refreshTimerId, spawn supports launchParams.initialPath, and command dispatch verifies target via getOpenWindows", async () => {
    const directories = new Map([
        [
            "/home/stefan",
            [
                createShellEntry("/home/stefan", "docs", { isDir: true }),
                createShellEntry("/home/stefan", "alpha.txt", { sizeBytes: 120 }),
            ],
        ],
        [
            "/home/stefan/docs",
            [createShellEntry("/home/stefan/docs", "guide.md", { sizeBytes: 240 })],
        ],
    ]);
    let listDirDelayMs = 0;
    const mock = createDesktopFsMock({ directories });
    const origListDir = mock.systemFs.listDirectory;
    mock.systemFs.listDirectory = async (dirPath, opts) => {
        if (listDirDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, listDirDelayMs));
        }
        return await origListDir(dirPath, opts);
    };
    const harness = createMockPluginContext({
        enableHostState: true,
        systemFs: mock.systemFs,
    });
    const handle = await activate(harness.context);

    // 1. Mount Window 1 at Home, queue debounced refreshTimerId via core:document:updated,
    // then immediately navigate into docs with slow listDirectory (> 60ms) -> navigation must NOT abort!
    const win1 = harness.mountWindow({ windowId: "win-1" });
    await flushMicrotasks();
    const dirtyBeforeNav = harness.getHostStateDirtyCount();
    listDirDelayMs = 95;
    harness.emitEvent("core:document:updated", {});
    win1.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/docs"]').dispatchEvent({ type: "dblclick" });
    await new Promise((resolve) => setTimeout(resolve, 140));
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness, "win-1"), "docs");
    assert.ok(
        harness.getHostStateDirtyCount() > dirtyBeforeNav,
        "clearing pending refreshTimerId before navigation must allow navigation to succeed and mark host state dirty"
    );
    listDirDelayMs = 0;

    // 2. Mount Window 2 via launchParams.initialPath, focus it, and run host-routed Command Palette toggle-hidden.
    const emittedEvents = [];
    const origEmit = harness.context.shell.emit;
    harness.context.shell.emit = (eventName, payload) => {
        emittedEvents.push({ eventName, payload });
        return origEmit(eventName, payload);
    };
    const win2 = harness.mountWindow({
        launchParams: { initialPath: "/home/stefan/docs" },
        windowId: "win-2",
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness, "win-2"), "docs", "launchParams.initialPath must open Window 2 in docs");

    harness.focusWindow("win-2");
    const toggleHiddenCmd = harness.registered.commands.find((cmd) => cmd.id === "toggle-hidden");
    assert.ok(toggleHiddenCmd);
    assert.equal(toggleHiddenCmd.routing, "focused_window");
    assert.equal(toggleHiddenCmd.windowTypeId, "stratomicon-files:files-browser");
    await toggleHiddenCmd.run();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("show_hidden"), true, "host-routed toggle-hidden must execute in focused Window 2");
    assert.equal(
        emittedEvents.some((entry) => entry.eventName === "stratomicon-files:run-command"),
        false,
        "0.5.0 host-routed commands must not emit legacy run-command gossip"
    );

    handle.dispose();
});

test("multi-select F2 and Rename... context menu run batch rename modal with Ctrl+Z Undo and Ctrl+Shift+Z Redo", async () => {
    const directories = new Map([
        [
            "/home/stefan",
            [
                createShellEntry("/home/stefan", "alpha.txt", { sizeBytes: 100 }),
                createShellEntry("/home/stefan", "beta.txt", { sizeBytes: 200 }),
                createShellEntry("/home/stefan", "gamma.txt", { sizeBytes: 300 }),
            ],
        ],
    ]);
    const mock = createDesktopFsMock({ directories });
    const harness = createMockPluginContext({ systemFs: mock.systemFs });
    const handle = await activate(harness.context);
    harness.mountWindow();
    await flushMicrotasks();

    const pane = getPane(harness);
    const alphaRow = pane.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    const betaRow = pane.querySelector('[data-sf-entry-path="/home/stefan/beta.txt"]');
    assert.ok(alphaRow !== null && betaRow !== null);

    // Select two entries via click + Ctrl+click.
    alphaRow.click();
    betaRow.dispatchEvent({ ctrlKey: true, type: "click" });

    // Right-click selection -> Rename... must be enabled.
    betaRow.dispatchEvent({ clientX: 40, clientY: 60, type: "contextmenu" });
    await flushMicrotasks();
    const renameMenuItem = findContextMenuButton(harness, "Rename...");
    assert.ok(renameMenuItem !== null, "Rename... must appear in multi-select context menu");
    assert.equal(renameMenuItem.disabled, false, "Rename... must be enabled when multiple items are selected");
    // Dismiss context menu via Escape.
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });

    // Press F2 -> opens batch rename modal.
    harness.context.documentObject.dispatchEvent({ key: "F2", type: "keydown" });
    await flushMicrotasks();
    const patternInput = harness.context.documentObject.body.querySelector("[data-sf-batch-pattern]");
    const submitBtn = harness.context.documentObject.body.querySelector("[data-sf-batch-submit]");
    assert.ok(patternInput !== null && submitBtn !== null, "F2 with 2 selected items must open batch rename modal");

    // While batch rename modal is open, pane shortcuts like Delete must remain suspended.
    harness.context.documentObject.dispatchEvent({ key: "Delete", type: "keydown" });
    await flushMicrotasks();
    assert.equal(getPane(harness).querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]') !== null, true);

    patternInput.value = "note-{n}";
    patternInput.dispatchEvent({ type: "input" });
    submitBtn.click();
    await flushMicrotasks();

    assert.equal(getPane(harness).querySelector('[data-sf-entry-path="/home/stefan/note-01.txt"]') !== null, true);
    assert.equal(getPane(harness).querySelector('[data-sf-entry-path="/home/stefan/note-02.txt"]') !== null, true);
    assert.equal(getPane(harness).querySelector('[data-sf-entry-path="/home/stefan/gamma.txt"]') !== null, true);
    assert.equal(getStatusUndoButton(harness) !== null, true, "status bar must expose Undo button after batch rename");

    // Ctrl+Z undoes the batch rename atomically.
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "z", type: "keydown" });
    await flushMicrotasks();
    assert.equal(getPane(harness).querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]') !== null, true);
    assert.equal(getPane(harness).querySelector('[data-sf-entry-path="/home/stefan/beta.txt"]') !== null, true);

    // Ctrl+Shift+Z redoes the batch rename atomically.
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "Z", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.equal(getPane(harness).querySelector('[data-sf-entry-path="/home/stefan/note-01.txt"]') !== null, true);
    assert.equal(getPane(harness).querySelector('[data-sf-entry-path="/home/stefan/note-02.txt"]') !== null, true);

    handle.dispose();
});

test("context menus delegate to shell.openContextMenu with triggers, 32-item budget, overflow drawer jump, and fallbacks", async () => {
    const manyApps = Array.from({ length: 30 }, (_, idx) => ({
        id: `editor-${idx}.desktop`,
        isDefault: idx === 12,
        name: `Editor ${idx}`,
    }));
    const directories = new Map([
        [
            "/home/stefan/Vault",
            [
                createShellEntry("/home/stefan/Vault", "docs", { isDir: true }),
                createShellEntry("/home/stefan/Vault", "readme.md", {
                    extension: "md",
                    mimeType: "text/markdown",
                    sizeBytes: 180,
                }),
            ],
        ],
    ]);
    const mock = createDesktopFsMock({
        appsByPath: new Map([["/home/stefan/Vault/readme.md", manyApps]]),
        directories,
        homePath: "/home/stefan/Vault",
    });
    const harness = createMockPluginContext({
        systemFs: mock.systemFs,
        vaultPath: "/home/stefan/Vault",
    });
    const handle = await activate(harness.context);
    const { windowId } = harness.mountWindow({
        initialDrawerState: { leftOpen: true, rightOpen: false },
        windowId: "win-ctx-1",
    });
    await flushMicrotasks();

    const row = getPane(harness, windowId).querySelector('[data-sf-entry-path="/home/stefan/Vault/readme.md"]');
    assert.ok(row !== null);
    row.dispatchEvent({
        altKey: false,
        buttons: 2,
        clientX: 48,
        clientY: 64,
        ctrlKey: false,
        metaKey: false,
        shiftKey: true,
        type: "contextmenu",
    });
    await flushMicrotasks();

    assert.equal(harness.openedContextMenus.length, 1, "must invoke host shell.openContextMenu");
    assert.equal(
        harness.getContextMenuRoot()?.getAttribute("data-mock-host-context-menu"),
        "true",
        "must render through host overlay rather than local iframe menu"
    );
    const openSpec = harness.openedContextMenus[0];
    assert.equal(openSpec.clientX, 48);
    assert.equal(openSpec.clientY, 64);
    assert.equal(openSpec.trigger?.shiftKey, true, "must forward Shift modifier for radial classic fallback");
    assert.equal(openSpec.trigger?.buttons, 2, "must forward buttons mask for radial marking mode");
    assert.equal(openSpec.context?.kind, "vault-file");
    assert.equal(openSpec.context?.data?.relativePath, "readme.md");

    const openWithBtn = findContextMenuButton(harness, "Open with");
    assert.ok(openWithBtn !== null);
    openWithBtn.click();
    const subButtons = getSubmenuButtons(harness);
    assert.equal(subButtons[0].querySelector(".sf-context-menu-label")?.textContent, "Editor 12 (default)");
    const moreBtn = subButtons[subButtons.length - 1];
    assert.equal(moreBtn.querySelector(".sf-context-menu-label")?.textContent, "More apps in Details...");
    moreBtn.click();
    assert.equal(harness.getDrawerOpenState("right", windowId), true, "More apps item must open Right Details drawer");
    assert.equal(
        harness.getActivatedDrawerViews(windowId).some((entry) => entry.side === "right" && entry.viewId === "files-inspector"),
        true
    );

    // 2. permission_denied from shell.openContextMenu must fail closed (no stale local iframe menu).
    const origOpenContextMenu = harness.context.shell.openContextMenu;
    harness.context.shell.openContextMenu = () =>
        Promise.reject(Object.assign(new Error("Focus lost"), { code: "permission_denied" }));
    row.dispatchEvent({ clientX: 50, clientY: 50, type: "contextmenu" });
    await flushMicrotasks();
    assert.equal(harness.getContextMenuRoot() === null, true, "permission_denied must not open local fallback menu");

    // 3. transport_unavailable from an older host falls back to local file_browser_context_menu.js.
    harness.context.shell.openContextMenu = () =>
        Promise.reject(Object.assign(new Error("Unavailable"), { code: "transport_unavailable" }));
    row.dispatchEvent({ clientX: 50, clientY: 50, type: "contextmenu" });
    await flushMicrotasks();
    assert.equal(harness.getContextMenuRoot() !== null, true, "transport_unavailable must fall back to local menu");
    assert.equal(harness.getContextMenuRoot()?.getAttribute("data-mock-host-context-menu"), null);
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    harness.context.shell.openContextMenu = origOpenContextMenu;

    handle.dispose();

    // 4. Legacy hosts without shell.openContextMenu fall back cleanly to local file_browser_context_menu.js.
    const legacyHarness = createMockPluginContext({
        disableOpenContextMenu: true,
        files: [{ documentId: "doc-1", fileName: "note.nom", isNom: true, relativePath: "note.nom", sizeBytes: 42 }],
        folders: [],
    });
    const legacyHandle = await activate(legacyHarness.context);
    legacyHarness.mountWindow();
    await flushMicrotasks();
    const legacyRow = getPane(legacyHarness).querySelector('[data-sf-entry-path="note.nom"]');
    assert.ok(legacyRow !== null);
    legacyRow.dispatchEvent({ clientX: 24, clientY: 32, type: "contextmenu" });
    assert.equal(legacyHarness.getContextMenuRoot() !== null, true);
    assert.equal(legacyHarness.getContextMenuRoot()?.getAttribute("data-mock-host-context-menu"), null);
    legacyHandle.dispose();
});

test("shell.registerAction registers Open in Files for vault-file, vault-folder, and nom-entity with single-owner failover and navigation", async () => {
    const directories = new Map([
        [
            "/home/stefan/Vault",
            [createShellEntry("/home/stefan/Vault", "notes", { isDir: true })],
        ],
        [
            "/home/stefan/Vault/notes",
            [
                createShellEntry("/home/stefan/Vault/notes", "guide.md", { extension: "md", sizeBytes: 100 }),
                createShellEntry("/home/stefan/Vault/notes", "doc.nom", { extension: "nom", sizeBytes: 220 }),
            ],
        ],
    ]);
    const mock = createDesktopFsMock({
        directories,
        homePath: "/home/stefan/Vault",
    });
    const harness = createMockPluginContext({
        systemFs: mock.systemFs,
        vaultPath: "/home/stefan/Vault",
    });
    const handle = await activate(harness.context);
    const win1 = harness.mountWindow({ windowId: "win-act-1" });
    await flushMicrotasks();

    const openInFilesAction = harness.registered.actions.find((entry) => entry.id === "open-in-files");
    assert.ok(openInFilesAction !== undefined, "must register open-in-files via shell.registerAction");
    assert.deepEqual(openInFilesAction.contexts, ["vault-file", "vault-folder", "nom-entity"]);
    assert.equal(openInFilesAction.title, "Open in Files");
    assert.equal(openInFilesAction.icon, "folder-open");
    assert.equal(openInFilesAction.routing, "spawn_or_focus");
    assert.equal(openInFilesAction.windowTypeId, "stratomicon-files:files-browser");

    // Mount sibling window -> host deduplicates action entry while tracking both window holders.
    const win2 = harness.mountWindow({ windowId: "win-act-2" });
    await flushMicrotasks();
    assert.equal(
        harness.registered.actions.filter((entry) => entry.id === "open-in-files").length,
        1,
        "host must deduplicate open-in-files across sibling windows"
    );

    // Focus win-act-1 and invoke open-in-files -> host routes to focused win-act-1, navigates to notes, selects guide.md, and focuses.
    harness.focusWindow(win1.windowId);
    await openInFilesAction.run({
        data: { extension: "md", relativePath: "notes/guide.md" },
        kind: "vault-file",
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness, win1.windowId), "notes");
    assert.equal(
        getPane(harness, win1.windowId)
            .querySelector('[data-sf-entry-path="/home/stefan/Vault/notes/guide.md"]')
            ?.classList.contains("sf-item-selected"),
        true,
        "open-in-files must focus and select the target file"
    );
    assert.equal(harness.focusedWindows.includes(win1.windowId), true);

    // Closing win-act-1 routes open-in-files cleanly to surviving sibling win-act-2.
    harness.captureCloseState(win1.windowId);
    harness.unmountWindow(win1.windowId);
    await flushMicrotasks();
    const failoverAction = harness.registered.actions.find((entry) => entry.id === "open-in-files");
    assert.ok(failoverAction !== undefined, "surviving sibling must retain open-in-files registration");

    await failoverAction.run({
        data: { folderPath: "notes" },
        kind: "vault-folder",
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness, win2.windowId), "notes");

    // Unsafe traversal path must fail closed without changing directory.
    await failoverAction.run({
        data: { relativePath: "../etc/passwd" },
        kind: "vault-file",
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness, win2.windowId), "notes");

    // Stale vault snapshot fetched during a vault epoch switch must be discarded without navigating.
    let resolveDelayedSnapshot = null;
    harness.emitEvent("core:vault:closed", {});
    await flushMicrotasks();
    const origGetVaultSnapshot = harness.context.shell.getVaultSnapshot;
    harness.context.shell.getVaultSnapshot = () =>
        new Promise((resolve) => {
            resolveDelayedSnapshot = resolve;
        });
    const staleOpenPromise = failoverAction.run({
        data: { folderPath: "" },
        kind: "vault-folder",
    });
    // Advance vault epoch while getVaultSnapshot is still in flight.
    harness.setVaultContext({ vaultEpoch: 99, vaultPath: "/home/stefan/VaultB" });
    resolveDelayedSnapshot?.({ files: [], folders: [], vaultPath: "/home/stefan/Vault" });
    await staleOpenPromise;
    await flushMicrotasks();
    assert.equal(
        getCurrentTitle(harness, win2.windowId),
        "notes",
        "stale getVaultSnapshot across vault epoch switch must not navigate window"
    );
    harness.context.shell.getVaultSnapshot = origGetVaultSnapshot;

    handle.dispose();
    assert.equal(harness.registered.actions.length, 0, "dispose must unregister contextual actions");
});

test("long-running copy, move, compress, and delete show delayed createProgressBar with Cancel button, Escape abort, Cut preservation, and dispose cancellation", async () => {
    const directories = new Map([
        [
            "/home/stefan",
            [
                createShellEntry("/home/stefan", "dest", { isDir: true }),
                createShellEntry("/home/stefan", "large.iso", { sizeBytes: 4096 }),
                createShellEntry("/home/stefan", "notes.txt", { sizeBytes: 128 }),
            ],
        ],
        ["/home/stefan/dest", []],
    ]);
    const pendingJobs = new Map();
    const cancelJobCalls = [];
    const createJobGate = (jobId) =>
        new Promise((resolve, reject) => {
            pendingJobs.set(jobId, { reject, resolve });
        });

    const mock = createDesktopFsMock({ directories });
    mock.systemFs.cancelJob = async (jobId) => {
        cancelJobCalls.push(jobId);
        const pending = pendingJobs.get(jobId);
        if (pending) {
            pendingJobs.delete(jobId);
            pending.reject(Object.assign(new Error("Job cancelled"), { code: "system_fs_job_cancelled" }));
            return true;
        }
        return false;
    };
    let fastCopyMode = true;
    mock.systemFs.copyEntries = async (sourcePaths, targetDir, options) => {
        if (fastCopyMode) {
            return sourcePaths.map((sourcePath) => ({
                destinationPath: `${targetDir}/${sourcePath.split("/").pop()}`,
                errorCode: null,
                sourcePath,
                status: "ok",
            }));
        }
        await createJobGate(options?.jobId);
        return [];
    };
    mock.systemFs.moveEntries = async (sourcePaths, targetDir, options) => {
        await createJobGate(options?.jobId);
        return [];
    };
    mock.systemFs.compressEntries = async (paths, archivePath, options) => {
        await createJobGate(options?.jobId);
        return createShellEntry("/home/stefan", "archive.zip");
    };
    mock.systemFs.deletePermanently = async (paths, options) => {
        await createJobGate(options?.jobId);
    };

    const harness = createMockPluginContext({
        enableHostClipboard: true,
        systemFs: mock.systemFs,
    });
    const handle = await activate(harness.context);
    const { windowContainer, windowId } = harness.mountWindow({ windowId: "win-ops" });
    await flushMicrotasks();

    const opBar = windowContainer.querySelector('[data-sf-operation-bar="true"]');
    const opCancelBtn = windowContainer.querySelector('[data-sf-operation-cancel="true"]');
    const progressTrack = opBar?.querySelector('[role="progressbar"]') ?? null;
    assert.ok(opBar !== null && opCancelBtn !== null && progressTrack !== null, "window shell must mount operation progress bar and Cancel button");
    assert.equal(opBar.hidden, true, "operation bar must stay hidden while idle");

    // 1. Fast copy completes before reveal delay -> operation bar stays hidden (no flicker).
    const pane = getPane(harness, windowId);
    pane.querySelector('[data-sf-entry-path="/home/stefan/notes.txt"]').click();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "c", type: "keydown" });
    await flushMicrotasks();
    pane.querySelector('[data-sf-entry-path="/home/stefan/dest"]').dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();
    assert.equal(opBar.hidden, true, "fast copy must not flash the operation progress bar");

    // Navigate back home for slow operations.
    pane.querySelector('[data-sf-nav-up="main"]').click();
    await flushMicrotasks();

    // 2. Slow Cut+Paste move shows delayed indeterminate progress bar; clicking Cancel cancels host job and preserves Cut clipboard.
    fastCopyMode = false;
    pane.querySelector('[data-sf-entry-path="/home/stefan/large.iso"]').click();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "x", type: "keydown" });
    await flushMicrotasks();
    pane.querySelector('[data-sf-entry-path="/home/stefan/dest"]').dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();
    assert.equal(pendingJobs.size, 1, "slow move must start host job with jobId");
    assert.equal(opBar.hidden, true, "operation bar must remain hidden immediately before reveal delay");

    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(opBar.hidden, false, "slow move must reveal operation progress bar after reveal delay");
    assert.equal(
        opBar.querySelector(".skit-progress-indeterminate") !== null,
        true,
        "progress bar must render indeterminate fill via context.ui.components.createProgressBar"
    );
    assert.equal(
        progressTrack.getAttribute("aria-label")?.includes("Moving"),
        true,
        "progress bar aria-label must describe active move"
    );
    assert.equal(opCancelBtn.disabled, false, "Cancel button must be enabled while operation runs");

    opCancelBtn.click();
    await flushMicrotasks(15);
    assert.equal(cancelJobCalls.length, 1, "clicking Cancel must invoke systemFs.cancelJob");
    assert.equal(opBar.hidden, true, "operation bar must hide after cancelled move settles");
    const feedbackAfterMove = windowContainer.querySelector('[data-sf-status-feedback="true"]');
    assert.equal(feedbackAfterMove?.textContent, "Move cancelled.");
    assert.equal(feedbackAfterMove?.getAttribute("data-sf-tone"), "info");
    assert.equal(
        harness.context.shell.clipboard.getInfo().effect,
        "cut",
        "cancelled move must NOT consume active Cut clipboard"
    );

    // 3. Slow deletePermanently (with item selected!): pressing Escape cancels operation BEFORE clearing selection.
    pane.querySelector('[data-sf-nav-up="main"]').click();
    await flushMicrotasks();
    pane.querySelector('[data-sf-entry-path="/home/stefan/large.iso"]').click();
    harness.context.documentObject.dispatchEvent({ key: "Delete", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    const confirmDeleteBtn = harness.context.documentObject.body.querySelector("[data-skit-dialog-confirm]");
    assert.ok(confirmDeleteBtn !== null, "Shift+Delete must open permanent delete confirmation modal");
    confirmDeleteBtn.click();
    await flushMicrotasks();
    assert.equal(pendingJobs.size, 1, "confirmed deletePermanently must register host jobId");
    // Press Escape during pre-reveal delay while item is still selected -> must cancel job and keep selection intact!
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    await flushMicrotasks(15);
    assert.equal(cancelJobCalls.length, 2, "Escape must cancel active delete job before clearing selection");
    assert.equal(opBar.hidden, true, "operation bar must hide after Escape-cancelled delete settles");
    assert.equal(
        windowContainer.querySelector('[data-sf-status-feedback="true"]')?.textContent,
        "Deletion cancelled."
    );
    assert.equal(
        pane.querySelector('[data-sf-entry-path="/home/stefan/large.iso"]')?.classList.contains("sf-item-selected"),
        true,
        "Escape cancelling active operation must not also clear selection"
    );

    // 4. Slow compress: Escape inside focused addressInput closes address bar without cancelling compress; next Escape cancels compress.
    pane.querySelector('[data-sf-entry-path="/home/stefan/large.iso"]').dispatchEvent({
        clientX: 40,
        clientY: 40,
        type: "contextmenu",
    });
    await flushMicrotasks();
    const compressItem = [...(harness.getContextMenuRoot()?.querySelectorAll("button") ?? [])].find(
        (btn) => btn.querySelector(".sf-context-menu-label")?.textContent === "Compress"
    );
    assert.ok(compressItem !== null, "context menu must expose Compress");
    compressItem.click();
    await flushMicrotasks();
    const compressConfirmBtn = harness.context.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    assert.ok(compressConfirmBtn !== null, "Compress must open archive dialog");
    compressConfirmBtn.click();
    await flushMicrotasks();
    assert.equal(pendingJobs.size, 1, "confirmed compress must start host job");

    // Open address bar and press Escape inside addressInput -> must close address bar, NOT cancel compress!
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    await flushMicrotasks();
    const addrInput = pane.querySelector('[data-sf-address-input="main"]');
    assert.equal(addrInput?.hidden, false);
    harness.context.documentObject.dispatchEvent({ key: "Escape", target: addrInput, type: "keydown" });
    await flushMicrotasks();
    assert.equal(addrInput?.hidden, true, "Escape in addressInput must close address bar");
    assert.equal(cancelJobCalls.length, 2, "Escape inside addressInput must NOT cancel running compress job");

    // Next Escape on pane cancels compress cleanly.
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    await flushMicrotasks(15);
    assert.equal(cancelJobCalls.length, 3, "second Escape must cancel running compress job");
    assert.equal(
        windowContainer.querySelector('[data-sf-status-feedback="true"]')?.textContent,
        "Compression cancelled."
    );

    // 5. Window dispose cancels any remaining in-flight job cleanly without unhandled rejection.
    pane.querySelector('[data-sf-entry-path="/home/stefan/large.iso"]').click();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "c", type: "keydown" });
    await flushMicrotasks();
    pane.querySelector('[data-sf-entry-path="/home/stefan/dest"]').dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();
    assert.equal(pendingJobs.size, 1, "in-flight copy before dispose must be active");
    handle.dispose();
    await flushMicrotasks(15);
    assert.equal(cancelJobCalls.length, 4, "disposing window must cancel active in-flight host job");
    assert.equal(pendingJobs.size, 0);
});

test("opening files forwards exact sorted, Search-filtered, and Recents siblings in Vault and System-FS modes", async () => {
    // 1. Vault mode: sort by size (desc), Search filter, and single-match Search forward exact siblings to shell.openVaultFile.
    const vaultHarness = createMockPluginContext({
        files: [
            { documentId: null, fileName: "alpha.png", isNom: false, mimeType: "image/png", relativePath: "photos/alpha.png", sizeBytes: 100 },
            { documentId: null, fileName: "zeta.webp", isNom: false, mimeType: "image/webp", relativePath: "photos/zeta.webp", sizeBytes: 9000 },
            { documentId: null, fileName: "mid.jpg", isNom: false, mimeType: "image/jpeg", relativePath: "photos/mid.jpg", sizeBytes: 2500 },
            { documentId: "doc-1", fileName: "notes.nom", isNom: true, mimeType: "", relativePath: "photos/notes.nom", sizeBytes: 50000 },
            { documentId: null, fileName: "banner.svg", isNom: false, mimeType: "image/svg+xml", relativePath: "photos/sub/banner.svg", sizeBytes: 6000 },
        ],
        folders: ["photos", "photos/sub"],
        initialConfig: { folders_first: true, sort_by: "size", sort_direction: "desc" },
    });
    const vaultHandle = await activate(vaultHarness.context);
    vaultHarness.mountWindow();
    await flushMicrotasks();

    // Navigate into photos folder (sorted by size desc, opposite of name asc: zeta.webp, mid.jpg, alpha.png; notes.nom excluded).
    const photosRow = getPane(vaultHarness, "left").querySelector('[data-sf-entry-path="photos"]');
    assert.ok(photosRow);
    await simulateRealisticDoubleClick(photosRow, vaultHarness.context.documentObject);
    await flushMicrotasks();

    const midRow = getPane(vaultHarness, "left").querySelector('[data-sf-entry-path="photos/mid.jpg"]');
    assert.ok(midRow);
    await simulateRealisticDoubleClick(midRow, vaultHarness.context.documentObject);
    await flushMicrotasks();
    assert.deepEqual(vaultHarness.openedVaultFileCalls[0], {
        openOptions: {
            mimeType: "image/jpeg",
            siblings: ["photos/zeta.webp", "photos/mid.jpg", "photos/alpha.png"],
        },
        relativePath: "photos/mid.jpg",
    });

    // Search "ext:webp,svg" across photos/ and photos/sub/ (sorted by size desc: zeta.webp [9000], sub/banner.svg [6000]).
    const searchInput = getPane(vaultHarness, "left").querySelector('[data-sf-search-input="main"]');
    assert.ok(searchInput);
    searchInput.value = "ext:webp,svg";
    searchInput.dispatchEvent({ type: "input" });
    await new Promise((resolve) => setTimeout(resolve, 110));
    await flushMicrotasks();

    const bannerRow = getPane(vaultHarness, "left").querySelector('[data-sf-entry-path="photos/sub/banner.svg"]');
    assert.ok(bannerRow);
    await simulateRealisticDoubleClick(bannerRow, vaultHarness.context.documentObject);
    await flushMicrotasks();
    assert.deepEqual(vaultHarness.openedVaultFileCalls[1], {
        openOptions: {
            mimeType: "image/svg+xml",
            siblings: ["photos/zeta.webp", "photos/sub/banner.svg"],
        },
        relativePath: "photos/sub/banner.svg",
    });

    // Single-match Search still forwards a 1-element siblings array so viewers stay scoped to the filtered match.
    searchInput.value = "banner";
    searchInput.dispatchEvent({ type: "input" });
    await new Promise((resolve) => setTimeout(resolve, 110));
    await flushMicrotasks();
    const singleBannerRow = getPane(vaultHarness, "left").querySelector('[data-sf-entry-path="photos/sub/banner.svg"]');
    assert.ok(singleBannerRow);
    await simulateRealisticDoubleClick(singleBannerRow, vaultHarness.context.documentObject);
    await flushMicrotasks();
    assert.deepEqual(vaultHarness.openedVaultFileCalls[2], {
        openOptions: {
            mimeType: "image/svg+xml",
            siblings: ["photos/sub/banner.svg"],
        },
        relativePath: "photos/sub/banner.svg",
    });

    vaultHandle.dispose();

    // 2. Desktop System-FS mode: Newest sort (opposite of name asc), Recents mixed vault/external view, and in-vault projection.
    const picOld = createShellEntry("/home/stefan/Pictures", "alpha.png", {
        extension: "png",
        mimeType: "image/png",
        modifiedAtMs: 1700000001000,
        sizeBytes: 1000,
    });
    const picNew = createShellEntry("/home/stefan/Pictures", "zeta.webp", {
        extension: "webp",
        mimeType: "image/webp",
        modifiedAtMs: 1700000009000,
        sizeBytes: 2000,
    });
    const picLink = createShellEntry("/home/stefan/Pictures", "link.png", {
        extension: "png",
        isSymlink: true,
        mimeType: "image/png",
        modifiedAtMs: 1700000015000,
        sizeBytes: 100,
        symlinkTarget: "/home/stefan/Pictures/zeta.webp",
    });
    const picNote = createShellEntry("/home/stefan/Pictures", "readme.txt", {
        extension: "txt",
        mimeType: "text/plain",
        modifiedAtMs: 1700000020000,
        sizeBytes: 300,
    });
    const vaultImgA = createShellEntry("/home/stefan/Vault/gallery", "alpha.jpg", {
        extension: "jpg",
        mimeType: "image/jpeg",
        modifiedAtMs: 1700000002000,
        sizeBytes: 500,
    });
    const vaultImgZ = createShellEntry("/home/stefan/Vault/gallery", "zeta.png", {
        extension: "png",
        mimeType: "image/png",
        modifiedAtMs: 1700000012000,
        sizeBytes: 1500,
    });

    const sysMock = createDesktopFsMock({
        directories: new Map([
            ["/home/stefan", [createShellEntry("/home/stefan", "Pictures", { isDir: true })]],
            ["/home/stefan/Pictures", [picOld, picNew, picLink, picNote]],
            ["/home/stefan/Vault/gallery", [vaultImgA, vaultImgZ]],
        ]),
        places: [
            { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
            { icon: "image", id: "pictures", kind: "user_dir", label: "Pictures", path: "/home/stefan/Pictures" },
            { icon: "folder", id: "vault-gallery", kind: "user_dir", label: "Gallery", path: "/home/stefan/Vault/gallery" },
        ],
        recents: [picOld, vaultImgZ, picNew, vaultImgA, picNote],
    });
    const openedSystemCalls = [];
    const sysHarness = createMockPluginContext({
        initialConfig: { folders_first: true, sort_by: "newest", sort_direction: "desc" },
        systemFs: sysMock.systemFs,
        vaultPath: "/home/stefan/Vault",
    });
    sysHarness.context.shell.openSystemFile = async (absolutePath, openOptions) => {
        openedSystemCalls.push({ absolutePath, openOptions });
        return true;
    };
    const sysHandle = await activate(sysHarness.context);
    sysHarness.mountWindow();
    await flushMicrotasks();

    // 2a. Out-of-vault Pictures sorted by newest desc forwards [zeta.webp, alpha.png] (excluding symlink and txt).
    sysHarness.getDrawerHost("left").querySelector('[data-sf-place-path="/home/stefan/Pictures"]').click();
    await flushMicrotasks();
    const picOldRow = getPane(sysHarness, "left").querySelector('[data-sf-entry-path="/home/stefan/Pictures/alpha.png"]');
    assert.ok(picOldRow);
    await simulateRealisticDoubleClick(picOldRow, sysHarness.context.documentObject);
    await flushMicrotasks();
    assert.deepEqual(openedSystemCalls[0], {
        absolutePath: "/home/stefan/Pictures/alpha.png",
        openOptions: {
            mimeType: "image/png",
            siblings: ["/home/stefan/Pictures/zeta.webp", "/home/stefan/Pictures/alpha.png"],
        },
    });

    // 2b. In-vault Gallery sorted by newest desc projects siblings to vault-relative paths [gallery/zeta.png, gallery/alpha.jpg].
    sysHarness.getDrawerHost("left").querySelector('[data-sf-place-path="/home/stefan/Vault/gallery"]').click();
    await flushMicrotasks();
    const vaultAlphaRow = getPane(sysHarness, "left").querySelector('[data-sf-entry-path="/home/stefan/Vault/gallery/alpha.jpg"]');
    assert.ok(vaultAlphaRow);
    await simulateRealisticDoubleClick(vaultAlphaRow, sysHarness.context.documentObject);
    await flushMicrotasks();
    assert.deepEqual(openedSystemCalls[1], {
        absolutePath: "/home/stefan/Vault/gallery/alpha.jpg",
        openOptions: {
            mimeType: "image/jpeg",
            siblings: ["gallery/zeta.png", "gallery/alpha.jpg"],
        },
    });

    // 2c. Recents view containing mixed vault and out-of-vault images filters cleanly per open target boundary.
    sysHarness.getDrawerHost("left").querySelector('[data-sf-view-kind="recents"]').click();
    await flushMicrotasks();
    const recentExternalRow = getPane(sysHarness, "left").querySelector('[data-sf-entry-path="/home/stefan/Pictures/zeta.webp"]');
    assert.ok(recentExternalRow);
    await simulateRealisticDoubleClick(recentExternalRow, sysHarness.context.documentObject);
    await flushMicrotasks();
    assert.deepEqual(openedSystemCalls[2], {
        absolutePath: "/home/stefan/Pictures/zeta.webp",
        openOptions: {
            mimeType: "image/webp",
            siblings: ["/home/stefan/Pictures/zeta.webp", "/home/stefan/Pictures/alpha.png"],
        },
    });

    const recentVaultRow = getPane(sysHarness, "left").querySelector('[data-sf-entry-path="/home/stefan/Vault/gallery/zeta.png"]');
    assert.ok(recentVaultRow);
    await simulateRealisticDoubleClick(recentVaultRow, sysHarness.context.documentObject);
    await flushMicrotasks();
    assert.deepEqual(openedSystemCalls[3], {
        absolutePath: "/home/stefan/Vault/gallery/zeta.png",
        openOptions: {
            mimeType: "image/png",
            siblings: ["gallery/zeta.png", "gallery/alpha.jpg"],
        },
    });

    sysHandle.dispose();
});

test("Compress context menu opens format selector modal and compresses selection to .tar.gz or .zip", async () => {
    const directories = new Map([
        [
            "/home/stefan",
            [createShellEntry("/home/stefan", "report.txt", { sizeBytes: 512 })],
        ],
    ]);
    const compressedRequests = [];
    const mock = createDesktopFsMock({ directories });
    mock.systemFs.compressEntries = async (sourcePaths, targetArchivePath, options) => {
        compressedRequests.push({ options, sourcePaths, targetArchivePath });
        const fileName = targetArchivePath.slice(targetArchivePath.lastIndexOf("/") + 1);
        const list = directories.get("/home/stefan") ?? [];
        list.push(createShellEntry("/home/stefan", fileName, { sizeBytes: 256 }));
        directories.set("/home/stefan", list);
    };
    const harness = createMockPluginContext({ systemFs: mock.systemFs });
    const handle = await activate(harness.context);
    const win = harness.mountWindow({ windowId: "win-compress" });
    await flushMicrotasks();

    const row = win.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/report.txt"]');
    assert.equal(Boolean(row), true);
    row.dispatchEvent({ clientX: 60, clientY: 60, type: "contextmenu" });
    await flushMicrotasks();
    const compressItem = findContextMenuButton(harness, "Compress");
    assert.equal(Boolean(compressItem), true, "context menu must offer Compress");
    compressItem.click();
    await flushMicrotasks();

    const nameInput = harness.context.documentObject.body.querySelector('[data-sf-compress-name="true"]');
    const formatSelect = harness.context.documentObject.body.querySelector('[data-sf-compress-format="true"]');
    const confirmButton = harness.context.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    assert.equal(Boolean(nameInput), true, "Compress modal name input must open");
    assert.equal(Boolean(formatSelect), true, "Compress modal format selector must open");
    assert.equal(nameInput.value, "report.txt.zip");
    assert.equal(formatSelect.value, "zip");

    formatSelect.value = "tar.gz";
    formatSelect.dispatchEvent({ type: "change" });
    assert.equal(nameInput.value, "report.txt.tar.gz");
    confirmButton.click();
    await flushMicrotasks();

    assert.equal(compressedRequests.length, 1);
    assert.deepEqual(compressedRequests[0].sourcePaths, ["/home/stefan/report.txt"]);
    assert.equal(compressedRequests[0].targetArchivePath, "/home/stefan/report.txt.tar.gz");
    assert.equal(compressedRequests[0].options?.format, "tar.gz");
    assert.equal(
        typeof compressedRequests[0].options?.jobId === "string" && compressedRequests[0].options.jobId.length > 0,
        true,
        "Compress must pass an active jobId alongside format"
    );
    const createdArchiveRow = win.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/report.txt.tar.gz"]');
    assert.equal(
        createdArchiveRow !== null,
        true,
        "pane must refresh and display newly created .tar.gz archive"
    );

    handle.dispose();
});
