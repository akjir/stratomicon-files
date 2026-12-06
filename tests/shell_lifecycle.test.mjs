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
