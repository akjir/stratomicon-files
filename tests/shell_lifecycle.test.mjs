// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { createMockPluginContext } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";
import { WINDOW_SLOT_ID } from "../ui/file_browser_model.js";
import { activate } from "../ui/stratomicon-files.js";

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
    assert.equal(harness.getWindowContainer().querySelector(".sf-tabbar"), null);
    assert.equal(harness.getWindowContainer().querySelector('[data-sf-split-gutter="true"]'), null);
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
    assert.equal(getPane(harness, "left").querySelector(".sf-columns-view"), null);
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
    assert.equal(harness.context.documentObject.body.querySelector(".skit-modal-backdrop"), null);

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
    assert.equal(harness.getWindowContainer(win1).querySelector('[data-sf-split-gutter="true"]'), null);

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
    assert.equal(harness.context.documentObject.activeElement, keepBothBtn, "Keep both must be default focused");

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
        harness.context.documentObject.body.querySelector('[data-skit-choice="replace"]'),
        null,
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
    assert.equal(harness.context.documentObject.body.querySelector(".skit-modal-backdrop"), null);

    // 2. Sort popover toggles closed when clicking Sort button a second time.
    const sortBtn = leftDrawer.querySelector("[data-sf-footer-sort]");
    sortBtn.click();
    assert.ok(harness.context.documentObject.body.querySelector(".skit-popover"));
    sortBtn.click();
    assert.equal(harness.context.documentObject.body.querySelector(".skit-popover"), null);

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
    assert.equal(
        getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/item-320.txt"]'),
        null,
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
    assert.equal(getPane(harness, "left").querySelector('[data-sf-entry-path="/home/stefan/item-1.txt"]'), null);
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
                const url = `blob:lifecycle-thumb-${blobSeq}`;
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
    assert.ok(photoRowImg?.src.startsWith("blob:lifecycle-thumb-"));
    const pdfRow = getPane(harness, windowId).querySelector('[data-sf-entry-path="report.pdf"]');
    assert.equal(pdfRow?.querySelector(".sf-row-thumb-slot")?.getAttribute("data-sf-thumb-error-code"), "thumbnail_timeout");

    // 2. Select photo.png -> Right drawer Inspector loads lg thumbnail and Tier B dimensions chip.
    photoRow.click();
    await flushMicrotasks(20);
    const rightDrawer = harness.getDrawerHost("right", windowId);
    const inspectorImg = rightDrawer.querySelector(".sf-inspector-thumb-img");
    assert.equal(inspectorImg?.tagName, "IMG");
    assert.ok(inspectorImg?.src.startsWith("blob:lifecycle-thumb-"));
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
    assert.ok(pdfTileAfter?.querySelector(".sf-grid-thumb-img")?.src.startsWith("blob:lifecycle-thumb-"));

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

    // 2. Mount Window 2 via launchParams.initialPath while blocking window-state broadcast so siblingWindowStates is empty,
    // then focus Window 2 and run Command Palette toggle-hidden -> must still forward via shell.getOpenWindows()!
    const origEmit = harness.context.shell.emit;
    const forwardedCommands = [];
    harness.context.shell.emit = (eventName, payload) => {
        if (eventName === "stratomicon-files:window-state") {
            return;
        }
        if (eventName === "stratomicon-files:run-command") {
            forwardedCommands.push(payload);
        }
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
    toggleHiddenCmd.run();
    await flushMicrotasks();
    assert.equal(forwardedCommands.length, 1, "command dispatch must verify focused sibling via shell.getOpenWindows()");
    assert.equal(forwardedCommands[0]?.targetWindowId, "win-2");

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

    // Mount sibling window -> must NOT duplicate open-in-files registration.
    const win2 = harness.mountWindow({ windowId: "win-act-2" });
    await flushMicrotasks();
    assert.equal(
        harness.registered.actions.filter((entry) => entry.id === "open-in-files").length,
        1,
        "only elected owner window may register open-in-files"
    );

    // Invoke open-in-files for a vault-file context -> navigates win-act-1 to /home/stefan/Vault/notes, selects guide.md, and calls focusWindow.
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

    // Closing owner win-act-1 fails over open-in-files ownership cleanly to win-act-2.
    harness.captureCloseState(win1.windowId);
    harness.unmountWindow(win1.windowId);
    await flushMicrotasks();
    const failoverAction = harness.registered.actions.find((entry) => entry.id === "open-in-files");
    assert.ok(failoverAction !== undefined, "surviving sibling must re-claim open-in-files");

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
    assert.equal(
        Boolean(win.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/report.txt.tar.gz"]')),
        true,
        "pane must refresh and display newly created .tar.gz archive"
    );

    handle.dispose();
});
