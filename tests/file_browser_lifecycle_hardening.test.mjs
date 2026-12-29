// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { resolveExplorerDropTarget } from "../ui/file_browser_interactions.js";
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

test("activate rolls back registrations on throw and window mount cleans up listeners if initialize rejects", async () => {
    // 1. Mid-registration throw in registerSettingsSection disposes earlier registerWindowType registration.
    const failingActivate = createSystemHarness();
    failingActivate.harness.context.shell.registerSettingsSection = () => {
        throw new Error("Simulated settings registration failure");
    };
    await assert.rejects(() => activate(failingActivate.harness.context), /Simulated settings registration failure/);
    assert.equal(failingActivate.harness.registered.windowTypes.length, 0, "window type must be disposed on throw");

    // 2. Fatal initialize rejection during window mount tears down drawers, commands, and keydown listeners.
    const { harness } = createSystemHarness({ capabilities: { platform: "" } });
    harness.context.shell.getPlatformCapabilities = () => {
        throw new Error("Simulated capabilities failure");
    };
    const handle = await activate(harness.context);
    harness.mountWindow();
    await flushMicrotasks();

    assert.equal(harness.registered.drawers.left.length, 0, "left drawer must be disposed on fatal init failure");
    assert.equal(harness.registered.drawers.right.length, 0, "right drawer must be disposed on fatal init failure");
    assert.equal(harness.registered.commands.length, 0, "commands must be disposed on fatal init failure");
    const docKeyListeners = harness.context.documentObject.body.listeners.get("keydown")?.size ?? 0;
    assert.equal(docKeyListeners, 0, "document keydown shortcut listener must be removed on fatal init failure");
    handle.dispose();
});

test("core:vault:closed preserves System-FS views and cleanly resets Vault state including in-flight refreshes", async () => {
    // 1. System-FS mode must ignore core:vault:closed completely.
    const sys = createSystemHarness();
    const sysHandle = await activate(sys.harness.context);
    sys.harness.mountWindow();
    await flushMicrotasks();
    assert.ok(getPane(sys.harness, "left").textContent.includes("alpha.txt"));

    sys.harness.emitEvent("core:vault:closed", {});
    await flushMicrotasks();
    assert.ok(
        getPane(sys.harness, "left").textContent.includes("alpha.txt"),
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
    const handle = await activate(vaultHarness.context);
    vaultHarness.mountWindow();
    await flushMicrotasks();

    const rootRow = getPane(vaultHarness, "left").querySelector('[data-sf-entry-path="root.md"]');
    rootRow.click();
    await flushMicrotasks();
    assert.ok(getStatusSummaryText(vaultHarness).includes("1 selected"));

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

    const subRow = getPane(vaultHarness, "left").querySelector('[data-sf-entry-path="sub"]');
    subRow.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();

    vaultHarness.emitEvent("core:vault:closed", {});
    slowListing.resolve([
        { documentId: "doc-1", fileName: "one.md", relativePath: "sub/one.md", sizeBytes: 10 },
    ]);
    await flushMicrotasks();

    assert.equal(
        getPane(vaultHarness, "left").querySelectorAll("[data-sf-entry-path]").length,
        0,
        "in-flight refresh started before vault close must not repopulate closed vault rows"
    );
    assert.equal(
        getStatusSummaryText(vaultHarness),
        "Files (Vault): 0 items",
        "status summary must clear selection count when vault closes"
    );

    vaultHarness.context.transport.listVaultFiles = async () => [
        { documentId: "doc-new", fileName: "fresh.md", relativePath: "fresh.md", sizeBytes: 42 },
    ];
    vaultHarness.context.transport.listFolders = async () => [];
    vaultHarness.emitEvent("core:vault:opened", { vaultPath: "/vault-two" });
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.ok(
        getPane(vaultHarness, "left").textContent.includes("fresh.md"),
        "switching vaults must reset tabs to the new vault root"
    );

    handle.dispose();
});

test("failed navigation rolls back location, breadcrumbs, and rows; watch and multi-window races stay clean", async () => {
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
    sys.harness.mountWindow();
    await flushMicrotasks();

    // 1. Navigate to missing folder via Ctrl+L -> must roll back to /home/stefan and keep UI consistent.
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const addressInput = getPane(sys.harness, "left").querySelector('[data-sf-address-input="main"]');
    addressInput.value = "/home/stefan/does-not-exist";
    addressInput.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();

    assert.ok(
        getPane(sys.harness, "left").textContent.includes("alpha.txt"),
        "failed navigation must keep previous folder entries visible"
    );
    const crumbs = [...getPane(sys.harness, "left").querySelectorAll("[data-sf-crumb-path]")].map((el) =>
        el.getAttribute("data-sf-crumb-path")
    );
    assert.deepEqual(crumbs, ["/home/stefan"], "breadcrumbs must roll back to previous directory on fetch error");

    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    assert.equal(
        addressInput.value,
        "/home/stefan",
        "rolled-back location must remain /home/stefan after failed navigation"
    );
    addressInput.dispatchEvent({ key: "Escape", type: "keydown" });

    // 2. Navigate away while unwatchDirectory is pending -> stale epoch must NOT call watchDirectory for superseded path.
    const watchCountBefore = sys.watchCalls.length;
    holdUnwatch = true;
    const projectsRow = getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/projects"]');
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

    // 3. Mounting a second sibling window watches both windows, and dispose() cancels both watches concurrently.
    sys.harness.mountWindow();
    await flushMicrotasks();
    assert.equal(sys.harness.getMountedWindows().length, 2);

    const unwatchesBeforeDispose = sys.unwatchCalls.length;
    handle.dispose();
    await flushMicrotasks();
    assert.ok(
        sys.unwatchCalls.length >= unwatchesBeforeDispose + 2,
        "dispose must unwatch all mounted sibling windows"
    );
});

test("legacy start_split config stays ignored and background core events defer while hidden", async () => {
    const sys = createSystemHarness({
        initialConfig: { start_split: true },
    });
    const handle = await activate(sys.harness.context);
    sys.harness.mountWindow();
    await flushMicrotasks();
    assert.equal(sys.harness.getWindowContainer().querySelector('[data-sf-split-gutter="true"]'), null);
    assert.equal(sys.harness.getWindowContainer().querySelector(".sf-tabbar"), null);

    // Hide document (workspace switch / background) -> core events defer without RPCs.
    sys.harness.context.documentObject.visibilityState = "hidden";
    sys.harness.context.documentObject.dispatchEvent({ type: "visibilitychange" });
    await flushMicrotasks();

    const listCallsWhileHiddenBefore = sys.listDirCalls.length;
    sys.harness.emitEvent("core:document:updated", {});
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.equal(
        sys.listDirCalls.length,
        listCallsWhileHiddenBefore,
        "background core:* events must not run directory RPCs while window document is hidden"
    );

    // Returning to visible refreshes deferred dirty state cleanly without split chrome.
    sys.harness.context.documentObject.visibilityState = "visible";
    sys.harness.context.documentObject.dispatchEvent({ type: "visibilitychange" });
    await flushMicrotasks();
    assert.equal(sys.harness.getWindowContainer().querySelector('[data-sf-split-gutter="true"]'), null);
    assert.ok(
        sys.listDirCalls.length > listCallsWhileHiddenBefore,
        "deferred dirty state must refresh when window returns to visible"
    );

    handle.dispose();
});

test("expanded inline tree children re-sort on Settings sort change and do not load subtrees in grid view", async () => {
    const sys = createSystemHarness();
    const handle = await activate(sys.harness.context);
    sys.harness.mountWindow();
    await flushMicrotasks();

    const expandBtn = getPane(sys.harness, "left").querySelector('[data-sf-expand-dir="/home/stefan/projects"]');
    assert.ok(expandBtn);
    expandBtn.click();
    await flushMicrotasks();

    const getChildOrder = () =>
        [...getPane(sys.harness, "left").querySelectorAll("[data-sf-entry-path]")]
            .map((el) => el.getAttribute("data-sf-entry-path"))
            .filter((p) => p.startsWith("/home/stefan/projects/"));

    assert.deepEqual(getChildOrder(), [
        "/home/stefan/projects/aardvark.txt",
        "/home/stefan/projects/zebra.txt",
    ]);

    sys.harness.mountSettings();
    await flushMicrotasks();
    const sortSelect = sys.harness.settingsHost.querySelector("[data-sf-settings-sort]");
    sortSelect.value = "size";
    sortSelect.dispatchEvent({ type: "change" });
    await flushMicrotasks();

    assert.deepEqual(
        getChildOrder(),
        ["/home/stefan/projects/zebra.txt", "/home/stefan/projects/aardvark.txt"],
        "expanded inline subtree children must re-sort when Settings sort field changes"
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
    const searchInput = getPane(sys.harness, "left").querySelector('[data-sf-search-input="main"]');
    searchInput.value = "   ";
    searchInput.dispatchEvent({ type: "input" });
    await new Promise((resolve) => setTimeout(resolve, 110));
    assert.ok(
        getPane(sys.harness, "left").querySelector('[data-sf-expand-dir="/home/stefan/projects"]'),
        "whitespace-only search query must keep tree chevrons visible"
    );

    handle.dispose();
});

test("shortcut guards protect focused buttons, selects, and Trash pinning; address blur cancels cleanly", async () => {
    const sys = createSystemHarness();
    const handle = await activate(sys.harness.context);
    sys.harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = sys.harness.getDrawerHost("left");
    const alphaRow = getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    alphaRow.click();
    await flushMicrotasks();

    const focusBtn = getPane(sys.harness, "left").querySelector("button");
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
        getPane(sys.harness, "left").querySelectorAll(".sf-item-selected").length,
        1,
        "Escape inside unrelated select must not clear pane selection"
    );

    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const addressInput = getPane(sys.harness, "left").querySelector('[data-sf-address-input="main"]');
    const rowNodeBeforeBlur = getPane(sys.harness, "left").querySelector(
        '[data-sf-entry-path="/home/stefan/alpha.txt"]'
    );
    const statusCountBeforeBlur = sys.harness.statusHistory.length;
    addressInput.value = "/invalid/partial";
    addressInput.dispatchEvent({ type: "blur" });
    assert.equal(addressInput.hidden, true, "blur must hide address input");
    assert.equal(
        getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]'),
        rowNodeBeforeBlur,
        "address blur must not detach file row DOM nodes before click fires"
    );
    assert.equal(
        sys.harness.statusHistory.length,
        statusCountBeforeBlur,
        "address blur must cancel without toasting an error"
    );

    sys.harness.getDrawerHost("left").querySelector('[data-sf-view-kind="trash"]').click();
    await flushMicrotasks();
    const trashedFolderRow = getPane(sys.harness, "left").querySelector(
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
    sys.harness.mountWindow();
    await flushMicrotasks();

    const body = getPane(sys.harness, "left").querySelector(".sf-pane-body");
    const contentHost = getPane(sys.harness, "left").querySelector(".sf-content-host");
    const marqueeBox = getPane(sys.harness, "left").querySelector(".sf-marquee-box");
    body._rect = { bottom: 300, height: 300, left: 0, right: 400, top: 0, width: 400 };

    const projRow = getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    const alphaRow = getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    const notesRow = getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/notes.md"]');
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
        [...getPane(sys.harness, "left").querySelectorAll(".sf-item-selected")].map((el) =>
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
        [...getPane(sys.harness, "left").querySelectorAll(".sf-item-selected")].map((el) =>
            el.getAttribute("data-sf-entry-path")
        ),
        ["/home/stefan/projects", "/home/stefan/alpha.txt"],
        "shrinking an additive marquee must deselect items no longer inside the box while preserving initial selection"
    );

    sys.harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(marqueeBox.hidden, true);
    assert.equal(sys.harness.context.documentObject.body.listeners.get("pointermove")?.size ?? 0, 0);

    handle.dispose();
});

test("async entry context menu race, place rename basename/pinned sync, unbound Ctrl+3, and external drop guards", async () => {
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
    const handle = await activate(sys.harness.context);
    sys.harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = sys.harness.getDrawerHost("left");
    const alphaRow = getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    const projRow = getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    alphaRow.dispatchEvent({ clientX: 10, clientY: 10, type: "contextmenu" });
    projRow.dispatchEvent({ clientX: 20, clientY: 20, type: "contextmenu" });
    const folderMenuBeforeResolve = getContextMenuLabels(sys.harness);
    assert.ok(folderMenuBeforeResolve.includes("Open folder"));

    appsGate.resolve([{ command: "code", id: "code.desktop", isDefault: true, name: "VS Code" }]);
    await flushMicrotasks();
    assert.deepEqual(
        getContextMenuLabels(sys.harness),
        folderMenuBeforeResolve,
        "stale async file menu must not pop open over a newer synchronous folder context menu"
    );
    sys.harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });

    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "3", type: "keydown" });
    await flushMicrotasks();
    assert.equal(
        getPane(sys.harness, "left").querySelector(".sf-columns-view"),
        null,
        "Ctrl+3 must remain unbound and never mount a Columns view"
    );
    assert.ok(
        getPane(sys.harness, "left").querySelector(".sf-list-view"),
        "Ctrl+3 must leave the current List view intact"
    );

    const docsPlaceBtn = leftDrawer.querySelector('[data-sf-place-path="/home/stefan/Documents"]');
    assert.ok(docsPlaceBtn);
    docsPlaceBtn.dispatchEvent({ clientX: 15, clientY: 15, type: "contextmenu" });
    const renamePlaceItem = findContextMenuButton(sys.harness, "Rename...");
    assert.ok(renamePlaceItem);
    renamePlaceItem.click();
    await flushMicrotasks();
    const promptInput = sys.harness.context.documentObject.body.querySelector("[data-skit-prompt-input]");
    const confirmBtn = sys.harness.context.documentObject.body.querySelector("[data-skit-dialog-confirm]");
    assert.ok(promptInput && confirmBtn);
    assert.equal(promptInput.value, "Documents", "place rename must prefill actual directory basename, not label");
    promptInput.value = "Archive";
    confirmBtn.click();
    await flushMicrotasks();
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
        navigation: {
            location: {
                data: { path: "/home/stefan" },
                icon: null,
                key: "/home/stefan",
                kind: "directory",
                title: "Home",
                tooltip: "/home/stefan",
            },
        },
        pane: {
            refs: { body, contentHost: body, root },
            visibleRows: [
                { entry: { isDir: true, path: "/home/stefan/docs" } },
            ],
        },
        ui: STRATOMICON_UI,
    };
    const session = { items: ["/home/stefan/docs"], mode: "move", sourceZone: "main" };

    assert.equal(resolveExplorerDropTarget(state, 0, 0, session), null);

    const crumbTarget = resolveExplorerDropTarget(state, 30, 12, session);
    assert.ok(crumbTarget);
    assert.equal(crumbTarget.target.path, "/home");
    assert.equal(crumbTarget.scrollContainer, null, "breadcrumb target above body must not auto-scroll body");

    state.capabilities.mode = "vault";
    state.capabilities.canMoveFolder = false;
    state.pane.visibleRows = [{ entry: { isDir: true, path: "docs" } }];
    visibleCrumb.setAttribute("data-sf-drop-dir", "");
    assert.equal(
        resolveExplorerDropTarget(state, 30, 12, { items: ["docs"], mode: "copy", sourceZone: "main" }),
        null,
        "Vault copy drag containing a folder must not advertise directory drop target"
    );
    assert.equal(
        resolveExplorerDropTarget(state, 30, 12, { items: ["docs"], mode: "move", sourceZone: "main" }),
        null,
        "Vault move drag containing a folder without canMoveFolder must not advertise directory drop target"
    );
});

test("out-of-order drawer remount cleanup, toolbar New window, and folder Open in new window work cleanly", async () => {
    const sys = createSystemHarness();
    const handle = await activate(sys.harness.context);
    const { windowId: win1 } = sys.harness.mountWindow();
    await flushMicrotasks();

    // 1. Out-of-order drawer remount: mounting replacement Left drawer then invoking old cleanup must NOT wipe new mount.
    const secondLeftHost = sys.harness.context.documentObject.createElement("div");
    const firstLeftHost = sys.harness.context.documentObject.createElement("div");
    const firstLeftCleanup = sys.harness.registered.drawers.left[0].mount(firstLeftHost);
    const secondLeftCleanup = sys.harness.registered.drawers.left[0].mount(secondLeftHost);
    firstLeftCleanup();
    assert.ok(secondLeftHost.textContent.includes("Home"), "stale unmount callback must not clobber active drawer mount");

    // 2. Single-view window omits tabbar and split gutter; toolbar New window spawns an independent sibling window.
    assert.equal(sys.harness.getWindowContainer(win1).querySelector(".sf-tabbar"), null);
    assert.equal(sys.harness.getWindowContainer(win1).querySelector('[data-sf-split-gutter="true"]'), null);
    const newWinBtn = getPane(sys.harness, win1).querySelector('[data-sf-new-window="main"]');
    assert.ok(newWinBtn);
    newWinBtn.click();
    await flushMicrotasks();
    assert.equal(sys.harness.getMountedWindows().length, 2);

    // 3. Folder context menu Open in new window spawns a window directly at that folder, and closing one preserves siblings.
    const projectsRow = getPane(sys.harness, win1).querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(projectsRow);
    projectsRow.dispatchEvent({ clientX: 40, clientY: 40, type: "contextmenu" });
    const openNewWinItem = findContextMenuButton(sys.harness, "Open in new window");
    assert.ok(openNewWinItem, "folder context menu must expose Open in new window");
    openNewWinItem.click();
    await flushMicrotasks();
    assert.equal(sys.harness.getMountedWindows().length, 3);
    const win3Id = sys.harness.getMountedWindows()[2].windowId;
    assert.equal(getCurrentTitle(sys.harness, win3Id), "projects");

    const win2Id = sys.harness.getMountedWindows()[1].windowId;
    sys.harness.unmountWindow(win2Id);
    await flushMicrotasks();
    assert.equal(sys.harness.getMountedWindows().length, 2);
    assert.equal(getCurrentTitle(sys.harness, win3Id), "projects");

    secondLeftCleanup();
    handle.dispose();
});

test("place Trash/Hide, Settings controls, executable toggle, Trash restore, history rollback, and watch events", async () => {
    const sys = createSystemHarness({
        initialConfig: { pinned_paths: ["/home/stefan/Documents"] },
    });
    const handle = await activate(sys.harness.context);
    sys.harness.mountSettings();
    sys.harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = sys.harness.getDrawerHost("left");
    const settingsHost = sys.harness.settingsHost;

    // Select alpha.txt in left pane, then Trash pinned sidebar place -> selection stays intact and pin is pruned.
    const alphaRow = getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    alphaRow.click();
    await flushMicrotasks();

    const docsPlaceBtn = leftDrawer.querySelector('[data-sf-place-path="/home/stefan/Documents"]');
    docsPlaceBtn.dispatchEvent({ clientX: 15, clientY: 15, type: "contextmenu" });
    const trashPlaceItem = findContextMenuButton(sys.harness, "Trash");
    assert.ok(trashPlaceItem);
    trashPlaceItem.click();
    await flushMicrotasks();
    assert.deepEqual(sys.trashCalls[0], ["/home/stefan/Documents"]);
    assert.equal(
        sys.harness.configStore.has("pinned_paths"),
        false,
        "trashing a pinned place must prune pinned_paths"
    );
    assert.equal(
        getPane(sys.harness, "left").querySelectorAll(".sf-item-selected").length,
        1,
        "trashing a sidebar place must preserve focused pane selection"
    );

    // Hide place via context menu, then restore via Settings reset button.
    const docsPlaceBtnAgain = leftDrawer.querySelector('[data-sf-place-path="/home/stefan/Documents"]');
    if (docsPlaceBtnAgain) {
        docsPlaceBtnAgain.dispatchEvent({ clientX: 15, clientY: 15, type: "contextmenu" });
        findContextMenuButton(sys.harness, "Hide")?.click();
        await flushMicrotasks();
        assert.deepEqual(sys.harness.configStore.get("hidden_places"), ["/home/stefan/Documents"]);
        const resetBtn = settingsHost.querySelector("[data-sf-settings-reset-places]");
        resetBtn.click();
        await flushMicrotasks();
        assert.equal(sys.harness.configStore.has("hidden_places"), false);
    }

    // Exercise Settings controls: viewMode, foldersFirst, hidden (no startSplit), and Open Files button.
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
    assert.equal(settingsHost.querySelector("[data-sf-settings-split]"), null, "removed split toggle must not render");
    await flushMicrotasks();
    assert.equal(sys.harness.configStore.get("view_mode"), "grid");
    assert.equal(sys.harness.configStore.get("folders_first"), false);
    assert.equal(sys.harness.configStore.get("show_hidden"), true);

    const openFilesBtn = settingsHost.querySelector('[data-sf-settings-open-files="true"]');
    assert.ok(openFilesBtn, "Settings card must render Open Files launch button");
    assert.equal(openFilesBtn.textContent, "Open Files");
    openFilesBtn.click();
    await flushMicrotasks();
    assert.equal(sys.harness.getSettingsClosedCount(), 1);
    assert.deepEqual(sys.harness.spawnedWindows, [{ spawnOptions: {}, typeId: "stratomicon-files:files-browser" }]);
    const spawnedExtraWindow = sys.harness.getMountedWindows()[1];
    if (spawnedExtraWindow) {
        sys.harness.unmountWindow(spawnedExtraWindow.windowId);
        await flushMicrotasks();
    }

    // Toggle executable via file context menu on Linux.
    const alphaTile = getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    alphaTile.dispatchEvent({ clientX: 25, clientY: 25, type: "contextmenu" });
    await flushMicrotasks();
    const execItem = findContextMenuButton(sys.harness, "Make executable");
    assert.ok(execItem);
    execItem.click();
    await flushMicrotasks();
    assert.deepEqual(sys.chmodCalls[0], { executable: true, filePath: "/home/stefan/alpha.txt" });

    // Trailing-slash address bar submit matches normalized current path without reloading.
    const listCountBeforeAddress = sys.listDirCalls.length;
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const addressInput = getPane(sys.harness, "left").querySelector('[data-sf-address-input="main"]');
    addressInput.value = "/home/stefan/";
    addressInput.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    assert.equal(
        sys.listDirCalls.length,
        listCountBeforeAddress,
        "normalized trailing-slash address submit must be a no-op"
    );

    // Targeted core:fs:changed watch event refreshes the matching watched pane.
    const activeWatchId = sys.watchCalls[0].watchId;
    const listCountBeforeFsEvent = sys.listDirCalls.length;
    sys.harness.emitEvent("core:fs:changed", { event: { watchId: activeWatchId } });
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.ok(sys.listDirCalls.length > listCountBeforeFsEvent, "matching watchId must trigger targeted pane refresh");

    // Ctrl+A, Ctrl+Space, Ctrl+H, and Trash Restore via context menu.
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "a", type: "keydown" });
    assert.equal(getPane(sys.harness, "left").querySelectorAll(".sf-item-selected").length, 3);
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: " ", type: "keydown" });
    assert.equal(getPane(sys.harness, "left").querySelectorAll(".sf-item-selected").length, 2);
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "h", type: "keydown" });
    await flushMicrotasks();
    assert.equal(sys.harness.configStore.get("show_hidden"), false);

    sys.harness.getDrawerHost("left").querySelector('[data-sf-view-kind="trash"]').click();
    await flushMicrotasks();
    const trashedRow = getPane(sys.harness, "left").querySelector(
        '[data-sf-entry-path="/home/stefan/.local/share/Trash/files/old-folder"]'
    );
    trashedRow.dispatchEvent({ clientX: 20, clientY: 20, type: "contextmenu" });
    const restoreItem = findContextMenuButton(sys.harness, "Restore");
    assert.ok(restoreItem);
    restoreItem.click();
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

test("resolveExplorerDropTarget matches Sidebar Trash, Sidebar Places, cross-window pane body, and clips scrolled-off external drops", async () => {
    const sys = createSystemHarness();
    const handle = await activate(sys.harness.context);
    sys.harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = sys.harness.getDrawerHost("left");

    // Configure rects on pane body and a scrolled-off folder row positioned above body.top.
    const body = getPane(sys.harness, "left").querySelector(".sf-pane-body");
    body._rect = { bottom: 300, height: 220, left: 0, right: 400, top: 80, width: 400 };
    const projRow = getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    projRow._rect = { bottom: 60, height: 30, left: 10, right: 380, top: 30, width: 370 };

    // External OS drop at (50, 45) hits scrolled-off projRow rect outside body -> falls back to /home/stefan.
    sys.harness.triggerExternalFileDrop({
        clientX: 50,
        clientY: 45,
        paths: ["/tmp/drop-file.txt"],
    });
    await flushMicrotasks();
    assert.equal(
        sys.copyCalls[0].targetDir,
        "/home/stefan",
        "scrolled-off folder row above pane body must not intercept external OS file drop"
    );

    // Re-query the refreshed row inside body and drop on it -> must target /home/stefan/projects.
    const refreshedProjRow = getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    refreshedProjRow._rect = { bottom: 130, height: 30, left: 10, right: 380, top: 100, width: 370 };
    sys.harness.triggerExternalFileDrop({
        clientX: 50,
        clientY: 115,
        paths: ["/tmp/drop-file-2.txt"],
    });
    await flushMicrotasks();
    assert.equal(sys.copyCalls[1].targetDir, "/home/stefan/projects");

    // Verify Sidebar Trash, Sidebar Places, and pane folder row resolution directly via resolveExplorerDropTarget.
    const currentProjRow = getPane(sys.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(currentProjRow);
    currentProjRow._rect = { bottom: 130, height: 30, left: 10, right: 380, top: 100, width: 370 };
    const trashEl = leftDrawer.querySelector("[data-sf-drop-trash]");
    trashEl._rect = { bottom: 260, height: 28, left: 0, right: 180, top: 232, width: 180 };
    const placeEl = leftDrawer.querySelector('[data-sf-place-path="/home/stefan/Documents"]');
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
        navigation: {
            location: {
                data: { path: "/home/stefan/projects" },
                icon: null,
                key: "/home/stefan/projects",
                kind: "directory",
                title: "projects",
                tooltip: "/home/stefan/projects",
            },
        },
        pane: {
            refs: { body, contentHost: body, root: getPane(sys.harness, "left") },
            visibleRows: [{ entry: { isDir: false, path: "/home/stefan/alpha.txt" } }],
        },
        ui: STRATOMICON_UI,
    };
    const fileSession = { items: ["/home/stefan/alpha.txt"], mode: "move", sourceZone: "main" };
    assert.equal(resolveExplorerDropTarget(mockState, 50, 245, fileSession)?.target.kind, "trash");
    assert.equal(resolveExplorerDropTarget(mockState, 50, 85, fileSession)?.target.path, "/home/stefan/Documents");
    assert.equal(resolveExplorerDropTarget(mockState, 50, 115, fileSession)?.target.path, "/home/stefan/projects");

    handle.dispose();
});

test("activate links host context.signal abort to idempotent full plugin disposal", async () => {
    const hostAbort = new AbortController();
    const harness = createMockPluginContext({
        files: [{ documentId: "doc-1", fileName: "note.nom", isNom: true, relativePath: "note.nom", sizeBytes: 12 }],
        signal: hostAbort.signal,
    });
    const handle = await activate(harness.context);
    harness.mountWindow();
    await flushMicrotasks();

    assert.equal(harness.registered.windowTypes.length, 1);
    assert.ok(getPane(harness, "left"));

    hostAbort.abort();
    assert.equal(harness.registered.windowTypes.length, 0);
    assert.equal(harness.registered.settingsSections.length, 0);
    assert.equal(harness.registered.drawers.left.length, 0);
    assert.equal(getPane(harness, "left"), null);

    // Calling handle.dispose() after host abort must be a safe idempotent no-op.
    assert.doesNotThrow(() => handle.dispose());
});

test("type-ahead quick jump matches, cycles and wraps, respects focus/modal/hidden guards, resets on Escape and hide, and clears timer on dispose", async (testContext) => {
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
    system.harness.mountWindow();
    await flushImmediate();

    const getSelectedPaths = () =>
        getPane(system.harness, "left")
            .querySelectorAll(".sf-item-selected")
            .map((node) => node.getAttribute("data-sf-entry-path"));
    const getCursorPath = () =>
        getPane(system.harness, "left").querySelector(".sf-item-cursor")?.getAttribute("data-sf-entry-path") ?? null;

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

    const toolbarButton = getPane(system.harness, "left").querySelector("button");
    assert.ok(toolbarButton);
    documentObject.dispatchEvent({ key: "n", target: toolbarButton, type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/alpha.txt"], "type-ahead must ignore focused buttons");

    // Window hide resets buffer and suspends type-ahead while hidden.
    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    documentObject.dispatchEvent({ key: "a", type: "keydown" });
    assert.deepEqual(getSelectedPaths(), ["/home/stefan/alpha.txt"]);

    documentObject.visibilityState = "hidden";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    documentObject.dispatchEvent({ key: "n", type: "keydown" });
    documentObject.visibilityState = "visible";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    await flushImmediate();
    assert.deepEqual(
        getSelectedPaths(),
        ["/home/stefan/alpha.txt"],
        "hidden window must ignore type-ahead keystrokes"
    );

    documentObject.dispatchEvent({ key: "p", type: "keydown" });
    assert.deepEqual(
        getSelectedPaths(),
        ["/home/stefan/projects"],
        "hiding window must reset type-ahead buffer so 'p' matches projects rather than 'ap'"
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
    system.harness.mountWindow();
    await flushMicrotasks();

    // Open address editor and complete longest common prefix across multiple directories.
    documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const addressInput = getPane(system.harness, "left").querySelector('[data-sf-address-input="main"]');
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
    const { windowId: winId } = system.harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = system.harness.getDrawerHost("left", winId);
    const leftPanel = leftDrawer.querySelector(".sf-left-panel");
    const pinnedHeading = leftDrawer.querySelector("[data-sf-pinned-heading]");
    const pinnedList = leftDrawer.querySelector("[data-sf-pinned-list]");
    const trashButton = leftDrawer.querySelector("[data-sf-drop-trash]");
    assert.ok(pinnedHeading && pinnedList && trashButton);
    leftPanel?.setBoundingRect({ bottom: 400, height: 400, left: 0, right: 180, top: 0, width: 180 });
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

    const dragEntryTransfer = async (sourceElement, startX, startY, endX, endY, pointerId) => {
        sourceElement.dispatchEvent({
            button: 0,
            clientX: startX,
            clientY: startY,
            pointerId,
            type: "pointerdown",
        });
        return await system.harness.dropTransfer(winId, { localX: endX, localY: endY });
    };

    // 1. Dragging a regular file onto empty PINNED list does NOT pin it.
    const alphaRow = getPane(system.harness, winId).querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    assert.ok(alphaRow);
    await dragEntryTransfer(alphaRow, 360, 190, 50, 160, 9);
    await flushMicrotasks();
    assert.equal(
        system.harness.configStore.has("pinned_paths"),
        false,
        "dragging a file onto empty PINNED list must not pin it"
    );

    // 2. Dragging a folder onto PINNED pins it and persists pinned_paths.
    const projectsRow = getPane(system.harness, winId).querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(projectsRow);
    await dragEntryTransfer(projectsRow, 360, 150, 50, 112, 10);
    await flushMicrotasks();
    assert.deepEqual(
        system.harness.configStore.get("pinned_paths"),
        ["/home/stefan/projects"],
        "dragging a folder onto PINNED must persist pinned_paths"
    );
    assert.ok(leftDrawer.querySelector('[data-sf-pinned-path="/home/stefan/projects"]'));

    // 3. Dragging a regular file onto PINNED heading also does NOT pin it.
    await dragEntryTransfer(alphaRow, 360, 190, 50, 112, 11);
    await flushMicrotasks();
    assert.deepEqual(
        system.harness.configStore.get("pinned_paths"),
        ["/home/stefan/projects"],
        "dragging a file onto PINNED heading must not add it to pinned_paths"
    );

    // 4. Pin two more folders so we can test drag-reorder within pinnedList.
    const musicRow = getPane(system.harness, winId).querySelector('[data-sf-entry-path="/home/stefan/music"]');
    const videosRow = getPane(system.harness, winId).querySelector('[data-sf-entry-path="/home/stefan/videos"]');
    assert.ok(musicRow && videosRow);
    await dragEntryTransfer(musicRow, 360, 170, 50, 112, 12);
    await flushMicrotasks();
    await dragEntryTransfer(videosRow, 360, 210, 50, 112, 13);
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
    const videosPin = leftDrawer.querySelector('[data-sf-pinned-path="/home/stefan/videos"]');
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
    const movedVideosPin = leftDrawer.querySelector('[data-sf-pinned-path="/home/stefan/videos"]');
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
    const projectsPin = leftDrawer.querySelector('[data-sf-pinned-path="/home/stefan/projects"]');
    const currentMusicRow = getPane(system.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/music"]');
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

test("optional legacy session persistence saves debounced path, restores valid sessions with safe fallbacks, and clears keys when disabled", async (testContext) => {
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

    // 1. Enable Restore last session in Settings -> debounced save on navigation -> OFF clears session_path.
    const first = createSystemHarness({ entriesByDir: buildEntries() });
    const firstHandle = await activate(first.harness.context);
    const documentObject = first.harness.context.documentObject;
    first.harness.mountSettings();
    first.harness.mountWindow();
    await flushImmediate();

    const restoreToggle = first.harness.settingsHost.querySelector("[data-sf-settings-restore-session]");
    assert.ok(restoreToggle);
    assert.equal(restoreToggle.getAttribute("aria-checked"), "false");
    restoreToggle.click();
    await flushImmediate();
    assert.equal(first.harness.configStore.get("restore_session"), true);
    assert.equal(restoreToggle.getAttribute("aria-checked"), "true");

    // Navigate into projects and confirm debounce waits 250ms before persisting.
    const projectsRow = getPane(first.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(projectsRow);
    projectsRow.dispatchEvent({ type: "dblclick" });
    await flushImmediate();
    testContext.mock.timers.tick(200);
    await flushImmediate();
    assert.notEqual(
        first.harness.configStore.get("session_path"),
        "/home/stefan/projects",
        "session_path persistence must be debounced"
    );
    testContext.mock.timers.tick(60);
    await flushImmediate();
    assert.equal(first.harness.configStore.get("session_path"), "/home/stefan/projects");

    // Turning Restore last session OFF clears session_path.
    restoreToggle.click();
    await flushImmediate();
    assert.equal(first.harness.configStore.get("restore_session"), false);
    assert.equal(first.harness.configStore.has("session_path"), false);

    // Subsequent navigation must not re-persist session paths while disabled.
    documentObject.dispatchEvent({ altKey: true, key: "Home", type: "keydown" });
    await flushImmediate();
    testContext.mock.timers.tick(300);
    await flushImmediate();
    assert.equal(first.harness.configStore.has("session_path"), false);
    firstHandle.dispose();

    // 2. Re-activating with restore_session: true restores valid saved folder.
    const restored = createSystemHarness({
        entriesByDir: buildEntries(),
        initialConfig: {
            restore_session: true,
            session_path: "/home/stefan/projects",
        },
    });
    const restoredHandle = await activate(restored.harness.context);
    restored.harness.mountWindow();
    await flushImmediate();
    assert.ok(getPane(restored.harness, "left").textContent.includes("zebra.txt"));
    restoredHandle.dispose();

    // 3. Missing/deleted saved path falls back safely to home.
    const missing = createSystemHarness({
        entriesByDir: buildEntries(),
        initialConfig: {
            restore_session: true,
            session_path: "/home/stefan/deleted-folder",
        },
    });
    const missingHandle = await activate(missing.harness.context);
    missing.harness.mountWindow();
    await flushImmediate();
    assert.ok(getPane(missing.harness, "left").textContent.includes("alpha.txt"), "missing saved path must fall back to home");
    missingHandle.dispose();

    // 4. Mode-mismatched saved paths safely fall back to home in both System and Vault modes.
    const systemMismatch = createSystemHarness({
        entriesByDir: buildEntries(),
        initialConfig: {
            restore_session: true,
            session_path: "vault-only/subfolder",
        },
    });
    const systemMismatchHandle = await activate(systemMismatch.harness.context);
    systemMismatch.harness.mountWindow();
    await flushImmediate();
    assert.ok(getPane(systemMismatch.harness, "left").textContent.includes("alpha.txt"), "Vault-relative saved path in System mode must fall back to home");
    systemMismatchHandle.dispose();

    const vaultMismatch = createMockPluginContext({
        files: [{ documentId: "doc-1", fileName: "root.nom", isNom: true, relativePath: "root.nom", sizeBytes: 16 }],
        folders: ["sub"],
        initialConfig: {
            restore_session: true,
            session_path: "/home/stefan/projects",
        },
    });
    const vaultMismatchHandle = await activate(vaultMismatch.context);
    vaultMismatch.mountWindow();
    await flushImmediate();
    assert.equal(getCurrentTitle(vaultMismatch), "Vault", "System absolute saved path in Vault mode must fall back to Vault root");
    assert.ok(getPane(vaultMismatch, "left").textContent.includes("root.nom"));
    vaultMismatchHandle.dispose();
});

test("trimPluginMemory and visibilitychange trim hidden subtree and Open With caches, cancel on visible/dispose, and ignore disposed instances", async (testContext) => {
    testContext.mock.timers.enable({ apis: ["setTimeout"] });
    const clearTimeoutSpy = testContext.mock.method(globalThis, "clearTimeout");

    const system = createSystemHarness();
    const handle = await activate(system.harness.context);
    testContext.after(() => handle.dispose());
    const documentObject = system.harness.context.documentObject;
    system.harness.mountWindow();
    await flushImmediate();

    // Expand projects subtree and select alpha.txt to populate both expandedChildren and openWithApps caches.
    const expandButton = getPane(system.harness, "left").querySelector('[data-sf-expand-dir="/home/stefan/projects"]');
    assert.ok(expandButton);
    expandButton.click();
    await flushImmediate();
    assert.ok(getPane(system.harness, "left").textContent.includes("aardvark.txt"));

    const alphaRow = getPane(system.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    assert.ok(alphaRow);
    alphaRow.click();
    await flushImmediate();
    assert.equal(system.openWithCalls.length, 1, "selecting file must populate Open With cache");

    // Baseline without trim: hiding briefly and returning before 30s preserves Open With cache and avoids refresh.
    const placesCountBaseline = system.listPlacesCalls.length;
    documentObject.visibilityState = "hidden";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    documentObject.visibilityState = "visible";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    await flushImmediate();
    assert.equal(system.openWithCalls.length, 1, "untrimmed round-trip must reuse cached Open With apps");
    assert.equal(system.listPlacesCalls.length, placesCountBaseline, "untrimmed return must not flag dirtyWhileInactive");

    // 1. Exported trimPluginMemory() clears hidden expanded subtrees (marking dirtyWhileInactive) and Open With cache.
    const placesBeforeGlobalTrim = system.listPlacesCalls.length;
    const openWithBeforeGlobalTrim = system.openWithCalls.length;
    const listDirsBeforeGlobalTrim = system.listDirCalls.length;
    documentObject.visibilityState = "hidden";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    trimPluginMemory();
    documentObject.visibilityState = "visible";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    await flushImmediate();
    assert.equal(
        system.openWithCalls.length,
        openWithBeforeGlobalTrim + 1,
        "trimPluginMemory() must clear Open With app cache so returning reloads apps"
    );
    assert.ok(
        system.listPlacesCalls.length > placesBeforeGlobalTrim,
        "clearing hidden expanded subtree cache must mark dirtyWhileInactive for refresh on return"
    );
    assert.ok(
        system.listDirCalls.slice(listDirsBeforeGlobalTrim).some((call) => call.dirPath === "/home/stefan/projects"),
        "returning after trim must re-hydrate expanded folder subtrees"
    );
    assert.ok(getPane(system.harness, "left").textContent.includes("aardvark.txt"));

    // 2. handle.trimMemory() performs the same cache trim directly while hidden.
    const placesBeforeHandleTrim = system.listPlacesCalls.length;
    const openWithBeforeHandleTrim = system.openWithCalls.length;
    documentObject.visibilityState = "hidden";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    handle.trimMemory();
    documentObject.visibilityState = "visible";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    await flushImmediate();
    assert.equal(system.openWithCalls.length, openWithBeforeHandleTrim + 1);
    assert.ok(system.listPlacesCalls.length > placesBeforeHandleTrim);
    assert.ok(getPane(system.harness, "left").textContent.includes("aardvark.txt"));

    // 3. visibilitychange to hidden schedules a 30s debounced trim; returning to visible cancels it.
    const placesBeforeCancelledHide = system.listPlacesCalls.length;
    const openWithBeforeCancelledHide = system.openWithCalls.length;
    documentObject.visibilityState = "hidden";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    testContext.mock.timers.tick(29_000);
    documentObject.visibilityState = "visible";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    testContext.mock.timers.tick(10_000);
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
    documentObject.visibilityState = "hidden";
    documentObject.dispatchEvent({ type: "visibilitychange" });
    testContext.mock.timers.tick(30_000);
    documentObject.visibilityState = "visible";
    documentObject.dispatchEvent({ type: "visibilitychange" });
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
    sibling.harness.mountWindow();
    await flushImmediate();
    getPane(sibling.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]').click();
    await flushImmediate();
    const siblingOpenWithBefore = sibling.openWithCalls.length;
    sibling.harness.context.documentObject.visibilityState = "hidden";
    sibling.harness.context.documentObject.dispatchEvent({ type: "visibilitychange" });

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

    sibling.harness.context.documentObject.visibilityState = "visible";
    sibling.harness.context.documentObject.dispatchEvent({ type: "visibilitychange" });
    await flushImmediate();
    assert.equal(
        sibling.openWithCalls.length,
        siblingOpenWithBefore + 1,
        "trimPluginMemory() must still trim active sibling instances after another instance disposes"
    );
    siblingHandle.dispose();
});

test("session persistence preserves directory across Trash/Recents, guards toggle/vault races, and ignores stale start_split", async (testContext) => {
    testContext.mock.timers.enable({ apis: ["setTimeout"] });

    // 1. Visiting Trash/Recents preserves saved directory path, and OFF->ON toggle race does not wipe session.
    const system = createSystemHarness();
    const handle = await activate(system.harness.context);
    testContext.after(() => handle.dispose());
    system.harness.mountSettings();
    system.harness.mountWindow();
    await flushImmediate();

    const leftDrawer = system.harness.getDrawerHost("left");
    const restoreToggle = system.harness.settingsHost.querySelector("[data-sf-settings-restore-session]");
    assert.ok(restoreToggle);
    restoreToggle.click();
    await flushImmediate();

    const projectsRow = getPane(system.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(projectsRow);
    projectsRow.dispatchEvent({ type: "dblclick" });
    await flushImmediate();
    testContext.mock.timers.tick(260);
    await flushImmediate();
    assert.equal(system.harness.configStore.get("session_path"), "/home/stefan/projects");

    // Visit Trash and Recents for >250ms; saved directory path must remain preserved.
    leftDrawer.querySelector('[data-sf-view-kind="trash"]').click();
    await flushImmediate();
    testContext.mock.timers.tick(300);
    await flushImmediate();
    assert.equal(
        system.harness.configStore.get("session_path"),
        "/home/stefan/projects",
        "visiting Trash must preserve the persisted last directory path"
    );
    leftDrawer.querySelector('[data-sf-view-kind="recents"]').click();
    await flushImmediate();
    testContext.mock.timers.tick(300);
    await flushImmediate();
    assert.equal(
        system.harness.configStore.get("session_path"),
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
        system.harness.configStore.get("session_path"),
        "/home/stefan/projects",
        "stale OFF restore_session toggle must not clear re-enabled session_path"
    );
    handle.dispose();

    // 2. Restored session ignores legacy start_split flag and opens single-view directory cleanly.
    const singleRestored = createSystemHarness({
        initialConfig: {
            restore_session: true,
            session_path: "/home/stefan/projects",
            start_split: true,
        },
    });
    const singleHandle = await activate(singleRestored.harness.context);
    testContext.after(() => singleHandle.dispose());
    singleRestored.harness.mountWindow();
    await flushImmediate();
    assert.equal(
        singleRestored.harness.getWindowContainer().querySelector('[data-sf-split-gutter="true"]'),
        null,
        "legacy start_split must never render an internal split"
    );
    assert.ok(getPane(singleRestored.harness, "left").textContent.includes("zebra.txt"));
    singleHandle.dispose();

    // 3. Vault switch cancels a pending debounced session flush before it writes the old vault's path.
    const vaultHarness = createMockPluginContext({
        files: [{ documentId: "doc-1", fileName: "one.md", relativePath: "sub/one.md", sizeBytes: 10 }],
        folders: ["sub"],
        initialConfig: { restore_session: true },
    });
    const vaultHandle = await activate(vaultHarness.context);
    testContext.after(() => vaultHandle.dispose());
    vaultHarness.mountWindow();
    await flushImmediate();
    getPane(vaultHarness, "left").querySelector('[data-sf-entry-path="sub"]').dispatchEvent({ type: "dblclick" });
    await flushImmediate();
    testContext.mock.timers.tick(100);
    vaultHarness.emitEvent("core:vault:opened", { vaultPath: "/vault-two" });
    await flushImmediate();
    testContext.mock.timers.tick(300);
    await flushImmediate();
    assert.notEqual(
        vaultHarness.configStore.get("session_path"),
        "sub",
        "vault switch must cancel stale pending session flush for previous vault"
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
    system.harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = system.harness.getDrawerHost("left");

    // Pin Documents (already present in HOME places) and projects via Ctrl+P.
    const docsRow = getPane(system.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/Documents"]');
    const projectsRow = getPane(system.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(docsRow && projectsRow);
    docsRow.click();
    documentObject.dispatchEvent({ ctrlKey: true, key: "p", type: "keydown" });
    await flushMicrotasks();
    projectsRow.click();
    documentObject.dispatchEvent({ ctrlKey: true, key: "p", type: "keydown" });
    await flushMicrotasks();

    const pinnedList = leftDrawer.querySelector("[data-sf-pinned-list]");
    const docsPin = pinnedList?.querySelector('[data-sf-pinned-path="/home/stefan/Documents"]');
    const projectsPin = pinnedList?.querySelector('[data-sf-pinned-path="/home/stefan/projects"]');
    assert.ok(docsPin, "pinning a visible HOME folder must render it inside PINNED");
    assert.ok(projectsPin, "second pinned folder must render inside PINNED");

    pinnedList.setBoundingRect({ bottom: 220, height: 96, left: 0, right: 180, top: 124, width: 180 });
    docsPin.setBoundingRect({ bottom: 158, height: 28, left: 0, right: 180, top: 130, width: 180 });
    projectsPin.setBoundingRect({ bottom: 186, height: 28, left: 0, right: 180, top: 158, width: 180 });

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

test("Vault Tab-completion commits cleanly, type-ahead resets after navigation, and per-window viewMode isolates sibling windows", async (testContext) => {
    // 1. Vault single-match Tab completion ("docs/") commits cleanly on Enter.
    const vault = createMockPluginContext({
        files: [{ documentId: "doc-1", fileName: "guide.md", relativePath: "docs/guide.md", sizeBytes: 32 }],
        folders: ["docs"],
    });
    const vaultHandle = await activate(vault.context);
    testContext.after(() => vaultHandle.dispose());
    vault.mountWindow();
    await flushMicrotasks();

    vault.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const vaultAddress = getPane(vault, "left").querySelector('[data-sf-address-input="main"]');
    assert.ok(vaultAddress);
    vaultAddress.value = "do";
    vaultAddress.dispatchEvent({ key: "Tab", type: "keydown" });
    await flushMicrotasks();
    assert.equal(vaultAddress.value, "docs/", "Vault Tab completion appends trailing slash for single directory match");
    vaultAddress.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    assert.ok(
        getPane(vault, "left").textContent.includes("guide.md"),
        "pressing Enter after single-match Vault Tab completion must navigate into docs"
    );
    vaultHandle.dispose();

    // 2. Type-ahead resets on Enter navigation, and sibling window viewMode stays independent.
    const system = createSystemHarness();
    const handle = await activate(system.harness.context);
    testContext.after(() => handle.dispose());
    const documentObject = system.harness.context.documentObject;
    const { windowId: win1 } = system.harness.mountWindow();
    await flushMicrotasks();

    documentObject.dispatchEvent({ key: "p", type: "keydown" });
    documentObject.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    assert.ok(getPane(system.harness, win1).textContent.includes("zebra.txt"));

    documentObject.dispatchEvent({ key: "z", type: "keydown" });
    const selectedAfterJump = getPane(system.harness, win1).querySelector(".sf-item-selected");
    assert.equal(
        selectedAfterJump?.getAttribute("data-sf-entry-path"),
        "/home/stefan/projects/zebra.txt",
        "type-ahead buffer must reset after Enter navigation so typing 'z' selects zebra.txt"
    );

    // Mount a sibling window (List), switch Window 2 to Grid via its Left drawer footer -> Window 1 stays List.
    const { windowId: win2 } = system.harness.mountWindow();
    await flushMicrotasks();
    const win2ViewCycle = system.harness.getDrawerHost("left", win2).querySelector("[data-sf-footer-view-mode]");
    assert.ok(win2ViewCycle);
    win2ViewCycle.click();
    await flushMicrotasks();
    assert.ok(getPane(system.harness, win2).querySelector(".sf-grid-view"), "Window 2 switches to Grid");
    assert.ok(
        getPane(system.harness, win1).querySelector(".sf-list-view"),
        "Window 1 must keep List view when sibling Window 2 switches to Grid"
    );
    handle.dispose();
});

test("multi-window close isolation, out-of-order drawer unmount safety, modal sidebar guards, core:vault:closed sync, and registration/log fault isolation", async (testContext) => {
    const system = createSystemHarness();
    const documentObject = system.harness.context.documentObject;
    const handle = await activate(system.harness.context);
    testContext.after(() => handle.dispose());
    const { windowId: win1 } = system.harness.mountWindow();
    await flushMicrotasks();

    const leftDrawer = system.harness.getDrawerHost("left");

    // Out-of-order remount into the SAME container: stale cleanup must NOT wipe remounted DOM.
    const remountHost = documentObject.createElement("div");
    const firstLeftCleanup = system.harness.registered.drawers.left[0].mount(remountHost);
    const secondLeftCleanup = system.harness.registered.drawers.left[0].mount(remountHost);
    firstLeftCleanup();
    assert.ok(
        remountHost.childNodes.length > 0 && remountHost.querySelector("[data-sf-places-list]"),
        "stale out-of-order unmount must not wipe newly mounted DOM in the same container"
    );

    // Modal guard on sidebar viewsList and footer.
    const alphaRow = getPane(system.harness, win1).querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    assert.ok(alphaRow);
    alphaRow.click();
    await flushMicrotasks();
    system.harness.setModalOpen(true);
    remountHost.querySelector('[data-sf-view-kind="trash"]').click();
    remountHost.querySelector("[data-sf-footer-view-mode]").click();
    await flushMicrotasks();
    assert.ok(
        getPane(system.harness, win1).querySelector(".sf-list-view") &&
            getPane(system.harness, win1).textContent.includes("alpha.txt"),
        "sidebar and footer clicks must be ignored while a modal is open"
    );
    system.harness.setModalOpen(false);

    // Opening and closing a sibling window preserves Window 1's selected alpha.txt.
    const { windowId: win2 } = system.harness.mountWindow();
    await flushMicrotasks();
    assert.equal(system.harness.getMountedWindows().length, 2);
    system.harness.unmountWindow(win2);
    await flushMicrotasks();
    assert.equal(system.harness.getMountedWindows().length, 1);
    assert.equal(
        getPane(system.harness, win1).querySelector(".sf-item-selected")?.getAttribute("data-sf-entry-path"),
        "/home/stefan/alpha.txt",
        "closing a sibling window must preserve Window 1 selection"
    );
    secondLeftCleanup();
    assert.ok(leftDrawer);
    handle.dispose();

    // 2. core:vault:closed syncs window location back to Vault root.
    const vault = createMockPluginContext({
        files: [{ documentId: "doc-1", fileName: "one.md", relativePath: "sub/one.md", sizeBytes: 10 }],
        folders: ["sub"],
    });
    const vaultHandle = await activate(vault.context);
    testContext.after(() => vaultHandle.dispose());
    vault.mountWindow();
    await flushMicrotasks();
    getPane(vault, "left").querySelector('[data-sf-entry-path="sub"]').dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(vault), "sub");
    vault.emitEvent("core:vault:closed", {});
    await flushMicrotasks();
    assert.equal(
        getCurrentTitle(vault),
        "Vault",
        "core:vault:closed must sync window location back to Vault root"
    );
    vaultHandle.dispose();

    // 3. Synchronous context.log.info throw during window initialize does not leak registrations.
    const throwingLogSystem = createSystemHarness();
    throwingLogSystem.harness.context.log.info = () => {
        throw new Error("Simulated synchronous logger failure");
    };
    const safeHandle = await activate(throwingLogSystem.harness.context);
    throwingLogSystem.harness.mountWindow();
    await flushMicrotasks();
    assert.equal(throwingLogSystem.harness.registered.windowTypes.length, 1);
    assert.equal(throwingLogSystem.harness.registered.drawers.left.length, 1);
    safeHandle.dispose();
    assert.equal(throwingLogSystem.harness.registered.windowTypes.length, 0);
    assert.equal(throwingLogSystem.harness.registered.drawers.left.length, 0);

    // 4. Mid-registration throw in shell.on during window mount rolls back left and right drawers cleanly,
    // while duplicate registerCommand throws from sibling windows are isolated without crashing mount.
    const dupCmdSystem = createSystemHarness();
    dupCmdSystem.harness.context.shell.registerCommand = () => {
        throw new Error("Duplicate command id");
    };
    const dupCmdHandle = await activate(dupCmdSystem.harness.context);
    assert.doesNotThrow(() => dupCmdSystem.harness.mountWindow());
    await flushMicrotasks();
    assert.equal(dupCmdSystem.harness.registered.drawers.left.length, 1);
    dupCmdHandle.dispose();

    const failingSubSystem = createSystemHarness();
    failingSubSystem.harness.context.shell.on = () => {
        throw new Error("Simulated mid-mount subscription failure");
    };
    const failingSubHandle = await activate(failingSubSystem.harness.context);
    assert.throws(() => failingSubSystem.harness.mountWindow(), /Simulated mid-mount subscription failure/);
    assert.equal(failingSubSystem.harness.registered.drawers.left.length, 0, "left drawer must roll back on mount throw");
    assert.equal(failingSubSystem.harness.registered.drawers.right.length, 0, "right drawer must roll back on mount throw");
    failingSubHandle.dispose();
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
    const { windowId: winId } = system.harness.mountWindow();
    await flushImmediate();

    const leftDrawer = system.harness.getDrawerHost("left", winId);
    const leftPanel = leftDrawer.querySelector(".sf-left-panel");
    const pinnedHeading = leftDrawer.querySelector("[data-sf-pinned-heading]");
    const pinnedList = leftDrawer.querySelector("[data-sf-pinned-list]");
    assert.ok(pinnedHeading && pinnedList);
    leftPanel?.setBoundingRect({ bottom: 400, height: 400, left: 0, right: 180, top: 0, width: 180 });
    pinnedHeading.setBoundingRect({ bottom: 124, height: 24, left: 0, right: 180, top: 100, width: 180 });
    pinnedList.setBoundingRect({ bottom: 220, height: 96, left: 0, right: 180, top: 124, width: 180 });

    const getPinnedDomPaths = () =>
        pinnedList.querySelectorAll("[data-sf-pinned-path]").map((node) => node.getAttribute("data-sf-pinned-path"));

    // 1. Dragging first folder onto empty PINNED survives STRAT-CONFIG scalar projection + core:config:changed.
    const projectsRow = getPane(system.harness, winId).querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(projectsRow);
    projectsRow.dispatchEvent({ button: 0, clientX: 360, clientY: 150, pointerId: 41, type: "pointerdown" });
    assert.ok(system.harness.getActiveTransferDrag());
    const pinDrop = await system.harness.dropTransfer(winId, { localX: 50, localY: 160 });
    assert.equal(pinDrop.accepted, true);
    testContext.mock.timers.tick(300);
    await flushImmediate();
    assert.equal(configStore.get("pinned_paths"), "/home/stefan/projects");
    assert.deepEqual(
        getPinnedDomPaths(),
        ["/home/stefan/projects"],
        "dragging first folder onto PINNED must stay pinned after STRAT-CONFIG single-string reload"
    );

    // 2. Pinning a second folder via Ctrl+P adds it alongside the first pin.
    const musicRow = getPane(system.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/music"]');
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
    const musicRowAfter = getPane(system.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/music"]');
    assert.ok(musicRowAfter);
    musicRowAfter.dispatchEvent({ clientX: 360, clientY: 180, type: "contextmenu" });
    await flushImmediate();
    const unpinItem = findContextMenuButton(system.harness, "Unpin");
    assert.ok(unpinItem, "pinned folder context menu must expose Unpin");
    unpinItem.click();
    await flushImmediate();
    assert.equal(configStore.get("pinned_paths"), "/home/stefan/projects");
    assert.deepEqual(
        getPinnedDomPaths(),
        ["/home/stefan/projects"],
        "unpinning down to 1 pin must retain the remaining pin after core:config:changed"
    );

    const videosRow = getPane(system.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/videos"]');
    assert.ok(videosRow);
    videosRow.dispatchEvent({ clientX: 360, clientY: 200, type: "contextmenu" });
    await flushImmediate();
    const pinItem = findContextMenuButton(system.harness, "Pin");
    assert.ok(pinItem, "unpinned folder context menu must expose Pin");
    pinItem.click();
    await flushImmediate();
    assert.deepEqual(configStore.get("pinned_paths"), ["/home/stefan/projects", "/home/stefan/videos"]);
    assert.deepEqual(
        getPinnedDomPaths(),
        ["/home/stefan/projects", "/home/stefan/videos"],
        "context menu Pin must persist and render pinned folder"
    );

    // 4. Hiding 1 sidebar place also survives single-string STRAT-CONFIG round-trip.
    const placesList = leftDrawer.querySelector("[data-sf-places-list]");
    const docsPlace = placesList?.querySelector('[data-sf-place-path="/home/stefan/Documents"]');
    assert.ok(docsPlace);
    docsPlace.dispatchEvent({ clientX: 50, clientY: 60, type: "contextmenu" });
    await flushImmediate();
    const hideItem = findContextMenuButton(system.harness, "Hide");
    assert.ok(hideItem);
    hideItem.click();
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
    const musicRowForRace = getPane(system.harness, "left").querySelector('[data-sf-entry-path="/home/stefan/music"]');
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
    startupSystem.harness.mountWindow();
    await flushImmediate();
    const startupLeftDrawer = startupSystem.harness.getDrawerHost("left");
    assert.ok(
        startupLeftDrawer.querySelector('[data-sf-pinned-path="/home/stefan/projects"]'),
        "startup must restore single-string pinned_paths from config.nom"
    );
    assert.equal(
        startupLeftDrawer.querySelector("[data-sf-places-list]")?.querySelector('[data-sf-place-path="/home/stefan/Documents"]'),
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
    const { windowId: roWinId } = roHarness.mountWindow();
    await flushImmediate();

    const roLeftDrawer = roHarness.getDrawerHost("left", roWinId);
    const roLeftPanel = roLeftDrawer.querySelector(".sf-left-panel");
    const roPinnedList = roLeftDrawer.querySelector("[data-sf-pinned-list]");
    assert.ok(roPinnedList);
    roLeftPanel?.setBoundingRect({ bottom: 400, height: 400, left: 0, right: 180, top: 0, width: 180 });
    roPinnedList.setBoundingRect({ bottom: 220, height: 96, left: 0, right: 180, top: 124, width: 180 });

    const roFileRow = getPane(roHarness, roWinId).querySelector('[data-sf-entry-path="/home/stefan/readme.txt"]');
    const roFolderRow = getPane(roHarness, roWinId).querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    assert.ok(roFileRow && roFolderRow);

    roFileRow.dispatchEvent({ button: 0, clientX: 360, clientY: 180, pointerId: 51, type: "pointerdown" });
    assert.equal(roHarness.getActiveTransferDrag(), null, "read-only file must not start drag");

    roFolderRow.dispatchEvent({ button: 0, clientX: 360, clientY: 150, pointerId: 52, type: "pointerdown" });
    assert.ok(roHarness.getActiveTransferDrag(), "read-only unpinned folder must allow drag-to-pin");
    const roPinDrop = await roHarness.dropTransfer(roWinId, { localX: 50, localY: 160 });
    assert.equal(roPinDrop.accepted, true);
    testContext.mock.timers.tick(300);
    await flushImmediate();
    assert.deepEqual(
        roHarness.configStore.get("pinned_paths"),
        ["/home/stefan/projects"],
        "dragging an unpinned folder onto PINNED in read-only mode must pin it"
    );
    assert.ok(roLeftDrawer.querySelector('[data-sf-pinned-path="/home/stefan/projects"]'));
    roHandle.dispose();
});

test("controller vault reset, startup snapshot epoch race, launchParams initialPath/epoch guard, and close-undo state sync", async () => {
    // 1. Startup snapshot race: Vault A snapshot resolves after Vault B opened -> must NOT clobber with Vault A.
    const snapshotGate = makeDeferred();
    let snapshotCalls = 0;
    const raceHarness = createMockPluginContext({
        files: [{ documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "a.nom", sizeBytes: 10 }],
        folders: ["sub"],
        initialVaultEpoch: 1,
        vaultPath: "/vault-a",
    });
    const origGetSnapshot = raceHarness.context.shell.getVaultSnapshot;
    raceHarness.context.shell.getVaultSnapshot = async () => {
        snapshotCalls += 1;
        if (snapshotCalls === 1) {
            return await snapshotGate.promise;
        }
        return await origGetSnapshot();
    };
    const raceHandle = await activate(raceHarness.context);
    raceHarness.mountWindow({ windowId: "win-race" });
    await flushImmediate();

    // Switch to Vault B while initial getVaultSnapshot() is still pending.
    raceHarness.setVaultContext({ vaultEpoch: 2, vaultPath: "/vault-b" });
    raceHarness.emitEvent("core:vault:opened", { vaultEpoch: 2, vaultPath: "/vault-b" });
    snapshotGate.resolve({ fileCount: 1, files: [], folders: [], vaultName: "VaultA", vaultPath: "/vault-a" });
    await flushMicrotasks();
    await flushImmediate();
    assert.ok(snapshotCalls >= 2, "stale startup getVaultSnapshot must trigger fresh re-fetch when vaultEpoch changed");
    raceHandle.dispose();

    // 2. launchParams.initialPath fallback + launchParams verify epoch guard + close-undo broadcast & autoRestore=false.
    const verifyGate = makeDeferred();
    let holdProjectsStat = true;
    const sys = createSystemHarness();
    sys.entriesByDir.set("/", [makeSystemEntry("/", "home", { isDir: true })]);
    const origStatPath = sys.systemFs.statPath;
    sys.systemFs.statPath = async (targetPath) => {
        if (holdProjectsStat && targetPath === "/home/stefan/projects") {
            holdProjectsStat = false;
            return await verifyGate.promise;
        }
        return await origStatPath(targetPath);
    };
    const emittedEvents = [];
    const origEmit = sys.harness.context.shell.emit;
    sys.harness.context.shell.emit = (eventName, payload) => {
        emittedEvents.push({ eventName, payload });
        return origEmit(eventName, payload);
    };

    const sysHandle = await activate(sys.harness.context);
    // Spawn with launchParams.initialPath fallback (no launchParams.path).
    holdProjectsStat = false;
    const initialPathWin = sys.harness.mountWindow({
        launchParams: { initialPath: "/home/stefan/projects" },
        windowId: "win-initpath",
    });
    await flushMicrotasks();
    assert.equal(
        getCurrentTitle(sys.harness, "win-initpath"),
        "projects",
        "launchParams.initialPath must open spawned window in the requested folder"
    );

    // Close-undo restoredState must broadcast window-state to siblings AND register provider with autoRestore: false.
    const closeSnapshot = initialPathWin.captureCloseState();
    initialPathWin.close();
    await flushMicrotasks();

    const restoredHarness = createMockPluginContext({
        enableHostState: true,
        systemFs: sys.systemFs,
    });
    const restoredEvents = [];
    const origRestoredEmit = restoredHarness.context.shell.emit;
    restoredHarness.context.shell.emit = (eventName, payload) => {
        restoredEvents.push({ eventName, payload });
        return origRestoredEmit(eventName, payload);
    };
    let capturedAutoRestore = null;
    const origRegisterProvider = restoredHarness.context.state.registerProvider;
    restoredHarness.context.state = Object.freeze({
        ...restoredHarness.context.state,
        registerProvider(provider) {
            capturedAutoRestore = provider.autoRestore;
            return origRegisterProvider(provider);
        },
    });
    const restoredHandle = await activate(restoredHarness.context);
    restoredHarness.mountWindow({ restoredState: closeSnapshot, windowId: "win-undone" });
    await flushMicrotasks();
    assert.equal(
        capturedAutoRestore,
        false,
        "close-undo restoredState must set sessionRestoreApplied so context.state autoRestore stays false"
    );
    assert.equal(
        restoredEvents.some(
            (item) => item.eventName === "stratomicon-files:window-state" && item.payload?.windowId === "win-undone"
        ),
        true,
        "close-undo restoredState must broadcast restored window state to siblings"
    );
    restoredHandle.dispose();

    // LaunchParams async verifyDirectoryExists race: user navigates before verify finishes -> must NOT clobber!
    holdProjectsStat = true;
    const launchRaceWin = sys.harness.mountWindow({
        launchParams: { path: "/home/stefan/projects" },
        windowId: "win-launch-race",
    });
    await flushImmediate();
    // Simulate user navigating to "/" via Ctrl+L while /home/stefan/projects statPath is still pending.
    const raceAddress = launchRaceWin.getPaneRoot().querySelector('[data-sf-address-input="main"]');
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    raceAddress.value = "/";
    raceAddress.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    verifyGate.resolve({ isDir: true, path: "/home/stefan/projects" });
    await flushMicrotasks();
    assert.equal(
        getCurrentTitle(sys.harness, "win-launch-race"),
        "/",
        "late launchParams verifyDirectoryExists resolution must not clobber concurrent navigation"
    );
    sysHandle.dispose();

    // 3. Vault reset clears status feedback (banner + undo), sibling states, launchLocationApplied, and watches.
    const vaultHarness = createMockPluginContext({
        enableHostState: true,
        files: [{ documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "sub/a.nom", sizeBytes: 10 }],
        folders: ["sub"],
        vaultPath: "/vault-one",
    });
    const vaultHandle = await activate(vaultHarness.context);
    const vWin = vaultHarness.mountWindow({ launchParams: { path: "sub" }, windowId: "win-v1" });
    await flushMicrotasks();
    vaultHarness.emitEvent("stratomicon-files:window-state", {
        mode: "vault",
        snapshot: {
            history: [{ data: { path: "sub" }, key: "sub", kind: "directory", title: "sub", tooltip: "sub" }],
            historyIndex: 0,
            location: { data: { path: "sub" }, key: "sub", kind: "directory", title: "sub", tooltip: "sub" },
            state: {},
            version: 1,
        },
        windowId: "win-v2",
    });
    // Trigger status feedback via invalid Ctrl+L path.
    vaultHarness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const vAddr = vWin.getPaneRoot().querySelector('[data-sf-address-input="main"]');
    vAddr.value = "../escape";
    vAddr.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushImmediate();
    const feedbackNode = vWin.windowContainer.querySelector('[data-sf-status-feedback="true"]');
    assert.equal(feedbackNode?.hidden, false, "status feedback should be visible before vault close");

    vaultHarness.emitEvent("core:vault:closed", {});
    await flushImmediate();
    assert.equal(feedbackNode?.hidden, true, "vault reset must clear status feedback banner");
    const stateAfterClose = vaultHarness.getRegisteredStateProvider()?.capture?.();
    assert.equal(
        Object.hasOwn(stateAfterClose?.windows ?? {}, "win-v2"),
        false,
        "vault reset must clear stale siblingWindowStates"
    );
    vaultHandle.dispose();
});

test("overlapping navigation rollback never desyncs rows from breadcrumbs, clears pending refreshTimerId, and trimMemory marks preview cache dirty", async () => {
    const slowProjects = makeDeferred();
    let holdProjectsOnce = false;
    const sys = createSystemHarness({
        async listDirectoryHook(dirPath) {
            if (holdProjectsOnce && dirPath === "/home/stefan/projects") {
                holdProjectsOnce = false;
                return await slowProjects.promise;
            }
            if (dirPath === "/home/stefan/missing") {
                throw new Error("Missing directory");
            }
            return {
                entries: [
                    ...(dirPath === "/home/stefan"
                        ? [
                              makeSystemEntry("/home/stefan", "projects", { isDir: true }),
                              makeSystemEntry("/home/stefan", "alpha.txt"),
                          ]
                        : [makeSystemEntry("/home/stefan/projects", "zebra.txt")]),
                ],
                parentPath: "/",
                path: dirPath,
                truncated: false,
            };
        },
    });
    const previewCalls = [];
    sys.harness.context.previews = {
        async inspect({ target }) {
            previewCalls.push(target.path);
            return {
                animated: false,
                coverRelativePath: null,
                excerptLines: ["preview-line"],
                fileName: "alpha.txt",
                height: null,
                kind: "text",
                metadata: [{ key: "lines", label: "Lines", value: "1" }],
                mimeType: "text/plain",
                sizeBytes: 120,
                thumbnailSupported: false,
                title: "alpha.txt",
                width: null,
            };
        },
    };

    const handle = await activate(sys.harness.context);
    const win = sys.harness.mountWindow({ windowId: "win-nav" });
    await flushMicrotasks();
    assert.ok(win.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]'));

    // 1. Overlapping navigation: Home -> slow /projects (uncommitted) -> failing /missing must roll back to Home (committed)!
    holdProjectsOnce = true;
    win.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/projects"]').dispatchEvent({ type: "dblclick" });
    await flushImmediate();
    // While /projects is still loading, navigate to /home/stefan/missing via Ctrl+L.
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "l", type: "keydown" });
    const addr = win.getPaneRoot().querySelector('[data-sf-address-input="main"]');
    addr.value = "/home/stefan/missing";
    addr.dispatchEvent({ key: "Enter", type: "keydown" });
    await flushMicrotasks();
    slowProjects.resolve({
        entries: [makeSystemEntry("/home/stefan/projects", "zebra.txt")],
        parentPath: "/home/stefan",
        path: "/home/stefan/projects",
        truncated: false,
    });
    await flushMicrotasks();

    const crumbsAfterRollback = [...win.getPaneRoot().querySelectorAll("[data-sf-crumb-path]")].map((el) =>
        el.getAttribute("data-sf-crumb-path")
    );
    assert.deepEqual(
        crumbsAfterRollback,
        ["/home/stefan"],
        "overlapping failed navigation must roll back to last committed directory (/home/stefan), not uncommitted /projects"
    );
    assert.ok(
        win.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]'),
        "rolled-back rows must match restored breadcrumbs"
    );

    // 2. trimMemory while hidden when inspectorPreview is cached sets dirtyWhileInactive so returning visible refreshes preview.
    win.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]').click();
    await flushMicrotasks();
    assert.equal(previewCalls.length, 1, "selecting alpha.txt loads Tier B preview");

    sys.harness.context.documentObject.visibilityState = "hidden";
    handle.trimMemory();
    const listCallsAfterTrim = sys.listDirCalls.length;
    sys.harness.context.documentObject.visibilityState = "visible";
    sys.harness.context.documentObject.dispatchEvent({ type: "visibilitychange" });
    await flushMicrotasks();
    assert.ok(
        sys.listDirCalls.length > listCallsAfterTrim,
        "trimMemory dropping inspectorPreview while hidden must mark dirtyWhileInactive and refresh on return"
    );
    assert.ok(previewCalls.length >= 2, "returning visible must re-hydrate trimmed inspectorPreview");

    handle.dispose();
});

test("shell events reload config after close->stripped open, guard async snapshot races, sanitize sibling window-state, and guard Settings probeEpoch", async () => {
    // 1. Vault close -> stripped core:vault:opened ({} with no vaultPath) still reloads config, and stale snapshot is ignored.
    const staleOpenSnapshot = makeDeferred();
    let configGetCalls = 0;
    let snapshotCallIndex = 0;
    const vaultHarness = createMockPluginContext({
        enableHostState: true,
        files: [{ documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "a.nom", sizeBytes: 10 }],
        folders: [],
        initialVaultEpoch: 1,
        vaultPath: "/vault-a",
    });
    const origConfigGet = vaultHarness.context.config.get;
    vaultHarness.context.config.get = async (scope, key = null) => {
        configGetCalls += 1;
        return await origConfigGet(scope, key);
    };
    const origGetSnapshot = vaultHarness.context.shell.getVaultSnapshot;
    vaultHarness.context.shell.getVaultSnapshot = async () => {
        snapshotCallIndex += 1;
        if (snapshotCallIndex === 2) {
            return await staleOpenSnapshot.promise;
        }
        return await origGetSnapshot();
    };
    const handle = await activate(vaultHarness.context);
    vaultHarness.mountWindow({ windowId: "win-ev" });
    await flushMicrotasks();

    const configCallsBeforeSwitch = configGetCalls;
    vaultHarness.emitEvent("core:vault:closed", {});
    // Stripped core:vault:opened payload (plugin-bridge/1 omits vaultPath; vaultEpoch unchanged here).
    vaultHarness.setVaultContext({ vaultPath: "/vault-b" });
    vaultHarness.emitEvent("core:vault:opened", {});
    await flushMicrotasks();
    assert.ok(
        configGetCalls > configCallsBeforeSwitch,
        "core:vault:opened after core:vault:closed must reload config even when payload omits vaultPath"
    );

    // Close again BEFORE snapshot #2 resolves -> stale snapshot #2 must be ignored.
    vaultHarness.emitEvent("core:vault:closed", {});
    staleOpenSnapshot.resolve({ fileCount: 0, files: [], folders: [], vaultName: "StaleB", vaultPath: "/vault-b" });
    await flushMicrotasks();

    // 2. Strict window-state validation rejects >128-char IDs, arrays, and traversal paths; sanitizes valid snapshots.
    vaultHarness.emitEvent("stratomicon-files:window-state", {
        mode: "vault",
        snapshot: {
            history: [{ data: { path: "notes" }, key: "notes", kind: "directory", title: "notes", tooltip: "notes" }],
            historyIndex: 0,
            location: { data: { path: "notes" }, key: "notes", kind: "directory", title: "notes", tooltip: "notes" },
            state: {},
            version: 1,
        },
        windowId: "w".repeat(129),
    });
    vaultHarness.emitEvent("stratomicon-files:window-state", {
        mode: "vault",
        snapshot: [],
        windowId: "win-arr",
    });
    vaultHarness.emitEvent("stratomicon-files:window-state", {
        mode: "vault",
        snapshot: {
            history: [{ data: { path: "../escape" }, key: "../escape", kind: "directory", title: "bad", tooltip: "bad" }],
            historyIndex: 0,
            location: { data: { path: "../escape" }, key: "../escape", kind: "directory", title: "bad", tooltip: "bad" },
            state: {},
            version: 1,
        },
        windowId: "win-bad-path",
    });
    vaultHarness.emitEvent("stratomicon-files:window-state", {
        mode: "vault",
        snapshot: {
            extraUntrustedField: "strip-me",
            history: [{ data: { path: "" }, key: "", kind: "directory", title: "Vault\u0007", tooltip: "" }],
            historyIndex: 0,
            location: { data: { path: "" }, key: "", kind: "directory", title: "Vault\u0007", tooltip: "" },
            state: { bogus: true, viewMode: "grid" },
            version: 1,
        },
        windowId: "win-clean",
    });
    const capturedSiblings = vaultHarness.getRegisteredStateProvider()?.capture?.()?.windows ?? {};
    assert.equal(Object.hasOwn(capturedSiblings, "w".repeat(129)), false, "windowId > 128 chars must be rejected");
    assert.equal(Object.hasOwn(capturedSiblings, "win-arr"), false, "array snapshot must be rejected");
    assert.equal(Object.hasOwn(capturedSiblings, "win-bad-path"), false, "traversal snapshot must be rejected");
    assert.equal(Object.hasOwn(capturedSiblings, "win-clean"), true, "valid sanitized snapshot must be retained");
    assert.equal(Object.hasOwn(capturedSiblings["win-clean"], "extraUntrustedField"), false);
    assert.equal(capturedSiblings["win-clean"].location.title, "Vault");
    assert.deepEqual(capturedSiblings["win-clean"].state, { viewMode: "grid" });
    handle.dispose();

    // 3. Settings standalone surface probeEpoch prevents slow initial Vault probe from overwriting newer System-FS probe.
    const slowCaps = makeDeferred();
    let capCall = 0;
    const settingsHarness = createMockPluginContext({
        systemFs: {
            async getCapabilities() {
                capCall += 1;
                if (capCall === 1) {
                    return await slowCaps.promise;
                }
                return {
                    canChmod: false,
                    canCompress: false,
                    canOpenTerminal: false,
                    canOpenWith: false,
                    canRead: true,
                    canRecents: false,
                    canTrash: false,
                    canWatch: false,
                    canWrite: true,
                    pathSeparator: "/",
                    platform: "linux",
                };
            },
            async listDirectory() {
                return { entries: [], parentPath: null, path: "/", truncated: false };
            },
            async listPlaces() {
                return [];
            },
        },
    });
    const settingsHandle = await activate(settingsHarness.context);
    const unmountSettings = settingsHarness.mountSettings();
    await flushImmediate();
    // Trigger second faster probe via core:plugins:changed.
    settingsHarness.emitEvent("core:plugins:changed", {});
    await flushMicrotasks();
    const modeNote = settingsHarness.settingsHost.querySelector('[data-sf-settings-mode="true"]');
    assert.match(modeNote?.textContent ?? "", /Desktop System-FS/, "second probe must display Desktop System-FS");

    // Now resolve the stale first probe as unreadable (falling back to Vault) -> must NOT overwrite Desktop System-FS!
    slowCaps.resolve({ canRead: false, pathSeparator: "/", platform: "linux" });
    await flushMicrotasks();
    assert.match(
        modeNote?.textContent ?? "",
        /Desktop System-FS/,
        "stale slower Settings capability probe must not overwrite newer probe result"
    );
    unmountSettings();
    settingsHandle.dispose();
});

test("interactions, menu actions, and sort persistence harden marquee capture/visibility, Vault v3 folder copy drop, right-click preview/menu races, and sort config echo", async () => {
    // 1. Vault v3 folder copy drop target is allowed when capabilities.canCopyFolder is true.
    const vaultV3 = createMockPluginContext({
        enableVaultFilesV3: true,
        files: [{ documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "src/a.nom", sizeBytes: 10 }],
        folders: ["src", "dest"],
    });
    const v3Handle = await activate(vaultV3.context);
    v3Handle.dispose();
    const mockState = {
        capabilities: {
            canCopy: true,
            canCopyFolder: true,
            canMoveFolder: true,
            canTrash: false,
            canWrite: true,
            mode: "vault",
            pathSeparator: "/",
        },
        config: { pinnedPaths: [] },
        leftRefs: null,
        pane: {
            refs: {
                body: {
                    clientHeight: 400,
                    clientWidth: 400,
                    contains: () => true,
                    scrollHeight: 400,
                    scrollWidth: 400,
                },
                root: {
                    querySelectorAll(selector) {
                        if (selector !== "[data-sf-drop-dir]") {
                            return [];
                        }
                        return [
                            {
                                getAttribute: (name) => (name === "data-sf-drop-dir" ? "dest" : null),
                                getBoundingClientRect: () => ({ bottom: 80, height: 40, left: 0, right: 200, top: 40, width: 200 }),
                            },
                        ];
                    },
                },
            },
            visibleRows: [
                { depth: 0, entry: { isDir: true, path: "src", trashId: null }, expanded: false },
                { depth: 0, entry: { isDir: true, path: "dest", trashId: null }, expanded: false },
            ],
            visibleRowsIndexSource: null,
        },
        ui: STRATOMICON_UI,
    };
    const dropMatch = resolveExplorerDropTarget(mockState, 50, 60, {
        items: ["src"],
        mode: "copy",
        sourceZone: "main",
    });
    assert.equal(dropMatch?.target?.kind, "directory", "Vault v3 canCopyFolder=true must accept folder copy drops");
    assert.equal(dropMatch?.target?.path, "dest");

    // 2. Marquee pointer capture, visibilitychange cancel, Inspector preview refresh, right-click preview/multi-select/close-before-async, toggleSearch/drag epoch bump, and sort race.
    const appsGate = makeDeferred();
    let holdAppsForNotes = false;
    const previewPaths = [];
    const sys = createSystemHarness({
        async listOpenWithAppsHook(filePath) {
            if (holdAppsForNotes && filePath.endsWith("notes.md")) {
                return await appsGate.promise;
            }
            return [{ id: "code.desktop", isDefault: true, name: "VS Code" }];
        },
    });
    sys.harness.context.previews = {
        async inspect({ target }) {
            previewPaths.push(target.path);
            return {
                animated: false,
                coverRelativePath: null,
                excerptLines: [target.path],
                fileName: target.path.split("/").pop(),
                height: null,
                kind: "text",
                metadata: [],
                mimeType: "text/plain",
                sizeBytes: 120,
                thumbnailSupported: false,
                title: target.path.split("/").pop(),
                width: null,
            };
        },
    };
    const handle = await activate(sys.harness.context);
    const win = sys.harness.mountWindow({ windowId: "win-int" });
    await flushMicrotasks();

    const paneRoot = win.getPaneRoot();
    const body = paneRoot.querySelector(".sf-pane-body");
    const contentHost = paneRoot.querySelector(".sf-content-host");
    const marqueeBox = paneRoot.querySelector(".sf-marquee-box");
    body._rect = { bottom: 300, height: 300, left: 0, right: 400, top: 0, width: 400 };
    const projRow = paneRoot.querySelector('[data-sf-entry-path="/home/stefan/projects"]');
    const alphaRow = paneRoot.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    const notesRow = paneRoot.querySelector('[data-sf-entry-path="/home/stefan/notes.md"]');
    projRow._rect = { bottom: 40, height: 30, left: 10, right: 380, top: 10, width: 370 };
    alphaRow._rect = { bottom: 80, height: 30, left: 10, right: 380, top: 50, width: 370 };
    notesRow._rect = { bottom: 120, height: 30, left: 10, right: 380, top: 90, width: 370 };

    const capturedPointers = [];
    const releasedPointers = [];
    contentHost.setPointerCapture = (id) => capturedPointers.push(id);
    contentHost.releasePointerCapture = (id) => releasedPointers.push(id);

    // Marquee acquires pointer capture, cancels cleanly on visibilitychange=hidden, and releases capture.
    contentHost.dispatchEvent({ button: 0, clientX: 5, clientY: 45, pointerId: 11, type: "pointerdown" });
    sys.harness.context.documentObject.dispatchEvent({ clientX: 100, clientY: 75, pointerId: 11, type: "pointermove" });
    assert.deepEqual(capturedPointers, [11], "marquee must capture active pointerId");
    assert.equal(marqueeBox.hidden, false);
    sys.harness.context.documentObject.visibilityState = "hidden";
    sys.harness.context.documentObject.dispatchEvent({ type: "visibilitychange" });
    assert.equal(marqueeBox.hidden, true, "visibilitychange=hidden must cancel active marquee");
    assert.deepEqual(releasedPointers, [11], "marquee cleanup must release captured pointerId");
    sys.harness.context.documentObject.visibilityState = "visible";

    // Marquee selection ending on a single file triggers refreshInspectorPreview alongside refreshInspectorApps.
    const previewsBeforeMarquee = previewPaths.length;
    contentHost.dispatchEvent({ button: 0, clientX: 5, clientY: 45, pointerId: 12, type: "pointerdown" });
    sys.harness.context.documentObject.dispatchEvent({ clientX: 100, clientY: 75, pointerId: 12, type: "pointermove" });
    sys.harness.context.documentObject.dispatchEvent({ clientX: 100, clientY: 75, pointerId: 12, type: "pointerup" });
    await flushMicrotasks();
    assert.ok(
        previewPaths.length > previewsBeforeMarquee && previewPaths.at(-1) === "/home/stefan/alpha.txt",
        "marquee completion must refresh Inspector preview"
    );

    // A second pointerdown cancels any lingering active marquee immediately and releases its capture.
    contentHost.dispatchEvent({ button: 0, clientX: 5, clientY: 45, pointerId: 13, type: "pointerdown" });
    sys.harness.context.documentObject.dispatchEvent({ clientX: 100, clientY: 75, pointerId: 13, type: "pointermove" });
    assert.equal(marqueeBox.hidden, false);
    contentHost.dispatchEvent({ button: 2, clientX: 5, clientY: 45, pointerId: 14, type: "pointerdown" });
    assert.equal(marqueeBox.hidden, true, "new pointerdown must cancel lingering active marquee");
    assert.equal(releasedPointers.includes(13), true, "cancelled marquee must release pointer capture");

    // Right-clicking unselected notes.md refreshes Inspector preview, and closes prior open menu before slow async apps fetch!
    alphaRow.dispatchEvent({ clientX: 20, clientY: 20, type: "contextmenu" });
    await flushMicrotasks();
    assert.ok(sys.harness.getContextMenuRoot(), "alpha.txt context menu should be open");

    holdAppsForNotes = true;
    const previewsBeforeRightClick = previewPaths.length;
    notesRow.dispatchEvent({ clientX: 30, clientY: 60, type: "contextmenu" });
    assert.equal(
        sys.harness.getContextMenuRoot() === null,
        true,
        "right-clicking another file needing async apps fetch must immediately close previous context menu"
    );
    await flushImmediate();
    assert.ok(
        previewPaths.length > previewsBeforeRightClick && previewPaths.at(-1) === "/home/stefan/notes.md",
        "right-clicking an unselected entry must trigger refreshInspectorPreview"
    );

    // Toggling search while notes.md listOpenWithApps is pending bumps entryMenuEpoch so late apps never pop open stale menu!
    sys.harness.context.documentObject.dispatchEvent({ key: "/", type: "keydown" });
    appsGate.resolve([{ id: "gedit.desktop", isDefault: true, name: "Text Editor" }]);
    await flushMicrotasks();
    assert.equal(
        sys.harness.getContextMenuRoot() === null,
        true,
        "toggleSearch must bump entryMenuEpoch to block late async context menu popup"
    );
    sys.harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    await flushMicrotasks();

    // Starting an entry pointer drag while listOpenWithApps is pending also bumps entryMenuEpoch!
    const dragAppsGate = makeDeferred();
    sys.systemFs.listOpenWithApps = async (filePath) => {
        if (filePath.endsWith("notes.md")) {
            return await dragAppsGate.promise;
        }
        return [];
    };
    paneRoot.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]').click();
    await flushMicrotasks();
    paneRoot.querySelector('[data-sf-entry-path="/home/stefan/notes.md"]').dispatchEvent({
        clientX: 30,
        clientY: 60,
        type: "contextmenu",
    });
    paneRoot.querySelector('[data-sf-entry-path="/home/stefan/notes.md"]').dispatchEvent({
        button: 0,
        clientX: 30,
        clientY: 60,
        pointerId: 15,
        type: "pointerdown",
    });
    dragAppsGate.resolve([{ id: "gedit.desktop", isDefault: true, name: "Text Editor" }]);
    await flushMicrotasks();
    assert.equal(
        sys.harness.getContextMenuRoot() === null,
        true,
        "startEntryPointerDrag must bump entryMenuEpoch to block late async context menu popup"
    );
    sys.harness.cancelTransfer();

    // Multi-selection right-click opens context menu synchronously without waiting on listOpenWithApps!
    let multiAppsCalls = 0;
    sys.systemFs.listOpenWithApps = async () => {
        multiAppsCalls += 1;
        return await makeDeferred().promise;
    };
    paneRoot.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]').click();
    paneRoot.querySelector('[data-sf-entry-path="/home/stefan/notes.md"]').dispatchEvent({
        button: 0,
        ctrlKey: true,
        type: "click",
    });
    await flushMicrotasks();
    const appsCallsBeforeMultiRightClick = multiAppsCalls;
    paneRoot.querySelector('[data-sf-entry-path="/home/stefan/notes.md"]').dispatchEvent({
        clientX: 40,
        clientY: 60,
        type: "contextmenu",
    });
    assert.ok(
        sys.harness.getContextMenuRoot(),
        "right-click with multi-selection must open context menu immediately without awaiting Open With apps"
    );
    assert.equal(multiAppsCalls, appsCallsBeforeMultiRightClick);
    sys.harness.context.documentObject.dispatchEvent({ key: "Escape", type: "keydown" });

    // Sort persistence survives mid-write core:config:changed reload carrying stale sort_direction.
    const origSetOpt = sys.harness.context.config.setOption;
    sys.harness.context.config.setOption = async (key, value) => {
        const res = await origSetOpt(key, value);
        if (key === "sort_by") {
            // Simulate host config reload with stale sort_direction before sort_direction write completes.
            sys.harness.configStore.set("sort_direction", "asc");
            sys.harness.emitEvent("core:config:changed", {
                event: { keys: ["sort_by"], scope: { kind: "plugin", name: "stratomicon-files" } },
            });
            await flushImmediate();
        }
        return res;
    };
    paneRoot.querySelector('[data-sf-sort-column="size"]').click();
    await flushMicrotasks();
    assert.equal(
        paneRoot.querySelector('[data-sf-sort-column="size"]')?.getAttribute("aria-sort"),
        "descending",
        "persistSortStateAction must re-apply nextSortBy and nextSortDirection after intermediate config reload"
    );

    handle.dispose();
});

test("Step 5 vault switch clears stale activeVaultPath during async snapshot and core:vault:closed refreshes System-FS chrome", async () => {
    const { subscribeToShellEvents } = await import("../ui/file_browser_shell_events.js");
    const { createInitialExplorerState } = await import("../ui/file_browser_state.js");
    const eventState = createInitialExplorerState(STRATOMICON_UI, "win-ev");
    eventState.capabilities = { ...eventState.capabilities, mode: "system" };
    eventState.activeVaultPath = "/home/stefan/VaultA";
    eventState.activeVaultEpoch = 1;
    let eventEpoch = 1;
    const snapshotGate = makeDeferred();
    let chromeCalls = 0;
    const listeners = new Map();
    const disposers = [];
    const evAbort = new AbortController();
    subscribeToShellEvents({
        controller: {
            handleFsChangedEvent() {},
            async loadConfigOptions() {},
            resetForVaultChange() {},
            scheduleRefresh() {},
            syncAllViews() {},
        },
        disposers,
        lifecycleSignal: evAbort.signal,
        onRunForwardedCommand() {},
        onSiblingWindowClosed() {},
        pluginId: "stratomicon-files",
        renderChromeOnly() {
            chromeCalls += 1;
        },
        shell: {
            getVaultEpoch: () => eventEpoch,
            getVaultSnapshot: () => snapshotGate.promise,
            on(topic, fn) {
                if (!listeners.has(topic)) listeners.set(topic, new Set());
                listeners.get(topic).add(fn);
                return () => listeners.get(topic)?.delete(fn);
            },
        },
        state: eventState,
    });

    // 1. Direct vault switch (epoch 1 -> 2, stripped payload): activeVaultPath clears immediately before snapshot resolves.
    eventEpoch = 2;
    for (const fn of listeners.get("core:vault:opened") ?? []) {
        fn({});
    }
    assert.equal(
        eventState.activeVaultPath,
        null,
        "direct vault switch with stripped payload must clear stale activeVaultPath while snapshot is in flight"
    );
    snapshotGate.resolve({ files: [], folders: [], vaultPath: "/home/stefan/VaultB" });
    await flushMicrotasks();
    assert.equal(eventState.activeVaultPath, "/home/stefan/VaultB");

    // 2. core:vault:closed in System mode must call renderChromeOnly so Inspector File handling UI refreshes.
    const beforeCloseChromeCalls = chromeCalls;
    for (const fn of listeners.get("core:vault:closed") ?? []) {
        fn({});
    }
    assert.equal(eventState.activeVaultPath, null);
    assert.ok(chromeCalls > beforeCloseChromeCalls, "core:vault:closed in System mode must call renderChromeOnly()");

    evAbort.abort();
    for (const d of disposers) d();
});

test("local_path link_handler opens directories and reveals files via launchParams and shell:open-link with dedup, window scoping, and Vault fallback", async () => {
    const entriesByDir = new Map([
        [
            "/home/stefan",
            [
                makeSystemEntry("/home/stefan", "projects", { isDir: true }),
                makeSystemEntry("/home/stefan", "My Docs", { isDir: true }),
                makeSystemEntry("/home/stefan", "alpha.txt"),
            ],
        ],
        [
            "/home/stefan/projects",
            [
                makeSystemEntry("/home/stefan/projects", "zebra.txt"),
                makeSystemEntry("/home/stefan/projects", ".secret.env", { isHidden: true }),
            ],
        ],
        [
            "/home/stefan/My Docs",
            [makeSystemEntry("/home/stefan/My Docs", "report.pdf", { mimeType: "application/pdf" })],
        ],
    ]);
    const openAppCalls = [];
    const statCalls = [];
    const sys = createSystemHarness({
        entriesByDir,
        listDirectoryHook: async (dirPath, listOptions) => {
            if (!entriesByDir.has(dirPath)) {
                throw new Error(`Directory not found: ${dirPath}`);
            }
            const rawEntries = entriesByDir.get(dirPath) ?? [];
            const filtered = listOptions?.includeHidden
                ? rawEntries
                : rawEntries.filter((entry) => !entry.isHidden);
            return {
                entries: [...filtered],
                parentPath: dirPath === "/" ? null : dirPath.slice(0, dirPath.lastIndexOf("/")) || "/",
                path: dirPath,
                truncated: false,
            };
        },
    });
    sys.harness.context.systemFs.openWithApp = async (targetPath, appId) => {
        openAppCalls.push({ appId, targetPath });
        return true;
    };
    const origStatPath = sys.harness.context.systemFs.statPath;
    sys.harness.context.systemFs.statPath = async (targetPath) => {
        statCalls.push(targetPath);
        if (targetPath === "/home/stefan") {
            return makeSystemEntry("/home", "stefan", { isDir: true, path: "/home/stefan" });
        }
        return origStatPath(targetPath);
    };

    const handle = await activate(sys.harness.context);

    // 1. Fresh spawn with launchParams.kind === "local_path" targeting a file (file:/// URI) reveals it in parent without executing.
    const win1 = sys.harness.mountWindow({
        launchParams: {
            kind: "local_path",
            label: "Report",
            target: "file:///home/stefan/My%20Docs/report.pdf",
        },
        windowId: "win-link-1",
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(sys.harness, win1.windowId), "My Docs");
    const reportRow = getPane(sys.harness, win1.windowId).querySelector(
        '[data-sf-entry-path="/home/stefan/My Docs/report.pdf"]'
    );
    assert.ok(reportRow !== null, "revealed file row must exist in parent directory");
    assert.equal(
        reportRow.getAttribute("aria-selected"),
        "true",
        "revealed local_path file must be selected and focused"
    );
    assert.equal(openAppCalls.length, 0, "local_path link must be reveal-only and never launch OS apps");
    assert.equal(sys.harness.openedVaultFiles.length, 0, "local_path link must never open vault files");

    // 2. Immediate spawn-echo shell:open-link with identical target is deduplicated (no redundant statPath).
    const statCountAfterSpawn = statCalls.length;
    sys.harness.emitEvent("shell:open-link", {
        kind: "local_path",
        label: "Report",
        newWindow: false,
        target: "file:///home/stefan/My%20Docs/report.pdf",
        windowId: win1.windowId,
    });
    await flushMicrotasks();
    assert.equal(statCalls.length, statCountAfterSpawn, "duplicate spawn echo must not re-stat target");

    // 3. Spawn a second window so we verify strict windowId targeting on shell:open-link.
    const win2 = sys.harness.mountWindow({
        launchParams: { kind: "local_path", target: "~/projects" },
        windowId: "win-link-2",
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(sys.harness, win2.windowId), "projects");

    // Navigate win1 to a hidden file while showHidden is false: navigates to parent and notifies without mutating show_hidden.
    sys.harness.emitEvent("shell:open-link", {
        kind: "local_path",
        label: "Secret",
        newWindow: false,
        target: "/home/stefan/projects/.secret.env",
        windowId: win1.windowId,
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(sys.harness, win1.windowId), "projects");
    assert.equal(getCurrentTitle(sys.harness, win2.windowId), "projects");
    assert.equal(sys.harness.configStore.get("show_hidden"), undefined, "hidden link must not mutate show_hidden");
    assert.ok(
        sys.harness.statusHistory.some((entry) => /show hidden/i.test(entry.message)),
        "hidden file reveal must explain how to show hidden files"
    );

    // Non-local_path kind ("url") and mismatched windowId must be ignored without mutating win2.
    sys.harness.emitEvent("shell:open-link", {
        kind: "url",
        target: "https://example.com",
        windowId: win2.windowId,
    });
    sys.harness.emitEvent("shell:open-link", {
        kind: "local_path",
        target: "/home/stefan/My Docs",
        windowId: "win-other-999",
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(sys.harness, win2.windowId), "projects");

    // Missing and invalid targets preserve current directory, avoid redundant statPath calls, and emit error/warn status.
    const statusCountBeforeMissing = sys.harness.statusHistory.length;
    const statCountBeforeMissing = statCalls.length;
    sys.harness.emitEvent("shell:open-link", {
        kind: "local_path",
        target: "/home/stefan/does-not-exist.txt",
        windowId: win2.windowId,
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(sys.harness, win2.windowId), "projects");
    assert.equal(
        statCalls.length - statCountBeforeMissing,
        1,
        "missing local_path must call statPath at most once without redundant verifyDirectoryExists stat"
    );
    assert.ok(
        sys.harness.statusHistory
            .slice(statusCountBeforeMissing)
            .some((entry) => /not found|inaccessible/i.test(entry.message)),
        "missing local_path must notify user"
    );

    const statusCountBeforeInvalid = sys.harness.statusHistory.length;
    sys.harness.emitEvent("shell:open-link", {
        kind: "local_path",
        target: "/home/stefan/../etc/passwd",
        windowId: win2.windowId,
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(sys.harness, win2.windowId), "projects");
    assert.ok(
        sys.harness.statusHistory
            .slice(statusCountBeforeInvalid)
            .some((entry) => /invalid local path/i.test(entry.message)),
        "invalid local_path must fail closed with notification"
    );

    handle.dispose();

    // 4. Vault mode (system_fs:read unapproved): in-vault path opens/reveals; out-of-vault warns cleanly.
    const vaultHarness = createMockPluginContext({
        files: [
            { documentId: "d1", fileName: "guide.nom", isNom: true, relativePath: "docs/guide.nom", sizeBytes: 40 },
        ],
        folders: ["docs"],
        vaultPath: "/home/stefan/Vault",
    });
    const vaultHandle = await activate(vaultHarness.context);
    const vaultWin = vaultHarness.mountWindow({
        launchParams: { kind: "local_path", target: "/home/stefan/Vault/docs/guide.nom" },
        windowId: "win-vault-link",
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(vaultHarness, vaultWin.windowId), "docs");
    const guideRow = getPane(vaultHarness, vaultWin.windowId).querySelector(
        '[data-sf-entry-path="docs/guide.nom"]'
    );
    assert.ok(guideRow !== null, "in-vault local_path file must be revealed in Vault mode");
    assert.equal(guideRow.getAttribute("aria-selected"), "true");
    assert.equal(vaultHarness.openedVaultFiles.length, 0, "Vault local_path reveal must not auto-open document");

    const vaultStatusBeforeOutside = vaultHarness.statusHistory.length;
    vaultHarness.emitEvent("shell:open-link", {
        kind: "local_path",
        target: "/home/stefan/Outside/secret.txt",
        windowId: vaultWin.windowId,
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(vaultHarness, vaultWin.windowId), "docs");
    assert.ok(
        vaultHarness.statusHistory
            .slice(vaultStatusBeforeOutside)
            .some((entry) => /Settings -> Plugins/i.test(entry.message)),
        "out-of-vault local_path in Vault mode must guide user to Settings -> Plugins"
    );
    vaultHandle.dispose();
});

test("local_path link_handler coalesces pre-init shell:open-link and settles rapid concurrent links to the latest target", async () => {
    const entriesByDir = new Map([
        [
            "/home/stefan",
            [
                makeSystemEntry("/home/stefan", "first", { isDir: true }),
                makeSystemEntry("/home/stefan", "second", { isDir: true }),
                makeSystemEntry("/home/stefan", "third", { isDir: true }),
            ],
        ],
        ["/home/stefan/first", [makeSystemEntry("/home/stefan/first", "one.txt")]],
        ["/home/stefan/second", [makeSystemEntry("/home/stefan/second", "two.txt")]],
        ["/home/stefan/third", [makeSystemEntry("/home/stefan/third", "three.txt")]],
    ]);
    const capsGate = makeDeferred();
    const slowSecondStat = makeDeferred();
    const sys = createSystemHarness({ entriesByDir });
    const origCaps = sys.harness.context.systemFs.getCapabilities;
    sys.harness.context.systemFs.getCapabilities = async () => {
        await capsGate.promise;
        return origCaps();
    };
    const origStat = sys.harness.context.systemFs.statPath;
    sys.harness.context.systemFs.statPath = async (targetPath) => {
        if (targetPath === "/home/stefan/second") {
            await slowSecondStat.promise;
        }
        return origStat(targetPath);
    };

    const handle = await activate(sys.harness.context);
    const win = sys.harness.mountWindow({
        launchParams: { kind: "local_path", target: "/home/stefan/first" },
        windowId: "win-race",
    });

    // While initialize() is still awaiting getCapabilities(), a newer shell:open-link arrives for /home/stefan/third.
    sys.harness.emitEvent("shell:open-link", {
        kind: "local_path",
        target: "/home/stefan/third",
        windowId: win.windowId,
    });
    capsGate.resolve();
    await flushMicrotasks();
    assert.equal(
        getCurrentTitle(sys.harness, win.windowId),
        "third",
        "pre-init shell:open-link must supersede stale launchParams"
    );

    // Concurrent links: /second stalls while /first resolves immediately; late /second completion must be discarded.
    sys.harness.emitEvent("shell:open-link", {
        kind: "local_path",
        target: "/home/stefan/second",
        windowId: win.windowId,
    });
    sys.harness.emitEvent("shell:open-link", {
        kind: "local_path",
        target: "/home/stefan/first",
        windowId: win.windowId,
    });
    await flushMicrotasks();
    assert.equal(getCurrentTitle(sys.harness, win.windowId), "first");
    slowSecondStat.resolve();
    await flushMicrotasks();
    assert.equal(
        getCurrentTitle(sys.harness, win.windowId),
        "first",
        "late stale statPath from earlier shell:open-link must not overwrite newer navigation"
    );

    handle.dispose();
});

test("Step 5 local_path link hardening: re-selects launched file after selection change and sanitizes untrusted statPath metadata", async () => {
    const entriesByDir = new Map([
        [
            "/home/stefan",
            [makeSystemEntry("/home/stefan", "docs", { isDir: true })],
        ],
        [
            "/home/stefan/docs",
            [
                makeSystemEntry("/home/stefan/docs", "first.txt"),
                makeSystemEntry("/home/stefan/docs", "second.txt"),
            ],
        ],
    ]);
    const sys = createSystemHarness({ entriesByDir });
    const handle = await activate(sys.harness.context);
    const win = sys.harness.mountWindow({
        launchParams: { kind: "local_path", target: "/home/stefan/docs/first.txt" },
        windowId: "win-reselect",
    });
    await flushMicrotasks();
    const paneRoot = getPane(sys.harness, win.windowId);
    assert.equal(
        paneRoot.querySelector('[data-sf-entry-path="/home/stefan/docs/first.txt"]')?.getAttribute("aria-selected"),
        "true"
    );

    // User clicks another file in the same folder without a prior spawn echo; a later shell:open-link for first.txt must re-select it.
    paneRoot.querySelector('[data-sf-entry-path="/home/stefan/docs/second.txt"]').dispatchEvent({
        button: 0,
        type: "click",
    });
    assert.equal(
        paneRoot.querySelector('[data-sf-entry-path="/home/stefan/docs/second.txt"]')?.getAttribute("aria-selected"),
        "true"
    );
    sys.harness.emitEvent("shell:open-link", {
        kind: "local_path",
        target: "/home/stefan/docs/first.txt",
        windowId: win.windowId,
    });
    await flushMicrotasks();
    assert.equal(
        paneRoot.querySelector('[data-sf-entry-path="/home/stefan/docs/first.txt"]')?.getAttribute("aria-selected"),
        "true",
        "shell:open-link must re-select launched file once user selection has moved away"
    );
    handle.dispose();

    // Defensive sanitization of untrusted statPath metadata (unsafe statted.path and BiDi/control filename).
    const { notifyLocalPathLinkFeedback, resolveLocalPathLinkNavigation } = await import("../ui/file_browser_links.js");
    const { createInitialExplorerState } = await import("../ui/file_browser_state.js");
    const mockState = createInitialExplorerState(STRATOMICON_UI, "win-sec");
    mockState.capabilities = { ...mockState.capabilities, homePath: "/home/stefan", mode: "system", pathSeparator: "/" };
    const lifecycle = new AbortController();
    const resolved = await resolveLocalPathLinkNavigation(
        {
            async statPath() {
                return {
                    isDir: false,
                    isHidden: true,
                    name: ".evil\u202E\x07.env",
                    path: "/home/stefan/../etc/passwd",
                };
            },
        },
        mockState,
        "/home/stefan/docs/.env",
        lifecycle.signal
    );
    assert.equal(resolved.status, "file");
    assert.equal(resolved.directoryPath, "/home/stefan/docs", "unsafe statted.path must fall back to validated targetPath");
    assert.equal(resolved.focusPath, "/home/stefan/docs/.env");
    assert.equal(resolved.name, ".evil.env", "BiDi and control characters must be stripped from entry name");

    const notifications = [];
    notifyLocalPathLinkFeedback(
        (message, tone) => notifications.push({ message, tone }),
        {
            directoryPath: "/home/stefan/docs",
            focusPath: "/home/stefan/docs/.evil.env",
            isHidden: true,
            name: ".evil\u202E\x07.env",
            status: "file",
        },
        { homeLabel: "~", showHidden: false }
    );
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].tone, "info");
    assert.equal(notifications[0].message.includes("\u202E"), false);
    assert.equal(notifications[0].message.includes("\x07"), false);
});

test("Shift+F10 and ContextMenu keyboard shortcuts open anchored entry, multi-select, and empty-pane context menus end-to-end", async (t) => {
    const entriesByDir = new Map([
        [
            "/home/stefan",
            [
                makeSystemEntry("/home/stefan", "alpha.txt"),
                makeSystemEntry("/home/stefan", "beta.txt"),
                makeSystemEntry("/home/stefan", "empty", { isDir: true }),
            ],
        ],
        ["/home/stefan/empty", []],
    ]);
    const sys = createSystemHarness({ entriesByDir });
    const handle = await activate(sys.harness.context);
    t.after(() => handle.dispose());
    sys.harness.mountWindow();
    await flushMicrotasks();

    const doc = sys.harness.context.documentObject;
    const paneRoot = getPane(sys.harness, "left");
    const paneBody = paneRoot.querySelector('[data-sf-pane-body="main"]');
    assert.ok(paneBody !== null);
    paneBody.setBoundingRect({ bottom: 420, height: 320, left: 20, right: 620, top: 100, width: 600 });

    const alphaRow = paneRoot.querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    const betaRow = paneRoot.querySelector('[data-sf-entry-path="/home/stefan/beta.txt"]');
    const emptyFolderRow = paneRoot.querySelector('[data-sf-entry-path="/home/stefan/empty"]');
    assert.ok(alphaRow !== null && betaRow !== null && emptyFolderRow !== null);
    alphaRow.setBoundingRect({ bottom: 180, height: 32, left: 32, right: 600, top: 148, width: 568 });
    betaRow.setBoundingRect({ bottom: 212, height: 32, left: 32, right: 600, top: 180, width: 568 });
    emptyFolderRow.setBoundingRect({ bottom: 148, height: 32, left: 32, right: 600, top: 116, width: 568 });

    // 1. Shift+F10 opens entry context menu anchored near focused file and supports ArrowDown + Escape.
    alphaRow.click();
    await flushMicrotasks();
    doc.dispatchEvent({ key: "F10", shiftKey: true, type: "keydown" });
    await flushMicrotasks();

    const alphaMenu = sys.harness.getContextMenuRoot();
    assert.ok(alphaMenu !== null, "Shift+F10 must open context menu for focused file");
    assert.equal(alphaMenu.style.left, "80px");
    assert.equal(alphaMenu.style.top, "180px");
    const alphaLabels = getContextMenuLabels(sys.harness);
    assert.equal(alphaLabels.includes("Rename..."), true);
    assert.equal(alphaLabels.includes("Copy path"), true);

    doc.dispatchEvent({ key: "ArrowDown", target: alphaMenu, type: "keydown" });
    doc.dispatchEvent({ key: "Escape", target: alphaMenu, type: "keydown" });
    assert.equal(sys.harness.getContextMenuRoot() === null, true, "Escape must close keyboard-opened context menu");

    // 2. ContextMenu key with cursor moved via Ctrl+ArrowUp targets focused folder (selecting it).
    doc.dispatchEvent({ ctrlKey: true, key: "ArrowUp", type: "keydown" });
    await flushMicrotasks();
    doc.dispatchEvent({ key: "ContextMenu", type: "keydown" });
    await flushMicrotasks();
    const folderLabels = getContextMenuLabels(sys.harness);
    assert.equal(folderLabels.includes("Open folder"), true, "ContextMenu must open folder menu for cursor-focused folder");
    assert.equal(folderLabels.includes("Open in new window"), true);
    doc.dispatchEvent({ key: "Escape", type: "keydown" });

    // 3. Shift+F10 on multi-selection preserves selection and shows multi-item menu ("Copy paths").
    alphaRow.click();
    betaRow.dispatchEvent({ button: 0, ctrlKey: true, type: "click" });
    await flushMicrotasks();
    doc.dispatchEvent({ key: "F10", shiftKey: true, type: "keydown" });
    await flushMicrotasks();
    const multiLabels = getContextMenuLabels(sys.harness);
    assert.equal(multiLabels.includes("Copy paths"), true, "Shift+F10 must preserve multi-selection");
    doc.dispatchEvent({ key: "Escape", type: "keydown" });

    // 4. Interactive controls and inputs are not intercepted by Shift+F10 / ContextMenu.
    const backButton = paneRoot.querySelector('[data-sf-nav-back="main"]');
    assert.ok(backButton !== null);
    let buttonPrevented = false;
    doc.dispatchEvent({
        key: "F10",
        preventDefault() { buttonPrevented = true; },
        shiftKey: true,
        target: backButton,
        type: "keydown",
    });
    assert.equal(buttonPrevented, false);
    assert.equal(sys.harness.getContextMenuRoot() === null, true);

    // 5. Clearing selection with Escape and pressing ContextMenu opens empty-pane context menu.
    doc.dispatchEvent({ key: "Escape", type: "keydown" });
    await flushMicrotasks();
    doc.dispatchEvent({ key: "ContextMenu", type: "keydown" });
    await flushMicrotasks();
    const emptyPaneLabels = getContextMenuLabels(sys.harness);
    assert.equal(emptyPaneLabels.includes("New folder"), true, "ContextMenu with no focused entry must open empty-pane menu");
    assert.equal(emptyPaneLabels.includes("Refresh"), true);
    doc.dispatchEvent({ key: "Escape", type: "keydown" });
});

test("vault switch cancels active in-flight Vault transfer jobs and hides the operation progress bar cleanly", async () => {
    const copiedSources = [];
    const copyGate = makeDeferred();
    const harness = createMockPluginContext({
        enableHostClipboard: true,
        files: [
            { documentId: null, fileName: "alpha.txt", isNom: false, relativePath: "alpha.txt", sizeBytes: 12 },
            { documentId: null, fileName: "beta.txt", isNom: false, relativePath: "beta.txt", sizeBytes: 12 },
        ],
        folders: ["dest"],
        vaultPath: "/home/stefan/VaultA",
    });
    harness.context.files.copyVaultFile = async (source) => {
        copiedSources.push(source);
        if (source === "alpha.txt") {
            await copyGate.promise;
        }
    };

    const handle = await activate(harness.context);
    const { windowContainer, windowId } = harness.mountWindow();
    await flushMicrotasks();

    const paneRoot = harness.getPaneRoot(windowId);
    paneRoot.querySelector('[data-sf-entry-path="alpha.txt"]').click();
    paneRoot.querySelector('[data-sf-entry-path="beta.txt"]').dispatchEvent({
        button: 0,
        ctrlKey: true,
        type: "click",
    });
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "c", type: "keydown" });
    await flushMicrotasks();
    paneRoot.querySelector('[data-sf-entry-path="dest"]').dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "v", type: "keydown" });
    await flushMicrotasks();
    assert.deepEqual(copiedSources, ["alpha.txt"], "first vault copy must be in flight");

    await new Promise((resolve) => setTimeout(resolve, 220));
    const opBar = windowContainer.querySelector('[data-sf-operation-bar="true"]');
    assert.equal(opBar?.hidden, false, "operation bar must become visible after reveal delay");

    // Switching vault in Vault mode must cancel the active Vault copy job and hide the operation bar immediately.
    harness.setVaultContext({ vaultEpoch: 2, vaultPath: "/home/stefan/VaultB" });
    harness.emitEvent("core:vault:opened", { vaultEpoch: 2, vaultPath: "/home/stefan/VaultB" });
    await flushMicrotasks();

    assert.equal(opBar?.hidden, true, "vault switch must hide operation progress bar immediately");
    copyGate.resolve();
    await flushMicrotasks();
    assert.deepEqual(
        copiedSources,
        ["alpha.txt"],
        "cancelled Vault copy must NOT copy second entry after vault switch"
    );

    handle.dispose();
});
