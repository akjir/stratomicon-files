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

test("pointer drag honors Ctrl-Copy mode via enableCopyMode with shared Copy ghost badge", async () => {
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
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // Open vertical split and navigate right pane into `archive`.
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "\\", type: "keydown" });
    await flushMicrotasks();
    const archiveRowRight = harness.viewportHosts.right.querySelector('[data-sf-entry-path="archive"]');
    assert.ok(archiveRowRight);
    archiveRowRight.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();

    const alphaInLeft = harness.viewportHosts.left.querySelector('[data-sf-entry-path="alpha.txt"]');
    const rightPaneBody = harness.viewportHosts.right.querySelector('[data-sf-pane-body="right"]');
    assert.ok(alphaInLeft && rightPaneBody);
    rightPaneBody.setBoundingRect({ bottom: 400, height: 300, left: 600, right: 900, top: 100, width: 300 });

    alphaInLeft.dispatchEvent({
        button: 0,
        clientX: 40,
        clientY: 40,
        ctrlKey: true,
        pointerId: 8,
        type: "pointerdown",
    });
    harness.context.documentObject.dispatchEvent({
        clientX: 700,
        clientY: 200,
        ctrlKey: true,
        pointerId: 8,
        type: "pointermove",
    });
    const dragGhost = harness.context.documentObject.body.querySelector(".skit-drag-ghost");
    assert.ok(dragGhost, "active pointer drag must render shared .skit-drag-ghost");
    assert.equal(dragGhost.classList.contains("skit-drag-ghost-copy"), true);
    assert.ok(dragGhost.textContent.includes("Copy"));
    harness.context.documentObject.dispatchEvent({
        clientX: 700,
        clientY: 200,
        ctrlKey: true,
        pointerId: 8,
        type: "pointerup",
    });
    await flushMicrotasks();

    assert.deepEqual(copiedRequests, [{ sourcePath: "alpha.txt", targetPath: "archive/alpha.txt" }]);
    assert.equal(harness.movedFiles.length, 0, "Ctrl-drag copy must not invoke moveVaultFile");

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

    // External OS file drop copies non-colliding files cleanly into target pane (prompts only on collision).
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
    assert.equal(copied[0].options.conflictPolicy, "fail");

    // Same-directory copy/paste sends conflictPolicy: "rename".
    const notesRowForCopy = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/notes.txt"]');
    notesRowForCopy.click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "c", type: "keydown" });
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();
    assert.equal(copied.length, 2);
    assert.equal(copied[1].options.conflictPolicy, "rename");

    // Cross-pane F6 move with system_fs_conflict opens conflict dialog; Escape cancels and must NOT push Undo.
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
    assert.ok(
        harness.context.documentObject.body.querySelector('[data-skit-choice="replace"]'),
        "F6 conflict must open the Replace/Skip/Keep both dialog"
    );
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    await flushMicrotasks();
    const conflictStatus = harness.statusHistory[harness.statusHistory.length - 1];
    assert.equal(conflictStatus.tone, "info");
    assert.equal(conflictStatus.message, "Move cancelled.");
    assert.equal(conflictStatus.undoHandler, null);
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "z", type: "keydown" });
    await flushMicrotasks();
    assert.equal(movedCalls.length, 1, "cancelled move conflict must not push an Undo record");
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
    const leftPanelHost = harness.context.documentObject.createElement("div");
    harness.context.documentObject.body.appendChild(leftPanelHost);
    harness.registered.leftViews[0].mount(leftPanelHost);
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const getSelectedPaths = () =>
        harness.viewportHosts.left
            .querySelectorAll(".sf-item-selected")
            .map((node) => node.getAttribute("data-sf-entry-path"));
    const getCursorPath = () =>
        harness.viewportHosts.left.querySelector(".sf-item-cursor")?.getAttribute("data-sf-entry-path") ?? null;

    // 1. Open folder B via double-click, then go up with Backspace -> B is selected & cursor, ArrowDown moves to C.
    const rowB = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/B"]');
    assert.ok(rowB);
    await simulateRealisticDoubleClick(rowB, harness.context.documentObject);
    assert.equal(harness.getTabsState().panes.left.tabs[0].title, "B");

    harness.context.documentObject.dispatchEvent({ key: "Backspace", type: "keydown" });
    await flushMicrotasks();
    assert.ok(harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/A"]'));
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "returning up from B must select B");
    assert.equal(getCursorPath(), "/home/stefan/B", "returning up from B must place cursor on B");

    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/C"], "ArrowDown after returning from B must move to C");
    assert.equal(getCursorPath(), "/home/stefan/C");

    // 2. Navigate into B via keyboard (ArrowUp -> B, Enter), go back with Alt+ArrowLeft -> B selected, ArrowUp moves to A.
    harness.context.documentObject.dispatchEvent({ key: "ArrowUp", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"]);
    harness.context.documentObject.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    assert.equal(harness.getTabsState().panes.left.tabs[0].title, "B");

    // Select sub2 inside B so history remembers sub2 for Forward navigation.
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B/sub2"]);

    harness.context.documentObject.dispatchEvent({ altKey: true, key: "ArrowLeft", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "Alt+ArrowLeft from B must select B");
    assert.equal(getCursorPath(), "/home/stefan/B");

    // Forward restores sub2 inside B so ArrowDown moves to sub3.
    harness.context.documentObject.dispatchEvent({ altKey: true, key: "ArrowRight", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B/sub2"], "Alt+ArrowRight must restore sub2 in B");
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
    assert.equal(harness.getTabsState().panes.left.tabs[0].title, "sub1");

    const homeCrumb = harness.viewportHosts.left.querySelector('[data-sf-crumb-path="/home/stefan"]');
    assert.ok(homeCrumb);
    homeCrumb.click();
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "breadcrumb jump from B/sub1 to ~ must select B");
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B", "/home/stefan/C"]);

    // 4. Navigating to Trash and going Back restores B selection in parent folder.
    harness.context.documentObject.dispatchEvent({ key: "ArrowUp", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"]);
    const trashBtn = leftPanelHost.querySelector('[data-sf-view-kind="trash"]');
    assert.ok(trashBtn);
    trashBtn.click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ altKey: true, key: "ArrowLeft", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "returning from Trash via Back must restore B");
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/C"]);

    // 5. Switching to a new tab and back preserves B selection so ArrowDown moves to C.
    harness.context.documentObject.dispatchEvent({ key: "ArrowUp", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"]);
    const firstTabId = harness.getTabsState().panes.left.activeTabId;
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "t", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), [], "newly opened tab starts without stale selection");
    harness.getTabsState().onActivate("left", firstTabId);
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "reactivating first tab must restore B");
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/C"]);

    // 6. Collapsing an expanded folder while a descendant is selected focuses that folder so ArrowDown moves to C.
    const expandB = harness.viewportHosts.left.querySelector('[data-sf-expand-dir="/home/stefan/B"]');
    assert.ok(expandB);
    expandB.click();
    await flushMicrotasks();
    const childSub1 = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/B/sub1"]');
    assert.ok(childSub1);
    childSub1.click();
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B/sub1"]);

    const collapseB = harness.viewportHosts.left.querySelector('[data-sf-expand-dir="/home/stefan/B"]');
    assert.ok(collapseB);
    collapseB.click();
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "collapsing B with child selected must select B");
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/C"]);

    // 7. Toolbar Back button from B selects B so ArrowDown moves to C, and deleted departed folder clears cleanly.
    const rowBForBackBtn = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/B"]');
    await simulateRealisticDoubleClick(rowBForBackBtn, harness.context.documentObject);
    const backBtn = harness.viewportHosts.left.querySelector('[data-sf-nav-back="left"]');
    assert.ok(backBtn && !backBtn.disabled);
    backBtn.click();
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/B"], "toolbar Back button must select B");
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/C"]);

    const rowBForDelete = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/B"]');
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
    vaultHarness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const vaultB = vaultHarness.viewportHosts.left.querySelector('[data-sf-entry-path="B"]');
    assert.ok(vaultB);
    await simulateRealisticDoubleClick(vaultB, vaultHarness.context.documentObject);
    vaultHarness.context.documentObject.dispatchEvent({ key: "Backspace", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(
        vaultHarness.viewportHosts.left
            .querySelectorAll(".sf-item-selected")
            .map((node) => node.getAttribute("data-sf-entry-path")),
        ["B"]
    );
    vaultHarness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(
        vaultHarness.viewportHosts.left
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
    const copyCalls = [];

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
            copyCalls.push({ options, sourcePaths, targetDir });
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
    const leftPanelHost = harness.context.documentObject.createElement("div");
    harness.context.documentObject.body.appendChild(leftPanelHost);
    harness.registered.leftViews[0].mount(leftPanelHost);
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // 1. Copy stratomicon-files-0.1.0.nomp -> paste into plugins -> Replace moves old file to Trash then copies new.
    const nompRow = harness.viewportHosts.left.querySelector(
        '[data-sf-entry-path="/home/stefan/dist/stratomicon-files-0.1.0.nomp"]'
    );
    assert.ok(nompRow);
    nompRow.click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "c", type: "keydown" });

    const pluginsPlace = leftPanelHost.querySelector('[data-sf-place-path="/home/stefan/plugins"]');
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
    const distPlace = leftPanelHost.querySelector('[data-sf-place-path="/home/stefan/dist"]');
    distPlace.click();
    await flushMicrotasks();
    harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/dist/extra.nomp"]').click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "x", type: "keydown" });
    leftPanelHost.querySelector('[data-sf-place-path="/home/stefan/plugins"]').click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    await flushMicrotasks();
    assert.equal(fileContents.get("/home/stefan/dist/extra.nomp"), "new-extra", "cancelled Cut must keep source");

    // Second Ctrl+V still has extra.nomp in Cut clipboard -> choose Replace -> moves cleanly.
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
        paneId: "left",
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
        paneId: "left",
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
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    harness.viewportHosts.left.querySelector('[data-sf-entry-path="src"]').dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    harness.viewportHosts.left.querySelector('[data-sf-entry-path="src/note.md"]').click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "c", type: "keydown" });

    harness.viewportHosts.left.querySelector('[data-sf-crumb-path=""]').click();
    await flushMicrotasks();
    harness.viewportHosts.left.querySelector('[data-sf-entry-path="dest"]').dispatchEvent({ type: "dblclick" });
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

test("display and handling fixes cover shifted shortcuts, context menu suspension, popover toggle, empty click clear, Recents search, split restore, and sidebar drive safety", async () => {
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
    };

    const harness = createMockPluginContext({ systemFs: mockSystemFs });
    const handle = await activate(harness.context);
    const leftPanelHost = harness.context.documentObject.createElement("div");
    const leftFooterHost = harness.context.documentObject.createElement("div");
    const rightPanelHost = harness.context.documentObject.createElement("div");
    harness.context.documentObject.body.append(leftPanelHost, leftFooterHost, rightPanelHost);
    harness.registered.leftViews[0].mount(leftPanelHost);
    harness.registered.leftFooters[0].mount(leftFooterHost);
    harness.registered.rightViews[0].mount(rightPanelHost);
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // 1. Shifted ? opens Keyboard shortcuts modal; Escape closes it.
    harness.context.documentObject.dispatchEvent({ key: "?", shiftKey: true, type: "keydown" });
    assert.ok(harness.context.documentObject.body.textContent.includes("Keyboard shortcuts"));
    harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(harness.context.documentObject.body.querySelector(".skit-modal-backdrop"), null);

    // 2. Sort popover toggles closed when clicking Sort button a second time.
    const sortBtn = leftFooterHost.querySelector("[data-sf-footer-sort]");
    sortBtn.click();
    assert.ok(harness.context.documentObject.body.querySelector(".skit-popover"));
    sortBtn.click();
    assert.equal(harness.context.documentObject.body.querySelector(".skit-popover"), null);

    // 3. Clicking empty pane clears selection; Ctrl+C on empty selection does not toast "0 items".
    const alphaRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    alphaRow.click();
    await flushMicrotasks();
    assert.equal(alphaRow.classList.contains("sf-item-selected"), true);
    const contentHost = harness.viewportHosts.left.querySelector('[data-sf-content-host="left"]');
    contentHost.dispatchEvent({ button: 0, clientX: 5, clientY: 5, type: "click" });
    await flushMicrotasks();
    assert.equal(alphaRow.classList.contains("sf-item-selected"), false);

    const statusCountBeforeEmptyCopy = harness.statusHistory.length;
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "c", type: "keydown" });
    assert.equal(harness.statusHistory.length, statusCountBeforeEmptyCopy);

    // 4. Shortcuts are suspended when Shell context menu is open.
    harness.setContextMenuOpen(true);
    harness.context.documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    assert.equal(harness.viewportHosts.left.querySelectorAll(".sf-item-selected").length, 0);
    harness.setContextMenuOpen(false);

    // 5. Right Panel Inspector updates primary CTA label when Opens with dropdown changes.
    alphaRow.click();
    await flushMicrotasks();
    const opensWithSelect = rightPanelHost.querySelector("[data-sf-opens-with]");
    assert.ok(opensWithSelect);
    opensWithSelect.value = "code.desktop";
    opensWithSelect.dispatchEvent({ type: "change" });
    assert.ok(rightPanelHost.querySelector("[data-sf-inspector-open]")?.textContent.includes("Open with VS Code"));

    // 6. Drive place context menu excludes Rename... and Trash.
    const driveBtn = leftPanelHost.querySelector('[data-sf-place-path="/"]');
    assert.ok(driveBtn);
    driveBtn.dispatchEvent({ clientX: 20, clientY: 20, type: "contextmenu" });
    const driveLabels = harness.contextMenus[harness.contextMenus.length - 1].items
        .filter((item) => item.type !== "separator")
        .map((item) => item.label);
    assert.ok(!driveLabels.includes("Rename..."));
    assert.ok(!driveLabels.includes("Trash"));

    // 7. Split mode: folder menu includes Copy/Move to opposite pane, and switching viewport away & back restores split.
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "\\", type: "keydown" });
    await flushMicrotasks();
    assert.equal(harness.context.shell.isViewportSplit(), true);
    const folderRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    folderRow.dispatchEvent({ clientX: 30, clientY: 30, type: "contextmenu" });
    const folderLabels = harness.contextMenus[harness.contextMenus.length - 1].items
        .filter((item) => item.type !== "separator")
        .map((item) => item.label);
    assert.ok(folderLabels.includes("Copy to opposite pane"));
    assert.ok(folderLabels.includes("Move to opposite pane"));

    harness.context.shell.activateViewport("app-base:nom-workspace");
    assert.equal(harness.context.shell.isViewportSplit(), false);
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();
    assert.equal(
        harness.context.shell.isViewportSplit(),
        true,
        "returning to stratomicon-files must restore its open dual-pane vertical split"
    );

    // 8. Recents view supports inline / search filtering (including shifted /) and preserves left focus.
    assert.equal(harness.context.shell.getFocusedViewportPane(), "left");
    leftPanelHost.querySelector('[data-sf-view-kind="recents"]').click();
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ key: "/", shiftKey: true, type: "keydown" });
    const recentsSearch = harness.viewportHosts.left.querySelector('[data-sf-search-input="left"]');
    assert.ok(recentsSearch);
    recentsSearch.value = "ext:png";
    recentsSearch.dispatchEvent({ type: "input" });
    await new Promise((resolve) => setTimeout(resolve, 110));
    assert.ok(harness.viewportHosts.left.textContent.includes("photo.png"));
    assert.ok(!harness.viewportHosts.left.textContent.includes("report.md"));

    // 9. Trash view folder rows must not advertise data-sf-drop-dir.
    leftPanelHost.querySelector('[data-sf-view-kind="trash"]').click();
    await flushMicrotasks();
    const trashedFolderRow = harness.viewportHosts.left.querySelector(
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
        /context\.ui/i,
        "activate must reject with a clear error when context.ui is absent"
    );

    const incompleteUiHarness = createMockPluginContext({ ui: { dom: {} } });
    await assert.rejects(
        () => activate(incompleteUiHarness.context),
        /context\.ui/i,
        "activate must reject when context.ui lacks required sub-namespaces"
    );

    const legacyPreSpecUi = {
        ...missingUiHarness.context.ui,
        dom: { createElement() {}, createSvgIcon() {} },
        overlays: { createOverlayService() {} },
        pointerDrag: { createPointerDragController() {} },
        selection: { createSelectionState() {} },
        shortcuts: { createShortcutManager() {} },
        splitWorkspace: { createSplitWorkspace() {} },
        version: "1.0.0",
    };
    const missingComponentsThemeHarness = createMockPluginContext({ ui: legacyPreSpecUi });
    await assert.rejects(
        () => activate(missingComponentsThemeHarness.context),
        /context\.ui/i,
        "activate must reject when context.ui lacks STRAT-UIKIT components, theme, or getHistoryState"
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
            async listOpenWithApps() {
                return [{ id: "nvim.desktop", isDefault: true, name: "Neovim" }];
            },
            async listPlaces() {
                return [{ icon: "home", id: "home", kind: "home", label: "Home", path: homePath }];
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
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // Switch to Grid view and configure pane body width = 520px (3 columns: floor((520 - 40 + 14) / 158) = 3).
    documentObject.dispatchEvent({ ctrlKey: true, key: "2", type: "keydown" });
    await flushMicrotasks();
    const paneBody = harness.viewportHosts.left.querySelector('[data-sf-pane-body="left"]');
    assert.ok(paneBody);
    paneBody.clientWidth = 520;
    paneBody.clientHeight = 400;

    const getSelectedPaths = () =>
        harness.viewportHosts.left
            .querySelectorAll(".sf-item-selected")
            .map((node) => node.getAttribute("data-sf-entry-path"));
    const getCursorPath = () =>
        harness.viewportHosts.left.querySelector(".sf-item-cursor")?.getAttribute("data-sf-entry-path") ?? null;

    // Select item-1.txt (index 0); ArrowDown jumps +3 (index 3 -> item-4.txt), ArrowDown again -> index 6 (item-7.txt).
    const firstTile = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/item-1.txt"]');
    assert.ok(firstTile);
    firstTile.click();
    await flushMicrotasks();
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-1.txt"]);

    documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-4.txt"], "Grid ArrowDown must advance by 3 columns");
    assert.equal(getCursorPath(), "/home/stefan/item-4.txt");

    documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-7.txt"]);

    // ArrowUp jumps -3 back to item-4.txt.
    documentObject.dispatchEvent({ key: "ArrowUp", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-4.txt"], "Grid ArrowUp must step back by 3 columns");

    // Shift+ArrowDown extends selection continuously across rows (indices 3..6).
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

    // Ctrl+ArrowDown moves cursor by +3 without changing existing selection.
    firstTile.click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ ctrlKey: true, key: "ArrowDown", type: "keydown" });
    assert.deepEqual(
        getSelectedPaths(),
        ["/home/stefan/item-1.txt"],
        "Grid Ctrl+ArrowDown must preserve selection"
    );
    assert.equal(
        getCursorPath(),
        "/home/stefan/item-4.txt",
        "Grid Ctrl+ArrowDown must move focus cursor down by 3 items"
    );

    // Dynamic PageDown/PageUp in Grid view: height 400 -> 2 rows * 3 cols = 6 items; height 600 -> 3 rows * 3 cols = 9 items.
    firstTile.click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ key: "PageDown", type: "keydown" });
    assert.deepEqual(
        getSelectedPaths(),
        ["/home/stefan/item-7.txt"],
        "Grid PageDown at clientHeight 400 must advance 6 items"
    );
    documentObject.dispatchEvent({ key: "PageUp", type: "keydown" });
    assert.deepEqual(
        getSelectedPaths(),
        ["/home/stefan/item-1.txt"],
        "Grid PageUp at clientHeight 400 must step back 6 items"
    );

    paneBody.clientHeight = 600;
    documentObject.dispatchEvent({ key: "PageDown", type: "keydown" });
    assert.deepEqual(
        getSelectedPaths(),
        ["/home/stefan/item-10.txt"],
        "Grid PageDown at clientHeight 600 must scale dynamically to 9 items"
    );
    documentObject.dispatchEvent({ key: "PageUp", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/item-1.txt"]);

    // Dynamic PageDown in List view scales with clientHeight (187 -> floor((187-32)/31) = 5 items).
    documentObject.dispatchEvent({ ctrlKey: true, key: "1", type: "keydown" });
    await flushMicrotasks();
    paneBody.clientHeight = 187;
    harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/item-1.txt"]').click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ key: "PageDown", type: "keydown" });
    assert.deepEqual(
        getSelectedPaths(),
        ["/home/stefan/item-6.txt"],
        "List PageDown at clientHeight 187 must advance 5 rows"
    );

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
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const getVisibleNames = () =>
        harness.viewportHosts.left
            .querySelectorAll("[data-sf-entry-path]")
            .map((node) => node.getAttribute("data-sf-entry-path")?.split("/").pop());
    const getSelectedPaths = () =>
        harness.viewportHosts.left
            .querySelectorAll(".sf-item-selected")
            .map((node) => node.getAttribute("data-sf-entry-path"));
    const getCursorPath = () =>
        harness.viewportHosts.left.querySelector(".sf-item-cursor")?.getAttribute("data-sf-entry-path") ?? null;

    // Default Name ascending sort orders numbers naturally (file2.txt before file10.txt).
    assert.deepEqual(
        getVisibleNames(),
        ["alpha-dir", "file1.txt", "file2.txt", "file10.txt"],
        "default natural sort must place file2.txt before file10.txt"
    );

    // Shift+ArrowRight expands selected folder inline; Shift+ArrowLeft collapses it.
    harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha-dir"]').click();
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

    // Shift+ArrowLeft on depth-1 child collapses parent folder and focuses parent.
    documentObject.dispatchEvent({ key: "ArrowRight", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    documentObject.dispatchEvent({ key: "ArrowDown", type: "keydown" });
    assert.equal(getCursorPath(), "/home/stefan/alpha-dir/child-a.txt");

    documentObject.dispatchEvent({ key: "ArrowLeft", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file1.txt", "file2.txt", "file10.txt"]);
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/alpha-dir"], "collapsing from child must select parent");
    assert.equal(getCursorPath(), "/home/stefan/alpha-dir", "collapsing from child must focus parent");

    // Clicking Name header flips asc -> desc -> asc and persists sort_by / sort_direction.
    harness.viewportHosts.left.querySelector('[data-sf-sort-column="name"]').click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "name");
    assert.equal(harness.configStore.get("sort_direction"), "desc");
    assert.equal(
        harness.viewportHosts.left.querySelector('[data-sf-sort-column="name"]').getAttribute("aria-sort"),
        "descending"
    );
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file10.txt", "file2.txt", "file1.txt"]);

    harness.viewportHosts.left.querySelector('[data-sf-sort-column="name"]').click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "name");
    assert.equal(harness.configStore.get("sort_direction"), "asc");
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file1.txt", "file2.txt", "file10.txt"]);

    // Clicking Size header sorts descending first, then ascending on second click.
    harness.viewportHosts.left.querySelector('[data-sf-sort-column="size"]').click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "size");
    assert.equal(harness.configStore.get("sort_direction"), "desc");
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file2.txt", "file1.txt", "file10.txt"]);

    harness.viewportHosts.left.querySelector('[data-sf-sort-column="size"]').click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "size");
    assert.equal(harness.configStore.get("sort_direction"), "asc");
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file10.txt", "file1.txt", "file2.txt"]);

    // Clicking Modified header toggles newest (desc) -> oldest (asc).
    harness.viewportHosts.left.querySelector('[data-sf-sort-column="modified"]').click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "newest");
    assert.equal(harness.configStore.get("sort_direction"), "desc");
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file10.txt", "file1.txt", "file2.txt"]);

    harness.viewportHosts.left.querySelector('[data-sf-sort-column="modified"]').click();
    await flushMicrotasks();
    assert.equal(harness.configStore.get("sort_by"), "oldest");
    assert.equal(harness.configStore.get("sort_direction"), "asc");
    assert.deepEqual(getVisibleNames(), ["alpha-dir", "file2.txt", "file1.txt", "file10.txt"]);

    handle.dispose();
});

test("new keyboard shortcuts cover Ctrl+R, Ctrl+Alt+N, Ctrl+Shift+Enter, Ctrl+Tab/Ctrl+Shift+Tab, and Ctrl+Shift+C", async () => {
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
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // 1. Ctrl+R refreshes the active pane and picks up newly added entries.
    const listCountBeforeRefresh = mock.listDirCalls.length;
    directories.get("/home/stefan").push(createShellEntry("/home/stefan", "synced.txt", { sizeBytes: 64 }));
    documentObject.dispatchEvent({ ctrlKey: true, key: "r", type: "keydown" });
    await flushMicrotasks();
    assert.ok(mock.listDirCalls.length > listCountBeforeRefresh, "Ctrl+R must re-list focused pane");
    assert.ok(harness.viewportHosts.left.textContent.includes("synced.txt"));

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
    harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]').click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ ctrlKey: true, key: "Enter", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.equal(mock.openedTerminals[0], "/home/stefan/projects");

    harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]').click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ ctrlKey: true, key: "Enter", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.equal(mock.openedTerminals[1], "/home/stefan");

    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    documentObject.dispatchEvent({ ctrlKey: true, key: "Enter", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.equal(mock.openedTerminals[2], "/home/stefan");

    // 4. Ctrl+Tab and Ctrl+Shift+Tab cycle multiple tabs in the focused pane with wrap-around.
    documentObject.dispatchEvent({ ctrlKey: true, key: "t", type: "keydown" });
    await flushMicrotasks();
    documentObject.dispatchEvent({ ctrlKey: true, key: "t", type: "keydown" });
    await flushMicrotasks();
    const tabIds = harness.getTabsState().panes.left.tabs.map((tab) => tab.id);
    assert.equal(tabIds.length, 3);
    assert.equal(harness.getTabsState().panes.left.activeTabId, tabIds[2]);

    documentObject.dispatchEvent({ ctrlKey: true, key: "Tab", type: "keydown" });
    await flushMicrotasks();
    assert.equal(harness.getTabsState().panes.left.activeTabId, tabIds[0], "Ctrl+Tab must wrap to first tab");

    documentObject.dispatchEvent({ ctrlKey: true, key: "Tab", type: "keydown" });
    await flushMicrotasks();
    assert.equal(harness.getTabsState().panes.left.activeTabId, tabIds[1]);

    documentObject.dispatchEvent({ ctrlKey: true, key: "Tab", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.equal(harness.getTabsState().panes.left.activeTabId, tabIds[0]);

    documentObject.dispatchEvent({ ctrlKey: true, key: "Tab", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    assert.equal(harness.getTabsState().panes.left.activeTabId, tabIds[2], "Ctrl+Shift+Tab must wrap to last tab");

    // 5. Ctrl+Shift+C copies newline-separated paths for multi-selection.
    harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]').click();
    await flushMicrotasks();
    harness.viewportHosts.left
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

test("Open containing folder works from search results and Recents, and status bar shows selected file byte totals only", async () => {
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
    const leftPanelHost = documentObject.createElement("div");
    const statusHost = documentObject.createElement("div");
    documentObject.body.append(leftPanelHost, statusHost);
    harness.registered.leftViews[0].mount(leftPanelHost);
    harness.registered.statusItems[0].mount(statusHost);
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // 1. Status bar shows total byte size for file selections and omits bytes for folder-only selection.
    assert.equal(statusHost.textContent, "Files (System): 4 items");

    harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]').click();
    await flushMicrotasks();
    harness.viewportHosts.left
        .querySelector('[data-sf-entry-path="/home/stefan/beta.txt"]')
        .dispatchEvent({ button: 0, ctrlKey: true, type: "click" });
    await flushMicrotasks();
    assert.equal(
        statusHost.textContent,
        "Files (System): 2 selected (2.5 KB) / 4 items",
        "multi-file selection must display formatted byte total in status bar"
    );

    harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/docs"]').click();
    await flushMicrotasks();
    harness.viewportHosts.left
        .querySelector('[data-sf-entry-path="/home/stefan/projects"]')
        .dispatchEvent({ button: 0, ctrlKey: true, type: "click" });
    await flushMicrotasks();
    assert.equal(
        statusHost.textContent,
        "Files (System): 2 selected / 4 items",
        "folder-only selection must omit byte totals from status bar"
    );

    // Normal unfiltered directory entry context menu must NOT show Open containing folder.
    harness.viewportHosts.left
        .querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]')
        .dispatchEvent({ clientX: 20, clientY: 20, type: "contextmenu" });
    await flushMicrotasks();
    const regularMenu = harness.contextMenus[harness.contextMenus.length - 1].items;
    assert.equal(
        regularMenu.some((item) => item.label === "Open containing folder"),
        false,
        "regular directory listing must omit Open containing folder"
    );

    // 2. Search result right-click shows Open containing folder, navigating to parent and focusing entry.
    documentObject.dispatchEvent({ key: "/", type: "keydown" });
    const searchInput = harness.viewportHosts.left.querySelector('[data-sf-search-input="left"]');
    assert.ok(searchInput);
    searchInput.value = "deep";
    searchInput.dispatchEvent({ type: "input" });
    await new Promise((resolve) => setTimeout(resolve, 110));

    const searchRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects/deep-report.md"]');
    assert.ok(searchRow);
    searchRow.dispatchEvent({ clientX: 30, clientY: 30, type: "contextmenu" });
    await flushMicrotasks();
    const searchOpenFolder = harness.contextMenus[harness.contextMenus.length - 1].items.find(
        (item) => item.label === "Open containing folder"
    );
    assert.ok(searchOpenFolder, "search result context menu must expose Open containing folder");
    searchOpenFolder.onSelect();
    await flushMicrotasks();
    assert.equal(harness.getTabsState().panes.left.tabs[0].title, "projects");
    assert.equal(
        harness.viewportHosts.left.querySelector(".sf-item-cursor")?.getAttribute("data-sf-entry-path"),
        "/home/stefan/projects/deep-report.md",
        "Open containing folder from search must focus the matched entry"
    );

    // 3. Recents entry right-click shows Open containing folder, navigating to parent and focusing entry.
    leftPanelHost.querySelector('[data-sf-view-kind="recents"]').click();
    await flushMicrotasks();
    const recentRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/docs/recent-guide.pdf"]');
    assert.ok(recentRow);
    recentRow.dispatchEvent({ clientX: 35, clientY: 35, type: "contextmenu" });
    await flushMicrotasks();
    const recentsOpenFolder = harness.contextMenus[harness.contextMenus.length - 1].items.find(
        (item) => item.label === "Open containing folder"
    );
    assert.ok(recentsOpenFolder, "Recents context menu must expose Open containing folder");
    recentsOpenFolder.onSelect();
    await flushMicrotasks();
    assert.equal(harness.getTabsState().panes.left.tabs[0].title, "docs");
    assert.equal(
        harness.viewportHosts.left.querySelector(".sf-item-cursor")?.getAttribute("data-sf-entry-path"),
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
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const paneBody = harness.viewportHosts.left.querySelector('[data-sf-pane-body="left"]');
    assert.ok(paneBody);
    const initialMounted = harness.viewportHosts.left.querySelectorAll("[data-sf-entry-path]");
    assert.ok(
        initialMounted.length > 0 && initialMounted.length < 80,
        `expected bounded virtualized subset (< 80 of 320), mounted ${initialMounted.length}`
    );
    assert.ok(harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/item-1.txt"]'));
    assert.equal(
        harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/item-320.txt"]'),
        null,
        "last item must not be mounted before scrolling"
    );
    assert.ok(harness.viewportHosts.left.querySelector("[data-sf-virtual-bottom]"));
    assert.equal(paneBody.listeners.get("scroll")?.size, 1, "virtualizer must register scroll listener");
    assert.equal(activeResizeObservers, 1, "exactly one active ResizeObserver must be bound while mounted");

    // Focus first item, then press End to scroll to the bottom and mount item-320.txt as selected and focused.
    harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/item-1.txt"]').click();
    await flushMicrotasks();
    documentObject.dispatchEvent({ key: "End", type: "keydown" });
    assert.ok(paneBody.scrollTop > 0, "End key must scroll virtualized pane container");
    const lastRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/item-320.txt"]');
    assert.ok(lastRow, "End key must mount item-320.txt into the virtualized slice");
    assert.equal(lastRow.classList.contains("sf-item-selected"), true);
    assert.equal(lastRow.classList.contains("sf-item-cursor"), true);
    assert.ok(harness.viewportHosts.left.querySelector("[data-sf-virtual-top]"));
    assert.equal(harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/item-1.txt"]'), null);
    const bottomMountedCount = harness.viewportHosts.left.querySelectorAll("[data-sf-entry-path]").length;
    assert.ok(bottomMountedCount > 0 && bottomMountedCount < 80);

    // Pressing Home scrolls back to the top and remounts item-1.txt.
    documentObject.dispatchEvent({ key: "Home", type: "keydown" });
    const firstRowAgain = harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/item-1.txt"]');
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
