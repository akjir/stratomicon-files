// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { resolveExplorerDropTarget } from "../ui/file_browser_interactions.js";
import { VIEWPORT_ID } from "../ui/file_browser_model.js";
import { activate } from "../ui/stratomicon-files.js";
import { createMockPluginContext } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

function flushMicrotasks() {
    return new Promise((resolve) => setTimeout(resolve, 12));
}

function makeDeferred() {
    let resolveFn = () => {};
    let rejectFn = () => {};
    const promise = new Promise((resolve, reject) => {
        resolveFn = resolve;
        rejectFn = reject;
    });
    return { promise, reject: rejectFn, resolve: resolveFn };
}

function createSystemHarness(options = {}) {
    const entriesByDir = options.entriesByDir ?? new Map([
        [
            "/home/stefan",
            [
                {
                    childCount: 2,
                    extension: "",
                    isDir: true,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "inode/directory",
                    modifiedAtMs: 1_700_000_000_000,
                    name: "projects",
                    path: "/home/stefan/projects",
                    sizeBytes: 0,
                },
                {
                    childCount: null,
                    extension: "txt",
                    isDir: false,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "text/plain",
                    modifiedAtMs: 1_700_000_050_000,
                    name: "alpha.txt",
                    path: "/home/stefan/alpha.txt",
                    sizeBytes: 120,
                },
                {
                    childCount: null,
                    extension: "md",
                    isDir: false,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "text/markdown",
                    modifiedAtMs: 1_700_000_100_000,
                    name: "notes.md",
                    path: "/home/stefan/notes.md",
                    sizeBytes: 420,
                },
            ],
        ],
        [
            "/home/stefan/projects",
            [
                {
                    childCount: null,
                    extension: "txt",
                    isDir: false,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "text/plain",
                    modifiedAtMs: 1_700_000_020_000,
                    name: "zebra.txt",
                    path: "/home/stefan/projects/zebra.txt",
                    sizeBytes: 500,
                },
                {
                    childCount: null,
                    extension: "txt",
                    isDir: false,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "text/plain",
                    modifiedAtMs: 1_700_000_200_000,
                    name: "aardvark.txt",
                    path: "/home/stefan/projects/aardvark.txt",
                    sizeBytes: 50,
                },
            ],
        ],
    ]);

    const watchCalls = [];
    const unwatchCalls = [];
    const listDirCalls = [];
    const cancelJobCalls = [];
    const renameCalls = [];
    const trashCalls = [];
    const chmodCalls = [];
    const copyCalls = [];
    let watchSeq = 0;

    const places = options.places ?? [
        { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
        { icon: "folder", id: "docs", kind: "user_dir", label: "My Documents", path: "/home/stefan/Documents" },
        { icon: "hard-drive", id: "root", kind: "drive", label: "/", path: "/" },
    ];

    const trashItems = options.trashItems ?? [
        {
            deletedAtMs: 1_700_000_000_000,
            id: "trash-dir-1",
            isDir: true,
            name: "old-folder",
            originalPath: "/home/stefan/old-folder",
            sizeBytes: 0,
            trashPath: "/home/stefan/.local/share/Trash/files/old-folder",
        },
    ];

    const systemFs = {
        async cancelJob(jobId) {
            cancelJobCalls.push(jobId);
            return true;
        },
        async copyEntries(sources, targetDir, opts) {
            copyCalls.push({ opts, sources, targetDir });
            return {
                outcomes: sources.map((sourcePath) => ({
                    destinationPath: `${targetDir}/${sourcePath.split("/").pop()}`,
                    sourcePath,
                    status: "ok",
                })),
            };
        },
        async deletePermanently(paths) {
            return { outcomes: paths.map((sourcePath) => ({ sourcePath, status: "ok" })) };
        },
        async getCapabilities() {
            if (options.failGetCapabilities) {
                throw new Error("Simulated capabilities failure");
            }
            return {
                canChmod: options.canChmod ?? true,
                canCompress: true,
                canCopy: true,
                canDeleteNonNom: true,
                canMoveFolder: true,
                canOpenTerminal: true,
                canOpenWith: options.canOpenWith ?? true,
                canRecents: true,
                canReveal: true,
                canTrash: options.canTrash ?? true,
                canWatch: options.canWatch ?? true,
                canWrite: options.canWrite ?? true,
                homePath: "/home/stefan",
                pathSeparator: "/",
                platform: "linux",
                ...(options.capabilities ?? {}),
            };
        },
        async listDirectory(dirPath, listOptions) {
            listDirCalls.push({ dirPath, listOptions });
            if (options.listDirectoryHook) {
                return await options.listDirectoryHook(dirPath, listOptions);
            }
            if (!entriesByDir.has(dirPath)) {
                throw new Error(`Directory not found: ${dirPath}`);
            }
            return {
                entries: [...(entriesByDir.get(dirPath) ?? [])],
                parentPath: dirPath === "/" ? null : dirPath.slice(0, dirPath.lastIndexOf("/")) || "/",
                path: dirPath,
                truncated: false,
            };
        },
        async listOpenWithApps(filePath) {
            if (options.listOpenWithAppsHook) {
                return await options.listOpenWithAppsHook(filePath);
            }
            return [
                { command: "code", id: "code.desktop", isDefault: true, name: "VS Code" },
                { command: "gedit", id: "gedit.desktop", isDefault: false, name: "Text Editor" },
            ];
        },
        async listPlaces() {
            return [...places];
        },
        async listRecents() {
            return [];
        },
        async listTrash() {
            return [...trashItems];
        },
        async moveEntries(sources, targetDir) {
            return {
                outcomes: sources.map((sourcePath) => ({
                    destinationPath: `${targetDir}/${sourcePath.split("/").pop()}`,
                    sourcePath,
                    status: "ok",
                })),
            };
        },
        async openWithApp() {
            return true;
        },
        async renameEntry(oldPath, newPath) {
            renameCalls.push({ newPath, oldPath });
            return { newPath, oldPath };
        },
        async restoreTrashEntries(ids) {
            return { outcomes: ids.map((id) => ({ sourcePath: id, status: "ok" })) };
        },
        async searchDirectory(rootPath, query, opts) {
            if (options.searchDirectoryHook) {
                return await options.searchDirectoryHook(rootPath, query, opts);
            }
            return [];
        },
        async setExecutable(filePath, executable) {
            chmodCalls.push({ executable, filePath });
            return true;
        },
        async statPath(targetPath) {
            for (const entries of entriesByDir.values()) {
                const match = entries.find((item) => item.path === targetPath);
                if (match) {
                    return match;
                }
            }
            return null;
        },
        async trashEntries(paths) {
            trashCalls.push([...paths]);
            return { outcomes: paths.map((sourcePath) => ({ sourcePath, status: "ok" })) };
        },
        async unwatchDirectory(watchId) {
            unwatchCalls.push(watchId);
            if (options.unwatchHook) {
                await options.unwatchHook(watchId);
            }
            return true;
        },
        async watchDirectory(dirPath) {
            watchSeq += 1;
            const watchId = `watch-${watchSeq}`;
            watchCalls.push({ dirPath, watchId });
            if (options.watchHook) {
                return await options.watchHook(dirPath, watchId);
            }
            return watchId;
        },
    };

    const harness = createMockPluginContext({
        initialConfig: options.initialConfig ?? {},
        systemFs,
    });
    return {
        cancelJobCalls,
        chmodCalls,
        copyCalls,
        entriesByDir,
        harness,
        listDirCalls,
        places,
        renameCalls,
        systemFs,
        trashCalls,
        unwatchCalls,
        watchCalls,
    };
}

test("activate rolls back Shell contributions, event listeners, and shortcut listeners if initialize rejects", async () => {
    const { harness } = createSystemHarness({ capabilities: { platform: "" } });
    harness.context.shell.getPlatformCapabilities = () => {
        throw new Error("Simulated capabilities failure");
    };
    await assert.rejects(() => activate(harness.context), /Simulated capabilities failure/);

    assert.equal(harness.registered.viewports.length, 0, "viewport registration must be disposed on init failure");
    assert.equal(harness.registered.ribbonActions.length, 0, "ribbon registration must be disposed on init failure");
    assert.equal(harness.registered.leftViews.length, 0, "left panel must be disposed on init failure");
    assert.equal(harness.registered.rightViews.length, 0, "right panel must be disposed on init failure");
    assert.equal(harness.registered.statusItems.length, 0, "status item must be disposed on init failure");
    assert.equal(harness.registered.settingsSections.length, 0, "settings section must be disposed on init failure");
    const docKeyListeners = harness.context.documentObject.listeners.get("keydown")?.size ?? 0;
    assert.equal(docKeyListeners, 0, "document keydown shortcut listener must be removed on init failure");
});

test("core:vault:closed preserves System-FS views and cleanly resets Vault state including in-flight refreshes", async () => {
    // 1. System-FS mode must ignore core:vault:closed completely.
    const sys = createSystemHarness();
    const sysHandle = await activate(sys.harness.context);
    sys.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();
    assert.ok(sys.harness.viewportHosts.left.textContent.includes("alpha.txt"));

    sys.harness.emitEvent("core:vault:closed", {});
    await flushMicrotasks();
    assert.ok(
        sys.harness.viewportHosts.left.textContent.includes("alpha.txt"),
        "closing a Stratomicon vault must not wipe desktop System-FS directory entries"
    );
    sysHandle.dispose();

    // 2. Vault mode must clear selection, cancel in-flight refreshes, and reset tabs on vault close/open.
    const vaultHarness = createMockPluginContext({
        files: [
            { documentId: "doc-1", fileName: "one.md", relativePath: "sub/one.md", sizeBytes: 10 },
            { documentId: "doc-2", fileName: "root.md", relativePath: "root.md", sizeBytes: 20 },
        ],
        folders: ["sub"],
    });
    const statusHost = vaultHarness.context.documentObject.createElement("div");
    const handle = await activate(vaultHarness.context);
    vaultHarness.registered.statusItems[0].mount(statusHost);
    vaultHarness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const rootRow = vaultHarness.viewportHosts.left.querySelector('[data-sf-entry-path="root.md"]');
    rootRow.click();
    await flushMicrotasks();
    assert.ok(statusHost.textContent.includes("1 selected"));

    const slowListing = makeDeferred();
    const originalListVaultFiles = vaultHarness.context.transport.listVaultFiles;
    let interceptOnce = true;
    vaultHarness.context.transport.listVaultFiles = async () => {
        if (interceptOnce) {
            interceptOnce = false;
            return await slowListing.promise;
        }
        return await originalListVaultFiles();
    };

    const subRow = vaultHarness.viewportHosts.left.querySelector('[data-sf-entry-path="sub"]');
    subRow.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();

    vaultHarness.emitEvent("core:vault:closed", {});
    slowListing.resolve([
        { documentId: "doc-1", fileName: "one.md", relativePath: "sub/one.md", sizeBytes: 10 },
    ]);
    await flushMicrotasks();

    assert.equal(
        vaultHarness.viewportHosts.left.querySelectorAll("[data-sf-entry-path]").length,
        0,
        "in-flight refresh started before vault close must not repopulate closed vault rows"
    );
    assert.equal(
        statusHost.textContent,
        "Files (Vault): 0 items",
        "status badge must clear selection count when vault closes"
    );

    vaultHarness.context.transport.listVaultFiles = async () => [
        { documentId: "doc-new", fileName: "fresh.md", relativePath: "fresh.md", sizeBytes: 42 },
    ];
    vaultHarness.context.transport.listFolders = async () => [];
    vaultHarness.emitEvent("vault:opened", { vaultPath: "/vault-two" });
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.ok(
        vaultHarness.viewportHosts.left.textContent.includes("fresh.md"),
        "switching vaults must reset tabs to the new vault root"
    );

    handle.dispose();
});

test("failed navigation rolls back tab location, breadcrumbs, and rows; watch and split races stay clean", async () => {
    const unwatchGate = makeDeferred();
    let holdUnwatch = false;
    const sys = createSystemHarness({
        async unwatchHook() {
            if (holdUnwatch) {
                holdUnwatch = false;
                await unwatchGate.promise;
            }
        },
    });
    const handle = await activate(sys.harness.context);
    sys.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // 1. Navigate to missing folder via Ctrl+L -> must roll back to /home/stefan and keep UI consistent.
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const addressInput = sys.harness.viewportHosts.left.querySelector('[data-sf-address-input="left"]');
    addressInput.value = "/home/stefan/does-not-exist";
    addressInput.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();

    assert.ok(
        sys.harness.viewportHosts.left.textContent.includes("alpha.txt"),
        "failed navigation must keep previous folder entries visible"
    );
    const crumbs = [...sys.harness.viewportHosts.left.querySelectorAll("[data-sf-crumb-path]")].map((el) =>
        el.getAttribute("data-sf-crumb-path")
    );
    assert.deepEqual(crumbs, ["/home/stefan"], "breadcrumbs must roll back to previous directory on fetch error");

    // Verify workspace location truly rolled back by pressing Backspace (parent of /home/stefan is /home, NOT /home/stefan).
    // Even simpler: re-opening Ctrl+L must prefill /home/stefan (NOT /home/stefan/does-not-exist).
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    assert.equal(
        addressInput.value,
        "/home/stefan",
        "rolled-back tab.location must remain /home/stefan after failed navigation"
    );
    addressInput.dispatchEvent({ key: "Escape", type: "keydown" });

    // 2. Navigate away while unwatchDirectory is pending -> stale epoch must NOT call watchDirectory for superseded path.
    const watchCountBefore = sys.watchCalls.length;
    holdUnwatch = true;
    const projectsRow = sys.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    projectsRow.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();

    sys.harness.context.documentObject.dispatchEvent({ altKey: true, key: "Home", type: "keydown" });
    unwatchGate.resolve();
    await flushMicrotasks();
    await flushMicrotasks();

    const watchedProjects = sys.watchCalls
        .slice(watchCountBefore)
        .filter((call) => call.dirPath === "/home/stefan/projects");
    assert.equal(
        watchedProjects.length,
        0,
        "superseded epoch must not call watchDirectory after unwatchDirectory resolves"
    );

    // 3. Opening split when host declines setViewportSplit rolls back split state cleanly.
    const originalSetSplit = sys.harness.context.shell.setViewportSplit;
    sys.harness.context.shell.setViewportSplit = () => false;
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "\\", type: "keydown" });
    await flushMicrotasks();
    assert.equal(sys.harness.context.shell.isViewportSplit(), false);
    assert.equal(sys.harness.viewportHosts.right.childNodes.length, 0);
    // Pressing Ctrl+\ again after restoring setViewportSplit must actually open split (proving state rolled back!).
    sys.harness.context.shell.setViewportSplit = originalSetSplit;
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "\\", type: "keydown" });
    await flushMicrotasks();
    assert.equal(
        sys.harness.context.shell.isViewportSplit(),
        true,
        "declined split must have rolled back internal split state so next toggle opens split"
    );

    // 4. dispose() cancels both panes' watches concurrently.
    const unwatchesBeforeDispose = sys.unwatchCalls.length;
    handle.dispose();
    await flushMicrotasks();
    assert.ok(
        sys.unwatchCalls.length >= unwatchesBeforeDispose + 2,
        "dispose must unwatch both left and right panes"
    );
});

test("startSplit opens once without re-opening after manual close, and background core events defer while inactive", async () => {
    const sys = createSystemHarness({
        initialConfig: { start_split: true },
    });
    const handle = await activate(sys.harness.context);
    sys.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();
    assert.equal(sys.harness.context.shell.isViewportSplit(), true, "start_split opens dual-pane on first entry");

    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "\\", type: "keydown" });
    await flushMicrotasks();
    assert.equal(sys.harness.context.shell.isViewportSplit(), false);

    sys.harness.context.shell.activateViewport("app-base:nom-workspace");
    await flushMicrotasks();

    const listCallsWhileInactiveBefore = sys.listDirCalls.length;
    sys.harness.emitEvent("core:document:updated", {});
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.equal(
        sys.listDirCalls.length,
        listCallsWhileInactiveBefore,
        "background core:* events must not run directory RPCs while plugin viewport is inactive"
    );

    sys.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();
    assert.equal(
        sys.harness.context.shell.isViewportSplit(),
        false,
        "manual split close must stay respected across viewport switches"
    );
    assert.ok(
        sys.listDirCalls.length > listCallsWhileInactiveBefore,
        "deferred dirty state must refresh when viewport becomes active again"
    );

    handle.dispose();
});

test("expanded inline tree children re-sort on sort change and do not load subtrees in grid/columns view", async () => {
    const sys = createSystemHarness();
    const handle = await activate(sys.harness.context);
    sys.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const expandBtn = sys.harness.viewportHosts.left.querySelector('[data-sf-expand-dir="/home/stefan/projects"]');
    assert.ok(expandBtn);
    expandBtn.click();
    await flushMicrotasks();

    const getChildOrder = () =>
        [...sys.harness.viewportHosts.left.querySelectorAll("[data-sf-entry-path]")]
            .map((el) => el.getAttribute("data-sf-entry-path"))
            .filter((p) => p.startsWith("/home/stefan/projects/"));

    assert.deepEqual(getChildOrder(), [
        "/home/stefan/projects/aardvark.txt",
        "/home/stefan/projects/zebra.txt",
    ]);

    const settingsHost = sys.harness.context.documentObject.createElement("div");
    sys.harness.registered.settingsSections[0].mount(settingsHost);
    const sortSelect = settingsHost.querySelector("[data-sf-settings-sort]");
    sortSelect.value = "size";
    sortSelect.dispatchEvent({ type: "change" });
    await flushMicrotasks();

    assert.deepEqual(
        getChildOrder(),
        ["/home/stefan/projects/zebra.txt", "/home/stefan/projects/aardvark.txt"],
        "expanded inline subtree children must re-sort immediately when sort field changes"
    );

    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "2", type: "keydown" });
    await flushMicrotasks();
    const callsBeforeGridRefresh = sys.listDirCalls.length;
    sys.harness.emitEvent("core:resync", {});
    await new Promise((resolve) => setTimeout(resolve, 90));
    const subtreeCallsInGrid = sys.listDirCalls
        .slice(callsBeforeGridRefresh)
        .filter((call) => call.dirPath === "/home/stefan/projects");
    assert.equal(subtreeCallsInGrid.length, 0, "grid view must skip loading unused expanded subtrees");

    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "1", type: "keydown" });
    await flushMicrotasks();
    sys.harness.context.documentObject.dispatchEvent({ key: "/", type: "keydown" });
    const searchInput = sys.harness.viewportHosts.left.querySelector('[data-sf-search-input="left"]');
    searchInput.value = "   ";
    searchInput.dispatchEvent({ type: "input" });
    await new Promise((resolve) => setTimeout(resolve, 110));
    assert.ok(
        sys.harness.viewportHosts.left.querySelector('[data-sf-expand-dir="/home/stefan/projects"]'),
        "whitespace-only search query must keep tree chevrons visible"
    );

    handle.dispose();
});

test("shortcut guards protect focused buttons, selects, and Trash pinning; address blur cancels cleanly", async () => {
    const sys = createSystemHarness();
    const handle = await activate(sys.harness.context);
    const leftPanelHost = sys.harness.context.documentObject.createElement("div");
    sys.harness.registered.leftViews[0].mount(leftPanelHost);
    sys.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const alphaRow = sys.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    alphaRow.click();
    await flushMicrotasks();

    const focusBtn = sys.harness.viewportHosts.left.querySelector("button");
    assert.ok(focusBtn);
    let enterPrevented = false;
    sys.harness.context.documentObject.dispatchEvent({
        key: "Enter",
        preventDefault() {
            enterPrevented = true;
        },
        target: focusBtn,
        type: "keydown",
    });
    assert.equal(enterPrevented, false, "Enter on a focused button must not be intercepted");

    let spacePrevented = false;
    sys.harness.context.documentObject.dispatchEvent({
        key: " ",
        preventDefault() {
            spacePrevented = true;
        },
        target: focusBtn,
        type: "keydown",
    });
    assert.equal(spacePrevented, false, "Space on a focused button must not be intercepted");

    const externalSelect = sys.harness.context.documentObject.createElement("select");
    sys.harness.context.documentObject.dispatchEvent({
        key: "Escape",
        target: externalSelect,
        type: "keydown",
    });
    assert.equal(
        sys.harness.viewportHosts.left.querySelectorAll(".sf-item-selected").length,
        1,
        "Escape inside unrelated select must not clear pane selection"
    );

    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const addressInput = sys.harness.viewportHosts.left.querySelector('[data-sf-address-input="left"]');
    const rowNodeBeforeBlur = sys.harness.viewportHosts.left.querySelector(
        '[data-sf-entry-path="/home/stefan/alpha.txt"]'
    );
    const statusCountBeforeBlur = sys.harness.statusHistory.length;
    addressInput.value = "/invalid/partial";
    addressInput.dispatchEvent({ type: "blur" });
    assert.equal(addressInput.hidden, true, "blur must hide address input");
    assert.equal(
        sys.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]'),
        rowNodeBeforeBlur,
        "address blur must not detach file row DOM nodes before click fires"
    );
    assert.equal(
        sys.harness.statusHistory.length,
        statusCountBeforeBlur,
        "address blur must cancel without toasting an error"
    );

    leftPanelHost.querySelector('[data-sf-view-kind="trash"]').click();
    await flushMicrotasks();
    const trashedFolderRow = sys.harness.viewportHosts.left.querySelector(
        '[data-sf-entry-path="/home/stefan/.local/share/Trash/files/old-folder"]'
    );
    trashedFolderRow.click();
    await flushMicrotasks();
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "p", type: "keydown" });
    await flushMicrotasks();
    assert.equal(
        sys.harness.configStore.has("pinned_paths"),
        false,
        "Ctrl+P must not pin a trashed folder from Trash view"
    );

    handle.dispose();
});

test("marquee selection snapshots additive base selection, cleans up listeners, and cancels on Escape", async () => {
    const sys = createSystemHarness();
    const handle = await activate(sys.harness.context);
    sys.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const body = sys.harness.viewportHosts.left.querySelector(".sf-pane-body");
    const contentHost = sys.harness.viewportHosts.left.querySelector(".sf-content-host");
    const marqueeBox = sys.harness.viewportHosts.left.querySelector(".sf-marquee-box");
    body._rect = { bottom: 300, height: 300, left: 0, right: 400, top: 0, width: 400 };

    const projRow = sys.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    const alphaRow = sys.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    const notesRow = sys.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/notes.md"]');
    projRow._rect = { bottom: 40, height: 30, left: 10, right: 380, top: 10, width: 370 };
    alphaRow._rect = { bottom: 80, height: 30, left: 10, right: 380, top: 50, width: 370 };
    notesRow._rect = { bottom: 120, height: 30, left: 10, right: 380, top: 90, width: 370 };

    projRow.click();
    await flushMicrotasks();

    contentHost.dispatchEvent({
        button: 0,
        clientX: 20,
        clientY: 45,
        ctrlKey: true,
        pointerId: 7,
        type: "pointerdown",
    });
    sys.harness.context.documentObject.dispatchEvent({
        clientX: 120,
        clientY: 110,
        pointerId: 7,
        type: "pointermove",
    });
    assert.equal(marqueeBox.hidden, false);
    assert.deepEqual(
        [...sys.harness.viewportHosts.left.querySelectorAll(".sf-item-selected")].map((el) =>
            el.getAttribute("data-sf-entry-path")
        ),
        ["/home/stefan/projects", "/home/stefan/alpha.txt", "/home/stefan/notes.md"]
    );

    sys.harness.context.documentObject.dispatchEvent({
        clientX: 120,
        clientY: 70,
        pointerId: 7,
        type: "pointermove",
    });
    assert.deepEqual(
        [...sys.harness.viewportHosts.left.querySelectorAll(".sf-item-selected")].map((el) =>
            el.getAttribute("data-sf-entry-path")
        ),
        ["/home/stefan/projects", "/home/stefan/alpha.txt"],
        "shrinking an additive marquee must deselect items no longer inside the box while preserving initial selection"
    );

    sys.harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(marqueeBox.hidden, true);
    assert.equal(sys.harness.context.documentObject.listeners.get("pointermove")?.size ?? 0, 0);

    handle.dispose();
});

test("async entry context menu race, place rename basename/pinned sync, Columns context menu, and external drop guards", async () => {
    const appsGate = makeDeferred();
    const sys = createSystemHarness({
        initialConfig: { pinned_paths: ["/home/stefan/Documents"] },
        async listOpenWithAppsHook(filePath) {
            if (filePath.endsWith("alpha.txt")) {
                return await appsGate.promise;
            }
            return [];
        },
    });
    const leftPanelHost = sys.harness.context.documentObject.createElement("div");
    const handle = await activate(sys.harness.context);
    sys.harness.registered.leftViews[0].mount(leftPanelHost);
    sys.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const alphaRow = sys.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    const projRow = sys.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    alphaRow.dispatchEvent({ clientX: 10, clientY: 10, type: "contextmenu" });
    projRow.dispatchEvent({ clientX: 20, clientY: 20, type: "contextmenu" });
    const menuCountAfterSyncFolder = sys.harness.contextMenus.length;

    appsGate.resolve([{ command: "code", id: "code.desktop", isDefault: true, name: "VS Code" }]);
    await flushMicrotasks();
    assert.equal(
        sys.harness.contextMenus.length,
        menuCountAfterSyncFolder,
        "stale async file menu must not pop open over a newer synchronous folder context menu"
    );

    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "3", type: "keydown" });
    await flushMicrotasks();
    const colsInspector = sys.harness.viewportHosts.left.querySelector("[data-sf-columns-inspector]");
    assert.ok(colsInspector);
    const menusBeforeInspectorRightClick = sys.harness.contextMenus.length;
    colsInspector.dispatchEvent({ clientX: 50, clientY: 50, type: "contextmenu" });
    assert.equal(
        sys.harness.contextMenus.length,
        menusBeforeInspectorRightClick,
        "contextmenu inside Columns details inspector must not open empty-folder menu"
    );

    const docsPlaceBtn = leftPanelHost.querySelector('[data-sf-place-path="/home/stefan/Documents"]');
    assert.ok(docsPlaceBtn);
    docsPlaceBtn.dispatchEvent({ clientX: 15, clientY: 15, type: "contextmenu" });
    const placeMenu = sys.harness.contextMenus[sys.harness.contextMenus.length - 1].items;
    const renamePlaceItem = placeMenu.find((item) => item.label === "Rename...");
    assert.ok(renamePlaceItem);
    let promptedDefault = null;
    sys.harness.context.shell.showPrompt = async (spec) => {
        promptedDefault = spec.defaultValue;
        return "Archive";
    };
    renamePlaceItem.onSelect();
    await flushMicrotasks();
    assert.equal(promptedDefault, "Documents", "place rename must prefill actual directory basename, not label");
    assert.equal(sys.renameCalls[0].oldPath, "/home/stefan/Documents");
    assert.equal(sys.renameCalls[0].newPath, "Archive");
    assert.deepEqual(
        sys.harness.configStore.get("pinned_paths"),
        ["/home/stefan/Archive"],
        "renaming a pinned place must update pinned_paths"
    );

    sys.harness.setModalOpen(true);
    sys.harness.triggerExternalFileDrop({
        clientX: 10,
        clientY: 10,
        paneId: "left",
        paths: ["/tmp/external.txt"],
    });
    await flushMicrotasks();
    assert.equal(sys.copyCalls.length, 0, "external OS drop must be ignored while modal is open");
    sys.harness.setModalOpen(false);

    handle.dispose();
});

test("resolveExplorerDropTarget ignores 0x0 hidden rects, omits body scrollContainer on breadcrumbs, and gates Vault folder drags", () => {
    const mock = createMockPluginContext();
    const doc = mock.context.documentObject;

    const root = doc.createElement("div");
    const breadcrumbs = doc.createElement("div");
    const hiddenCrumb = doc.createElement("button");
    hiddenCrumb.setAttribute("data-sf-drop-dir", "/home/stefan");
    hiddenCrumb._rect = { bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0 };
    const visibleCrumb = doc.createElement("button");
    visibleCrumb.setAttribute("data-sf-drop-dir", "/home");
    visibleCrumb._rect = { bottom: 24, height: 24, left: 10, right: 90, top: 0, width: 80 };
    breadcrumbs.append(hiddenCrumb, visibleCrumb);

    const body = doc.createElement("div");
    body._rect = { bottom: 300, height: 270, left: 0, right: 400, top: 30, width: 400 };
    root._rect = { bottom: 300, height: 300, left: 0, right: 400, top: 0, width: 400 };
    root.append(breadcrumbs, body);

    const state = {
        capabilities: {
            canCopy: true,
            canMoveFolder: true,
            canTrash: true,
            canWrite: true,
            mode: "system",
            pathSeparator: "/",
        },
        leftRefs: null,
        panes: {
            left: {
                refs: { body, contentHost: body, root },
                visibleRows: [
                    { entry: { isDir: true, path: "/home/stefan/docs" } },
                ],
            },
            right: { refs: null, visibleRows: [] },
        },
        ui: STRATOMICON_UI,
        workspace: {
            panes: {
                left: {
                    activeTabId: "t1",
                    tabs: [
                        {
                            id: "t1",
                            location: {
                                data: { path: "/home/stefan" },
                                icon: null,
                                key: "/home/stefan",
                                kind: "directory",
                                title: "Home",
                                tooltip: "/home/stefan",
                            },
                        },
                    ],
                },
                right: { activeTabId: null, tabs: [] },
            },
            split: false,
        },
    };
    const session = { items: ["/home/stefan/docs"], mode: "move", sourceZone: "left" };

    assert.equal(resolveExplorerDropTarget(state, 0, 0, session), null);

    const crumbTarget = resolveExplorerDropTarget(state, 30, 12, session);
    assert.ok(crumbTarget);
    assert.equal(crumbTarget.target.path, "/home");
    assert.equal(crumbTarget.scrollContainer, null, "breadcrumb target above body must not auto-scroll body");

    state.capabilities.mode = "vault";
    state.capabilities.canMoveFolder = false;
    state.panes.left.visibleRows = [{ entry: { isDir: true, path: "docs" } }];
    visibleCrumb.setAttribute("data-sf-drop-dir", "");
    assert.equal(
        resolveExplorerDropTarget(state, 30, 12, { items: ["docs"], mode: "copy", sourceZone: "left" }),
        null,
        "Vault copy drag containing a folder must not advertise directory drop target"
    );
    assert.equal(
        resolveExplorerDropTarget(state, 30, 12, { items: ["docs"], mode: "move", sourceZone: "left" }),
        null,
        "Vault move drag containing a folder without canMoveFolder must not advertise directory drop target"
    );
});

test("tab context menus, split/tab handlers, viewport:split-changed focus, and out-of-order remount cleanup work cleanly", async () => {
    const sys = createSystemHarness();
    const handle = await activate(sys.harness.context);
    const leftPanelHost = sys.harness.context.documentObject.createElement("div");
    const rightPanelHost = sys.harness.context.documentObject.createElement("div");
    const statusHost = sys.harness.context.documentObject.createElement("div");
    const firstLeftCleanup = sys.harness.registered.leftViews[0].mount(leftPanelHost);
    sys.harness.registered.rightViews[0].mount(rightPanelHost);
    sys.harness.registered.statusItems[0].mount(statusHost);
    sys.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // 1. Out-of-order remount: mounting replacement Left Panel then invoking old cleanup must NOT wipe new mount.
    const secondLeftHost = sys.harness.context.documentObject.createElement("div");
    const secondLeftCleanup = sys.harness.registered.leftViews[0].mount(secondLeftHost);
    firstLeftCleanup();
    assert.ok(secondLeftHost.textContent.includes("Home"), "stale unmount callback must not clobber active panel mount");

    // 2. Open a second tab via Ctrl+T, navigate it, open tab context menu, test Close other tabs & Split right.
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "t", type: "keydown" });
    await flushMicrotasks();
    let tabsState = sys.harness.getTabsState();
    assert.equal(tabsState.panes.left.tabs.length, 2);
    const firstTabId = tabsState.panes.left.tabs[0].id;
    const secondTabId = tabsState.panes.left.tabs[1].id;

    // Activate first tab via Shell callback.
    tabsState.onActivate("left", firstTabId);
    await flushMicrotasks();
    assert.equal(sys.harness.getTabsState().panes.left.activeTabId, firstTabId);

    // Tab context menu calls preventDefault() and exposes Split right + Close other tabs.
    let prevented = false;
    tabsState.onContextMenu("left", secondTabId, {
        clientX: 40,
        clientY: 10,
        preventDefault() {
            prevented = true;
        },
    });
    assert.equal(prevented, true, "openTabContextMenu must call event.preventDefault()");
    const tabMenu = sys.harness.contextMenus[sys.harness.contextMenus.length - 1].items;
    const splitRightItem = tabMenu.find((item) => item.label === "Split right");
    assert.ok(splitRightItem);
    splitRightItem.onSelect();
    await flushMicrotasks();
    assert.equal(sys.harness.context.shell.isViewportSplit(), true);

    // Move firstTabId from left to right pane via tab menu, then close split pane from right.
    tabsState = sys.harness.getTabsState();
    tabsState.onContextMenu("left", firstTabId, { clientX: 40, clientY: 10, preventDefault() {} });
    const moveRightItem = sys.harness.contextMenus[sys.harness.contextMenus.length - 1].items.find(
        (item) => item.label === "Move to right pane"
    );
    assert.ok(moveRightItem);
    moveRightItem.onSelect();
    await flushMicrotasks();
    assert.equal(sys.harness.getTabsState().panes.right.tabs.length, 2);

    // Close other tabs in right pane.
    const keptRightId = sys.harness.getTabsState().panes.right.tabs[0].id;
    sys.harness.getTabsState().onContextMenu("right", keptRightId, { clientX: 50, clientY: 10, preventDefault() {} });
    const closeOthersItem = sys.harness.contextMenus[sys.harness.contextMenus.length - 1].items.find(
        (item) => item.label === "Close other tabs"
    );
    assert.ok(closeOthersItem);
    closeOthersItem.onSelect();
    await flushMicrotasks();
    assert.equal(sys.harness.getTabsState().panes.right.tabs.length, 1);

    // Close right pane via Close pane menu item.
    sys.harness.getTabsState().onContextMenu("right", keptRightId, { clientX: 50, clientY: 10, preventDefault() {} });
    const closePaneItem = sys.harness.contextMenus[sys.harness.contextMenus.length - 1].items.find(
        (item) => item.label === "Close pane"
    );
    assert.ok(closePaneItem);
    closePaneItem.onSelect();
    await flushMicrotasks();
    assert.equal(sys.harness.context.shell.isViewportSplit(), false);

    // 3. viewport:split-changed with focusedPaneId: "right" honors focus, then split: false collapses cleanly.
    sys.harness.emitEvent("viewport:split-changed", { focusedPaneId: "right", split: true });
    await flushMicrotasks();
    assert.equal(sys.harness.viewportHosts.left.querySelector(".sf-pane")?.classList.contains("sf-pane-focused"), false);
    sys.harness.emitEvent("viewport:focus-changed", { paneId: "left" });
    assert.equal(sys.harness.viewportHosts.left.querySelector(".sf-pane")?.classList.contains("sf-pane-focused"), true);
    sys.harness.emitEvent("viewport:split-changed", { split: false });
    await flushMicrotasks();

    // 4. Close tab via Ctrl+W when 2 tabs exist.
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "t", type: "keydown" });
    await flushMicrotasks();
    assert.equal(sys.harness.getTabsState().panes.left.tabs.length, 2);
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "w", type: "keydown" });
    await flushMicrotasks();
    assert.equal(sys.harness.getTabsState().panes.left.tabs.length, 1);

    secondLeftCleanup();
    handle.dispose();
});

test("place Trash/Hide, Settings controls, executable toggle, Trash restore, history rollback, and watch events", async () => {
    const sys = createSystemHarness({
        initialConfig: { pinned_paths: ["/home/stefan/Documents"] },
    });
    const handle = await activate(sys.harness.context);
    const leftPanelHost = sys.harness.context.documentObject.createElement("div");
    const settingsHost = sys.harness.context.documentObject.createElement("div");
    sys.harness.registered.leftViews[0].mount(leftPanelHost);
    sys.harness.registered.settingsSections[0].mount(settingsHost);
    sys.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // Select alpha.txt in left pane, then Trash pinned sidebar place -> selection stays intact and pin is pruned.
    const alphaRow = sys.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    alphaRow.click();
    await flushMicrotasks();

    const docsPlaceBtn = leftPanelHost.querySelector('[data-sf-place-path="/home/stefan/Documents"]');
    docsPlaceBtn.dispatchEvent({ clientX: 15, clientY: 15, type: "contextmenu" });
    const trashPlaceItem = sys.harness.contextMenus[sys.harness.contextMenus.length - 1].items.find(
        (item) => item.label === "Trash"
    );
    assert.ok(trashPlaceItem);
    trashPlaceItem.onSelect();
    await flushMicrotasks();
    assert.deepEqual(sys.trashCalls[0], ["/home/stefan/Documents"]);
    assert.equal(
        sys.harness.configStore.has("pinned_paths"),
        false,
        "trashing a pinned place must prune pinned_paths"
    );
    assert.equal(
        sys.harness.viewportHosts.left.querySelectorAll(".sf-item-selected").length,
        1,
        "trashing a sidebar place must preserve focused pane selection"
    );

    // Hide place via context menu, then restore via Settings reset button.
    const docsPlaceBtnAgain = leftPanelHost.querySelector('[data-sf-place-path="/home/stefan/Documents"]');
    if (docsPlaceBtnAgain) {
        docsPlaceBtnAgain.dispatchEvent({ clientX: 15, clientY: 15, type: "contextmenu" });
        const hideItem = sys.harness.contextMenus[sys.harness.contextMenus.length - 1].items.find(
            (item) => item.label === "Hide"
        );
        hideItem?.onSelect();
        await flushMicrotasks();
        assert.deepEqual(sys.harness.configStore.get("hidden_places"), ["/home/stefan/Documents"]);
        const resetBtn = settingsHost.querySelector("[data-sf-settings-reset-places]");
        resetBtn.click();
        await flushMicrotasks();
        assert.equal(sys.harness.configStore.has("hidden_places"), false);
    }

    // Exercise Settings controls: viewMode, foldersFirst, hidden, startSplit (STRAT-UIKIT role="switch" toggles).
    const viewSelect = settingsHost.querySelector("[data-sf-settings-view]");
    assert.equal(viewSelect.classList.contains("skit-select"), true);
    viewSelect.value = "grid";
    viewSelect.dispatchEvent({ type: "change" });
    const foldersToggle = settingsHost.querySelector("[data-sf-settings-folders-first]");
    assert.equal(foldersToggle.getAttribute("role"), "switch");
    assert.equal(foldersToggle.getAttribute("aria-checked"), "true");
    foldersToggle.click();
    assert.equal(foldersToggle.getAttribute("aria-checked"), "false");
    const hiddenToggle = settingsHost.querySelector("[data-sf-settings-hidden]");
    assert.equal(hiddenToggle.getAttribute("role"), "switch");
    assert.equal(hiddenToggle.getAttribute("aria-checked"), "false");
    hiddenToggle.click();
    assert.equal(hiddenToggle.getAttribute("aria-checked"), "true");
    const startSplitToggle = settingsHost.querySelector("[data-sf-settings-split]");
    assert.equal(startSplitToggle.getAttribute("role"), "switch");
    assert.equal(startSplitToggle.getAttribute("aria-checked"), "false");
    startSplitToggle.click();
    assert.equal(startSplitToggle.getAttribute("aria-checked"), "true");
    await flushMicrotasks();
    assert.equal(sys.harness.configStore.get("view_mode"), "grid");
    assert.equal(sys.harness.configStore.get("folders_first"), false);
    assert.equal(sys.harness.configStore.get("show_hidden"), true);
    assert.equal(sys.harness.configStore.get("start_split"), true);

    // Toggle executable via file context menu on Linux.
    const alphaTile = sys.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    alphaTile.dispatchEvent({ clientX: 25, clientY: 25, type: "contextmenu" });
    await flushMicrotasks();
    const execItem = sys.harness.contextMenus[sys.harness.contextMenus.length - 1].items.find(
        (item) => item.label === "Make executable"
    );
    assert.ok(execItem);
    execItem.onSelect();
    await flushMicrotasks();
    assert.deepEqual(sys.chmodCalls[0], { executable: true, filePath: "/home/stefan/alpha.txt" });

    // Trailing-slash address bar submit matches normalized current path without reloading.
    const listCountBeforeAddress = sys.listDirCalls.length;
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const addressInput = sys.harness.viewportHosts.left.querySelector('[data-sf-address-input="left"]');
    addressInput.value = "/home/stefan/";
    addressInput.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    assert.equal(
        sys.listDirCalls.length,
        listCountBeforeAddress,
        "normalized trailing-slash address submit must be a no-op"
    );

    // Targeted core:fs:changed watch event refreshes the matching watched pane.
    const activeWatchId = sys.watchCalls[sys.watchCalls.length - 1].watchId;
    const listCountBeforeFsEvent = sys.listDirCalls.length;
    sys.harness.emitEvent("core:fs:changed", { event: { watchId: activeWatchId } });
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.ok(sys.listDirCalls.length > listCountBeforeFsEvent, "matching watchId must trigger targeted pane refresh");

    // Ctrl+A, Ctrl+Space, Ctrl+H, and Trash Restore via context menu.
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "a", type: "keydown" });
    assert.equal(sys.harness.viewportHosts.left.querySelectorAll(".sf-item-selected").length, 3);
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: " ", type: "keydown" });
    assert.equal(sys.harness.viewportHosts.left.querySelectorAll(".sf-item-selected").length, 2);
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "h", type: "keydown" });
    await flushMicrotasks();
    assert.equal(sys.harness.configStore.get("show_hidden"), false);

    leftPanelHost.querySelector('[data-sf-view-kind="trash"]').click();
    await flushMicrotasks();
    const trashedRow = sys.harness.viewportHosts.left.querySelector(
        '[data-sf-entry-path="/home/stefan/.local/share/Trash/files/old-folder"]'
    );
    trashedRow.dispatchEvent({ clientX: 20, clientY: 20, type: "contextmenu" });
    const restoreItem = sys.harness.contextMenus[sys.harness.contextMenus.length - 1].items.find(
        (item) => item.label === "Restore"
    );
    assert.ok(restoreItem);
    restoreItem.onSelect();
    await flushMicrotasks();
    assert.ok(sys.harness.statusHistory.some((entry) => entry.message.includes("Restored 1 item")));

    // core:config:changed settling after dispose() must not throw or refresh.
    const cfgGate = makeDeferred();
    sys.harness.context.config.get = async () => await cfgGate.promise;
    sys.harness.emitEvent("core:config:changed", {});
    const listCountAtDispose = sys.listDirCalls.length;
    handle.dispose();
    cfgGate.resolve({ sort_by: "newest" });
    await flushMicrotasks();
    assert.equal(sys.listDirCalls.length, listCountAtDispose);
});

test("resolveExplorerDropTarget matches Sidebar Trash, Sidebar Places, opposite pane body, and clips scrolled-off external drops", async () => {
    const sys = createSystemHarness();
    const handle = await activate(sys.harness.context);
    const leftPanelHost = sys.harness.context.documentObject.createElement("div");
    sys.harness.registered.leftViews[0].mount(leftPanelHost);
    sys.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // Configure rects on pane body and a scrolled-off folder row positioned above body.top.
    const body = sys.harness.viewportHosts.left.querySelector(".sf-pane-body");
    body._rect = { bottom: 300, height: 220, left: 0, right: 400, top: 80, width: 400 };
    const projRow = sys.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    projRow._rect = { bottom: 60, height: 30, left: 10, right: 380, top: 30, width: 370 };

    // External OS drop at (50, 45) hits scrolled-off projRow rect, which is OUTSIDE body (top: 80) -> must fall back to pane dir /home/stefan!
    sys.harness.triggerExternalFileDrop({
        clientX: 50,
        clientY: 45,
        paneId: "left",
        paths: ["/tmp/drop-file.txt"],
    });
    await flushMicrotasks();
    assert.equal(
        sys.copyCalls[0].targetDir,
        "/home/stefan",
        "scrolled-off folder row above pane body must not intercept external OS file drop"
    );

    // Re-query the refreshed row inside body and drop on it -> must target /home/stefan/projects.
    const refreshedProjRow = sys.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    refreshedProjRow._rect = { bottom: 130, height: 30, left: 10, right: 380, top: 100, width: 370 };
    sys.harness.triggerExternalFileDrop({
        clientX: 50,
        clientY: 115,
        paneId: "left",
        paths: ["/tmp/drop-file-2.txt"],
    });
    await flushMicrotasks();
    assert.equal(sys.copyCalls[1].targetDir, "/home/stefan/projects");

    // Verify Sidebar Trash & Opposite pane body resolution directly via resolveExplorerDropTarget.
    const trashEl = leftPanelHost.querySelector("[data-sf-drop-trash]");
    trashEl._rect = { bottom: 260, height: 28, left: 0, right: 180, top: 232, width: 180 };
    const placeEl = leftPanelHost.querySelector('[data-sf-place-path="/home/stefan/Documents"]');
    placeEl._rect = { bottom: 100, height: 28, left: 0, right: 180, top: 72, width: 180 };
    const mockState = {
        capabilities: {
            canCopy: true,
            canMoveFolder: true,
            canTrash: true,
            canWrite: true,
            mode: "system",
            pathSeparator: "/",
        },
        leftRefs: {
            placesList: placeEl.parentNode,
            viewsList: trashEl.parentNode,
        },
        panes: {
            left: { refs: null, visibleRows: [{ entry: { isDir: false, path: "/home/stefan/alpha.txt" } }] },
            right: {
                refs: { body, contentHost: body, root: sys.harness.viewportHosts.left },
                visibleRows: [],
            },
        },
        ui: STRATOMICON_UI,
        workspace: {
            panes: {
                left: {
                    activeTabId: "l1",
                    tabs: [
                        {
                            id: "l1",
                            location: {
                                data: { path: "/home/stefan" },
                                icon: null,
                                key: "/home/stefan",
                                kind: "directory",
                                title: "~",
                                tooltip: "/home/stefan",
                            },
                        },
                    ],
                },
                right: {
                    activeTabId: "r1",
                    tabs: [
                        {
                            id: "r1",
                            location: {
                                data: { path: "/home/stefan/projects" },
                                icon: null,
                                key: "/home/stefan/projects",
                                kind: "directory",
                                title: "projects",
                                tooltip: "/home/stefan/projects",
                            },
                        },
                    ],
                },
            },
            split: true,
        },
    };
    const fileSession = { items: ["/home/stefan/alpha.txt"], mode: "move", sourceZone: "left" };
    assert.equal(resolveExplorerDropTarget(mockState, 50, 245, fileSession)?.target.kind, "trash");
    assert.equal(resolveExplorerDropTarget(mockState, 50, 85, fileSession)?.target.path, "/home/stefan/Documents");
    assert.equal(resolveExplorerDropTarget(mockState, 200, 200, fileSession)?.target.path, "/home/stefan/projects");

    handle.dispose();
});

test("activate links host context.signal abort to idempotent full plugin disposal", async () => {
    const hostAbort = new AbortController();
    const harness = createMockPluginContext({
        files: [{ documentId: "doc-1", fileName: "note.nom", isNom: true, relativePath: "note.nom", sizeBytes: 12 }],
        signal: hostAbort.signal,
    });
    const handle = await activate(harness.context);
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    assert.equal(harness.registered.viewports.length, 1);
    assert.ok(harness.viewportHosts.left.querySelector('[data-sf-pane="left"]'));

    hostAbort.abort();
    assert.equal(harness.registered.viewports.length, 0);
    assert.equal(harness.registered.ribbonActions.length, 0);
    assert.equal(harness.viewportHosts.left.children.length, 0);

    // Calling handle.dispose() after host abort must be a safe idempotent no-op.
    assert.doesNotThrow(() => handle.dispose());
});
