// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { WINDOW_SLOT_ID } from "../ui/domain/file_browser_constants.js";
import { activate } from "../ui/stratomicon-files.js";
import { createMockPluginContext } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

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

test("activate registers Tile Window and Settings slots, mounts drawers and Folio views, and disposes cleanly", async () => {
    const harness = createMockPluginContext({
        files: [
            { documentId: "doc-1", fileName: "notes.nom", isNom: true, relativePath: "docs/notes.nom", sizeBytes: 512 },
            { documentId: null, fileName: "<img onerror=alert(1)>.png", isNom: false, relativePath: "images/<img onerror=alert(1)>.png", sizeBytes: 12000 },
            { documentId: null, fileName: "readme.md", isNom: false, relativePath: "readme.md", sizeBytes: 240 },
        ],
        folders: ["docs", "images"],
    });

    const handle = await activate(harness.context);
    assert.equal(harness.registered.windowTypes.length, 1);
    assert.equal(harness.registered.windowTypes[0].id, WINDOW_SLOT_ID);
    assert.equal(harness.registered.windowTypes[0].title, "Files");
    assert.equal(harness.registered.windowTypes[0].default, false);
    assert.equal(harness.registered.windowTypes[0].windowMode, "multi");
    assert.equal(harness.registered.windowTypes[0].placement, "top");
    assert.equal(harness.registered.settingsSections.length, 1);
    assert.equal(harness.registered.settingsSections[0].title, "Files");
    assert.equal(harness.registered.drawers.left.length, 0, "drawers mount lazily with the window");

    harness.mountSettings();
    harness.mountWindow();
    await flushMicrotasks();

    assert.equal(harness.getHeaderState()?.title, "Vault");
    assert.equal(harness.getHeaderState()?.subtitle, null);
    assert.deepEqual(harness.getHeaderState()?.badge, { text: "Vault", tone: "info" });
    assert.equal(
        harness.settingsHost.querySelector(".sf-settings-heading")?.textContent,
        "Files options"
    );
    assert.match(
        harness.settingsHost.querySelector('[data-sf-settings-mode="true"]')?.textContent ?? "",
        /Settings -> Plugins -> Files\b/
    );
    assert.equal(
        harness.settingsHost.querySelector('[data-sf-settings-open-files="true"]')?.textContent,
        "Open Files"
    );

    assert.equal(harness.registered.drawers.left.length, 1);
    assert.equal(harness.registered.drawers.right.length, 1);
    assert.ok(harness.registered.commands.length >= 4, "window mount registers Command Palette entries");

    const leftDrawer = harness.getDrawerHost("left");
    const rightDrawer = harness.getDrawerHost("right");
    assert.ok(leftDrawer && rightDrawer);

    // Verify single-view breadcrumbs, header metadata, sidebar views, and zero tab/split chrome.
    assert.equal(harness.getWindowContainer().querySelector(".sf-tabbar") === null, true);
    assert.equal(harness.getWindowContainer().querySelector('[data-sf-split-gutter="true"]') === null, true);
    assert.equal(getCurrentTitle(harness), "Vault");
    assert.ok(getPane(harness, "left").textContent.includes("docs"));
    assert.ok(getPane(harness, "left").textContent.includes("readme.md"));
    assert.ok(leftDrawer.textContent.includes("HOME"));
    assert.ok(leftDrawer.textContent.includes("Recents"));
    assert.ok(leftDrawer.textContent.includes("Trash"));
    assert.equal(harness.getHeaderState()?.title, "Vault");
    assert.equal(harness.getHeaderState()?.subtitle, null);

    // Navigate into images/ via sidebar click and verify header title updates and XSS payload renders safely as textContent.
    const imagesPlaceBtn = leftDrawer.querySelector('[data-sf-place-path="images"]');
    assert.ok(imagesPlaceBtn);
    imagesPlaceBtn.click();
    await flushMicrotasks();
    assert.equal(harness.getHeaderState()?.title, "images");
    assert.equal(harness.getHeaderState()?.subtitle, null);
    assert.ok(getPane(harness, "left").textContent.includes("<img onerror=alert(1)>.png"));

    // Cycle view modes via sticky Left drawer footer: list -> grid -> list.
    const viewCycleBtn = leftDrawer.querySelector("[data-sf-footer-view-mode]");
    assert.ok(viewCycleBtn);
    viewCycleBtn.click();
    await flushMicrotasks();
    assert.ok(getPane(harness, "left").querySelector(".sf-grid-view"));
    assert.ok(getPane(harness, "left").querySelector(".sf-placeholder-svg"));
    assert.equal(viewCycleBtn.title, "Show as list");

    viewCycleBtn.click();
    await flushMicrotasks();
    assert.ok(getPane(harness, "left").querySelector(".sf-list-view"));
    assert.equal(getPane(harness, "left").querySelector(".sf-columns-view") === null, true);
    assert.equal(viewCycleBtn.title, "Show as grid");

    // Open Sort popover and select Size.
    const sortBtn = leftDrawer.querySelector("[data-sf-footer-sort]");
    sortBtn.click();
    const sizeSortItem = harness.context.documentObject.body.querySelector('[data-sf-sort-option="size"]');
    assert.ok(sizeSortItem);
    sizeSortItem.click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "size");

    // Open Keyboard shortcuts modal via ? button and confirm Escape closes it.
    const helpBtn = leftDrawer.querySelector("[data-sf-footer-help]");
    helpBtn.click();
    assert.ok(harness.context.documentObject.body.textContent.includes("Keyboard shortcuts"));
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(harness.context.documentObject.body.querySelector(".skit-modal-backdrop") === null, true);

    // Dispose unmounts everything and removes registrations.
    handle.dispose();
    assert.equal(harness.registered.windowTypes.length, 0);
    assert.equal(harness.registered.settingsSections.length, 0);
    assert.equal(harness.registered.drawers.left.length, 0);
    assert.equal(harness.registered.drawers.right.length, 0);
    assert.equal(harness.registered.commands.length, 0);
    assert.equal(leftDrawer.children.length, 0);
    assert.equal(harness.getWindowContainer().children.length, 0);
});

test("multi-window Files explorer supports cross-window drag-and-drop moves across sibling windows", async () => {
    const harness = createMockPluginContext({
        files: [
            { documentId: null, fileName: "alpha.txt", isNom: false, relativePath: "alpha.txt", sizeBytes: 100 },
            { documentId: null, fileName: "beta.txt", isNom: false, relativePath: "docs/beta.txt", sizeBytes: 200 },
        ],
        folders: ["docs", "archive"],
    });

    const handle = await activate(harness.context);
    const { windowId: win1 } = harness.mountWindow();
    await flushMicrotasks();

    // Ctrl+\ must no longer split a Files window.
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "\\", type: "keydown" });
    await flushMicrotasks();
    assert.equal(harness.getWindowContainer(win1).querySelector('[data-sf-split-gutter="true"]') === null, true);

    // Open a sibling Files window via toolbar New window button.
    const newWindowBtn = getPane(harness, win1).querySelector('[data-sf-new-window="main"]');
    assert.ok(newWindowBtn);
    newWindowBtn.click();
    await flushMicrotasks();
    const mountedIds = harness.getMountedWindows().map((entry) => entry.windowId);
    assert.equal(mountedIds.length, 2);
    const win2 = mountedIds.find((id) => id !== win1);
    assert.ok(win2);

    // Navigate Window 2 into `archive`.
    const archiveRowWin2 = getPane(harness, win2).querySelector('[data-sf-entry-path="archive"]');
    assert.ok(archiveRowWin2);
    archiveRowWin2.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness, win2), "archive");

    // Drag alpha.txt from Window 1 into Window 2 pane body (`archive/`).
    const win2PaneBody = getPane(harness, win2).querySelector('[data-sf-pane-body="main"]');
    assert.ok(win2PaneBody);
    win2PaneBody.setBoundingRect({ bottom: 400, height: 300, left: 0, right: 400, top: 100, width: 400 });

    const alphaRowWin1 = getPane(harness, win1).querySelector('[data-sf-entry-path="alpha.txt"]');
    assert.ok(alphaRowWin1);
    alphaRowWin1.dispatchEvent({
        button: 0,
        clientX: 20,
        clientY: 20,
        ctrlKey: false,
        pointerId: 7,
        type: "pointerdown",
    });
    assert.ok(harness.getActiveTransferDrag(), "entry pointerdown must start host transfer drag");
    const firstDrop = await harness.dropTransfer(win2, { localX: 160, localY: 200 });
    assert.equal(firstDrop.accepted, true);
    await flushMicrotasks();
    assert.deepEqual(harness.movedFiles[0], { newPath: "archive/alpha.txt", oldPath: "alpha.txt" });

    // Drag archive/alpha.txt from Window 2 onto `docs` folder row in Window 1.
    const win1PaneBody = getPane(harness, win1).querySelector('[data-sf-pane-body="main"]');
    const docsFolderWin1 = getPane(harness, win1).querySelector('[data-sf-entry-path="docs"]');
    assert.ok(win1PaneBody && docsFolderWin1);
    win1PaneBody.setBoundingRect({ bottom: 400, height: 300, left: 0, right: 600, top: 100, width: 600 });
    docsFolderWin1.setBoundingRect({ bottom: 260, height: 30, left: 300, right: 500, top: 230, width: 200 });

    const movedAlphaInWin2 = getPane(harness, win2).querySelector('[data-sf-entry-path="archive/alpha.txt"]');
    assert.ok(movedAlphaInWin2);
    movedAlphaInWin2.dispatchEvent({
        button: 0,
        clientX: 20,
        clientY: 20,
        ctrlKey: false,
        pointerId: 8,
        type: "pointerdown",
    });
    const secondDrop = await harness.dropTransfer(win1, { localX: 350, localY: 245 });
    assert.equal(secondDrop.accepted, true);
    await flushMicrotasks();
    assert.deepEqual(harness.movedFiles[1], {
        newPath: "docs/alpha.txt",
        oldPath: "archive/alpha.txt",
    });

    handle.dispose();
});

test("cross-window transfer drag honors Ctrl-Copy mode across sibling Files windows", async () => {
    const copiedRequests = [];
    const harness = createMockPluginContext({
        files: [
            { documentId: null, fileName: "alpha.txt", isNom: false, relativePath: "alpha.txt", sizeBytes: 120 },
        ],
        folders: ["archive"],
    });
    harness.context.files.copyVaultFile = async (sourcePath, targetPath) => {
        copiedRequests.push({ sourcePath, targetPath });
        return {
            fileName: targetPath.split("/").pop(),
            isNom: targetPath.endsWith(".nom"),
            relativePath: targetPath,
            sizeBytes: 120,
        };
    };

    const handle = await activate(harness.context);
    const { windowId: win1 } = harness.mountWindow();
    const { windowId: win2 } = harness.mountWindow();
    await flushMicrotasks();

    // Navigate Window 2 into `archive`.
    const archiveRowWin2 = getPane(harness, win2).querySelector('[data-sf-entry-path="archive"]');
    assert.ok(archiveRowWin2);
    archiveRowWin2.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();

    const alphaInWin1 = getPane(harness, win1).querySelector('[data-sf-entry-path="alpha.txt"]');
    const win2PaneBody = getPane(harness, win2).querySelector('[data-sf-pane-body="main"]');
    assert.ok(alphaInWin1 && win2PaneBody);
    win2PaneBody.setBoundingRect({ bottom: 400, height: 300, left: 0, right: 400, top: 100, width: 400 });

    alphaInWin1.dispatchEvent({
        button: 0,
        clientX: 40,
        clientY: 40,
        ctrlKey: true,
        pointerId: 8,
        type: "pointerdown",
    });
    const hoverDecision = harness.hoverTransfer(win2, { ctrlKey: true, localX: 160, localY: 200 });
    assert.equal(hoverDecision.accepted, true);
    assert.equal(hoverDecision.effect, "copy");
    assert.equal(win2PaneBody.classList.contains("sf-drop-target-pane"), true);

    const dropResult = await harness.dropTransfer(win2, { ctrlKey: true, localX: 160, localY: 200 });
    assert.equal(dropResult.accepted, true);
    assert.equal(dropResult.effect, "copy");
    await flushMicrotasks();

    assert.deepEqual(copiedRequests, [{ sourcePath: "alpha.txt", targetPath: "archive/alpha.txt" }]);
    assert.equal(harness.movedFiles.length, 0, "Ctrl-drag copy must not invoke moveVaultFile");

    handle.dispose();
});

test("in-window context menus respect hidden-window visibility and shell.isModalOpen() guard", async () => {
    const harness = createMockPluginContext({
        files: [{ documentId: null, fileName: "note.txt", isNom: false, relativePath: "note.txt", sizeBytes: 10 }],
        folders: [],
    });

    const handle = await activate(harness.context);
    harness.mountWindow();
    await flushMicrotasks();

    // Hidden document must not open context menu.
    harness.context.documentObject.visibilityState = "hidden";
    const row = getPane(harness, "left").querySelector('[data-sf-entry-path="note.txt"]');
    assert.ok(row);
    row.dispatchEvent({ clientX: 40, clientY: 50, type: "contextmenu" });
    assert.equal(harness.getContextMenuRoot(), null);

    // Visible document with Shell modal open must block context menu.
    harness.context.documentObject.visibilityState = "visible";
    harness.setModalOpen(true);
    row.dispatchEvent({ clientX: 40, clientY: 50, type: "contextmenu" });
    assert.equal(harness.getContextMenuRoot(), null);

    // Once Shell modal closes, local floating context menu opens with Folio + Vault items.
    harness.setModalOpen(false);
    row.dispatchEvent({ clientX: 40, clientY: 50, type: "contextmenu" });
    assert.ok(harness.getContextMenuRoot());
    const labels = getContextMenuLabels(harness);
    assert.ok(labels.includes("Open"));
    assert.ok(labels.includes("Open externally"));
    assert.ok(labels.includes("Rename..."));
    assert.ok(labels.includes("Preview"));
    assert.ok(labels.includes("Copy path"));

    // Selecting "Open externally" invokes transport.openFileExternally on Vault file.
    findContextMenuButton(harness, "Open externally").click();
    await flushMicrotasks();
    assert.deepEqual(harness.openedExternally, ["note.txt"]);

    handle.dispose();
});

test("desktop System-FS mode exposes cascading Open With submenu, Trash view, and Empty Trash confirmation", async () => {
    let emptied = false;
    const mockSystemFs = {
        async emptyTrash() {
            emptied = true;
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
            return {
                entries: [
                    {
                        childCount: null,
                        createdAtMs: 1796550000000,
                        extension: "json",
                        isDir: false,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: false,
                        mimeType: "application/json",
                        modifiedAtMs: 1796551000000,
                        name: "jsconfig.json",
                        path: `${dirPath}/jsconfig.json`,
                        permissionsText: "rw-r--r--",
                        sizeBytes: 936,
                        symlinkTarget: null,
                    },
                ],
                parentPath: "/",
                path: dirPath,
                truncated: false,
            };
        },
        async listOpenWithApps() {
            return [
                { id: "nvim", isDefault: true, name: "Neovim" },
                { id: "firefox", isDefault: false, name: "Firefox" },
            ];
        },
        async listPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
        },
        async listRecents() {
            return [];
        },
        async listTrash() {
            return [
                {
                    deletedAtMs: 1796550000000,
                    id: "t-1",
                    isDir: false,
                    name: "skills.zip",
                    originalPath: "/home/stefan/skills.zip",
                    sizeBytes: 34300,
                    trashPath: "/home/stefan/.local/share/Trash/files/skills.zip",
                },
            ];
        },
        async trashEntries() {},
    };

    const harness = createMockPluginContext({ systemFs: mockSystemFs });
    const handle = await activate(harness.context);
    harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = harness.getDrawerHost("left");

    // Select jsconfig.json and verify cascading Open With submenu is populated.
    const jsonRow = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/jsconfig.json"]');
    assert.ok(jsonRow);
    jsonRow.click();
    await flushMicrotasks();
    const refreshedJsonRow = getPane(harness, "left").querySelector(
        '[data-sf-entry-path="/home/stefan/jsconfig.json"]'
    );
    assert.ok(refreshedJsonRow);
    refreshedJsonRow.dispatchEvent({ clientX: 60, clientY: 60, type: "contextmenu" });
    const openWithBtn = findContextMenuButton(harness, "Open with");
    assert.ok(openWithBtn, "Open with submenu trigger must render");
    openWithBtn.click();
    const submenuButtons = getSubmenuButtons(harness);
    assert.equal(submenuButtons.length, 2);
    assert.equal(
        submenuButtons[0].querySelector(".sf-context-menu-label")?.textContent,
        "Neovim (default)"
    );
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(harness.getContextMenuRoot(), null);

    // Open Trash view and trigger Empty Trash confirmation.
    const trashViewBtn = leftDrawer.querySelector('[data-sf-view-kind="trash"]');
    assert.ok(trashViewBtn);
    trashViewBtn.click();
    await flushMicrotasks();
    assert.ok(getPane(harness, "left").textContent.includes("skills.zip"));

    const emptyTrashBtn = getPane(harness, "left").querySelector("[data-sf-empty-trash]");
    assert.ok(emptyTrashBtn && !emptyTrashBtn.disabled);
    emptyTrashBtn.click();
    const confirmBtn = harness.context.documentObject.body.querySelector("[data-skit-dialog-confirm]");
    assert.ok(confirmBtn);
    confirmBtn.click();
    await flushMicrotasks();
    assert.equal(emptied, true);

    handle.dispose();
});

test("desktop System-FS supports async right-click Open With, Inspector app launch, external OS drop, cancelable search, stable watches, and Trash safety", async () => {
    const launched = [];
    const copied = [];
    const watched = [];
    const unwatched = [];
    const cancelledJobs = [];
    const searchCalls = [];
    const listedDirs = [];
    const movedCalls = [];
    /** @type {((error: Error) => void) | null} */
    let pendingSearchReject = null;

    const mockSystemFs = {
        async cancelJob(jobId) {
            cancelledJobs.push(jobId);
            if (pendingSearchReject) {
                const reject = pendingSearchReject;
                pendingSearchReject = null;
                reject(Object.assign(new Error("Search cancelled"), { code: "system_fs_job_cancelled" }));
            }
            return true;
        },
        async copyEntries(sourcePaths, targetDir, options) {
            copied.push({ options, sourcePaths, targetDir });
            if (sourcePaths.includes("/home/stefan/conflict.txt")) {
                return [
                    {
                        destinationPath: null,
                        errorCode: "system_fs_conflict",
                        sourcePath: "/home/stefan/conflict.txt",
                        status: "error",
                    },
                ];
            }
            return sourcePaths.map((src) => ({
                destinationPath: `${targetDir}/${src.split("/").pop()}`,
                errorCode: null,
                sourcePath: src,
                status: "ok",
            }));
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
                canWatch: true,
                canWrite: true,
                pathSeparator: "/",
                platform: "linux",
            };
        },
        async listDirectory(dirPath) {
            listedDirs.push(dirPath);
            return {
                entries: [
                    {
                        childCount: null,
                        createdAtMs: 1796550000000,
                        extension: "txt",
                        isDir: false,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: false,
                        mimeType: "text/plain; charset=utf-8",
                        modifiedAtMs: 1796551000000,
                        name: "notes.txt",
                        path: `${dirPath}/notes.txt`,
                        permissionsText: "rw-r--r--",
                        sizeBytes: 42,
                        symlinkTarget: null,
                    },
                    {
                        childCount: null,
                        createdAtMs: null,
                        extension: "",
                        isDir: false,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: true,
                        mimeType: "",
                        modifiedAtMs: 1796551000000,
                        name: "current",
                        path: `${dirPath}/current`,
                        permissionsText: "rwxrwxrwx",
                        sizeBytes: 12,
                        symlinkTarget: "/opt/app/v2",
                    },
                ],
                parentPath: "/",
                path: dirPath,
                truncated: true,
            };
        },
        async listOpenWithApps() {
            return [
                { id: "org.gnome.TextEditor.desktop", isDefault: true, name: "Text Editor" },
                { id: "code.desktop", isDefault: false, name: "VS Code" },
            ];
        },
        async listPlaces() {
            return [
                { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
                { icon: "documents", id: "documents", kind: "user_dir", label: "Documents", path: "/home/stefan/Documents" },
            ];
        },
        async listRecents() {
            return [];
        },
        async listTrash() {
            return [
                {
                    deletedAtMs: 1796550000000,
                    id: "/home/stefan/.local/share/Trash/info/old.txt.trashinfo",
                    isDir: false,
                    name: "old.txt",
                    originalPath: "/home/stefan/old.txt",
                    sizeBytes: 100,
                    trashPath: "/home/stefan/.local/share/Trash/info/old.txt.trashinfo",
                },
            ];
        },
        async moveEntries(sourcePaths, targetDir) {
            movedCalls.push({ sourcePaths, targetDir });
            return sourcePaths.map((src) => ({
                destinationPath: null,
                errorCode: "system_fs_conflict",
                sourcePath: src,
                status: "error",
            }));
        },
        async openTerminal() {},
        async openWithApp(filePath, appId) {
            launched.push({ appId, filePath });
        },
        async searchDirectory(rootPath, options) {
            searchCalls.push({ options, rootPath });
            if (options?.query === "slow") {
                return new Promise((_resolve, reject) => {
                    pendingSearchReject = reject;
                });
            }
            return [];
        },
        async trashEntries() {},
        async unwatchDirectory(watchId) {
            unwatched.push(watchId);
            return true;
        },
        async watchDirectory(dirPath) {
            const id = `watch-${watched.length + 1}`;
            watched.push({ dirPath, id });
            return id;
        },
    };

    const harness = createMockPluginContext({ systemFs: mockSystemFs });
    const handle = await activate(harness.context);
    harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = harness.getDrawerHost("left");
    const rightDrawer = harness.getDrawerHost("right");

    // Truncated banner renders and watchDirectory is registered once (not torn down on refresh).
    assert.ok(getPane(harness, "left").querySelector("[data-sf-truncated-banner]"));
    assert.equal(watched.length, 1);
    assert.equal(unwatched.length, 0);

    // Emit scoped core:fs:changed for watch-1 -> refreshes directory without recreating watcher.
    const countBeforeFsEvent = listedDirs.length;
    harness.emitEvent("core:fs:changed", {
        event: { changeKind: "modified", path: "/home/stefan/notes.txt", type: "system_fs_changed", watchId: "watch-1" },
    });
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.ok(listedDirs.length > countBeforeFsEvent);
    assert.equal(watched.length, 1, "unchanged directory must reuse existing OS watcher");
    assert.equal(unwatched.length, 0);

    // First right-click on unselected file loads Open With apps asynchronously before opening menu.
    const notesRow = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/notes.txt"]');
    assert.ok(notesRow);
    notesRow.dispatchEvent({ clientX: 50, clientY: 60, type: "contextmenu" });
    await flushMicrotasks();
    const openWithTrigger = findContextMenuButton(harness, "Open with");
    assert.ok(openWithTrigger);
    openWithTrigger.click();
    assert.equal(getSubmenuButtons(harness).length, 2);
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(harness.getContextMenuRoot(), null);

    // Right drawer Inspector honors selected Opens With dropdown value on primary CTA click.
    const opensWithSelect = rightDrawer.querySelector("[data-sf-opens-with]");
    const openCtaBtn = rightDrawer.querySelector("[data-sf-inspector-open]");
    assert.ok(opensWithSelect && openCtaBtn);
    opensWithSelect.value = "code.desktop";
    openCtaBtn.click();
    await flushMicrotasks();
    assert.deepEqual(launched[0], { appId: "code.desktop", filePath: "/home/stefan/notes.txt" });

    // Symlink entry displays Symlink target in Details Inspector.
    const linkRow = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/current"]');
    assert.ok(linkRow);
    linkRow.click();
    await flushMicrotasks();
    assert.ok(rightDrawer.textContent.includes("/opt/app/v2"));

    // Empty pane context menu includes Open terminal here in System-FS mode.
    const contentHost = getPane(harness, "left").querySelector('[data-sf-content-host="main"]');
    contentHost.dispatchEvent({ clientX: 80, clientY: 120, type: "contextmenu" });
    assert.ok(getContextMenuLabels(harness).includes("Open terminal here"));
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });

    // External OS file drop copies non-colliding files cleanly into target pane.
    harness.triggerExternalFileDrop({
        clientX: 100,
        clientY: 100,
        paths: ["/tmp/dropped.pdf"],
    });
    await flushMicrotasks();
    assert.equal(copied.length, 1);
    assert.deepEqual(copied[0].sourcePaths, ["/tmp/dropped.pdf"]);
    assert.equal(copied[0].targetDir, "/home/stefan");
    assert.equal(copied[0].options.conflictPolicy, "fail");

    // Same-directory copy/paste sends conflictPolicy: "rename".
    const notesRowForCopy = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/notes.txt"]');
    notesRowForCopy.click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "c", type: "keydown" });
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();
    assert.equal(copied.length, 2);
    assert.equal(copied[1].options.conflictPolicy, "rename");

    // Cross-window drag move with system_fs_conflict opens conflict dialog; Escape cancels and must NOT push Undo.
    const win1Id = harness.getMountedWindows()[0].windowId;
    const { windowId: win2Id } = harness.mountWindow();
    await flushMicrotasks();
    assert.equal(watched.length, 2);
    const win2DocsPlace = harness.getDrawerHost("left", win2Id).querySelector('[data-sf-place-path="/home/stefan/Documents"]');
    assert.ok(win2DocsPlace);
    win2DocsPlace.click();
    await flushMicrotasks();
    const win2PaneBody = getPane(harness, win2Id).querySelector('[data-sf-pane-body="main"]');
    assert.ok(win2PaneBody);
    win2PaneBody.setBoundingRect({ bottom: 400, height: 300, left: 0, right: 400, top: 100, width: 400 });

    const notesForMove = getPane(harness, win1Id).querySelector('[data-sf-entry-path="/home/stefan/notes.txt"]');
    assert.ok(notesForMove);
    notesForMove.dispatchEvent({ button: 0, clientX: 20, clientY: 20, pointerId: 11, type: "pointerdown" });
    const dropConflictPromise = harness.dropTransfer(win2Id, { localX: 160, localY: 200 });
    await flushMicrotasks();
    assert.equal(movedCalls.length, 1);
    assert.ok(
        harness.context.documentObject.body.querySelector('[data-skit-choice="replace"]'),
        "cross-window move conflict must open the Replace/Skip/Keep both dialog"
    );
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    await dropConflictPromise;
    await flushMicrotasks();
    const conflictStatus = harness.statusHistory[harness.statusHistory.length - 1];
    assert.equal(conflictStatus.tone, "info");
    assert.equal(conflictStatus.message, "Move cancelled.");
    assert.equal(getStatusUndoButton(harness, win2Id)?.hidden, true, "cancelled conflict must not show status bar Undo");
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "z", type: "keydown" });
    await flushMicrotasks();
    assert.equal(movedCalls.length, 1, "cancelled move conflict must not push an Undo record");
    harness.unmountWindow(win2Id);
    await flushMicrotasks();
    assert.ok(unwatched.includes("watch-2") || unwatched.includes("watch-3"), "closing sibling window unwatches its directory");

    // Address bar Escape cancels without navigating, and ~/Documents expands to /home/stefan/Documents.
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const addrInput = getPane(harness, win1Id).querySelector('[data-sf-address-input="main"]');
    assert.ok(addrInput);
    addrInput.value = "/invalid/should-not-navigate";
    addrInput.dispatchEvent({ key: "Escape", type: "keydown" });
    addrInput.dispatchEvent({ type: "blur" });
    await flushMicrotasks();
    assert.ok(!listedDirs.includes("/invalid/should-not-navigate"));

    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    addrInput.value = "~/Documents";
    addrInput.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    assert.ok(listedDirs.includes("/home/stefan/Documents"));

    // Search passes jobId and Escape cancels an in-flight search job without error toast.
    harness.context.documentObject.dispatchEvent({ key: "/", type: "keydown" });
    const searchInput = getPane(harness, win1Id).querySelector('[data-sf-search-input="main"]');
    searchInput.value = "slow";
    searchInput.dispatchEvent({ type: "input" });
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.ok(searchCalls.length >= 1 && typeof searchCalls[0].options.jobId === "string");
    const statusCountBeforeCancel = harness.statusHistory.length;
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(cancelledJobs, [searchCalls[0].options.jobId]);
    assert.equal(harness.statusHistory.length, statusCountBeforeCancel, "expected cancellation must not toast an error");

    // Trash view omits unsafe Delete... menu item and double-click previews instead of launching .trashinfo.
    const trashBtn = leftDrawer.querySelector('[data-sf-view-kind="trash"]');
    trashBtn.click();
    await flushMicrotasks();
    const trashRow = getPane(harness, "left").querySelector(
        '[data-sf-entry-path="/home/stefan/.local/share/Trash/info/old.txt.trashinfo"]'
    );
    assert.ok(trashRow);
    const launchCountBeforeTrashOpen = launched.length;
    trashRow.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.equal(launched.length, launchCountBeforeTrashOpen, "double-clicking Trash item must not call openWithApp");
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });

    trashRow.dispatchEvent({ clientX: 60, clientY: 60, type: "contextmenu" });
    await flushMicrotasks();
    const trashMenuLabels = getContextMenuLabels(harness);
    assert.ok(trashMenuLabels.includes("Restore"));
    assert.ok(!trashMenuLabels.includes("Delete..."));

    handle.dispose();
    assert.ok(unwatched.length >= 1);
});

test("Vault reactive entity/folder events refresh panes and partial host permissions gate UI cleanly", async () => {
    const harness = createMockPluginContext({
        files: [{ entityId: "ent-1", fileName: "alpha.nom", isNom: true, relativePath: "alpha.nom", sizeBytes: 50 }],
        folders: ["drafts"],
    });
    const handle = await activate(harness.context);
    harness.mountWindow();
    await flushMicrotasks();
    assert.ok(getPane(harness, "left").textContent.includes("drafts"));

    harness.setFolders([]);
    harness.setFiles([
        { entityId: "ent-2", fileName: "beta.nom", isNom: true, relativePath: "beta.nom", sizeBytes: 60 },
    ]);
    harness.emitEvent("core:entity:created", { event: { entityId: "ent-2", type: "entity_created" } });
    harness.emitEvent("core:folder:deleted", { event: { relativePath: "drafts", type: "folder_deleted" } });
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.ok(getPane(harness, "left").textContent.includes("beta.nom"));
    assert.ok(!getPane(harness, "left").textContent.includes("drafts"));

    // core:index:rebuilt (e.g. Vault Path Exclusions update or Settings -> Rebuild Index) must refresh Vault panes.
    harness.setFiles([
        { entityId: "ent-3", fileName: "kept.nom", isNom: true, relativePath: "kept.nom", sizeBytes: 42 },
    ]);
    harness.emitEvent("core:index:rebuilt", { event: { type: "index_rebuilt" } });
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.ok(
        getPane(harness, "left").textContent.includes("kept.nom"),
        "core:index:rebuilt must refresh mounted Vault panes with updated entries"
    );
    assert.ok(
        !getPane(harness, "left").textContent.includes("beta.nom"),
        "core:index:rebuilt must drop removed or newly excluded Vault entries"
    );
    handle.dispose();

    // Partial desktop approval: system_fs:read approved without system_fs:write or os:launch.
    const readOnlySystemFs = {
        getCapabilities() {
            return {
                canChmod: false,
                canCompress: false,
                canOpenTerminal: false,
                canOpenWith: false,
                canRead: true,
                canRecents: true,
                canTrash: false,
                canWatch: false,
                canWrite: false,
                pathSeparator: "/",
                platform: "linux",
            };
        },
        async listDirectory(dirPath) {
            return {
                entries: [
                    {
                        childCount: null,
                        createdAtMs: null,
                        extension: "txt",
                        isDir: false,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: true,
                        isSymlink: false,
                        mimeType: "text/plain; charset=utf-8",
                        modifiedAtMs: null,
                        name: "readonly.txt",
                        path: `${dirPath}/readonly.txt`,
                        permissionsText: "r--r--r--",
                        sizeBytes: 10,
                        symlinkTarget: null,
                    },
                ],
                parentPath: "/",
                path: dirPath,
                truncated: false,
            };
        },
        async listPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
        },
    };
    const roHarness = createMockPluginContext({ systemFs: readOnlySystemFs });
    const roHandle = await activate(roHarness.context);
    roHarness.mountSettings();
    roHarness.mountWindow();
    await flushMicrotasks();

    const roRow = getPane(roHarness, "left").querySelector('[data-sf-entry-path="/home/stefan/readonly.txt"]');
    roRow.dispatchEvent({ clientX: 50, clientY: 50, type: "contextmenu" });
    await flushMicrotasks();
    const openItem = findContextMenuButton(roHarness, "Open externally");
    assert.equal(openItem?.disabled, true);
    assert.ok(roHarness.settingsHost.textContent.includes("Read"));
    roHandle.dispose();
});

test("double-clicking folders opens them and double-clicking files opens System viewer or shell.openVaultFile across views", async () => {
    const launched = [];
    const directories = new Map([
        [
            "/home/stefan",
            [
                {
                    childCount: 1,
                    createdAtMs: 1796550000000,
                    extension: "",
                    isDir: true,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "inode/directory",
                    modifiedAtMs: 1796551000000,
                    name: "Documents",
                    path: "/home/stefan/Documents",
                    permissionsText: "rwxr-xr-x",
                    sizeBytes: 0,
                    symlinkTarget: null,
                },
                {
                    childCount: null,
                    createdAtMs: 1796550000000,
                    extension: "png",
                    isDir: false,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "image/png",
                    modifiedAtMs: 1796551000000,
                    name: "diagram.png",
                    path: "/home/stefan/diagram.png",
                    permissionsText: "rw-r--r--",
                    sizeBytes: 4096,
                    symlinkTarget: null,
                },
            ],
        ],
        [
            "/home/stefan/Documents",
            [
                {
                    childCount: null,
                    createdAtMs: 1796550000000,
                    extension: "pdf",
                    isDir: false,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "application/pdf",
                    modifiedAtMs: 1796551000000,
                    name: "manual.pdf",
                    path: "/home/stefan/Documents/manual.pdf",
                    permissionsText: "rw-r--r--",
                    sizeBytes: 8192,
                    symlinkTarget: null,
                },
            ],
        ],
    ]);

    const mockSystemFs = {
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
            return {
                entries: directories.get(dirPath) ?? [],
                parentPath: dirPath === "/home/stefan/Documents" ? "/home/stefan" : "/",
                path: dirPath,
                truncated: false,
            };
        },
        async listOpenWithApps() {
            return [{ id: "omaview.desktop", isDefault: true, name: "Media Viewer" }];
        },
        async listPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
        },
        async listRecents() {
            return [];
        },
        async listTrash() {
            return [];
        },
        async openWithApp(filePath, appId) {
            launched.push({ appId, filePath });
        },
    };

    const harness = createMockPluginContext({ systemFs: mockSystemFs });
    const handle = await activate(harness.context);
    harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = harness.getDrawerHost("left");

    // 1. Click 1 on a file must preserve row DOM node so Click 2 + dblclick fires on the same node.
    const fileRow = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/diagram.png"]');
    assert.ok(fileRow);
    const fileLabel = fileRow.querySelector(".sf-row-name");
    assert.ok(fileLabel);
    fileLabel.dispatchEvent({ button: 0, clientX: 40, clientY: 40, pointerId: 1, type: "pointerdown" });
    harness.context.documentObject.dispatchEvent({ button: 0, clientX: 40, clientY: 40, pointerId: 1, type: "pointerup" });
    fileLabel.dispatchEvent({ button: 0, clientX: 40, clientY: 40, detail: 1, type: "click" });
    await flushMicrotasks();
    assert.equal(getPane(harness, "left").contains(fileRow), true, "single-click selection must not detach entry DOM nodes");
    assert.equal(
        getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/diagram.png"]') === fileRow,
        true,
        "single-click selection must preserve entry DOM node identity"
    );
    assert.equal(fileRow.classList.contains("sf-item-selected"), true);

    fileLabel.dispatchEvent({ button: 0, clientX: 40, clientY: 40, detail: 2, type: "dblclick" });
    await flushMicrotasks();
    assert.deepEqual(launched[0], { appId: null, filePath: "/home/stefan/diagram.png" });

    // 2. Rapid Ctrl+Click double-click must not launch files, and double-clicking expand chevron must not navigate.
    await simulateRealisticDoubleClick(fileLabel, harness.context.documentObject, { ctrlKey: true });
    assert.equal(launched.length, 1, "Ctrl+dblclick must not launch a file");

    const chevronBtn = getPane(harness, "left").querySelector('[data-sf-expand-dir="/home/stefan/Documents"]');
    assert.ok(chevronBtn);
    chevronBtn.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness), "~", "double-clicking expand chevron must not navigate into folder");

    // 3. Double-clicking while a Shell modal is open must not open folders or launch files.
    const docsRow = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/Documents"]');
    assert.ok(docsRow);
    harness.setModalOpen(true);
    docsRow.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness), "~", "dblclick must be ignored while modal is open");
    harness.setModalOpen(false);

    // 4. Realistic double-click on a folder in List view opens the folder.
    const docsLabel = docsRow.querySelector(".sf-row-name");
    assert.ok(docsLabel);
    await simulateRealisticDoubleClick(docsLabel, harness.context.documentObject);
    assert.equal(getCurrentTitle(harness), "Documents");
    assert.ok(getPane(harness, "left").textContent.includes("manual.pdf"));

    // 5. Grid and List view double-click launches file while preserving row DOM identity.
    const viewCycleBtn = leftDrawer.querySelector("[data-sf-footer-view-mode]");
    assert.ok(viewCycleBtn);
    viewCycleBtn.click(); // list -> grid
    await flushMicrotasks();
    const pdfTile = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/Documents/manual.pdf"]');
    assert.ok(pdfTile);
    await simulateRealisticDoubleClick(pdfTile, harness.context.documentObject);
    assert.equal(getPane(harness, "left").contains(pdfTile), true, "Grid view selection update must not detach tile DOM");
    assert.deepEqual(launched[1], { appId: null, filePath: "/home/stefan/Documents/manual.pdf" });

    viewCycleBtn.click(); // grid -> list
    await flushMicrotasks();
    const pdfListRow = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/Documents/manual.pdf"]');
    assert.ok(pdfListRow);
    await simulateRealisticDoubleClick(pdfListRow, harness.context.documentObject);
    assert.equal(getPane(harness, "left").contains(pdfListRow), true, "List view selection update must not detach row DOM");
    assert.deepEqual(launched[2], { appId: null, filePath: "/home/stefan/Documents/manual.pdf" });

    handle.dispose();

    // 6. Vault mode: double-clicking folder navigates in-pane; double-clicking file routes through shell.openVaultFile.
    const vaultHarness = createMockPluginContext({
        files: [{ documentId: null, fileName: "guide.md", isNom: false, relativePath: "docs/guide.md", sizeBytes: 120 }],
        folders: ["docs"],
    });
    const vaultHandle = await activate(vaultHarness.context);
    vaultHarness.mountWindow();
    await flushMicrotasks();

    const vaultFolderRow = getPane(vaultHarness, "left").querySelector('[data-sf-entry-path="docs"]');
    assert.ok(vaultFolderRow);
    await simulateRealisticDoubleClick(vaultFolderRow, vaultHarness.context.documentObject);
    assert.equal(getCurrentTitle(vaultHarness), "docs");

    const vaultFileRow = getPane(vaultHarness, "left").querySelector('[data-sf-entry-path="docs/guide.md"]');
    assert.ok(vaultFileRow);
    await simulateRealisticDoubleClick(vaultFileRow, vaultHarness.context.documentObject);
    assert.deepEqual(vaultHarness.openedVaultFiles, ["docs/guide.md"]);

    vaultHandle.dispose();
});

test("navigating back or up from a folder selects it so ArrowDown moves to the next sibling", async () => {
    const makeDir = (parentPath, name) => ({
        childCount: 1,
        createdAtMs: 1796550000000,
        extension: "",
        isDir: true,
        isExecutable: false,
        isHidden: false,
        isReadonly: false,
        isSymlink: false,
        mimeType: "inode/directory",
        modifiedAtMs: 1796551000000,
        name,
        path: `${parentPath}/${name}`,
        permissionsText: "rwxr-xr-x",
        sizeBytes: 0,
        symlinkTarget: null,
    });
    const directories = new Map([
        [
            "/home/stefan",
            [
                makeDir("/home/stefan", "A"),
                makeDir("/home/stefan", "B"),
                makeDir("/home/stefan", "C"),
            ],
        ],
        [
            "/home/stefan/B",
            [
                makeDir("/home/stefan/B", "sub1"),
                makeDir("/home/stefan/B", "sub2"),
                makeDir("/home/stefan/B", "sub3"),
            ],
        ],
        ["/home/stefan/B/sub1", []],
    ]);

    const mockSystemFs = {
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
            return {
                entries: directories.get(dirPath) ?? [],
                parentPath: dirPath === "/home/stefan" ? "/" : "/home/stefan",
                path: dirPath,
                truncated: false,
            };
        },
        async listPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
        },
        async listRecents() {
            return [];
        },
        async listTrash() {
            return [];
        },
    };

    const harness = createMockPluginContext({ systemFs: mockSystemFs });
    const handle = await activate(harness.context);
    harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = harness.getDrawerHost("left");
    const getSelectedPaths = () =>
        getPane(harness, "left")
            .querySelectorAll(".sf-item-selected")
            .map((node) => node.getAttribute("data-sf-entry-path"));
    const getCursorPath = () =>
        getPane(harness, "left").querySelector(".sf-item-cursor")?.getAttribute("data-sf-entry-path") ?? null;

    // 1. Open folder B via double-click, then go up with Backspace -> B is selected & cursor, ArrowDown moves to C.
    const rowB = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/B"]');
    assert.ok(rowB);
    await simulateRealisticDoubleClick(rowB, harness.context.documentObject);
    assert.equal(getCurrentTitle(harness), "B");

    harness.context.documentObject.dispatchEvent({ key: "Backspace", type: "keydown" });
    await flushMicrotasks();
    assert.ok(getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/A"]'));
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "returning up from B must select B");
    assert.equal(getCursorPath(), "/home/stefan/B", "returning up from B must place cursor on B");

    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/C"], "ArrowDown after returning from B must move to C");
    assert.equal(getCursorPath(), "/home/stefan/C");

    // 2. Navigate into B via keyboard (ArrowUp -> B, Enter), go back with Ctrl+[ -> B selected, Ctrl+] restores sub2.
    harness.context.documentObject.dispatchEvent({ key: "ArrowUp", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"]);
    harness.context.documentObject.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness), "B");

    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B/sub2"]);

    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "[", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "Ctrl+[ from B must select B");
    assert.equal(getCursorPath(), "/home/stefan/B");

    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "]", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B/sub2"], "Ctrl+] must restore sub2 in B");
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B/sub3"]);

    // Back with ArrowLeft (parent) -> B selected, ArrowUp moves to A.
    harness.context.documentObject.dispatchEvent({ key: "ArrowLeft", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"]);
    harness.context.documentObject.dispatchEvent({ key: "ArrowUp", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/A"], "ArrowUp after returning from B must move to A");

    // 3. Breadcrumb jump from descendant B/sub1 to ~ selects immediate child B so Shift+ArrowDown selects [B, C].
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    harness.context.documentObject.dispatchEvent({ key: "ArrowRight", type: "keydown" });
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    harness.context.documentObject.dispatchEvent({ key: "ArrowRight", type: "keydown" });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness), "sub1");

    const homeCrumb = getPane(harness, "left").querySelector('[data-sf-crumb-path="/home/stefan"]');
    assert.ok(homeCrumb);
    homeCrumb.click();
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "breadcrumb jump from B/sub1 to ~ must select B");
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B", "/home/stefan/C"]);

    // 4. Navigating to Trash and going Back via Ctrl+[ restores B selection in parent folder.
    harness.context.documentObject.dispatchEvent({ key: "ArrowUp", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"]);
    const trashBtn = leftDrawer.querySelector('[data-sf-view-kind="trash"]');
    assert.ok(trashBtn);
    trashBtn.click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "[", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "returning from Trash via Ctrl+[ must restore B");
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/C"]);

    // 5. Collapsing an expanded folder while a descendant is selected focuses that folder so ArrowDown moves to C.
    const expandB = getPane(harness, "left").querySelector('[data-sf-expand-dir="/home/stefan/B"]');
    assert.ok(expandB);
    expandB.click();
    await flushMicrotasks();
    const childSub1 = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/B/sub1"]');
    assert.ok(childSub1);
    childSub1.click();
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B/sub1"]);

    const collapseB = getPane(harness, "left").querySelector('[data-sf-expand-dir="/home/stefan/B"]');
    assert.ok(collapseB);
    collapseB.click();
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "collapsing B with child selected must select B");
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/C"]);

    // 6. Toolbar Back button from B selects B so ArrowDown moves to C, and deleted departed folder clears cleanly.
    const rowBForBackBtn = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/B"]');
    await simulateRealisticDoubleClick(rowBForBackBtn, harness.context.documentObject);
    const backBtn = getPane(harness, "left").querySelector('[data-sf-nav-back="main"]');
    assert.ok(backBtn && !backBtn.disabled);
    backBtn.click();
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "toolbar Back button must select B");
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/C"]);

    const rowBForDelete = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/B"]');
    await simulateRealisticDoubleClick(rowBForDelete, harness.context.documentObject);
    directories.set("/home/stefan", [makeDir("/home/stefan", "A"), makeDir("/home/stefan", "C")]);
    harness.context.documentObject.dispatchEvent({ key: "Backspace", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), []);
    assert.equal(getCursorPath(), null);
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/A"]);

    handle.dispose();

    // 8. Vault mode parity: opening B and pressing Backspace selects B so ArrowDown moves to C.
    const vaultHarness = createMockPluginContext({
        files: [{ documentId: null, fileName: "note.nom", isNom: true, relativePath: "B/note.nom", sizeBytes: 10 }],
        folders: ["A", "B", "C"],
    });
    const vaultHandle = await activate(vaultHarness.context);
    vaultHarness.mountWindow();
    await flushMicrotasks();

    const vaultB = getPane(vaultHarness, "left").querySelector('[data-sf-entry-path="B"]');
    assert.ok(vaultB);
    await simulateRealisticDoubleClick(vaultB, vaultHarness.context.documentObject);
    vaultHarness.context.documentObject.dispatchEvent({ key: "Backspace", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(
        getPane(vaultHarness, "left")
            .querySelectorAll(".sf-item-selected")
            .map((node) => node.getAttribute("data-sf-entry-path")),
        ["B"]
    );
    vaultHarness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(
        getPane(vaultHarness, "left")
            .querySelectorAll(".sf-item-selected")
            .map((node) => node.getAttribute("data-sf-entry-path")),
        ["C"]
    );
    vaultHandle.dispose();
});

test("copying and moving colliding items opens Replace/Skip/Keep both dialog and trashes replaced targets", async () => {
    const fileContents = new Map([
        ["/home/stefan/dist/stratomicon-files-0.1.0.nomp", "new-build"],
        ["/home/stefan/dist/extra.nomp", "new-extra"],
        ["/home/stefan/plugins/stratomicon-files-0.1.0.nomp", "old-build"],
        ["/home/stefan/plugins/extra.nomp", "old-extra"],
    ]);
    const trashedPaths = [];

    const makeFile = (filePath) => ({
        childCount: null,
        createdAtMs: 1796550000000,
        extension: "nomp",
        isDir: false,
        isExecutable: false,
        isHidden: false,
        isReadonly: false,
        isSymlink: false,
        mimeType: "application/zip",
        modifiedAtMs: 1796551000000,
        name: filePath.split("/").pop(),
        path: filePath,
        permissionsText: "rw-r--r--",
        sizeBytes: (fileContents.get(filePath) ?? "").length,
        symlinkTarget: null,
    });

    const mockSystemFs = {
        async copyEntries(sourcePaths, targetDir, options = {}) {
            const policy = options.conflictPolicy ?? "fail";
            return sourcePaths.map((src) => {
                const name = src.split("/").pop();
                let dest = `${targetDir}/${name}`;
                if (fileContents.has(dest)) {
                    if (policy === "fail") {
                        return { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: src, status: "error" };
                    }
                    if (policy === "skip") {
                        return { destinationPath: null, errorCode: null, sourcePath: src, status: "skipped" };
                    }
                    if (policy === "rename") {
                        dest = `${targetDir}/${name.replace(/\.nomp$/, " (copy).nomp")}`;
                    }
                }
                fileContents.set(dest, fileContents.get(src) ?? "");
                return { destinationPath: dest, errorCode: null, sourcePath: src, status: "ok" };
            });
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
            const entries = [];
            for (const filePath of fileContents.keys()) {
                const parent = filePath.slice(0, filePath.lastIndexOf("/"));
                if (parent === dirPath) {
                    entries.push(makeFile(filePath));
                }
            }
            return { entries, parentPath: "/home/stefan", path: dirPath, truncated: false };
        },
        async listPlaces() {
            return [
                { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan/dist" },
                { icon: "folder", id: "plugins", kind: "user_dir", label: "plugins", path: "/home/stefan/plugins" },
            ];
        },
        async listRecents() {
            return [];
        },
        async listTrash() {
            return [];
        },
        async moveEntries(sourcePaths, targetDir, options = {}) {
            const policy = options.conflictPolicy ?? "fail";
            return sourcePaths.map((src) => {
                const name = src.split("/").pop();
                let dest = `${targetDir}/${name}`;
                if (fileContents.has(dest)) {
                    if (policy === "fail") {
                        return { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: src, status: "error" };
                    }
                    if (policy === "rename") {
                        dest = `${targetDir}/${name.replace(/\.nomp$/, " (copy).nomp")}`;
                    }
                }
                fileContents.set(dest, fileContents.get(src) ?? "");
                fileContents.delete(src);
                return { destinationPath: dest, errorCode: null, sourcePath: src, status: "ok" };
            });
        },
        async statPath(candidatePath) {
            return fileContents.has(candidatePath) ? makeFile(candidatePath) : null;
        },
        async trashEntries(paths) {
            for (const target of paths) {
                trashedPaths.push(target);
                fileContents.delete(target);
            }
        },
    };

    const harness = createMockPluginContext({ systemFs: mockSystemFs });
    const handle = await activate(harness.context);
    harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = harness.getDrawerHost("left");

    // 1. Copy stratomicon-files-0.1.0.nomp -> paste into plugins -> Replace moves old file to Trash then copies new.
    const nompRow = getPane(harness, "left").querySelector(
        '[data-sf-entry-path="/home/stefan/dist/stratomicon-files-0.1.0.nomp"]'
    );
    assert.ok(nompRow);
    nompRow.click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "c", type: "keydown" });

    const pluginsPlace = leftDrawer.querySelector('[data-sf-place-path="/home/stefan/plugins"]');
    assert.ok(pluginsPlace);
    pluginsPlace.click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();

    const bodyText = harness.context.documentObject.body.textContent;
    assert.ok(
        bodyText.includes("\u201Cstratomicon-files-0.1.0.nomp\u201D already exists in plugins."),
        "conflict dialog must show filename and target folder name"
    );
    assert.ok(
        bodyText.includes("Replacing moves the one there now to the trash."),
        "conflict dialog must inform user that replacing moves existing item to Trash"
    );
    const replaceBtn = harness.context.documentObject.body.querySelector('[data-skit-choice="replace"]');
    const skipBtn = harness.context.documentObject.body.querySelector('[data-skit-choice="skip"]');
    const keepBothBtn = harness.context.documentObject.body.querySelector('[data-skit-choice="rename"]');
    assert.ok(replaceBtn && skipBtn && keepBothBtn);
    assert.equal(harness.context.documentObject.activeElement === keepBothBtn, true, "Keep both must be default focused");

    replaceBtn.click();
    await flushMicrotasks();
    assert.deepEqual(trashedPaths, ["/home/stefan/plugins/stratomicon-files-0.1.0.nomp"]);
    assert.equal(fileContents.get("/home/stefan/plugins/stratomicon-files-0.1.0.nomp"), "new-build");
    assert.equal(harness.statusHistory[harness.statusHistory.length - 1].message, "Copied 1 item.");

    // 2. Paste again -> Keep both creates a non-colliding copy.
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();
    harness.context.documentObject.body.querySelector('[data-skit-choice="rename"]').click();
    await flushMicrotasks();
    assert.equal(fileContents.get("/home/stefan/plugins/stratomicon-files-0.1.0 (copy).nomp"), "new-build");

    // 3. Paste again -> Skip leaves existing target untouched and reports Skipped.
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();
    harness.context.documentObject.body.querySelector('[data-skit-choice="skip"]').click();
    await flushMicrotasks();
    assert.equal(harness.statusHistory[harness.statusHistory.length - 1].message, "Skipped 1 item.");

    // 4. Cut extra.nomp, paste into plugins, press Escape -> Cut clipboard is preserved so second paste still works.
    leftDrawer.querySelector('[data-sf-place-path="/home/stefan/dist"]').click();
    await flushMicrotasks();
    getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/dist/extra.nomp"]').click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "x", type: "keydown" });
    leftDrawer.querySelector('[data-sf-place-path="/home/stefan/plugins"]').click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    await flushMicrotasks();
    assert.equal(fileContents.get("/home/stefan/dist/extra.nomp"), "new-extra", "cancelled Cut must keep source");

    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();
    const secondReplaceBtn = harness.context.documentObject.body.querySelector('[data-skit-choice="replace"]');
    assert.ok(secondReplaceBtn, "Cut clipboard must survive cancelled transfer");
    secondReplaceBtn.click();
    await flushMicrotasks();
    assert.equal(fileContents.has("/home/stefan/dist/extra.nomp"), false);
    assert.equal(fileContents.get("/home/stefan/plugins/extra.nomp"), "new-extra");

    // 5. External OS drop colliding with existing file also opens the conflict dialog.
    fileContents.set("/tmp/extra.nomp", "dropped-version");
    harness.triggerExternalFileDrop({
        clientX: 100,
        clientY: 100,
        paths: ["/tmp/extra.nomp"],
    });
    await flushMicrotasks();
    const dropReplaceBtn = harness.context.documentObject.body.querySelector('[data-skit-choice="replace"]');
    assert.ok(dropReplaceBtn, "colliding external OS drop must open conflict dialog");
    dropReplaceBtn.click();
    await flushMicrotasks();
    assert.equal(fileContents.get("/home/stefan/plugins/extra.nomp"), "dropped-version");

    // 6. Batch multi-file conflict supports Apply to remaining checkbox.
    fileContents.set("/tmp/a.nomp", "new-a");
    fileContents.set("/tmp/b.nomp", "new-b");
    fileContents.set("/home/stefan/plugins/a.nomp", "old-a");
    fileContents.set("/home/stefan/plugins/b.nomp", "old-b");
    harness.triggerExternalFileDrop({
        clientX: 100,
        clientY: 100,
        paths: ["/tmp/a.nomp", "/tmp/b.nomp"],
    });
    await flushMicrotasks();
    const applyAllCheckbox = harness.context.documentObject.body.querySelector("[data-skit-choice-apply-all]");
    assert.ok(applyAllCheckbox, "batch conflict with >1 colliding items must show Apply to remaining");
    applyAllCheckbox.checked = true;
    harness.context.documentObject.body.querySelector('[data-skit-choice="replace"]').click();
    await flushMicrotasks();
    assert.equal(fileContents.get("/home/stefan/plugins/a.nomp"), "new-a");
    assert.equal(fileContents.get("/home/stefan/plugins/b.nomp"), "new-b");
    assert.equal(
        harness.context.documentObject.body.querySelector('[data-skit-choice="replace"]') === null,
        true,
        "Apply to remaining must resolve remaining batch items without prompting again"
    );

    handle.dispose();
});

test("Vault mode copy conflict shows Replace, Skip, and Keep both without Trash wording", async () => {
    const harness = createMockPluginContext({
        fileContents: {
            "dest/note.md": "old-doc",
            "src/note.md": "new-doc",
        },
        files: [
            { documentId: null, fileName: "note.md", isNom: false, relativePath: "src/note.md", sizeBytes: 7 },
            { documentId: null, fileName: "note.md", isNom: false, relativePath: "dest/note.md", sizeBytes: 7 },
        ],
        folders: ["src", "dest"],
    });

    const handle = await activate(harness.context);
    harness.mountWindow();
    await flushMicrotasks();

    getPane(harness, "left").querySelector('[data-sf-entry-path="src"]').dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    getPane(harness, "left").querySelector('[data-sf-entry-path="src/note.md"]').click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "c", type: "keydown" });

    getPane(harness, "left").querySelector('[data-sf-crumb-path=""]').click();
    await flushMicrotasks();
    getPane(harness, "left").querySelector('[data-sf-entry-path="dest"]').dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();

    const modalText = harness.context.documentObject.body.textContent;
    assert.ok(modalText.includes("\u201Cnote.md\u201D already exists in dest."));
    assert.ok(modalText.includes("Replacing permanently overwrites the existing item."));
    const replaceBtn = harness.context.documentObject.body.querySelector('[data-skit-choice="replace"]');
    assert.equal(replaceBtn.disabled, false, "Vault text copy replace must be enabled");
    replaceBtn.click();
    await flushMicrotasks();
    assert.equal(harness.vaultContents.get("dest/note.md"), "new-doc");

    handle.dispose();
});

test("display and handling fixes cover shifted shortcuts, local context menu suspension, popover toggle, empty click clear, Recents search, close-state location restore, and sidebar drive safety", async () => {
    const mockSystemFs = {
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
            return {
                entries: [
                    {
                        childCount: 1,
                        createdAtMs: 1796550000000,
                        extension: "",
                        isDir: true,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: false,
                        mimeType: "inode/directory",
                        modifiedAtMs: 1796551000000,
                        name: "projects",
                        path: `${dirPath}/projects`,
                        permissionsText: "rwxr-xr-x",
                        sizeBytes: 0,
                        symlinkTarget: null,
                    },
                    {
                        childCount: null,
                        createdAtMs: 1796550000000,
                        extension: "txt",
                        isDir: false,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: false,
                        mimeType: "text/plain",
                        modifiedAtMs: 1796551000000,
                        name: "alpha.txt",
                        path: `${dirPath}/alpha.txt`,
                        permissionsText: "rw-r--r--",
                        sizeBytes: 12,
                        symlinkTarget: null,
                    },
                ],
                parentPath: "/",
                path: dirPath,
                truncated: false,
            };
        },
        async listOpenWithApps() {
            return [
                { id: "nvim.desktop", isDefault: true, name: "Neovim" },
                { id: "code.desktop", isDefault: false, name: "VS Code" },
            ];
        },
        async listPlaces() {
            return [
                { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
                { icon: "hard-drive", id: "root", kind: "drive", label: "Filesystem", path: "/" },
            ];
        },
        async listRecents() {
            return [
                {
                    childCount: null,
                    createdAtMs: null,
                    extension: "md",
                    isDir: false,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "text/markdown",
                    modifiedAtMs: 1796551000000,
                    name: "report.md",
                    path: "/home/stefan/report.md",
                    permissionsText: null,
                    sizeBytes: 30,
                    symlinkTarget: null,
                },
                {
                    childCount: null,
                    createdAtMs: null,
                    extension: "png",
                    isDir: false,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "image/png",
                    modifiedAtMs: 1796551000000,
                    name: "photo.png",
                    path: "/home/stefan/photo.png",
                    permissionsText: null,
                    sizeBytes: 90,
                    symlinkTarget: null,
                },
            ];
        },
        async listTrash() {
            return [
                {
                    deletedAtMs: 1796550000000,
                    id: "trash-dir-1",
                    isDir: true,
                    name: "old-folder",
                    originalPath: "/home/stefan/old-folder",
                    sizeBytes: 0,
                    trashPath: "/home/stefan/.local/share/Trash/files/old-folder",
                },
            ];
        },
        async statPath(targetPath) {
            if (targetPath === "/home/stefan" || targetPath === "/home/stefan/projects") {
                return { isDir: true, name: targetPath.split("/").pop(), path: targetPath };
            }
            return null;
        },
    };

    const harness = createMockPluginContext({ systemFs: mockSystemFs });
    const handle = await activate(harness.context);
    harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = harness.getDrawerHost("left");
    const rightDrawer = harness.getDrawerHost("right");

    // 1. Shifted ? opens Keyboard shortcuts modal; Escape closes it.
    harness.context.documentObject.dispatchEvent({ key: "?", shiftKey: true, type: "keydown" });
    assert.ok(harness.context.documentObject.body.textContent.includes("Keyboard shortcuts"));
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(harness.context.documentObject.body.querySelector(".skit-modal-backdrop") === null, true);

    // 2. Sort popover toggles closed when clicking Sort button a second time.
    const sortBtn = leftDrawer.querySelector("[data-sf-footer-sort]");
    sortBtn.click();
    assert.ok(harness.context.documentObject.body.querySelector(".skit-popover"));
    sortBtn.click();
    assert.equal(harness.context.documentObject.body.querySelector(".skit-popover") === null, true);

    // 3. Clicking empty pane clears selection; Ctrl+C on empty selection does not toast "0 items".
    const alphaRow = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    alphaRow.click();
    await flushMicrotasks();
    assert.equal(alphaRow.classList.contains("sf-item-selected"), true);
    const contentHost = getPane(harness, "left").querySelector('[data-sf-content-host="main"]');
    contentHost.dispatchEvent({ button: 0, clientX: 5, clientY: 5, type: "click" });
    await flushMicrotasks();
    assert.equal(alphaRow.classList.contains("sf-item-selected"), false);

    const statusCountBeforeEmptyCopy = harness.statusHistory.length;
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "c", type: "keydown" });
    assert.equal(harness.statusHistory.length, statusCountBeforeEmptyCopy);

    // 4. Explorer shortcuts are suspended while local floating context menu is open.
    contentHost.dispatchEvent({ clientX: 50, clientY: 50, type: "contextmenu" });
    assert.ok(harness.getContextMenuRoot());
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    assert.equal(getPane(harness, "left").querySelectorAll(".sf-item-selected").length, 0);
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(harness.getContextMenuRoot(), null);

    // 5. Right Drawer Inspector updates primary CTA label when Opens with dropdown changes.
    alphaRow.click();
    await flushMicrotasks();
    const opensWithSelect = rightDrawer.querySelector("[data-sf-opens-with]");
    assert.ok(opensWithSelect);
    opensWithSelect.value = "code.desktop";
    opensWithSelect.dispatchEvent({ type: "change" });
    assert.ok(rightDrawer.querySelector("[data-sf-inspector-open]")?.textContent.includes("Open with VS Code"));

    // 6. Drive place context menu excludes Rename... and Trash.
    const driveBtn = leftDrawer.querySelector('[data-sf-place-path="/"]');
    assert.ok(driveBtn);
    driveBtn.dispatchEvent({ clientX: 20, clientY: 20, type: "contextmenu" });
    const driveLabels = getContextMenuLabels(harness);
    assert.ok(!driveLabels.includes("Rename..."));
    assert.ok(!driveLabels.includes("Trash"));
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });

    // 7. Folder menu exposes Open in new window (no opposite-pane items), and close+reopen restores location via restoredState.
    const folderRow = getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    folderRow.dispatchEvent({ clientX: 30, clientY: 30, type: "contextmenu" });
    const folderLabels = getContextMenuLabels(harness);
    assert.ok(folderLabels.includes("Open in new window"));
    assert.equal(folderLabels.includes("Copy to opposite pane"), false);
    assert.equal(folderLabels.includes("Move to opposite pane"), false);
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });

    folderRow.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(harness), "projects");

    const closedState = harness.captureCloseState();
    assert.equal(closedState?.window?.history?.[closedState.window.historyIndex]?.data?.path, "/home/stefan/projects");
    harness.unmountWindow();
    harness.mountWindow({ restoredState: closedState });
    await flushMicrotasks();
    assert.equal(
        getCurrentTitle(harness),
        "projects",
        "reopening window with captured close state must restore its last directory"
    );

    // 8. Recents view supports inline / search filtering (including shifted /).
    const reopenedLeftDrawer = harness.getDrawerHost("left");
    reopenedLeftDrawer.querySelector('[data-sf-view-kind="recents"]').click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ key: "/", shiftKey: true, type: "keydown" });
    const recentsSearch = getPane(harness, "left").querySelector('[data-sf-search-input="main"]');
    assert.ok(recentsSearch);
    recentsSearch.value = "ext:png";
    recentsSearch.dispatchEvent({ type: "input" });
    await new Promise((resolve) => setTimeout(resolve, 110));
    assert.ok(getPane(harness, "left").textContent.includes("photo.png"));
    assert.ok(!getPane(harness, "left").textContent.includes("report.md"));

    // 9. Trash view folder rows must not advertise data-sf-drop-dir.
    reopenedLeftDrawer.querySelector('[data-sf-view-kind="trash"]').click();
    await flushMicrotasks();
    const trashedFolderRow = getPane(harness, "left").querySelector(
        '[data-sf-entry-path="/home/stefan/.local/share/Trash/files/old-folder"]'
    );
    assert.ok(trashedFolderRow);
    assert.equal(trashedFolderRow.getAttribute("data-sf-drop-dir"), null);

    handle.dispose();
});

test("activate rejects cleanly when host-provided context.ui (stratomicon-ui) is missing or incomplete", async () => {
    const missingUiHarness = createMockPluginContext({ ui: null });
    await assert.rejects(
        () => activate(missingUiHarness.context),
        /^Error: Files requires host-provided context\.ui \(stratomicon-ui\)\.$/,
        "activate must reject with a clear error when context.ui is absent"
    );

    const incompleteUiHarness = createMockPluginContext({ ui: { dom: {} } });
    await assert.rejects(
        () => activate(incompleteUiHarness.context),
        /^Error: Files received an incomplete context\.ui \(stratomicon-ui\) host namespace\.$/,
        "activate must reject when context.ui lacks required sub-namespaces"
    );

    const legacyPreSpecUi = {
        dom: { createElement() {}, createSvgIcon() {} },
        overlays: { createOverlayService() {} },
        pointerDrag: { createPointerDragController() {} },
        selection: { createSelectionState() {}, getSelectedIds() {} },
        shortcuts: { createShortcutManager() {} },
        version: "1.0.0",
    };
    const missingComponentsThemeHarness = createMockPluginContext({ ui: legacyPreSpecUi });
    await assert.rejects(
        () => activate(missingComponentsThemeHarness.context),
        /^Error: Files received an incomplete context\.ui \(stratomicon-ui\) host namespace\.$/,
        "activate must reject when context.ui lacks STRAT-UIKIT components or theme"
    );

    const missingProgressBarUi = {
        ...STRATOMICON_UI,
        components: {
            ...STRATOMICON_UI.components,
            createProgressBar: undefined,
        },
    };
    const missingProgressHarness = createMockPluginContext({ ui: missingProgressBarUi });
    await assert.rejects(
        () => activate(missingProgressHarness.context),
        /^Error: Files received an incomplete context\.ui \(stratomicon-ui\) host namespace\.$/,
        "activate must reject when context.ui.components.createProgressBar is missing"
    );
});
