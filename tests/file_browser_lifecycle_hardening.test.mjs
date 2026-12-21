// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { resolveExplorerDropTarget } from "../ui/file_browser_interactions.js";
import { VIEWPORT_ID } from "../ui/file_browser_model.js";
import { activate, trimPluginMemory } from "../ui/stratomicon-files.js";
import { createMockPluginContext } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

function flushMicrotasks() {
    return new Promise((resolve) => setTimeout(resolve, 12));
}

async function flushImmediate() {
    for (let step = 0; step < 8; step += 1) {
        await new Promise((resolve) => setImmediate(resolve));
    }
}

function makeSystemEntry(dirPath, name, overrides = {}) {
    const isDir = Boolean(overrides.isDir);
    const dotIndex = !isDir ? name.lastIndexOf(".") : -1;
    const extension = dotIndex > 0 ? name.slice(dotIndex + 1) : "";
    return {
        childCount: isDir ? 0 : null,
        extension,
        isDir,
        isExecutable: false,
        isHidden: false,
        isReadonly: false,
        isSymlink: false,
        mimeType: isDir ? "inode/directory" : "text/plain",
        modifiedAtMs: 1_700_000_050_000,
        name,
        path: dirPath === "/" ? `/${name}` : `${dirPath}/${name}`,
        sizeBytes: isDir ? 0 : 120,
        ...overrides,
    };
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
    const listPlacesCalls = [];
    const openWithCalls = [];
    const cancelJobCalls = [];
    const renameCalls = [];
    const trashCalls = [];
    const chmodCalls = [];
    const copyCalls = [];
    const moveCalls = [];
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
            openWithCalls.push(filePath);
            if (options.listOpenWithAppsHook) {
                return await options.listOpenWithAppsHook(filePath);
            }
            return [
                { command: "code", id: "code.desktop", isDefault: true, name: "VS Code" },
                { command: "gedit", id: "gedit.desktop", isDefault: false, name: "Text Editor" },
            ];
        },
        async listPlaces() {
            listPlacesCalls.push(places.length);
            return [...places];
        },
        async listRecents() {
            return [];
        },
        async listTrash() {
            return [...trashItems];
        },
        async moveEntries(sources, targetDir) {
            moveCalls.push({ sources: [...sources], targetDir });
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
        listPlacesCalls,
        moveCalls,
        openWithCalls,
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

test("type-ahead quick jump matches, cycles and wraps, respects focus/modal/inactive guards, resets on Escape and leave, and clears timer on dispose", async (testContext) => {
    testContext.mock.timers.enable({ apis: ["setTimeout"] });
    const clearTimeoutSpy = testContext.mock.method(globalThis, "clearTimeout");

    const entriesByDir = new Map([
        [
            "/home/stefan",
            [
                makeSystemEntry("/home/stefan", "projects", { isDir: true }),
                makeSystemEntry("/home/stefan", "alpha.txt"),
                makeSystemEntry("/home/stefan", "apricot.txt"),
                makeSystemEntry("/home/stefan", "archive.txt"),
                makeSystemEntry("/home/stefan", "notes.md"),
            ],
        ],
    ]);
    const system = createSystemHarness({ entriesByDir });
    const handle = await activate(system.harness.context);
    testContext.after(() => handle.dispose());

    const documentObject = system.harness.context.documentObject;
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();

    const getSelectedPaths = () =>
        system.harness.viewportHosts.left
            .querySelectorAll(".sf-item-selected")
            .map((node) => node.getAttribute("data-sf-entry-path"));
    const getCursorPath = () =>
        system.harness.viewportHosts.left.querySelector(".sf-item-cursor")?.getAttribute("data-sf-entry-path") ?? null;

    // Multi-character prefix jumps from alpha.txt to apricot.txt.
    documentObject.dispatchEvent({ key: "a", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/alpha.txt"], "typing 'a' must jump to alpha.txt");
    assert.equal(getCursorPath(), "/home/stefan/alpha.txt");

    documentObject.dispatchEvent({ key: "p", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/apricot.txt"], "typing 'p' after 'a' must refine to apricot.txt");
    assert.equal(getCursorPath(), "/home/stefan/apricot.txt");

    // Escape resets type-ahead buffer and clears selection so immediate 'p' matches projects (not 'app').
    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), [], "Escape must clear selection");
    documentObject.dispatchEvent({ key: "p", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/projects"], "Escape must reset type-ahead buffer");

    // Repeated same letter cycles through all matching entries and wraps back to first match.
    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    documentObject.dispatchEvent({ key: "a", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/alpha.txt"]);
    documentObject.dispatchEvent({ key: "a", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/apricot.txt"]);
    documentObject.dispatchEvent({ key: "a", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/archive.txt"]);
    documentObject.dispatchEvent({ key: "a", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/alpha.txt"], "repeated letter must wrap around to first match");

    // Suspended while modal is open, or while an input or button target is focused.
    system.harness.setModalOpen(true);
    documentObject.dispatchEvent({ key: "n", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/alpha.txt"], "type-ahead must suspend while modal is open");
    system.harness.setModalOpen(false);

    const externalInput = documentObject.createElement("input");
    documentObject.dispatchEvent({ key: "n", target: externalInput, type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/alpha.txt"], "type-ahead must ignore focused inputs");

    const toolbarButton = system.harness.viewportHosts.left.querySelector("button");
    assert.ok(toolbarButton);
    documentObject.dispatchEvent({ key: "n", target: toolbarButton, type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/alpha.txt"], "type-ahead must ignore focused buttons");

    // Viewport leave resets buffer and suspends type-ahead while inactive.
    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    documentObject.dispatchEvent({ key: "a", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/alpha.txt"]);

    system.harness.context.shell.activateViewport("app-base:nom-workspace");
    documentObject.dispatchEvent({ key: "n", type: "keydown" });
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.deepEqual(
        getSelectedPaths(),
        ["/home/stefan/alpha.txt"],
        "inactive viewport must ignore type-ahead keystrokes"
    );

    documentObject.dispatchEvent({ key: "p", type: "keydown" });
    assert.deepEqual(
        getSelectedPaths(),
        ["/home/stefan/projects"],
        "leaving viewport must reset type-ahead buffer so 'p' matches projects rather than 'ap'"
    );

    // After 700ms inactivity timeout resets buffer, typing 'n' jumps to notes.md and starts a new timer cleared on dispose().
    testContext.mock.timers.tick(700);
    documentObject.dispatchEvent({ key: "n", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/notes.md"]);
    const clearCountBeforeDispose = clearTimeoutSpy.mock.callCount();
    handle.dispose();
    assert.ok(
        clearTimeoutSpy.mock.callCount() > clearCountBeforeDispose,
        "dispose() must clear the pending type-ahead expiry timer"
    );
    assert.doesNotThrow(() => {
        testContext.mock.timers.tick(1_000);
        documentObject.dispatchEvent({ key: "a", type: "keydown" });
    });
});

test("address bar Tab and Shift+Tab complete LCP, cycle directories, append single separator, reset on input, and drop stale async completions on Escape", async () => {
    let pendingListGate = null;
    const entriesByDir = new Map([
        [
            "/home/stefan",
            [
                makeSystemEntry("/home/stefan", "project-alpha", { isDir: true }),
                makeSystemEntry("/home/stefan", "project-beta", { isDir: true }),
                makeSystemEntry("/home/stefan", "project-gamma", { isDir: true }),
                makeSystemEntry("/home/stefan", "notes", { isDir: true }),
                makeSystemEntry("/home/stefan", "project-file.txt", { isDir: false }),
            ],
        ],
    ]);
    const system = createSystemHarness({
        entriesByDir,
        async listDirectoryHook(dirPath) {
            if (pendingListGate) {
                const activeGate = pendingListGate;
                pendingListGate = null;
                await activeGate.promise;
            }
            return {
                entries: [...(entriesByDir.get(dirPath) ?? [])],
                parentPath: "/",
                path: dirPath,
                truncated: false,
            };
        },
    });
    const handle = await activate(system.harness.context);
    const documentObject = system.harness.context.documentObject;
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // Open address editor and complete longest common prefix across multiple directories.
    documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const addressInput = system.harness.viewportHosts.left.querySelector('[data-sf-address-input="left"]');
    assert.ok(addressInput);
    addressInput.value = "/home/stefan/pro";
    addressInput.dispatchEvent({ type: "input" });
    addressInput.dispatchEvent({ key: "Tab", type: "keydown" });
    await flushMicrotasks();
    assert.equal(addressInput.value, "/home/stefan/project-", "Tab must complete longest common prefix first");
    assert.equal(addressInput.selectionStart, addressInput.value.length);
    assert.equal(addressInput.selectionEnd, addressInput.value.length);

    // Repeated Tab and Shift+Tab cycle directory candidates without extra listDirectory calls.
    const listCountBeforeCycle = system.listDirCalls.length;
    addressInput.dispatchEvent({ key: "Tab", type: "keydown" });
    assert.equal(addressInput.value, "/home/stefan/project-alpha");
    addressInput.dispatchEvent({ key: "Tab", type: "keydown" });
    assert.equal(addressInput.value, "/home/stefan/project-beta");
    addressInput.dispatchEvent({ key: "Tab", type: "keydown" });
    assert.equal(addressInput.value, "/home/stefan/project-gamma");
    addressInput.dispatchEvent({ key: "Tab", type: "keydown" });
    assert.equal(addressInput.value, "/home/stefan/project-alpha", "Tab cycling must wrap forward");
    addressInput.dispatchEvent({ key: "Tab", shiftKey: true, type: "keydown" });
    assert.equal(addressInput.value, "/home/stefan/project-gamma", "Shift+Tab cycling must wrap backward");
    addressInput.dispatchEvent({ key: "Tab", shiftKey: true, type: "keydown" });
    assert.equal(addressInput.value, "/home/stefan/project-beta");
    assert.equal(
        system.listDirCalls.length,
        listCountBeforeCycle,
        "in-session Tab cycling must reuse cached candidates without extra listDirectory RPCs"
    );

    // Input event resets completion session, and single directory match appends trailing separator.
    addressInput.value = "/home/stefan/no";
    addressInput.dispatchEvent({ type: "input" });
    addressInput.dispatchEvent({ key: "Tab", type: "keydown" });
    await flushMicrotasks();
    assert.equal(
        addressInput.value,
        "/home/stefan/notes/",
        "single directory match must append trailing path separator after input reset"
    );

    // Cancelling editing via Escape while listDirectory is pending drops stale async completion result.
    const staleGate = makeDeferred();
    pendingListGate = staleGate;
    addressInput.value = "/home/stefan/pro";
    addressInput.dispatchEvent({ type: "input" });
    addressInput.dispatchEvent({ key: "Tab", type: "keydown" });
    await flushMicrotasks();

    addressInput.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(addressInput.hidden, true, "Escape must close address editor immediately");
    staleGate.resolve();
    await flushMicrotasks();
    assert.equal(addressInput.hidden, true);
    assert.equal(
        addressInput.value,
        "/home/stefan/pro",
        "stale async completion resolving after Escape must not overwrite address input"
    );

    // Re-opening address editor while another async completion is still in flight drops superseded epoch too.
    const reopenedGate = makeDeferred();
    documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    pendingListGate = reopenedGate;
    addressInput.value = "/home/stefan/no";
    addressInput.dispatchEvent({ type: "input" });
    addressInput.dispatchEvent({ key: "Tab", type: "keydown" });
    await flushMicrotasks();

    addressInput.dispatchEvent({ key: "Escape", type: "keydown" });
    documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    assert.equal(addressInput.value, "/home/stefan");
    reopenedGate.resolve();
    await flushMicrotasks();
    assert.equal(
        addressInput.value,
        "/home/stefan",
        "stale completion from previous edit session must not overwrite reopened address bar"
    );

    handle.dispose();
});

test("dragging folders onto PINNED pins them, files do not pin, and sidebar pin drag-reorder never moves or trashes folders", async () => {
    const entriesByDir = new Map([
        [
            "/home/stefan",
            [
                makeSystemEntry("/home/stefan", "projects", { isDir: true }),
                makeSystemEntry("/home/stefan", "music", { isDir: true }),
                makeSystemEntry("/home/stefan", "videos", { isDir: true }),
                makeSystemEntry("/home/stefan", "alpha.txt", { isDir: false }),
            ],
        ],
    ]);
    const system = createSystemHarness({ entriesByDir });
    const handle = await activate(system.harness.context);
    const documentObject = system.harness.context.documentObject;
    const leftPanelHost = documentObject.createElement("div");
    documentObject.body.appendChild(leftPanelHost);
    system.harness.registered.leftViews[0].mount(leftPanelHost);
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const pinnedHeading = leftPanelHost.querySelector("[data-sf-pinned-heading]");
    const pinnedList = leftPanelHost.querySelector("[data-sf-pinned-list]");
    const trashButton = leftPanelHost.querySelector("[data-sf-drop-trash]");
    assert.ok(pinnedHeading && pinnedList && trashButton);
    pinnedHeading.setBoundingRect({ bottom: 124, height: 24, left: 0, right: 180, top: 100, width: 180 });
    pinnedList.setBoundingRect({ bottom: 220, height: 96, left: 0, right: 180, top: 124, width: 180 });
    trashButton.setBoundingRect({ bottom: 288, height: 28, left: 0, right: 180, top: 260, width: 180 });

    const dragPointer = (sourceElement, startX, startY, endX, endY, pointerId) => {
        sourceElement.dispatchEvent({
            button: 0,
            clientX: startX,
            clientY: startY,
            pointerId,
            type: "pointerdown",
        });
        documentObject.dispatchEvent({ clientX: endX, clientY: endY, pointerId, type: "pointermove" });
        documentObject.dispatchEvent({ clientX: endX, clientY: endY, pointerId, type: "pointerup" });
    };

    // 1. Dragging a regular file onto empty PINNED list does NOT pin it.
    const alphaRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    assert.ok(alphaRow);
    dragPointer(alphaRow, 360, 190, 50, 160, 9);
    await flushMicrotasks();
    assert.equal(
        system.harness.configStore.has("pinned_paths"),
        false,
        "dragging a file onto empty PINNED list must not pin it"
    );

    // 2. Dragging a folder onto PINNED pins it and persists pinned_paths.
    const projectsRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(projectsRow);
    dragPointer(projectsRow, 360, 150, 50, 112, 10);
    await flushMicrotasks();
    assert.deepEqual(
        system.harness.configStore.get("pinned_paths"),
        ["/home/stefan/projects"],
        "dragging a folder onto PINNED must persist pinned_paths"
    );
    assert.ok(leftPanelHost.querySelector('[data-sf-pinned-path="/home/stefan/projects"]'));

    // 3. Dragging a regular file onto PINNED heading also does NOT pin it.
    dragPointer(alphaRow, 360, 190, 50, 112, 11);
    await flushMicrotasks();
    assert.deepEqual(
        system.harness.configStore.get("pinned_paths"),
        ["/home/stefan/projects"],
        "dragging a file onto PINNED heading must not add it to pinned_paths"
    );

    // 4. Pin two more folders so we can test drag-reorder within pinnedList.
    const musicRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/music"]');
    const videosRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/videos"]');
    assert.ok(musicRow && videosRow);
    dragPointer(musicRow, 360, 170, 50, 112, 12);
    await flushMicrotasks();
    dragPointer(videosRow, 360, 210, 50, 112, 13);
    await flushMicrotasks();
    assert.deepEqual(system.harness.configStore.get("pinned_paths"), [
        "/home/stefan/projects",
        "/home/stefan/music",
        "/home/stefan/videos",
    ]);

    const applyStackedPinRects = () => {
        const pinButtons = pinnedList.querySelectorAll("[data-sf-pinned-path]");
        for (let index = 0; index < pinButtons.length; index += 1) {
            const top = 130 + index * 28;
            pinButtons[index].setBoundingRect({ bottom: top + 28, height: 28, left: 0, right: 180, top, width: 180 });
        }
        return pinButtons;
    };

    // Drag videos pin before projects pin (top half of first pin).
    applyStackedPinRects();
    const videosPin = leftPanelHost.querySelector('[data-sf-pinned-path="/home/stefan/videos"]');
    assert.ok(videosPin);
    dragPointer(videosPin, 50, 200, 50, 136, 14);
    await flushMicrotasks();
    assert.deepEqual(
        system.harness.configStore.get("pinned_paths"),
        ["/home/stefan/videos", "/home/stefan/projects", "/home/stefan/music"],
        "dragging a pin onto the top half of another pin must reorder before it"
    );
    assert.deepEqual(
        pinnedList.querySelectorAll("[data-sf-pinned-path]").map((node) => node.getAttribute("data-sf-pinned-path")),
        ["/home/stefan/videos", "/home/stefan/projects", "/home/stefan/music"]
    );

    // Drag videos pin after music pin (bottom half of third pin).
    applyStackedPinRects();
    const movedVideosPin = leftPanelHost.querySelector('[data-sf-pinned-path="/home/stefan/videos"]');
    assert.ok(movedVideosPin);
    dragPointer(movedVideosPin, 50, 144, 50, 208, 15);
    await flushMicrotasks();
    assert.deepEqual(
        system.harness.configStore.get("pinned_paths"),
        ["/home/stefan/projects", "/home/stefan/music", "/home/stefan/videos"],
        "dragging a pin onto the bottom half of another pin must reorder after it"
    );

    // 4. Dragging a pinned item over Trash or over a pane folder never moves or trashes folders on disk.
    applyStackedPinRects();
    const projectsPin = leftPanelHost.querySelector('[data-sf-pinned-path="/home/stefan/projects"]');
    const currentMusicRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/music"]');
    assert.ok(projectsPin && currentMusicRow);
    currentMusicRow.setBoundingRect({ bottom: 350, height: 30, left: 300, right: 600, top: 320, width: 300 });

    dragPointer(projectsPin, 50, 144, 50, 274, 16);
    await flushMicrotasks();
    dragPointer(projectsPin, 50, 144, 400, 335, 17);
    await flushMicrotasks();

    assert.equal(system.trashCalls.length, 0, "dragging a pinned sidebar item over Trash must never trash it");
    assert.equal(system.moveCalls.length, 0, "dragging a pinned sidebar item over a pane folder must never move it");
    assert.deepEqual(system.harness.configStore.get("pinned_paths"), [
        "/home/stefan/projects",
        "/home/stefan/music",
        "/home/stefan/videos",
    ]);

    handle.dispose();
});

test("optional session persistence saves debounced paths/split, restores valid sessions with safe fallbacks, and clears keys when disabled", async (testContext) => {
    testContext.mock.timers.enable({ apis: ["setTimeout"] });

    const buildEntries = () =>
        new Map([
            [
                "/home/stefan",
                [
                    makeSystemEntry("/home/stefan", "projects", { isDir: true }),
                    makeSystemEntry("/home/stefan", "Documents", { isDir: true }),
                    makeSystemEntry("/home/stefan", "alpha.txt"),
                ],
            ],
            [
                "/home/stefan/projects",
                [makeSystemEntry("/home/stefan/projects", "zebra.txt")],
            ],
            [
                "/home/stefan/Documents",
                [makeSystemEntry("/home/stefan/Documents", "report.txt")],
            ],
        ]);

    // 1. Enable Restore last session in Settings -> debounced save on navigation and split toggle -> OFF clears keys.
    const first = createSystemHarness({ entriesByDir: buildEntries() });
    const firstHandle = await activate(first.harness.context);
    const documentObject = first.harness.context.documentObject;
    const settingsHost = documentObject.createElement("div");
    first.harness.registered.settingsSections[0].mount(settingsHost);
    first.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();

    const restoreToggle = settingsHost.querySelector("[data-sf-settings-restore-session]");
    assert.ok(restoreToggle);
    assert.equal(restoreToggle.getAttribute("aria-checked"), "false");
    restoreToggle.click();
    await flushImmediate();
    assert.equal(first.harness.configStore.get("restore_session"), true);
    assert.equal(restoreToggle.getAttribute("aria-checked"), "true");

    // Navigate left pane into projects and confirm debounce waits 250ms before persisting.
    const projectsRow = first.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(projectsRow);
    projectsRow.dispatchEvent({ type: "dblclick" });
    await flushImmediate();
    testContext.mock.timers.tick(200);
    await flushImmediate();
    assert.notEqual(
        first.harness.configStore.get("session_left_path"),
        "/home/stefan/projects",
        "session_left_path persistence must be debounced"
    );
    testContext.mock.timers.tick(60);
    await flushImmediate();
    assert.equal(first.harness.configStore.get("session_left_path"), "/home/stefan/projects");

    // Toggle vertical split and navigate right pane to /home/stefan/Documents.
    documentObject.dispatchEvent({ ctrlKey: true, key: "\\", type: "keydown" });
    await flushImmediate();
    documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const rightAddress = first.harness.viewportHosts.right.querySelector('[data-sf-address-input="right"]');
    assert.ok(rightAddress);
    rightAddress.value = "/home/stefan/Documents";
    rightAddress.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushImmediate();
    testContext.mock.timers.tick(260);
    await flushImmediate();
    assert.equal(first.harness.configStore.get("session_split"), true);
    assert.equal(first.harness.configStore.get("session_left_path"), "/home/stefan/projects");
    assert.equal(first.harness.configStore.get("session_right_path"), "/home/stefan/Documents");

    // Turning Restore last session OFF clears session_left_path, session_right_path, and sets session_split to false.
    restoreToggle.click();
    await flushImmediate();
    assert.equal(first.harness.configStore.get("restore_session"), false);
    assert.equal(first.harness.configStore.has("session_left_path"), false);
    assert.equal(first.harness.configStore.has("session_right_path"), false);
    assert.equal(first.harness.configStore.get("session_split"), false);

    // Subsequent navigation must not re-persist session paths while disabled.
    documentObject.dispatchEvent({ altKey: true, key: "Home", type: "keydown" });
    await flushImmediate();
    testContext.mock.timers.tick(300);
    await flushImmediate();
    assert.equal(first.harness.configStore.has("session_left_path"), false);
    firstHandle.dispose();

    // 2. Re-activating with restore_session: true restores valid left and split right folders.
    const restored = createSystemHarness({
        entriesByDir: buildEntries(),
        initialConfig: {
            restore_session: true,
            session_left_path: "/home/stefan/projects",
            session_right_path: "/home/stefan/Documents",
            session_split: true,
        },
    });
    const restoredHandle = await activate(restored.harness.context);
    restored.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.equal(restored.harness.context.shell.isViewportSplit(), true, "saved session_split must restore split pane");
    assert.ok(restored.harness.viewportHosts.left.textContent.includes("zebra.txt"));
    assert.ok(restored.harness.viewportHosts.right.textContent.includes("report.txt"));
    restoredHandle.dispose();

    // 3. Missing/deleted saved paths fall back safely to home.
    const missing = createSystemHarness({
        entriesByDir: buildEntries(),
        initialConfig: {
            restore_session: true,
            session_left_path: "/home/stefan/deleted-folder",
            session_right_path: "/home/stefan/also-deleted",
            session_split: true,
        },
    });
    const missingHandle = await activate(missing.harness.context);
    missing.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.ok(
        missing.harness.viewportHosts.left.textContent.includes("alpha.txt"),
        "missing saved left path must fall back to home"
    );
    assert.ok(
        missing.harness.viewportHosts.right.textContent.includes("alpha.txt"),
        "missing saved right path must fall back to home"
    );
    missingHandle.dispose();

    // 4. Mode-mismatched saved paths safely fall back to home in both System and Vault modes.
    const systemMismatch = createSystemHarness({
        entriesByDir: buildEntries(),
        initialConfig: {
            restore_session: true,
            session_left_path: "vault-only/subfolder",
            session_split: false,
        },
    });
    const systemMismatchHandle = await activate(systemMismatch.harness.context);
    systemMismatch.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.ok(
        systemMismatch.harness.viewportHosts.left.textContent.includes("alpha.txt"),
        "Vault-relative saved path in System mode must fall back to home"
    );
    systemMismatchHandle.dispose();

    const vaultMismatch = createMockPluginContext({
        files: [{ documentId: "doc-1", fileName: "root.nom", isNom: true, relativePath: "root.nom", sizeBytes: 16 }],
        folders: ["sub"],
        initialConfig: {
            restore_session: true,
            session_left_path: "/home/stefan/projects",
            session_split: false,
        },
    });
    const vaultMismatchHandle = await activate(vaultMismatch.context);
    vaultMismatch.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.equal(
        vaultMismatch.getTabsState().panes.left.tabs[0].title,
        "Vault",
        "System absolute saved path in Vault mode must fall back to Vault root"
    );
    assert.ok(vaultMismatch.viewportHosts.left.textContent.includes("root.nom"));
    vaultMismatchHandle.dispose();
});

test("trimPluginMemory and visibilitychange trim inactive subtree and Open With caches, cancel on visible/dispose, and ignore disposed instances", async (testContext) => {
    testContext.mock.timers.enable({ apis: ["setTimeout"] });
    const clearTimeoutSpy = testContext.mock.method(globalThis, "clearTimeout");

    const system = createSystemHarness();
    const handle = await activate(system.harness.context);
    testContext.after(() => handle.dispose());
    const documentObject = system.harness.context.documentObject;
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();

    // Expand projects subtree and select alpha.txt to populate both expandedChildren and openWithApps caches.
    const expandButton = system.harness.viewportHosts.left.querySelector('[data-sf-expand-dir="/home/stefan/projects"]');
    assert.ok(expandButton);
    expandButton.click();
    await flushImmediate();
    assert.ok(system.harness.viewportHosts.left.textContent.includes("aardvark.txt"));

    const alphaRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    assert.ok(alphaRow);
    alphaRow.click();
    await flushImmediate();
    assert.equal(system.openWithCalls.length, 1, "selecting file must populate Open With cache");

    // Baseline without trim: switching away and back preserves Open With cache and does not set dirtyWhileInactive.
    const placesCountBaseline = system.listPlacesCalls.length;
    system.harness.context.shell.activateViewport("app-base:nom-workspace");
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.equal(system.openWithCalls.length, 1, "untrimmed round-trip must reuse cached Open With apps");
    assert.equal(system.listPlacesCalls.length, placesCountBaseline, "untrimmed return must not flag dirtyWhileInactive");

    // 1. Exported trimPluginMemory() clears inactive expanded subtrees (marking dirtyWhileInactive) and Open With cache.
    const placesBeforeGlobalTrim = system.listPlacesCalls.length;
    const openWithBeforeGlobalTrim = system.openWithCalls.length;
    const listDirsBeforeGlobalTrim = system.listDirCalls.length;
    system.harness.context.shell.activateViewport("app-base:nom-workspace");
    trimPluginMemory();
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.equal(
        system.openWithCalls.length,
        openWithBeforeGlobalTrim + 1,
        "trimPluginMemory() must clear Open With app cache so returning reloads apps"
    );
    assert.ok(
        system.listPlacesCalls.length > placesBeforeGlobalTrim,
        "clearing inactive expanded subtree cache must mark dirtyWhileInactive for refresh on return"
    );
    assert.ok(
        system.listDirCalls.slice(listDirsBeforeGlobalTrim).some((call) => call.dirPath === "/home/stefan/projects"),
        "returning after trim must re-hydrate expanded folder subtrees"
    );
    assert.ok(system.harness.viewportHosts.left.textContent.includes("aardvark.txt"));

    // 2. handle.trimMemory() performs the same cache trim directly.
    const placesBeforeHandleTrim = system.listPlacesCalls.length;
    const openWithBeforeHandleTrim = system.openWithCalls.length;
    system.harness.context.shell.activateViewport("app-base:nom-workspace");
    handle.trimMemory();
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.equal(system.openWithCalls.length, openWithBeforeHandleTrim + 1);
    assert.ok(system.listPlacesCalls.length > placesBeforeHandleTrim);
    assert.ok(system.harness.viewportHosts.left.textContent.includes("aardvark.txt"));

    // 3. visibilitychange to hidden schedules a 30s debounced trim; returning to visible cancels it.
    const placesBeforeCancelledHide = system.listPlacesCalls.length;
    const openWithBeforeCancelledHide = system.openWithCalls.length;
    system.harness.context.shell.activateViewport("app-base:nom-workspace");
    documentObject.visibilityState = "hidden";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    testContext.mock.timers.tick(29_000);
    documentObject.visibilityState = "visible";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    testContext.mock.timers.tick(10_000);
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.equal(
        system.openWithCalls.length,
        openWithBeforeCancelledHide,
        "returning to visible before 30s must cancel pending visibility trim"
    );
    assert.equal(system.listPlacesCalls.length, placesBeforeCancelledHide);

    // 4. Staying hidden for 30s fires the debounced trim.
    const placesBeforeHiddenTrim = system.listPlacesCalls.length;
    const openWithBeforeHiddenTrim = system.openWithCalls.length;
    system.harness.context.shell.activateViewport("app-base:nom-workspace");
    documentObject.visibilityState = "hidden";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    testContext.mock.timers.tick(30_000);
    documentObject.visibilityState = "visible";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.equal(
        system.openWithCalls.length,
        openWithBeforeHiddenTrim + 1,
        "visibilitychange hidden for 30s must trigger memory trim"
    );
    assert.ok(system.listPlacesCalls.length > placesBeforeHiddenTrim);

    // 5. Pending visibility trim is cancelled on dispose(), and trimPluginMemory() does not touch disposed instances.
    const sibling = createSystemHarness();
    const siblingHandle = await activate(sibling.harness.context);
    testContext.after(() => siblingHandle.dispose());
    sibling.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    sibling.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]').click();
    await flushImmediate();
    const siblingOpenWithBefore = sibling.openWithCalls.length;
    sibling.harness.context.shell.activateViewport("app-base:nom-workspace");

    system.harness.context.shell.activateViewport("app-base:nom-workspace");
    documentObject.visibilityState = "hidden";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    const clearsBeforeDispose = clearTimeoutSpy.mock.callCount();
    handle.dispose();
    assert.ok(
        clearTimeoutSpy.mock.callCount() > clearsBeforeDispose,
        "dispose() must cancel any pending 30s visibility trim timer"
    );
    assert.equal(
        documentObject.body.listeners.get("visibilitychange")?.size ?? 0,
        0,
        "dispose() must remove visibilitychange listener"
    );

    const disposedListCalls = system.listDirCalls.length;
    const disposedOpenWithCalls = system.openWithCalls.length;
    testContext.mock.timers.tick(35_000);
    assert.doesNotThrow(() => trimPluginMemory());
    assert.equal(system.listDirCalls.length, disposedListCalls);
    assert.equal(system.openWithCalls.length, disposedOpenWithCalls);

    sibling.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.equal(
        sibling.openWithCalls.length,
        siblingOpenWithBefore + 1,
        "trimPluginMemory() must still trim active sibling instances after another instance disposes"
    );
    siblingHandle.dispose();
});

test("session persistence preserves directory across Trash/Recents, guards toggle/vault races, and prevents start_split override", async (testContext) => {
    testContext.mock.timers.enable({ apis: ["setTimeout"] });

    // 1. Visiting Trash/Recents preserves saved directory path, and OFF->ON toggle race does not wipe session.
    const system = createSystemHarness();
    const documentObject = system.harness.context.documentObject;
    const leftPanelHost = documentObject.createElement("div");
    const settingsHost = documentObject.createElement("div");
    const handle = await activate(system.harness.context);
    testContext.after(() => handle.dispose());
    system.harness.registered.leftViews[0].mount(leftPanelHost);
    system.harness.registered.settingsSections[0].mount(settingsHost);
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();

    const restoreToggle = settingsHost.querySelector("[data-sf-settings-restore-session]");
    assert.ok(restoreToggle);
    restoreToggle.click();
    await flushImmediate();

    const projectsRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(projectsRow);
    projectsRow.dispatchEvent({ type: "dblclick" });
    await flushImmediate();
    testContext.mock.timers.tick(260);
    await flushImmediate();
    assert.equal(system.harness.configStore.get("session_left_path"), "/home/stefan/projects");

    // Visit Trash and Recents for >250ms; saved directory path must remain preserved.
    leftPanelHost.querySelector('[data-sf-view-kind="trash"]').click();
    await flushImmediate();
    testContext.mock.timers.tick(300);
    await flushImmediate();
    assert.equal(
        system.harness.configStore.get("session_left_path"),
        "/home/stefan/projects",
        "visiting Trash must preserve the persisted last directory path"
    );
    leftPanelHost.querySelector('[data-sf-view-kind="recents"]').click();
    await flushImmediate();
    testContext.mock.timers.tick(300);
    await flushImmediate();
    assert.equal(
        system.harness.configStore.get("session_left_path"),
        "/home/stefan/projects",
        "visiting Recents must preserve the persisted last directory path"
    );

    // Toggle OFF then immediately ON while the OFF write is paused: stale OFF must not clear persisted session.
    const pauseOffWrite = makeDeferred();
    const originalSetOption = system.harness.context.config.setOption;
    let interceptFalseOnce = true;
    system.harness.context.config.setOption = async (key, value) => {
        if (key === "restore_session" && value === false && interceptFalseOnce) {
            interceptFalseOnce = false;
            await pauseOffWrite.promise;
        }
        return await originalSetOption(key, value);
    };
    restoreToggle.click(); // OFF (paused)
    restoreToggle.click(); // ON (resolves immediately)
    await flushImmediate();
    pauseOffWrite.resolve();
    await flushImmediate();
    testContext.mock.timers.tick(300);
    await flushImmediate();
    system.harness.context.config.setOption = originalSetOption;
    assert.equal(
        system.harness.configStore.get("session_left_path"),
        "/home/stefan/projects",
        "stale OFF restore_session toggle must not clear re-enabled session_left_path"
    );
    handle.dispose();

    // 2. Restored single-pane session must NOT be clobbered when start_split is also true.
    const singleRestored = createSystemHarness({
        initialConfig: {
            restore_session: true,
            session_left_path: "/home/stefan/projects",
            session_split: false,
            start_split: true,
        },
    });
    const singleHandle = await activate(singleRestored.harness.context);
    testContext.after(() => singleHandle.dispose());
    singleRestored.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.equal(
        singleRestored.harness.context.shell.isViewportSplit(),
        false,
        "start_split must not override a restored single-pane session"
    );
    assert.ok(singleRestored.harness.viewportHosts.left.textContent.includes("zebra.txt"));
    singleHandle.dispose();

    // 3. Vault switch invalidates an in-flight session flush paused mid-write.
    const vaultHarness = createMockPluginContext({
        files: [{ documentId: "doc-1", fileName: "one.md", relativePath: "sub/one.md", sizeBytes: 10 }],
        folders: ["sub"],
        initialConfig: { restore_session: true },
    });
    const pauseSplitWrite = makeDeferred();
    const vaultOriginalSetOption = vaultHarness.context.config.setOption;
    let interceptSplitOnce = true;
    vaultHarness.context.config.setOption = async (key, value) => {
        if (key === "session_left_path" && value === "sub" && interceptSplitOnce) {
            interceptSplitOnce = false;
            await pauseSplitWrite.promise;
        }
        return await vaultOriginalSetOption(key, value);
    };
    const vaultHandle = await activate(vaultHarness.context);
    testContext.after(() => vaultHandle.dispose());
    vaultHarness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    vaultHarness.viewportHosts.left.querySelector('[data-sf-entry-path="sub"]').dispatchEvent({ type: "dblclick" });
    await flushImmediate();
    // Toggle split so session_split writes first and then session_left_path blocks.
    vaultHarness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "\\", type: "keydown" });
    await flushImmediate();
    testContext.mock.timers.tick(260);
    await flushImmediate();
    // Switch vaults while flushPersistedSession is paused before session_right_path.
    vaultHarness.emitEvent("vault:opened", { vaultPath: "/vault-two" });
    await flushImmediate();
    pauseSplitWrite.resolve();
    await flushImmediate();
    assert.notEqual(
        vaultHarness.configStore.get("session_right_path"),
        "sub",
        "stale session flush paused before vault switch must not write old vault paths"
    );
    vaultHandle.dispose();
});

test("pinning visible HOME folder renders in PINNED and pin-reorder toggles and clears drop indicator classes", async (testContext) => {
    const entriesByDir = new Map([
        [
            "/home/stefan",
            [
                makeSystemEntry("/home/stefan", "Documents", { isDir: true }),
                makeSystemEntry("/home/stefan", "projects", { isDir: true }),
                makeSystemEntry("/home/stefan", "alpha.txt"),
            ],
        ],
        ["/home/stefan/Documents", []],
        ["/home/stefan/projects", []],
    ]);
    const system = createSystemHarness({ entriesByDir });
    const handle = await activate(system.harness.context);
    testContext.after(() => handle.dispose());
    const documentObject = system.harness.context.documentObject;
    const leftPanelHost = documentObject.createElement("div");
    documentObject.body.appendChild(leftPanelHost);
    system.harness.registered.leftViews[0].mount(leftPanelHost);
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // Pin Documents (already present in HOME places) and projects via Ctrl+P.
    const docsRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/Documents"]');
    const projectsRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(docsRow && projectsRow);
    docsRow.click();
    documentObject.dispatchEvent({ ctrlKey: true, key: "p", type: "keydown" });
    await flushMicrotasks();
    projectsRow.click();
    documentObject.dispatchEvent({ ctrlKey: true, key: "p", type: "keydown" });
    await flushMicrotasks();

    const pinnedList = leftPanelHost.querySelector("[data-sf-pinned-list]");
    const docsPin = pinnedList?.querySelector('[data-sf-pinned-path="/home/stefan/Documents"]');
    const projectsPin = pinnedList?.querySelector('[data-sf-pinned-path="/home/stefan/projects"]');
    assert.ok(docsPin, "pinning a visible HOME folder must render it inside PINNED");
    assert.ok(projectsPin, "second pinned folder must render inside PINNED");

    pinnedList.setBoundingRect({ bottom: 220, height: 96, left: 0, right: 180, top: 124, width: 180 });
    docsPin.setBoundingRect({ bottom: 158, height: 28, left: 0, right: 180, top: 130, width: 180 });
    projectsPin.setBoundingRect({ bottom: 186, height: 28, left: 0, right: 180, top: 158, width: 180 });

    // Start dragging projectsPin over top half -> bottom half of docsPin, then cancel via Escape.
    projectsPin.dispatchEvent({ button: 0, clientX: 50, clientY: 170, pointerId: 31, type: "pointerdown" });
    documentObject.dispatchEvent({ clientX: 50, clientY: 136, pointerId: 31, type: "pointermove" });
    assert.equal(docsPin.classList.contains("sf-sidebar-item-drop-before"), true);
    assert.equal(docsPin.classList.contains("sf-sidebar-item-drop-after"), false);

    documentObject.dispatchEvent({ clientX: 50, clientY: 152, pointerId: 31, type: "pointermove" });
    assert.equal(docsPin.classList.contains("sf-sidebar-item-drop-before"), false);
    assert.equal(docsPin.classList.contains("sf-sidebar-item-drop-after"), true);

    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(
        docsPin.classList.contains("sf-sidebar-item-drop-before") ||
            docsPin.classList.contains("sf-sidebar-item-drop-after"),
        false,
        "cancelling pin drag must clear pin-reorder drop indicator classes via onDragStateChange"
    );

    handle.dispose();
});

test("Vault Tab-completion commits cleanly, type-ahead resets after navigation, and split viewMode preserves sibling pane", async (testContext) => {
    // 1. Vault single-match Tab completion ("docs/") commits cleanly on Enter.
    const vault = createMockPluginContext({
        files: [{ documentId: "doc-1", fileName: "guide.md", relativePath: "docs/guide.md", sizeBytes: 32 }],
        folders: ["docs"],
    });
    const vaultHandle = await activate(vault.context);
    testContext.after(() => vaultHandle.dispose());
    vault.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    vault.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const vaultAddress = vault.viewportHosts.left.querySelector('[data-sf-address-input="left"]');
    assert.ok(vaultAddress);
    vaultAddress.value = "do";
    vaultAddress.dispatchEvent({ key: "Tab", type: "keydown" });
    await flushMicrotasks();
    assert.equal(vaultAddress.value, "docs/", "Vault Tab completion appends trailing slash for single directory match");
    vaultAddress.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    assert.ok(
        vault.viewportHosts.left.textContent.includes("guide.md"),
        "pressing Enter after single-match Vault Tab completion must navigate into docs"
    );
    vaultHandle.dispose();

    // 2. Type-ahead resets on Enter navigation, and split viewMode change preserves sibling pane mode.
    const system = createSystemHarness();
    const handle = await activate(system.harness.context);
    testContext.after(() => handle.dispose());
    const documentObject = system.harness.context.documentObject;
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    documentObject.dispatchEvent({ key: "p", type: "keydown" });
    documentObject.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    assert.ok(system.harness.viewportHosts.left.textContent.includes("zebra.txt"));

    documentObject.dispatchEvent({ key: "z", type: "keydown" });
    const selectedAfterJump = system.harness.viewportHosts.left.querySelector(".sf-item-selected");
    assert.equal(
        selectedAfterJump?.getAttribute("data-sf-entry-path"),
        "/home/stefan/projects/zebra.txt",
        "type-ahead buffer must reset after Enter navigation so typing 'z' selects zebra.txt"
    );

    // Open vertical split (both List), switch right pane to Grid -> left pane stays List.
    documentObject.dispatchEvent({ ctrlKey: true, key: "\\", type: "keydown" });
    await flushMicrotasks();
    documentObject.dispatchEvent({ ctrlKey: true, key: "2", type: "keydown" });
    await flushMicrotasks();
    assert.ok(system.harness.viewportHosts.right.querySelector(".sf-grid-view"), "right pane switches to Grid");
    assert.ok(
        system.harness.viewportHosts.left.querySelector(".sf-list-view"),
        "left pane must keep List view when right pane switches to Grid"
    );
    handle.dispose();
});

test("split/tab rollback, external split hydration, out-of-order unmount safety, modal sidebar guards, and registration/log fault isolation", async (testContext) => {
    // 1. Closing right pane's last tab preserves left selection; moveTab rolls back on host split rejection; external split hydrates right pane.
    const system = createSystemHarness();
    const documentObject = system.harness.context.documentObject;
    const leftPanelHost = documentObject.createElement("div");
    const leftFooterHost = documentObject.createElement("div");
    const rightPanelHost = documentObject.createElement("div");
    const handle = await activate(system.harness.context);
    testContext.after(() => handle.dispose());
    const firstLeftCleanup = system.harness.registered.leftViews[0].mount(leftPanelHost);
    system.harness.registered.leftFooters[0].mount(leftFooterHost);
    system.harness.registered.rightViews[0].mount(rightPanelHost);
    system.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    // Out-of-order remount into the SAME container: stale cleanup must NOT wipe remounted DOM.
    const secondLeftCleanup = system.harness.registered.leftViews[0].mount(leftPanelHost);
    firstLeftCleanup();
    assert.ok(
        leftPanelHost.childNodes.length > 0 && leftPanelHost.querySelector("[data-sf-places-list]"),
        "stale out-of-order unmount must not wipe newly mounted DOM in the same container"
    );

    // Modal guard on sidebar viewsList, placesList, footer, and right inspector.
    const alphaRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    assert.ok(alphaRow);
    alphaRow.click();
    await flushMicrotasks();
    system.harness.setModalOpen(true);
    leftPanelHost.querySelector('[data-sf-view-kind="trash"]').click();
    leftFooterHost.querySelector("[data-sf-footer-view-mode]").click();
    await flushMicrotasks();
    assert.ok(
        system.harness.viewportHosts.left.querySelector(".sf-list-view") &&
            system.harness.viewportHosts.left.textContent.includes("alpha.txt"),
        "sidebar and footer clicks must be ignored while a modal is open"
    );
    system.harness.setModalOpen(false);

    // External host split open (mount right then emit viewport:split-changed) must hydrate right pane & Shell tabs.
    assert.equal(system.harness.context.shell.setViewportSplit(true, { focusPane: "right" }), true);
    await flushMicrotasks();
    assert.ok(
        system.harness.viewportHosts.right.textContent.includes("alpha.txt"),
        "external viewport:split-changed open must hydrate right pane rows"
    );
    assert.ok(
        system.harness.getTabsState().panes.right?.tabs.length === 1,
        "external viewport:split-changed open must publish right pane Shell tabs"
    );

    // Closing right pane's only tab collapses split while preserving left pane's selected alpha.txt.
    const rightTabId = system.harness.getTabsState().panes.right.tabs[0].id;
    system.harness.getTabsState().onClose("right", rightTabId);
    await flushMicrotasks();
    assert.equal(system.harness.context.shell.isViewportSplit(), false);
    assert.equal(
        system.harness.viewportHosts.left.querySelector(".sf-item-selected")?.getAttribute("data-sf-entry-path"),
        "/home/stefan/alpha.txt",
        "closing right pane's last tab must preserve left pane selection"
    );

    // Dragging a tab from left to right when host rejects setViewportSplit must roll back tabs cleanly.
    documentObject.dispatchEvent({ ctrlKey: true, key: "t", type: "keydown" });
    await flushMicrotasks();
    const tabsBeforeMove = system.harness.getTabsState();
    assert.equal(tabsBeforeMove.panes.left.tabs.length, 2);
    const originalSetSplit = system.harness.context.shell.setViewportSplit;
    system.harness.context.shell.setViewportSplit = () => false;
    tabsBeforeMove.onMoveTab({
        sourcePaneId: "left",
        tabId: tabsBeforeMove.panes.left.tabs[1].id,
        targetIndex: 0,
        targetPaneId: "right",
    });
    await flushMicrotasks();
    system.harness.context.shell.setViewportSplit = originalSetSplit;
    assert.equal(system.harness.getTabsState().panes.right, null, "rejected moveTab split must roll back right pane");
    assert.equal(system.harness.getTabsState().panes.left.tabs.length, 2, "rejected moveTab must restore both left tabs");
    secondLeftCleanup();
    handle.dispose();

    // 2. core:vault:closed syncs Shell titlebar tabs back to Vault root.
    const vault = createMockPluginContext({
        files: [{ documentId: "doc-1", fileName: "one.md", relativePath: "sub/one.md", sizeBytes: 10 }],
        folders: ["sub"],
    });
    const vaultHandle = await activate(vault.context);
    testContext.after(() => vaultHandle.dispose());
    vault.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();
    vault.viewportHosts.left.querySelector('[data-sf-entry-path="sub"]').dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.equal(vault.getTabsState().panes.left.tabs[0].title, "sub");
    vault.emitEvent("core:vault:closed", {});
    await flushMicrotasks();
    assert.equal(
        vault.getTabsState().panes.left.tabs[0].title,
        "Vault",
        "core:vault:closed must sync Shell titlebar tabs back to Vault root"
    );
    vaultHandle.dispose();

    // 3. Synchronous context.log.info throw during activate() does not reject or leak registrations.
    const throwingLogSystem = createSystemHarness();
    throwingLogSystem.harness.context.log.info = () => {
        throw new Error("Simulated synchronous logger failure");
    };
    const safeHandle = await activate(throwingLogSystem.harness.context);
    assert.equal(throwingLogSystem.harness.registered.viewports.length, 1);
    safeHandle.dispose();
    assert.equal(throwingLogSystem.harness.registered.viewports.length, 0);

    // 4. Mid-registration throw in registerStatusItem disposes all earlier Shell contributions without leaking.
    const failingRegSystem = createSystemHarness();
    failingRegSystem.harness.context.shell.registerStatusItem = () => {
        throw new Error("Simulated mid-registration failure");
    };
    await assert.rejects(() => activate(failingRegSystem.harness.context), /Simulated mid-registration failure/);
    assert.equal(failingRegSystem.harness.registered.ribbonActions.length, 0, "ribbon action must be disposed on throw");
    assert.equal(failingRegSystem.harness.registered.viewports.length, 0, "viewport must be disposed on throw");
    assert.equal(failingRegSystem.harness.registered.leftViews.length, 0, "left view must be disposed on throw");
    assert.equal(failingRegSystem.harness.registered.leftFooters.length, 0, "left footer must be disposed on throw");
    assert.equal(failingRegSystem.harness.registered.rightViews.length, 0, "right view must be disposed on throw");
});

test("pinning via drag-and-drop, Ctrl+P, and context menu persists across STRAT-CONFIG single-string projection, core:config:changed, read-only mode, and stale config reads", async (testContext) => {
    testContext.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const entriesByDir = new Map([
        [
            "/home/stefan",
            [
                makeSystemEntry("/home/stefan", "projects", { isDir: true }),
                makeSystemEntry("/home/stefan", "music", { isDir: true }),
                makeSystemEntry("/home/stefan", "videos", { isDir: true }),
                makeSystemEntry("/home/stefan", "alpha.txt", { isDir: false }),
            ],
        ],
    ]);
    const system = createSystemHarness({ entriesByDir });
    const { configStore, context, emitEvent } = system.harness;

    // Simulate Stratomicon Core STRAT-CONFIG 0.8.0: 1-element string lists project as scalar strings
    // and every config mutation emits core:config:changed.
    const projectStratConfigValue = (value) =>
        Array.isArray(value) && value.length === 1 && typeof value[0] === "string"
            ? value[0]
            : Array.isArray(value)
              ? [...value]
              : value;
    context.config.setOption = async (key, value) => {
        configStore.set(key, projectStratConfigValue(value));
        emitEvent("core:config:changed", {
            event: { keys: [key], scope: { kind: "plugin", name: "stratomicon-files" }, type: "config_changed" },
        });
        return Object.fromEntries(configStore.entries());
    };
    context.config.removeOption = async (key) => {
        configStore.delete(key);
        emitEvent("core:config:changed", {
            event: { keys: [key], scope: { kind: "plugin", name: "stratomicon-files" }, type: "config_changed" },
        });
        return Object.fromEntries(configStore.entries());
    };

    const handle = await activate(context);
    testContext.after(() => handle.dispose());
    const documentObject = context.documentObject;
    const leftPanelHost = documentObject.createElement("div");
    documentObject.body.appendChild(leftPanelHost);
    system.harness.registered.leftViews[0].mount(leftPanelHost);
    context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();

    const pinnedHeading = leftPanelHost.querySelector("[data-sf-pinned-heading]");
    const pinnedList = leftPanelHost.querySelector("[data-sf-pinned-list]");
    assert.ok(pinnedHeading && pinnedList);
    pinnedHeading.setBoundingRect({ bottom: 124, height: 24, left: 0, right: 180, top: 100, width: 180 });
    pinnedList.setBoundingRect({ bottom: 220, height: 96, left: 0, right: 180, top: 124, width: 180 });

    const getPinnedDomPaths = () =>
        pinnedList.querySelectorAll("[data-sf-pinned-path]").map((node) => node.getAttribute("data-sf-pinned-path"));

    // 1. Dragging first folder onto empty PINNED survives STRAT-CONFIG scalar projection + core:config:changed.
    const projectsRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(projectsRow);
    projectsRow.dispatchEvent({ button: 0, clientX: 360, clientY: 150, pointerId: 41, type: "pointerdown" });
    documentObject.dispatchEvent({ clientX: 50, clientY: 160, pointerId: 41, type: "pointermove" });
    documentObject.dispatchEvent({ clientX: 50, clientY: 160, pointerId: 41, type: "pointerup" });
    testContext.mock.timers.tick(300);
    await flushImmediate();
    assert.equal(configStore.get("pinned_paths"), "/home/stefan/projects");
    assert.deepEqual(
        getPinnedDomPaths(),
        ["/home/stefan/projects"],
        "dragging first folder onto PINNED must stay pinned after STRAT-CONFIG single-string reload"
    );

    // 2. Pinning a second folder via Ctrl+P adds it alongside the first pin.
    const musicRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/music"]');
    assert.ok(musicRow);
    musicRow.click();
    await flushImmediate();
    documentObject.dispatchEvent({ ctrlKey: true, key: "p", type: "keydown" });
    await flushImmediate();
    assert.deepEqual(configStore.get("pinned_paths"), ["/home/stefan/projects", "/home/stefan/music"]);
    assert.deepEqual(
        getPinnedDomPaths(),
        ["/home/stefan/projects", "/home/stefan/music"],
        "Ctrl+P must append a second pin alongside the existing single-string pin"
    );

    // 3. Context menu Unpin down to 1 pin keeps the remaining pin intact; context menu Pin re-adds it.
    const musicRowAfter = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/music"]');
    assert.ok(musicRowAfter);
    musicRowAfter.dispatchEvent({ clientX: 360, clientY: 180, type: "contextmenu" });
    await flushImmediate();
    const unpinItem = system.harness.contextMenus.at(-1)?.items.find((item) => item.label === "Unpin");
    assert.ok(unpinItem, "pinned folder context menu must expose Unpin");
    unpinItem.onSelect();
    await flushImmediate();
    assert.equal(configStore.get("pinned_paths"), "/home/stefan/projects");
    assert.deepEqual(
        getPinnedDomPaths(),
        ["/home/stefan/projects"],
        "unpinning down to 1 pin must retain the remaining pin after core:config:changed"
    );

    const videosRow = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/videos"]');
    assert.ok(videosRow);
    videosRow.dispatchEvent({ clientX: 360, clientY: 200, type: "contextmenu" });
    await flushImmediate();
    const pinItem = system.harness.contextMenus.at(-1)?.items.find((item) => item.label === "Pin");
    assert.ok(pinItem, "unpinned folder context menu must expose Pin");
    pinItem.onSelect();
    await flushImmediate();
    assert.deepEqual(configStore.get("pinned_paths"), ["/home/stefan/projects", "/home/stefan/videos"]);
    assert.deepEqual(
        getPinnedDomPaths(),
        ["/home/stefan/projects", "/home/stefan/videos"],
        "context menu Pin must persist and render pinned folder"
    );

    // 4. Hiding 1 sidebar place also survives single-string STRAT-CONFIG round-trip.
    const placesList = leftPanelHost.querySelector("[data-sf-places-list]");
    const docsPlace = placesList?.querySelector('[data-sf-place-path="/home/stefan/Documents"]');
    assert.ok(docsPlace);
    docsPlace.dispatchEvent({ clientX: 50, clientY: 60, type: "contextmenu" });
    await flushImmediate();
    const hideItem = system.harness.contextMenus.at(-1)?.items.find((item) => item.label === "Hide");
    assert.ok(hideItem);
    hideItem.onSelect();
    await flushImmediate();
    assert.equal(configStore.get("hidden_places"), "/home/stefan/Documents");
    assert.equal(
        placesList.querySelector('[data-sf-place-path="/home/stefan/Documents"]'),
        null,
        "hiding 1 sidebar place must stay hidden after single-string core:config:changed reload"
    );

    // 5. Stale in-flight config.get resolving while a newer local pin write is still pending must not overwrite it.
    const staleReadGate = makeDeferred();
    const pendingWriteGate = makeDeferred();
    const originalConfigGet = context.config.get;
    const originalSetOption = context.config.setOption;
    let interceptFirstGet = true;
    let interceptFirstSet = true;
    context.config.get = async (scope, key = null) => {
        if (interceptFirstGet) {
            interceptFirstGet = false;
            return await staleReadGate.promise;
        }
        return originalConfigGet(scope, key);
    };
    context.config.setOption = async (key, value) => {
        if (interceptFirstSet) {
            interceptFirstSet = false;
            await pendingWriteGate.promise;
        }
        return originalSetOption(key, value);
    };
    emitEvent("core:config:changed", {
        event: { keys: ["pinned_paths"], scope: { kind: "plugin", name: "stratomicon-files" }, type: "config_changed" },
    });
    const musicRowForRace = system.harness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/music"]');
    assert.ok(musicRowForRace);
    musicRowForRace.click();
    await flushImmediate();
    documentObject.dispatchEvent({ ctrlKey: true, key: "p", type: "keydown" });
    await flushImmediate();
    staleReadGate.resolve({ hidden_places: "/home/stefan/Documents", pinned_paths: "/home/stefan/projects" });
    await flushImmediate();
    assert.deepEqual(
        getPinnedDomPaths(),
        ["/home/stefan/projects", "/home/stefan/videos", "/home/stefan/music"],
        "stale in-flight config.get resolving before pending write finishes must not overwrite local pin state"
    );
    pendingWriteGate.resolve();
    await flushImmediate();
    context.config.get = originalConfigGet;
    context.config.setOption = originalSetOption;
    assert.deepEqual(
        getPinnedDomPaths(),
        ["/home/stefan/projects", "/home/stefan/videos", "/home/stefan/music"],
        "committed local pin write must remain intact after post-write core:config:changed"
    );
    handle.dispose();

    // 6. Startup with pre-existing STRAT-CONFIG scalar pinned_paths and hidden_places restores both cleanly.
    const startupSystem = createSystemHarness({
        entriesByDir,
        initialConfig: {
            hidden_places: "/home/stefan/Documents",
            pinned_paths: "/home/stefan/projects",
        },
    });
    const startupHandle = await activate(startupSystem.harness.context);
    testContext.after(() => startupHandle.dispose());
    const startupDoc = startupSystem.harness.context.documentObject;
    const startupLeftHost = startupDoc.createElement("div");
    startupDoc.body.appendChild(startupLeftHost);
    startupSystem.harness.registered.leftViews[0].mount(startupLeftHost);
    startupSystem.harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();
    assert.ok(
        startupLeftHost.querySelector('[data-sf-pinned-path="/home/stefan/projects"]'),
        "startup must restore single-string pinned_paths from config.nom"
    );
    assert.equal(
        startupLeftHost.querySelector("[data-sf-places-list]")?.querySelector('[data-sf-place-path="/home/stefan/Documents"]'),
        null,
        "startup must honor single-string hidden_places from config.nom"
    );
    startupHandle.dispose();

    // 7. Read-only System-FS mode (system_fs:read only) still allows dragging unpinned folders to PINNED,
    // while keeping file drags disabled.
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
                    makeSystemEntry(dirPath, "projects", { isDir: true }),
                    makeSystemEntry(dirPath, "readme.txt", { isDir: false }),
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
    testContext.after(() => roHandle.dispose());
    const roDoc = roHarness.context.documentObject;
    const roLeftHost = roDoc.createElement("div");
    roDoc.body.appendChild(roLeftHost);
    roHarness.registered.leftViews[0].mount(roLeftHost);
    roHarness.context.shell.activateViewport(VIEWPORT_ID);
    await flushImmediate();

    const roPinnedList = roLeftHost.querySelector("[data-sf-pinned-list]");
    assert.ok(roPinnedList);
    roPinnedList.setBoundingRect({ bottom: 220, height: 96, left: 0, right: 180, top: 124, width: 180 });

    const roFileRow = roHarness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/readme.txt"]');
    const roFolderRow = roHarness.viewportHosts.left.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(roFileRow && roFolderRow);

    roFileRow.dispatchEvent({ button: 0, clientX: 360, clientY: 180, pointerId: 51, type: "pointerdown" });
    roDoc.dispatchEvent({ clientX: 50, clientY: 160, pointerId: 51, type: "pointermove" });
    assert.equal(roDoc.body.classList.contains("skit-is-dragging"), false, "read-only file must not start drag");
    roDoc.dispatchEvent({ clientX: 50, clientY: 160, pointerId: 51, type: "pointerup" });

    roFolderRow.dispatchEvent({ button: 0, clientX: 360, clientY: 150, pointerId: 52, type: "pointerdown" });
    roDoc.dispatchEvent({ clientX: 50, clientY: 160, pointerId: 52, type: "pointermove" });
    assert.equal(roDoc.body.classList.contains("skit-is-dragging"), true, "read-only unpinned folder must allow drag-to-pin");
    roDoc.dispatchEvent({ clientX: 50, clientY: 160, pointerId: 52, type: "pointerup" });
    testContext.mock.timers.tick(300);
    await flushImmediate();
    assert.deepEqual(
        roHarness.configStore.get("pinned_paths"),
        ["/home/stefan/projects"],
        "dragging an unpinned folder onto PINNED in read-only mode must pin it"
    );
    assert.ok(roLeftHost.querySelector('[data-sf-pinned-path="/home/stefan/projects"]'));
    roHandle.dispose();
});
