// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { createMockPluginContext } from "./helpers/mock_dom.mjs";
import { VIEWPORT_ID } from "../ui/file_browser_model.js";
import { activate } from "../ui/stratomicon-files.js";

async function flushMicrotasks() {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
}

test("activate registers all seven Shell surfaces, renders Folio views, and disposes cleanly", async () => {
    const harness = createMockPluginContext({
        files: [
            { documentId: "doc-1", fileName: "notes.nom", isNom: true, relativePath: "docs/notes.nom", sizeBytes: 512 },
            { documentId: null, fileName: "<img onerror=alert(1)>.png", isNom: false, relativePath: "images/<img onerror=alert(1)>.png", sizeBytes: 12000 },
            { documentId: null, fileName: "readme.md", isNom: false, relativePath: "readme.md", sizeBytes: 240 },
        ],
        folders: ["docs", "images"],
    });

    const handle = await activate(harness.context);
    assert.equal(harness.registered.ribbonActions.length, 1);
    assert.equal(harness.registered.viewports.length, 1);
    assert.equal(harness.registered.viewports[0].default, false);
    assert.equal(harness.registered.viewports[0].tabs, true);
    assert.equal(harness.registered.viewports[0].splittable, true);
    assert.equal(harness.registered.leftViews.length, 1);
    assert.equal(harness.registered.leftFooters.length, 1);
    assert.equal(harness.registered.rightViews.length, 1);
    assert.equal(harness.registered.statusItems.length, 1);
    assert.equal(harness.registered.settingsSections.length, 1);

    // Mount all surfaces and activate plugin Viewport.
    const leftPanelHost = harness.context.documentObject.createElement("div");
    const leftFooterHost = harness.context.documentObject.createElement("div");
    const rightPanelHost = harness.context.documentObject.createElement("div");
    const statusHost = harness.context.documentObject.createElement("div");
    const settingsHost = harness.context.documentObject.createElement("div");
    harness.context.documentObject.body.append(leftPanelHost, leftFooterHost, rightPanelHost, statusHost, settingsHost);

    harness.registered.leftViews[0].mount(leftPanelHost);
    harness.registered.leftFooters[0].mount(leftFooterHost);
    harness.registered.rightViews[0].mount(rightPanelHost);
    harness.registered.statusItems[0].mount(statusHost);
    harness.registered.settingsSections[0].mount(settingsHost);

    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // Verify shell Titlebar tabs published and breadcrumbs render inside left pane.
    const tabsState = harness.getTabsState();
    assert.ok(tabsState && tabsState.panes.left.tabs.length === 1);
    assert.equal(tabsState.panes.left.tabs[0].title, "Vault");
    assert.ok(harness.viewportHosts.left.textContent.includes("docs"));
    assert.ok(harness.viewportHosts.left.textContent.includes("readme.md"));
    assert.ok(leftPanelHost.textContent.includes("HOME"));
    assert.ok(leftPanelHost.textContent.includes("Recents"));
    assert.ok(leftPanelHost.textContent.includes("Trash"));

    // Navigate into images/ via sidebar click and verify XSS payload renders safely as textContent.
    const imagesPlaceBtn = leftPanelHost.querySelector('[data-sf-place-path="images"]');
    assert.ok(imagesPlaceBtn);
    imagesPlaceBtn.click();
    await flushMicrotasks();
    assert.ok(harness.viewportHosts.left.textContent.includes("<img onerror=alert(1)>.png"));

    // Cycle view modes via Left panel footer: list -> grid -> columns -> list.
    const viewCycleBtn = leftFooterHost.querySelector("[data-sf-footer-view-mode]");
    assert.ok(viewCycleBtn);
    viewCycleBtn.click();
    await flushMicrotasks();
    assert.ok(harness.viewportHosts.left.querySelector(".sf-grid-view"));
    assert.ok(harness.viewportHosts.left.querySelector(".sf-placeholder-svg"));

    viewCycleBtn.click();
    await flushMicrotasks();
    assert.ok(harness.viewportHosts.left.querySelector(".sf-columns-view"));

    // Open Sort popover and select Size.
    const sortBtn = leftFooterHost.querySelector("[data-sf-footer-sort]");
    sortBtn.click();
    const sizeSortItem = harness.context.documentObject.body.querySelector('[data-sf-sort-option="size"]');
    assert.ok(sizeSortItem);
    sizeSortItem.click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "size");

    // Open Keyboard shortcuts modal via ? button and confirm Escape closes it.
    const helpBtn = leftFooterHost.querySelector("[data-sf-footer-help]");
    helpBtn.click();
    assert.ok(harness.context.documentObject.body.textContent.includes("Keyboard shortcuts"));
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(harness.context.documentObject.body.querySelector(".skit-modal-backdrop"), null);

    // Dispose unmounts everything and removes listeners.
    handle.dispose();
    assert.equal(harness.registered.viewports.length, 0);
    assert.equal(harness.registered.leftViews.length, 0);
    assert.equal(harness.registered.leftFooters.length, 0);
    assert.equal(harness.registered.rightViews.length, 0);
    assert.equal(leftPanelHost.children.length, 0);
    assert.equal(statusHost.children.length, 0);
});

test("vertical split supports Norton Commander F6 cross-pane move and pointer drag-and-drop", async () => {
    const harness = createMockPluginContext({
        files: [
            { documentId: null, fileName: "alpha.txt", isNom: false, relativePath: "alpha.txt", sizeBytes: 100 },
            { documentId: null, fileName: "beta.txt", isNom: false, relativePath: "docs/beta.txt", sizeBytes: 200 },
        ],
        folders: ["docs", "archive"],
    });

    const handle = await activate(harness.context);
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // Toggle vertical split via Ctrl+\.
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "\\", type: "keydown" });
    await flushMicrotasks();
    assert.equal(harness.context.shell.isViewportSplit(), true);
    assert.equal(harness.getTabsState().panes.right?.tabs.length, 1);

    // Navigate right pane into `archive`.
    const archiveRowRight = harness.viewportHosts.right.querySelector('[data-sf-entry-path="archive"]');
    assert.ok(archiveRowRight);
    archiveRowRight.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.equal(harness.getTabsState().panes.right.tabs[0].title, "archive");

    // Switch focus back to left pane via Tab, select alpha.txt, and press F6 to move to right pane (archive/).
    harness.context.documentObject.dispatchEvent({ key: "Tab", type: "keydown" });
    await flushMicrotasks();
    assert.equal(harness.context.shell.getFocusedViewportPane(), "left");

    const alphaRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="alpha.txt"]');
    assert.ok(alphaRow);
    alphaRow.click();
    await flushMicrotasks();

    harness.context.documentObject.dispatchEvent({ key: "F6", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(harness.movedFiles[0], { newPath: "archive/alpha.txt", oldPath: "alpha.txt" });

    // Test pointer drag-and-drop of a file onto a folder target in the opposite pane.
    const docsFolderRight = harness.viewportHosts.left.querySelector('[data-sf-entry-path="docs"]');
    assert.ok(docsFolderRight);
    docsFolderRight.setBoundingRect({ bottom: 260, height: 30, left: 300, right: 500, top: 230, width: 200 });

    const movedAlphaInRight = harness.viewportHosts.right.querySelector('[data-sf-entry-path="archive/alpha.txt"]');
    assert.ok(movedAlphaInRight);
    movedAlphaInRight.dispatchEvent({
        button: 0,
        clientX: 20,
        clientY: 20,
        ctrlKey: false,
        pointerId: 7,
        type: "pointerdown",
    });
    harness.context.documentObject.dispatchEvent({
        clientX: 350,
        clientY: 245,
        ctrlKey: false,
        pointerId: 7,
        type: "pointermove",
    });
    harness.context.documentObject.dispatchEvent({
        clientX: 350,
        clientY: 245,
        ctrlKey: false,
        pointerId: 7,
        type: "pointerup",
    });
    await flushMicrotasks();
    assert.deepEqual(harness.movedFiles[1], {
        newPath: "docs/alpha.txt",
        oldPath: "archive/alpha.txt",
    });

    handle.dispose();
});

test("context menus respect active-viewport ownership and shell.isModalOpen() guard", async () => {
    const harness = createMockPluginContext({
        files: [{ documentId: null, fileName: "note.txt", isNom: false, relativePath: "note.txt", sizeBytes: 10 }],
        folders: [],
        initialActiveViewportId: "app-base:nom-workspace",
    });

    const handle = await activate(harness.context);
    const inactivePaneHost = harness.context.documentObject.createElement("div");
    harness.registered.viewports[0].mount({ container: inactivePaneHost, paneId: "left" });
    await flushMicrotasks();

    // Inactive viewport must not open context menu.
    const row = inactivePaneHost.querySelector('[data-sf-entry-path="note.txt"]');
    assert.ok(row);
    row.dispatchEvent({ clientX: 40, clientY: 50, type: "contextmenu" });
    assert.equal(harness.contextMenus.length, 0);

    // Activate viewport, then block with Shell modal open.
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();
    harness.setModalOpen(true);
    const activeRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="note.txt"]');
    activeRow.dispatchEvent({ clientX: 40, clientY: 50, type: "contextmenu" });
    assert.equal(harness.contextMenus.length, 0);

    // Once Shell modal closes, context menu opens with Folio items.
    harness.setModalOpen(false);
    activeRow.dispatchEvent({ clientX: 40, clientY: 50, type: "contextmenu" });
    assert.equal(harness.contextMenus.length, 1);
    const labels = harness.contextMenus[0].items
        .filter((item) => item.type !== "separator")
        .map((item) => item.label);
    assert.ok(labels.includes("Rename..."));
    assert.ok(labels.includes("Preview"));
    assert.ok(labels.includes("Copy path"));

    handle.dispose();
});

test("desktop System-FS mode exposes Open With submenu, Trash view, and Empty Trash confirmation", async () => {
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

    const leftPanelHost = harness.context.documentObject.createElement("div");
    harness.context.documentObject.body.appendChild(leftPanelHost);
    harness.registered.leftViews[0].mount(leftPanelHost);
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // Select jsconfig.json and verify Open With submenu is populated.
    const jsonRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/jsconfig.json"]');
    assert.ok(jsonRow);
    jsonRow.click();
    await flushMicrotasks();
    const refreshedJsonRow = harness.viewportHosts.left.querySelector(
        '[data-sf-entry-path="/home/stefan/jsconfig.json"]'
    );
    assert.ok(refreshedJsonRow);
    refreshedJsonRow.dispatchEvent({ clientX: 60, clientY: 60, type: "contextmenu" });
    assert.equal(harness.contextMenus.length, 1);
    const openWithItem = harness.contextMenus[0].items.find((item) => item.label === "Open with");
    assert.ok(openWithItem && Array.isArray(openWithItem.children));
    assert.equal(openWithItem.children[0].label, "Neovim (default)");

    // Open Trash view and trigger Empty Trash confirmation.
    const trashViewBtn = leftPanelHost.querySelector('[data-sf-view-kind="trash"]');
    assert.ok(trashViewBtn);
    trashViewBtn.click();
    await flushMicrotasks();
    assert.ok(harness.viewportHosts.left.textContent.includes("skills.zip"));

    const emptyTrashBtn = harness.viewportHosts.left.querySelector("[data-sf-empty-trash]");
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
        async listOpenWithApps(filePath) {
            return [
                { id: "org.gnome.TextEditor.desktop", isDefault: true, name: "Text Editor" },
                { id: "code.desktop", isDefault: false, name: "VS Code" },
            ].map((app) => ({ ...app, name: `${app.name}` }));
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
    const leftPanelHost = harness.context.documentObject.createElement("div");
    const rightPanelHost = harness.context.documentObject.createElement("div");
    harness.context.documentObject.body.append(leftPanelHost, rightPanelHost);
    harness.registered.leftViews[0].mount(leftPanelHost);
    harness.registered.rightViews[0].mount(rightPanelHost);
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // Truncated banner renders and watchDirectory is registered once (not torn down on refresh).
    assert.ok(harness.viewportHosts.left.querySelector("[data-sf-truncated-banner]"));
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
    const notesRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/notes.txt"]');
    assert.ok(notesRow);
    notesRow.dispatchEvent({ clientX: 50, clientY: 60, type: "contextmenu" });
    await flushMicrotasks();
    assert.equal(harness.contextMenus.length, 1);
    const openWithSubmenu = harness.contextMenus[0].items.find((item) => item.label === "Open with");
    assert.ok(openWithSubmenu && Array.isArray(openWithSubmenu.children) && openWithSubmenu.children.length === 2);

    // Right panel Inspector honors selected Opens With dropdown value on primary CTA click.
    const opensWithSelect = rightPanelHost.querySelector("[data-sf-opens-with]");
    const openCtaBtn = rightPanelHost.querySelector("[data-sf-inspector-open]");
    assert.ok(opensWithSelect && openCtaBtn);
    opensWithSelect.value = "code.desktop";
    openCtaBtn.click();
    await flushMicrotasks();
    assert.deepEqual(launched[0], { appId: "code.desktop", filePath: "/home/stefan/notes.txt" });

    // Symlink entry displays Symlink target in Details Inspector.
    const linkRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/current"]');
    assert.ok(linkRow);
    linkRow.click();
    await flushMicrotasks();
    assert.ok(rightPanelHost.textContent.includes("/opt/app/v2"));

    // Empty pane context menu includes Open terminal here in System-FS mode.
    const contentHost = harness.viewportHosts.left.querySelector('[data-sf-content-host="left"]');
    contentHost.dispatchEvent({ clientX: 80, clientY: 120, type: "contextmenu" });
    const emptyLabels = harness.contextMenus[harness.contextMenus.length - 1].items
        .filter((item) => item.type !== "separator")
        .map((item) => item.label);
    assert.ok(emptyLabels.includes("Open terminal here"));

    // External OS file drop copies files safely into target pane with conflictPolicy rename.
    harness.triggerExternalFileDrop({
        clientX: 100,
        clientY: 100,
        paneId: "left",
        paths: ["/tmp/dropped.pdf"],
    });
    await flushMicrotasks();
    assert.equal(copied.length, 1);
    assert.deepEqual(copied[0].sourcePaths, ["/tmp/dropped.pdf"]);
    assert.equal(copied[0].targetDir, "/home/stefan");
    assert.equal(copied[0].options.conflictPolicy, "rename");

    // Same-directory copy/paste sends conflictPolicy: "rename".
    const notesRowForCopy = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/notes.txt"]');
    notesRowForCopy.click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "c", type: "keydown" });
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();
    assert.equal(copied.length, 2);
    assert.equal(copied[1].options.conflictPolicy, "rename");

    // Cross-pane F6 move with system_fs_conflict reports error and must NOT push Undo.
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "\\", type: "keydown" });
    await flushMicrotasks();
    assert.equal(watched.length, 2);
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const rightAddrInput = harness.viewportHosts.right.querySelector('[data-sf-address-input="right"]');
    rightAddrInput.value = "/home/stefan/Documents";
    rightAddrInput.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ key: "Tab", type: "keydown" });
    await flushMicrotasks();
    const notesForMove = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/notes.txt"]');
    notesForMove.click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ key: "F6", type: "keydown" });
    await flushMicrotasks();
    assert.equal(movedCalls.length, 1);
    const conflictStatus = harness.statusHistory[harness.statusHistory.length - 1];
    assert.equal(conflictStatus.tone, "error");
    assert.equal(conflictStatus.message, "Move failed (system_fs_conflict).");
    assert.equal(conflictStatus.undoHandler, null);
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "z", type: "keydown" });
    await flushMicrotasks();
    assert.equal(movedCalls.length, 1, "failed move conflict must not push an Undo record");
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "\\", type: "keydown" });
    await flushMicrotasks();
    assert.ok(unwatched.includes("watch-2") || unwatched.includes("watch-3"), "closing split unwatches right pane");

    // Address bar Escape cancels without navigating, and ~/Documents expands to /home/stefan/Documents.
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const addrInput = harness.viewportHosts.left.querySelector('[data-sf-address-input="left"]');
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
    const searchInput = harness.viewportHosts.left.querySelector('[data-sf-search-input="left"]');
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
    const trashBtn = leftPanelHost.querySelector('[data-sf-view-kind="trash"]');
    trashBtn.click();
    await flushMicrotasks();
    const trashRow = harness.viewportHosts.left.querySelector(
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
    const trashMenuLabels = harness.contextMenus[harness.contextMenus.length - 1].items
        .filter((item) => item.type !== "separator")
        .map((item) => item.label);
    assert.ok(trashMenuLabels.includes("Restore"));
    assert.ok(!trashMenuLabels.includes("Delete..."));

    handle.dispose();
    assert.ok(unwatched.length >= 1);
});

test("Vault 0.3.0 reactive entity/folder events refresh panes and partial host permissions gate UI cleanly", async () => {
    const harness = createMockPluginContext({
        files: [{ entityId: "ent-1", fileName: "alpha.nom", isNom: true, relativePath: "alpha.nom", sizeBytes: 50 }],
        folders: ["drafts"],
    });
    const handle = await activate(harness.context);
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();
    assert.ok(harness.viewportHosts.left.textContent.includes("drafts"));

    harness.setFolders([]);
    harness.setFiles([
        { entityId: "ent-2", fileName: "beta.nom", isNom: true, relativePath: "beta.nom", sizeBytes: 60 },
    ]);
    harness.emitEvent("core:entity:created", { event: { entityId: "ent-2", type: "entity_created" } });
    harness.emitEvent("core:folder:deleted", { event: { relativePath: "drafts", type: "folder_deleted" } });
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.ok(harness.viewportHosts.left.textContent.includes("beta.nom"));
    assert.ok(!harness.viewportHosts.left.textContent.includes("drafts"));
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
    const settingsHost = roHarness.context.documentObject.createElement("div");
    roHarness.context.documentObject.body.appendChild(settingsHost);
    roHarness.registered.settingsSections[0].mount(settingsHost);
    roHarness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const roRow = roHarness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/readonly.txt"]');
    roRow.dispatchEvent({ clientX: 50, clientY: 50, type: "contextmenu" });
    await flushMicrotasks();
    const openItem = roHarness.contextMenus[0].items.find((item) => item.label === "Open externally");
    assert.equal(openItem?.disabled, true);
    assert.ok(settingsHost.textContent.includes("Read"));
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

test("double-clicking folders opens them like Open folder and double-clicking files opens them in the system viewer across views", async () => {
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
    const leftFooterHost = harness.context.documentObject.createElement("div");
    harness.context.documentObject.body.appendChild(leftFooterHost);
    harness.registered.leftFooters[0].mount(leftFooterHost);
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // 1. Click 1 on a file must preserve the row DOM node so Click 2 + dblclick fires on the same node
    // and launches the file in the OS default system viewer (appId === null).
    const fileRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/diagram.png"]');
    assert.ok(fileRow);
    const fileLabel = fileRow.querySelector(".sf-row-name");
    assert.ok(fileLabel);
    fileLabel.dispatchEvent({ button: 0, clientX: 40, clientY: 40, pointerId: 1, type: "pointerdown" });
    harness.context.documentObject.dispatchEvent({ button: 0, clientX: 40, clientY: 40, pointerId: 1, type: "pointerup" });
    fileLabel.dispatchEvent({ button: 0, clientX: 40, clientY: 40, detail: 1, type: "click" });
    await flushMicrotasks();
    assert.equal(
        harness.viewportHosts.left.contains(fileRow),
        true,
        "single-click selection must not detach entry DOM nodes"
    );
    assert.equal(
        harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/diagram.png"]') === fileRow,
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

    const chevronBtn = harness.viewportHosts.left.querySelector('[data-sf-expand-dir="/home/stefan/Documents"]');
    assert.ok(chevronBtn);
    chevronBtn.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.equal(harness.getTabsState().panes.left.tabs[0].title, "~", "double-clicking expand chevron must not navigate into folder");

    // 3. Double-clicking while a Shell modal is open must not open folders or launch files.
    const docsRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/Documents"]');
    assert.ok(docsRow);
    harness.setModalOpen(true);
    docsRow.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.equal(harness.getTabsState().panes.left.tabs[0].title, "~", "dblclick must be ignored while modal is open");
    harness.setModalOpen(false);

    // 4. Realistic double-click on a folder in List view opens the folder like "Open folder".
    const docsLabel = docsRow.querySelector(".sf-row-name");
    assert.ok(docsLabel);
    await simulateRealisticDoubleClick(docsLabel, harness.context.documentObject);
    assert.equal(harness.getTabsState().panes.left.tabs[0].title, "Documents");
    assert.ok(harness.viewportHosts.left.textContent.includes("manual.pdf"));

    // 5. Switch to Columns view: single-click updates inline inspector without detaching row; double-click launches file.
    const viewCycleBtn = leftFooterHost.querySelector("[data-sf-footer-view-mode]");
    assert.ok(viewCycleBtn);
    viewCycleBtn.click(); // list -> grid
    await flushMicrotasks();
    const pdfTile = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/Documents/manual.pdf"]');
    assert.ok(pdfTile);
    await simulateRealisticDoubleClick(pdfTile, harness.context.documentObject);
    assert.deepEqual(launched[1], { appId: null, filePath: "/home/stefan/Documents/manual.pdf" });

    viewCycleBtn.click(); // grid -> columns
    await flushMicrotasks();
    const pdfColRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/Documents/manual.pdf"]');
    assert.ok(pdfColRow);
    await simulateRealisticDoubleClick(pdfColRow, harness.context.documentObject);
    assert.equal(
        harness.viewportHosts.left.contains(pdfColRow),
        true,
        "Columns view selection update must not detach compact row DOM"
    );
    assert.deepEqual(launched[2], { appId: null, filePath: "/home/stefan/Documents/manual.pdf" });

    handle.dispose();

    // 6. Vault mode: realistic double-click on folder navigates in-pane, and on file opens via system viewer (openFileExternally).
    const vaultHarness = createMockPluginContext({
        files: [{ documentId: null, fileName: "guide.md", isNom: false, relativePath: "docs/guide.md", sizeBytes: 120 }],
        folders: ["docs"],
    });
    const vaultHandle = await activate(vaultHarness.context);
    vaultHarness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const vaultFolderRow = vaultHarness.viewportHosts.left.querySelector('[data-sf-entry-path="docs"]');
    assert.ok(vaultFolderRow);
    await simulateRealisticDoubleClick(vaultFolderRow, vaultHarness.context.documentObject);
    assert.equal(vaultHarness.getTabsState().panes.left.tabs[0].title, "docs");

    const vaultFileRow = vaultHarness.viewportHosts.left.querySelector('[data-sf-entry-path="docs/guide.md"]');
    assert.ok(vaultFileRow);
    await simulateRealisticDoubleClick(vaultFileRow, vaultHarness.context.documentObject);
    assert.deepEqual(vaultHarness.openedExternally, ["docs/guide.md"]);

    vaultHandle.dispose();
});
