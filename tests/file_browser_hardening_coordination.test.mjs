// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { resolveExplorerDropTarget } from "../ui/shell/file_browser_interactions.js";
import { activate } from "../ui/stratomicon-files.js";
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

test("pinning via drag-and-drop, Ctrl+P, and context menu persists across STRAT-CONFIG single-string projection, core:settings:changed, read-only mode, and stale settings reads", async (testContext) => {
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
    context.settings.set = async (key, value, writeOptions = null) => {
        const bucket = writeOptions?.bucket ?? "device";
        assert.equal(bucket, "device", "Files settings writes must target the device bucket");
        configStore.set(key, projectStratConfigValue(value));
        emitEvent("core:settings:changed", {
            event: {
                bucket,
                keys: [key],
                scope: { kind: "plugin", name: "stratomicon-files" },
                type: "settings_changed",
            },
        });
        const entries = Object.fromEntries(configStore.entries());
        return { bucket, bucketEntries: entries, effectiveEntries: entries, scope: { kind: "plugin", name: "stratomicon-files" } };
    };
    context.settings.remove = async (key, writeOptions = null) => {
        const bucket = writeOptions?.bucket ?? "device";
        assert.equal(bucket, "device", "Files settings removes must target the device bucket");
        configStore.delete(key);
        emitEvent("core:settings:changed", {
            event: {
                bucket,
                keys: [key],
                scope: { kind: "plugin", name: "stratomicon-files" },
                type: "settings_changed",
            },
        });
        const entries = Object.fromEntries(configStore.entries());
        return { bucket, bucketEntries: entries, effectiveEntries: entries, scope: { kind: "plugin", name: "stratomicon-files" } };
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
        placesList.querySelector('[data-sf-place-path="/home/stefan/Documents"]') === null,
        true,
        "hiding 1 sidebar place must stay hidden after single-string core:config:changed reload"
    );

    // 5. Stale in-flight settings.getAll resolving while a newer local pin write is still pending must not overwrite it.
    const staleReadGate = makeDeferred();
    const pendingWriteGate = makeDeferred();
    const originalSettingsGetAll = context.settings.getAll;
    const originalSettingsSet = context.settings.set;
    let interceptFirstGet = true;
    let interceptFirstSet = true;
    context.settings.getAll = async () => {
        if (interceptFirstGet) {
            interceptFirstGet = false;
            return await staleReadGate.promise;
        }
        return originalSettingsGetAll();
    };
    context.settings.set = async (key, value, writeOptions) => {
        if (interceptFirstSet) {
            interceptFirstSet = false;
            await pendingWriteGate.promise;
        }
        return originalSettingsSet(key, value, writeOptions);
    };
    emitEvent("core:settings:changed", {
        event: {
            bucket: "device",
            keys: ["pinned_paths"],
            scope: { kind: "plugin", name: "stratomicon-files" },
            type: "settings_changed",
        },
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
        "stale in-flight settings.getAll resolving before pending write finishes must not overwrite local pin state"
    );
    pendingWriteGate.resolve();
    await flushImmediate();
    context.settings.getAll = originalSettingsGetAll;
    context.settings.set = originalSettingsSet;
    assert.deepEqual(
        getPinnedDomPaths(),
        ["/home/stefan/projects", "/home/stefan/videos", "/home/stefan/music"],
        "committed local pin write must remain intact after post-write core:settings:changed"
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
        startupLeftDrawer.querySelector("[data-sf-places-list]")?.querySelector('[data-sf-place-path="/home/stefan/Documents"]') === null,
        true,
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

    // Close-undo restoredState must register per-window provider with autoRestore: false without sibling gossip.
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
    const restoredHandle = await activate(restoredHarness.context);
    restoredHarness.mountWindow({ restoredState: closeSnapshot, windowId: "win-undone" });
    await flushMicrotasks();
    const restoredProvider = restoredHarness.getRegisteredStateProvider("win-undone");
    assert.ok(restoredProvider !== null, "close-undo window must register per-window state provider");
    assert.equal(
        restoredProvider.autoRestore,
        false,
        "close-undo restoredState must set sessionRestoreApplied so windowShell.registerStateProvider autoRestore stays false"
    );
    assert.equal(
        restoredProvider.capture?.()?.window?.location?.data?.path,
        "/home/stefan/projects",
        "close-undo provider capture must reflect restored directory"
    );
    assert.equal(
        restoredEvents.some((item) => item.eventName === "stratomicon-files:window-state"),
        false,
        "0.5.0 per-window state must not emit legacy sibling window-state gossip"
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

    // 3. Vault reset clears status feedback (banner + undo), launchLocationApplied, and per-window state back to root.
    const vaultHarness = createMockPluginContext({
        enableHostState: true,
        files: [{ documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "sub/a.nom", sizeBytes: 10 }],
        folders: ["sub"],
        vaultPath: "/vault-one",
    });
    const vaultHandle = await activate(vaultHarness.context);
    const vWin = vaultHarness.mountWindow({ launchParams: { path: "sub" }, windowId: "win-v1" });
    await flushMicrotasks();
    assert.equal(vaultHarness.getRegisteredStateProvider("win-v1")?.capture?.()?.window?.location?.data?.path, "sub");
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
    const stateAfterClose = vaultHarness.getRegisteredStateProvider("win-v1")?.capture?.();
    assert.equal(
        stateAfterClose?.window?.location?.data?.path,
        "",
        "vault reset must reset captured per-window path to vault root"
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
    const origSettingsGetAll = vaultHarness.context.settings.getAll;
    vaultHarness.context.settings.getAll = async () => {
        configGetCalls += 1;
        return await origSettingsGetAll();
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

    // 2. Strict window-state sanitization rejects arrays and traversal paths, and strips untrusted fields/control chars.
    const { sanitizeSerializedWindowSnapshot } = await import("../ui/shell/file_browser_workspace_state.js");
    assert.equal(sanitizeSerializedWindowSnapshot([], "vault"), null, "array snapshot must be rejected");
    assert.equal(
        sanitizeSerializedWindowSnapshot(
            {
                history: [{ data: { path: "../escape" }, key: "../escape", kind: "directory", title: "bad", tooltip: "bad" }],
                historyIndex: 0,
                location: { data: { path: "../escape" }, key: "../escape", kind: "directory", title: "bad", tooltip: "bad" },
                state: {},
                version: 1,
            },
            "vault"
        ),
        null,
        "traversal snapshot must be rejected"
    );
    const cleanedSnap = sanitizeSerializedWindowSnapshot(
        {
            extraUntrustedField: "strip-me",
            history: [{ data: { path: "" }, key: "", kind: "directory", title: "Vault\u0007", tooltip: "" }],
            historyIndex: 0,
            location: { data: { path: "" }, key: "", kind: "directory", title: "Vault\u0007", tooltip: "" },
            state: { bogus: true, viewMode: "grid" },
            version: 1,
        },
        "vault"
    );
    assert.ok(cleanedSnap !== null, "valid sanitized snapshot must be retained");
    assert.equal(Object.hasOwn(cleanedSnap, "extraUntrustedField"), false);
    assert.equal(cleanedSnap.location.title, "Vault");
    assert.deepEqual(cleanedSnap.state, { viewMode: "grid" });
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

    // Sort persistence survives mid-write core:settings:changed reload carrying stale sort_direction.
    const origSettingsSet = sys.harness.context.settings.set;
    sys.harness.context.settings.set = async (key, value, writeOptions) => {
        const res = await origSettingsSet(key, value, writeOptions);
        if (key === "sort_by") {
            // Simulate host settings reload with stale sort_direction before sort_direction write completes.
            sys.harness.configStore.set("sort_direction", "asc");
            sys.harness.emitEvent("core:settings:changed", {
                event: {
                    bucket: "device",
                    keys: ["sort_by"],
                    scope: { kind: "plugin", name: "stratomicon-files" },
                    type: "settings_changed",
                },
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
    const { subscribeToShellEvents } = await import("../ui/shell/file_browser_shell_events.js");
    const { createInitialExplorerState } = await import("../ui/domain/file_browser_state.js");
    const eventState = createInitialExplorerState(STRATOMICON_UI, "win-ev");
    eventState.capabilities = { ...eventState.capabilities, mode: "system" };
    eventState.activeVaultPath = "/home/stefan/VaultA";
    eventState.activeVaultEpoch = 1;
    let eventEpoch = 1;
    const snapshotGate = makeDeferred();
    let chromeCalls = 0;
    const listeners = new Map();
    const vaultWatchCallbacks = new Set();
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
            watchVault(_options, callback) {
                const fn = typeof _options === "function" ? _options : callback;
                vaultWatchCallbacks.add(fn);
                return () => vaultWatchCallbacks.delete(fn);
            },
        },
        state: eventState,
    });

    // 1. Direct vault switch (epoch 1 -> 2, stripped payload): activeVaultPath clears immediately before snapshot resolves.
    eventEpoch = 2;
    for (const fn of vaultWatchCallbacks) {
        fn({ bustCache: true, changedPaths: [], events: [{}], kind: "vault_opened", vaultEpoch: eventEpoch });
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
    for (const fn of vaultWatchCallbacks) {
        fn({ bustCache: false, changedPaths: [], events: [{}], kind: "vault_closed", vaultEpoch: eventEpoch });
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
    const { notifyLocalPathLinkFeedback, resolveLocalPathLinkNavigation } = await import("../ui/ops/file_browser_links.js");
    const { createInitialExplorerState } = await import("../ui/domain/file_browser_state.js");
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

test("cold-spawn open-in-files queues pre-init target, cold-spawn new-window avoids duplicate spawn, and vault/plugin/event filtering stays isolated", async () => {
    // 1. Cold-spawn open-in-files before initialize() finishes queues payload and drains it once capabilities + activeVaultPath resolve.
    const capsGate = makeDeferred();
    const entriesByDir = new Map([
        ["/home/stefan", [makeSystemEntry("/home/stefan", "alpha.txt")]],
        ["/home/stefan/Vault", [makeSystemEntry("/home/stefan/Vault", "notes", { isDir: true })]],
        ["/home/stefan/Vault/notes", [makeSystemEntry("/home/stefan/Vault/notes", "guide.md")]],
    ]);
    const sys = createSystemHarness({ entriesByDir });
    const origGetCaps = sys.harness.context.systemFs.getCapabilities;
    sys.harness.context.systemFs.getCapabilities = async () => {
        await capsGate.promise;
        return origGetCaps();
    };
    const handle = await activate(sys.harness.context);
    const coldWin = sys.harness.mountWindow({ windowId: "win-cold-act" });

    // Cold-spawn new-window while !state.initialized must NOT spawn a duplicate second window.
    const newWindowCmd = sys.harness.registered.commands.find((cmd) => cmd.id === "new-window");
    assert.ok(newWindowCmd);
    newWindowCmd.run();
    await flushImmediate();
    assert.equal(
        sys.harness.getMountedWindows().length,
        1,
        "cold-spawn new-window while !initialized must not spawn a duplicate 2nd window"
    );

    // Cold-spawn open-in-files while !state.initialized queues target and drains once initialize resolves.
    const openInFilesAction = sys.harness.registered.actions.find((act) => act.id === "open-in-files");
    assert.ok(openInFilesAction);
    const coldActionPromise = openInFilesAction.run({
        data: { extension: "md", relativePath: "notes/guide.md" },
        kind: "vault-file",
    });
    capsGate.resolve();
    await coldActionPromise;
    await flushMicrotasks();
    assert.equal(getCurrentTitle(sys.harness, coldWin.windowId), "notes", "queued pre-init open-in-files must drain to target folder");
    assert.equal(
        getPane(sys.harness, coldWin.windowId)
            .querySelector('[data-sf-entry-path="/home/stefan/Vault/notes/guide.md"]')
            ?.getAttribute("aria-selected"),
        "true",
        "queued pre-init open-in-files must focus and select target file"
    );

    // 2. Desktop System-FS mode: core:vault:closed clears cut dimming and bumps entryMenuEpoch; out-of-vault windows ignore vault deltas.
    coldWin.close();
    await flushMicrotasks();
    const winOutOfVault = sys.harness.mountWindow({ launchParams: { path: "/home/stefan" }, windowId: "win-out" });
    await flushMicrotasks();
    const alphaRow = getPane(sys.harness, winOutOfVault.windowId).querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]');
    alphaRow.click();
    await flushMicrotasks();
    sys.harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "x", type: "keydown" });
    await flushMicrotasks();
    assert.equal(
        getPane(sys.harness, winOutOfVault.windowId)
            .querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]')
            ?.classList.contains("sf-item-cut"),
        true,
        "alpha.txt should start dimmed after Ctrl+X"
    );

    // Out-of-vault Desktop window (/home/stefan) must ignore vault file deltas inside /home/stefan/Vault.
    const listCallsBeforeDelta = sys.listDirCalls.filter((c) => c.dirPath === "/home/stefan").length;
    sys.harness.emitEvent("core:file:changed", { path: "notes/guide.md" });
    sys.harness.emitEvent("core:document:updated", { relativePath: "notes/guide.md" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
        sys.listDirCalls.filter((c) => c.dirPath === "/home/stefan").length,
        listCallsBeforeDelta,
        "Desktop System-FS window browsing outside vault must ignore vault deltas"
    );

    // Sibling fs-mutated for unrelated directory must be ignored too.
    sys.harness.emitEvent("stratomicon-files:fs-mutated", {
        sourceWindowId: "win-other-sibling",
        targetDir: "/home/stefan/unrelated",
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
        sys.listDirCalls.filter((c) => c.dirPath === "/home/stefan").length,
        listCallsBeforeDelta,
        "sibling fs-mutated for unrelated targetDir must not trigger directory reload"
    );

    // Vault close in Desktop System-FS mode clears cut clipboard dimming cleanly.
    sys.harness.emitEvent("core:vault:closed", {});
    await flushMicrotasks();
    assert.equal(
        getPane(sys.harness, winOutOfVault.windowId)
            .querySelector('[data-sf-entry-path="/home/stefan/alpha.txt"]')
            ?.classList.contains("sf-item-cut"),
        false,
        "core:vault:closed in Desktop System-FS mode must clear stale .sf-item-cut dimming"
    );

    // 3. core:plugins:changed re-probes adapter.getCapabilities() and updates UI when capabilities change.
    let canWriteNow = true;
    sys.harness.context.systemFs.getCapabilities = async () => ({
        ...(await origGetCaps()),
        canWrite: canWriteNow,
    });
    canWriteNow = false;
    sys.harness.emitEvent("core:plugins:changed", {});
    await flushMicrotasks();
    const newFolderBtn = getPane(sys.harness, winOutOfVault.windowId).querySelector('[data-sf-new-folder="main"]');
    assert.equal(
        newFolderBtn?.disabled,
        true,
        "core:plugins:changed revoking canWrite must re-probe capabilities and disable New folder button"
    );

    // 4. Settings sort change uses in-memory rebuildAllRows()+syncAllViews() with 0 listDirectory RPCs,
    // and deferred settings.watch retains rawEntries with 0 extra settings.getAll RPCs!
    const listDirCountBeforeSort = sys.listDirCalls.length;
    await sys.harness.context.settings.set("sort_by", "size", { bucket: "device" });
    await flushMicrotasks();
    assert.equal(
        sys.listDirCalls.length,
        listDirCountBeforeSort,
        "settings.watch sort_by change must re-sort in memory without disk listDirectory RPCs"
    );

    handle.dispose();
});

test("unified visibility trim timer never trims a visible window and spawn-echo dedups during pendingFocusPath and hidden reveals", async () => {
    // 1. Unified visibility timer: hiding via tile visibility then returning visible cancels trim;
    // hiding via document while tile stays hidden does not double-schedule or trim once visible.
    const entriesByDir = new Map([
        [
            "/home/stefan",
            [
                makeSystemEntry("/home/stefan", "docs", { isDir: true }),
                makeSystemEntry("/home/stefan", "alpha.txt"),
            ],
        ],
        [
            "/home/stefan/docs",
            [
                makeSystemEntry("/home/stefan/docs", "first.txt"),
                makeSystemEntry("/home/stefan/docs", ".secret.env", { isHidden: true }),
            ],
        ],
    ]);
    const listDirGate = makeDeferred();
    let holdDocsList = true;
    const statCalls = [];
    const sys = createSystemHarness({
        entriesByDir,
        async listDirectoryHook(dirPath, listOptions) {
            if (holdDocsList && dirPath === "/home/stefan/docs") {
                await listDirGate.promise;
            }
            const raw = entriesByDir.get(dirPath) ?? [];
            const entries = listOptions?.includeHidden ? raw : raw.filter((item) => !item.isHidden);
            return {
                entries: [...entries],
                parentPath: dirPath === "/" ? null : dirPath.slice(0, dirPath.lastIndexOf("/")) || "/",
                path: dirPath,
                truncated: false,
            };
        },
    });
    const origStat = sys.harness.context.systemFs.statPath;
    sys.harness.context.systemFs.statPath = async (targetPath) => {
        statCalls.push(targetPath);
        return origStat(targetPath);
    };

    const handle = await activate(sys.harness.context);

    // 1a. Wave 2A spawn-echo dedup while initial listing is still in flight (pendingFocusPath pending).
    const pendingWin = sys.harness.mountWindow({
        launchParams: { kind: "local_path", target: "/home/stefan/docs/first.txt" },
        windowId: "win-echo-pending",
    });
    await flushImmediate();
    const statsBeforePendingEcho = statCalls.length;
    sys.harness.emitEvent("shell:open-link", {
        kind: "local_path",
        target: "/home/stefan/docs/first.txt",
        windowId: pendingWin.windowId,
    });
    await flushImmediate();
    assert.equal(
        statCalls.length,
        statsBeforePendingEcho,
        "spawn echo arriving while initial listing (pendingFocusPath) is in flight must deduplicate cleanly"
    );
    holdDocsList = false;
    listDirGate.resolve();
    await flushMicrotasks();
    assert.equal(
        getPane(sys.harness, pendingWin.windowId)
            .querySelector('[data-sf-entry-path="/home/stefan/docs/first.txt"]')
            ?.getAttribute("aria-selected"),
        "true",
        "initial listing must still select pendingFocusPath after deduplicated spawn echo"
    );

    // 1b. Wave 2A spawn-echo dedup on hidden file reveal while showHidden === false (cursorId === null).
    const hiddenWin = sys.harness.mountWindow({
        launchParams: { kind: "local_path", target: "/home/stefan/docs/.secret.env" },
        windowId: "win-echo-hidden",
    });
    await flushMicrotasks();
    const statsBeforeHiddenEcho = statCalls.length;
    const statusCountBeforeHiddenEcho = sys.harness.statusHistory.length;
    sys.harness.emitEvent("shell:open-link", {
        kind: "local_path",
        target: "/home/stefan/docs/.secret.env",
        windowId: hiddenWin.windowId,
    });
    await flushMicrotasks();
    assert.equal(
        statCalls.length,
        statsBeforeHiddenEcho,
        "spawn echo for hidden file revealed with showHidden=false must deduplicate without re-statting"
    );
    assert.equal(
        sys.harness.statusHistory.length,
        statusCountBeforeHiddenEcho,
        "deduplicated hidden-file spawn echo must not emit a duplicate status toast"
    );

    // 2. Settings surface retains rawEntries on deferred settings.watch with 0 extra settings.getAll RPCs.
    const { mountStandaloneSettingsSurface } = await import("../ui/shell/file_browser_settings_surface.js");
    let settingsGetAllCalls = 0;
    let releaseSettingsWrite = null;
    let watchHandler = null;
    const settingsContainer = sys.harness.context.documentObject.createElement("div");
    const settingsAbort = new AbortController();
    const unmountSettings = mountStandaloneSettingsSurface(
        settingsContainer,
        /** @type {any} */ ({
            documentObject: sys.harness.context.documentObject,
            globalObject: sys.harness.context.globalObject,
            settings: {
                async getAll() {
                    settingsGetAllCalls += 1;
                    return { show_hidden: false, sort_by: "name" };
                },
                async set(key) {
                    if (key === "sort_by") {
                        await new Promise((resolve) => {
                            releaseSettingsWrite = resolve;
                        });
                    }
                    return {};
                },
                watch(cb) {
                    watchHandler = cb;
                    return () => {
                        watchHandler = null;
                    };
                },
            },
            shell: {
                getPlatformCapabilities: async () => ({ os: "linux" }),
                on: () => () => {},
            },
            signal: settingsAbort.signal,
            ui: STRATOMICON_UI,
        }),
        STRATOMICON_UI
    );
    await flushMicrotasks();
    assert.equal(settingsGetAllCalls, 1, "initial Settings refresh calls getAll once");

    const sortSelect = settingsContainer.querySelector("[data-sf-settings-sort]");
    sortSelect.value = "size";
    sortSelect.dispatchEvent({ type: "change" });
    await flushImmediate();
    // External settings.watch pushes full rawEntries while local sort_by write is in flight.
    watchHandler?.({ show_hidden: true, sort_by: "size" });
    await flushImmediate();
    releaseSettingsWrite?.();
    await flushMicrotasks();
    assert.equal(
        settingsGetAllCalls,
        1,
        "Settings surface deferred settings.watch must normalize retained rawEntries without extra settings.getAll RPC"
    );
    const hiddenBtn = settingsContainer.querySelector("[data-sf-settings-hidden]");
    assert.equal(
        hiddenBtn?.getAttribute("aria-checked"),
        "true",
        "deferred rawEntries must apply show_hidden: true once write settles"
    );
    unmountSettings();

    // 3. Unified visibility trim timer: tile hide + document visible keeps trim active;
    // returning both visible cancels shared timer and never trims a visible window.
    pendingWin.close();
    hiddenWin.close();
    await flushMicrotasks();
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const capturedTrimTimers = [];
    let clearedTrimTimerIds = 0;
    globalThis.setTimeout = (fn, delay, ...args) => {
        const id = originalSetTimeout(fn, delay, ...args);
        if (delay === 30_000) {
            capturedTrimTimers.push({ cleared: false, fn, id });
        }
        return id;
    };
    globalThis.clearTimeout = (id) => {
        for (const record of capturedTrimTimers) {
            if (record.id === id) {
                record.cleared = true;
                clearedTrimTimerIds += 1;
            }
        }
        return originalClearTimeout(id);
    };
    try {
        const trimWin = sys.harness.mountWindow({ windowId: "win-unified-trim" });
        await flushMicrotasks();
        // Hide via tile visibility -> schedules ONE 30s trim timer.
        trimWin.windowContainer.dispatchEvent({ detail: { hidden: true, visible: false }, type: "stratomicon:tile-visibility" });
        assert.equal(capturedTrimTimers.length, 1, "hiding tile must schedule exactly one unified trim timer");
        // Also hide document -> must NOT schedule a second duplicate timer!
        sys.harness.context.documentObject.visibilityState = "hidden";
        sys.harness.context.documentObject.dispatchEvent({ type: "visibilitychange" });
        assert.equal(capturedTrimTimers.length, 1, "hiding document while tile is already hidden must reuse single timer");
        // Return document visible while tile stays hidden -> timer must NOT be cleared yet.
        sys.harness.context.documentObject.visibilityState = "visible";
        sys.harness.context.documentObject.dispatchEvent({ type: "visibilitychange" });
        assert.equal(capturedTrimTimers[0].cleared, false, "still-hidden tile must keep unified trim timer armed");
        // Return tile visible -> cancels shared trim timer; even if callback were forced while visible, it must not trim!
        trimWin.windowContainer.dispatchEvent({ detail: { hidden: false, visible: true }, type: "stratomicon:tile-visibility" });
        assert.equal(capturedTrimTimers[0].cleared, true, "returning fully visible must cancel unified trim timer");
        assert.equal(clearedTrimTimerIds >= 1, true);
        const listCallsBeforeForcedCallback = sys.listDirCalls.length;
        capturedTrimTimers[0].fn();
        assert.equal(
            sys.listDirCalls.length,
            listCallsBeforeForcedCallback,
            "forced trim timer callback while window is visible must no-op via isWindowHidden() re-check"
        );
        trimWin.close();
    } finally {
        globalThis.setTimeout = originalSetTimeout;
        globalThis.clearTimeout = originalClearTimeout;
    }

    handle.dispose();
});

test("Pass 2 hardening: external vault events invalidate 35ms cache and cross-window move/rename/Vault Places deltas stay synchronized", async (t) => {
    // 1. Cross-window move reloads sibling window viewing moved source dir; folder rename reloads sibling window inside renamed folder.
    const entriesByDir = new Map([
        [
            "/home/stefan",
            [
                makeSystemEntry("/home/stefan", "projects", { isDir: true }),
                makeSystemEntry("/home/stefan", "dest", { isDir: true }),
                makeSystemEntry("/home/stefan", "unrelated", { isDir: true }),
            ],
        ],
        [
            "/home/stefan/projects",
            [
                makeSystemEntry("/home/stefan/projects", "sub", { isDir: true }),
                makeSystemEntry("/home/stefan/projects", "zebra.txt"),
            ],
        ],
        [
            "/home/stefan/projects/sub",
            [makeSystemEntry("/home/stefan/projects/sub", "deep.txt")],
        ],
        ["/home/stefan/dest", []],
        ["/home/stefan/unrelated", [makeSystemEntry("/home/stefan/unrelated", "other.txt")]],
        ["/home/stefan/Vault", [makeSystemEntry("/home/stefan/Vault", "docs", { isDir: true })]],
        ["/home/stefan/Vault/docs", [makeSystemEntry("/home/stefan/Vault/docs", "guide.md")]],
    ]);
    const sys = createSystemHarness({ entriesByDir });
    const origMove = sys.systemFs.moveEntries;
    sys.systemFs.moveEntries = async (sources, targetDir) => {
        await origMove(sources, targetDir);
        const outcomes = [];
        for (const sourcePath of sources) {
            const slash = sourcePath.lastIndexOf("/");
            const sourceParent = sourcePath.slice(0, slash);
            const sourceEntries = entriesByDir.get(sourceParent) ?? [];
            const movedEntry = sourceEntries.find((item) => item.path === sourcePath);
            entriesByDir.set(
                sourceParent,
                sourceEntries.filter((item) => item.path !== sourcePath)
            );
            const fileName = sourcePath.slice(slash + 1);
            const destinationPath = `${targetDir}/${fileName}`;
            if (movedEntry) {
                const destEntries = entriesByDir.get(targetDir) ?? [];
                destEntries.push({ ...movedEntry, path: destinationPath });
                entriesByDir.set(targetDir, destEntries);
            }
            outcomes.push({ destinationPath, errorCode: null, sourcePath, status: "ok" });
        }
        return outcomes;
    };
    const origRename = sys.systemFs.renameEntry;
    sys.systemFs.renameEntry = async (oldPath, newName) => {
        await origRename(oldPath, newName);
        const slash = oldPath.lastIndexOf("/");
        const parent = oldPath.slice(0, slash);
        const newPath = `${parent}/${newName}`;
        const parentEntries = entriesByDir.get(parent) ?? [];
        entriesByDir.set(
            parent,
            parentEntries.map((item) => (item.path === oldPath ? { ...item, name: newName, path: newPath } : item))
        );
        return { isDir: true, name: newName, path: newPath };
    };

    const sysHandle = await activate(sys.harness.context);
    t.after(() => sysHandle.dispose());

    const winSource = sys.harness.mountWindow({
        launchParams: { path: "/home/stefan/projects" },
        windowId: "win-src-move",
    });
    const winSourceSibling = sys.harness.mountWindow({
        launchParams: { path: "/home/stefan/projects" },
        windowId: "win-src-sibling-move",
    });
    const winDest = sys.harness.mountWindow({
        launchParams: { path: "/home/stefan/dest" },
        windowId: "win-dst-move",
    });
    const winUnrelated = sys.harness.mountWindow({
        launchParams: { path: "/home/stefan/unrelated" },
        windowId: "win-unrel-move",
    });
    await flushMicrotasks();

    assert.equal(getPane(sys.harness, winSource.windowId).textContent.includes("zebra.txt"), true);
    assert.equal(getPane(sys.harness, winSourceSibling.windowId).textContent.includes("zebra.txt"), true);

    // Move zebra.txt from winSource (/home/stefan/projects) to winDest (/home/stefan/dest) via drag-and-drop.
    const unrelatedCallsBeforeMove = sys.listDirCalls.filter((c) => c.dirPath === "/home/stefan/unrelated").length;
    const zebraRow = getPane(sys.harness, winSource.windowId).querySelector(
        '[data-sf-entry-path="/home/stefan/projects/zebra.txt"]'
    );
    assert.equal(zebraRow !== null, true);
    zebraRow.dispatchEvent({ button: 0, clientX: 200, clientY: 120, pointerId: 91, type: "pointerdown" });
    const destBody = getPane(sys.harness, winDest.windowId).querySelector(".sf-pane-body");
    destBody?.setBoundingRect({ bottom: 400, height: 400, left: 0, right: 400, top: 0, width: 400 });
    const moveDrop = await sys.harness.dropTransfer(winDest.windowId, { localX: 120, localY: 120 });
    assert.equal(moveDrop.accepted, true);
    await new Promise((resolve) => setTimeout(resolve, 120));

    assert.equal(
        getPane(sys.harness, winDest.windowId).textContent.includes("zebra.txt"),
        true,
        "destination window must display moved zebra.txt"
    );
    assert.equal(
        getPane(sys.harness, winSourceSibling.windowId).textContent.includes("zebra.txt"),
        false,
        "sibling window viewing moved source dir must reload and remove moved zebra.txt"
    );
    assert.equal(
        sys.listDirCalls.filter((c) => c.dirPath === "/home/stefan/unrelated").length,
        unrelatedCallsBeforeMove,
        "unrelated sibling window must stay quiet on targeted cross-window move"
    );

    // 1b. Folder rename reloads sibling window viewing a descendant inside the renamed folder.
    winSource.close();
    winSourceSibling.close();
    winDest.close();
    winUnrelated.close();
    await flushMicrotasks();

    const winParent = sys.harness.mountWindow({
        launchParams: { path: "/home/stefan" },
        windowId: "win-rename-parent",
    });
    const winDescendant = sys.harness.mountWindow({
        launchParams: { path: "/home/stefan/projects/sub" },
        windowId: "win-rename-desc",
    });
    await flushMicrotasks();

    const descReloadsBeforeRename = sys.listDirCalls.filter((c) => c.dirPath === "/home/stefan/projects/sub").length;
    const projectsRow = getPane(sys.harness, winParent.windowId).querySelector(
        '[data-sf-entry-path="/home/stefan/projects"]'
    );
    assert.equal(projectsRow !== null, true);
    projectsRow.dispatchEvent({ clientX: 80, clientY: 80, type: "contextmenu" });
    await flushMicrotasks();
    const renameBtn = findContextMenuButton(sys.harness, "Rename...");
    assert.equal(renameBtn !== null, true);
    renameBtn.click();
    await flushMicrotasks();
    const promptInput = sys.harness.context.documentObject.body.querySelector("[data-skit-prompt-input]");
    const confirmBtn = sys.harness.context.documentObject.body.querySelector("[data-skit-dialog-confirm]");
    assert.equal(promptInput !== null && confirmBtn !== null, true);
    promptInput.value = "work";
    confirmBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 120));

    assert.equal(
        sys.listDirCalls.filter((c) => c.dirPath === "/home/stefan/projects/sub").length > descReloadsBeforeRename,
        true,
        "sibling window inside renamed folder must reload when ancestor folder is renamed"
    );

    // 1c. Desktop window inside vault: unmappable watchVault delta paths (rawPaths > 0, resolved === 0) fall back to pane refresh.
    winParent.close();
    winDescendant.close();
    await flushMicrotasks();
    let capturedDesktopWatchCb = null;
    const origDesktopWatchVault = sys.harness.context.shell.watchVault;
    sys.harness.context.shell.watchVault = (_opts, cb) => {
        capturedDesktopWatchCb = cb;
        return () => {
            capturedDesktopWatchCb = null;
        };
    };
    const winInVault = sys.harness.mountWindow({
        launchParams: { path: "/home/stefan/Vault/docs" },
        windowId: "win-desktop-in-vault",
    });
    await flushMicrotasks();
    const inVaultCallsBeforeUnmappable = sys.listDirCalls.filter((c) => c.dirPath === "/home/stefan/Vault/docs").length;
    capturedDesktopWatchCb?.({
        bustCache: false,
        changedPaths: [".hidden/meta.json"],
        events: [],
        kind: "delta",
        vaultEpoch: 1,
    });
    await flushMicrotasks();
    assert.equal(
        sys.listDirCalls.filter((c) => c.dirPath === "/home/stefan/Vault/docs").length > inVaultCallsBeforeUnmappable,
        true,
        "unmappable watchVault delta paths in Desktop mode must fall back safely to refreshing the pane"
    );
    sys.harness.context.shell.watchVault = origDesktopWatchVault;
    winInVault.close();
    sysHandle.dispose();

    // 2. Vault window in "docs/sub": watchVault delta < 35ms invalidates 35ms cache AND refreshes Places for top-level "Projects"
    // (including dirtyWhileInactive deferral when hidden).
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const vaultFiles = [
        { documentId: "d1", fileName: "note.md", isNom: false, relativePath: "docs/sub/note.md", sizeBytes: 12 },
    ];
    const vaultFolders = ["docs", "docs/sub"];
    const vaultHarness = createMockPluginContext({
        files: vaultFiles,
        folders: vaultFolders,
        vaultPath: "/vault/places",
    });
    vaultHarness.context.transport.listVaultFiles = async () => [...vaultFiles];
    vaultHarness.context.transport.listFolders = async () => [...vaultFolders];
    /** @type {Array<(batch: any) => void>} */
    const vaultWatchCallbacks = [];
    vaultHarness.context.shell.watchVault = (_opts, cb) => {
        vaultWatchCallbacks.push(cb);
        return () => {
            const idx = vaultWatchCallbacks.indexOf(cb);
            if (idx >= 0) {
                vaultWatchCallbacks.splice(idx, 1);
            }
        };
    };

    const vaultHandle = await activate(vaultHarness.context);
    t.after(() => vaultHandle.dispose());
    const vaultWin = vaultHarness.mountWindow({
        launchParams: { path: "docs/sub" },
        windowId: "win-vault-sub",
    });
    await flushImmediate();

    const leftDrawer = vaultHarness.getDrawerHost("left", vaultWin.windowId);
    assert.equal(getPane(vaultHarness, vaultWin.windowId).textContent.includes("note.md"), true);
    assert.equal(
        leftDrawer.querySelector('[data-sf-place-path="Projects"]') === null,
        true,
        "Projects place should not exist initially"
    );

    // 2a. Within 10ms (< 35ms TTL!), externally add docs/sub/fresh.md and deliver watchVault delta -> must invalidate 35ms cache!
    t.mock.timers.tick(10);
    vaultFiles.push({
        documentId: "d2",
        fileName: "fresh.md",
        isNom: false,
        relativePath: "docs/sub/fresh.md",
        sizeBytes: 24,
    });
    for (const cb of vaultWatchCallbacks) {
        cb({
            bustCache: false,
            changedPaths: ["docs/sub/fresh.md"],
            events: [],
            kind: "delta",
            vaultEpoch: 1,
        });
    }
    await flushImmediate();
    assert.equal(
        getPane(vaultHarness, vaultWin.windowId).textContent.includes("fresh.md"),
        true,
        "watchVault delta < 35ms after prior load must invalidate 35ms Vault projection cache and show fresh.md"
    );

    // 2b. Within 10ms (< 35ms TTL!), externally create top-level "Projects" and emit watchVault delta ->
    // Vault window in "docs/sub" must refresh Places even though "Projects" does not affect "docs/sub" pane!
    t.mock.timers.tick(10);
    vaultFolders.push("Projects");
    for (const cb of vaultWatchCallbacks) {
        cb({
            bustCache: false,
            changedPaths: ["Projects"],
            events: [],
            kind: "delta",
            vaultEpoch: 1,
        });
    }
    await flushImmediate();
    assert.equal(
        leftDrawer.querySelector('[data-sf-place-path="Projects"]') !== null,
        true,
        "Vault window in docs/sub must refresh Places when top-level Projects is created via watchVault delta"
    );

    // 2c. When window is inactive/hidden, top-level "Archive" delta defers via dirtyWhileInactive and refreshes Places on return.
    vaultHarness.context.documentObject.visibilityState = "hidden";
    vaultHarness.context.documentObject.dispatchEvent({ type: "visibilitychange" });
    t.mock.timers.tick(10);
    vaultFolders.push("Archive");
    for (const cb of vaultWatchCallbacks) {
        cb({
            bustCache: false,
            changedPaths: ["Archive"],
            events: [],
            kind: "delta",
            vaultEpoch: 1,
        });
    }
    await flushImmediate();
    assert.equal(
        leftDrawer.querySelector('[data-sf-place-path="Archive"]') === null,
        true,
        "hidden Vault window must defer Places refresh via dirtyWhileInactive"
    );
    vaultHarness.context.documentObject.visibilityState = "visible";
    vaultHarness.context.documentObject.dispatchEvent({ type: "visibilitychange" });
    await flushImmediate();
    assert.equal(
        leftDrawer.querySelector('[data-sf-place-path="Archive"]') !== null,
        true,
        "returning hidden Vault window to visible must refresh deferred Places and show Archive"
    );

    // 2d. Supplemental core:folder:created and sibling fs-mutated (affectsPlaces: true) refresh Places while in docs/sub,
    // and an intervening watchVault pane-only delta preserves a pending scheduled Places refresh!
    t.mock.timers.tick(10);
    vaultFolders.push("Coalesced");
    vaultHarness.emitEvent("core:folder:created", { folderPath: "Coalesced" });
    t.mock.timers.tick(10);
    vaultFiles.push({
        documentId: "d3",
        fileName: "during-pending.md",
        isNom: false,
        relativePath: "docs/sub/during-pending.md",
        sizeBytes: 16,
    });
    for (const cb of vaultWatchCallbacks) {
        cb({
            bustCache: false,
            changedPaths: ["docs/sub/during-pending.md"],
            events: [],
            kind: "delta",
            vaultEpoch: 1,
        });
    }
    await flushImmediate();
    assert.equal(
        getPane(vaultHarness, vaultWin.windowId).textContent.includes("during-pending.md"),
        true,
        "intervening watchVault delta must refresh pane"
    );
    assert.equal(
        leftDrawer.querySelector('[data-sf-place-path="Coalesced"]') !== null,
        true,
        "intervening pane-only watchVault delta must preserve pending Places refresh from core:folder:created"
    );

    t.mock.timers.tick(10);
    vaultFolders.push("SiblingTop");
    vaultHarness.emitEvent("stratomicon-files:fs-mutated", {
        affectedDirs: ["SiblingTop"],
        affectsPlaces: true,
        sourceWindowId: "win-vault-other",
        targetDir: "SiblingTop",
    });
    t.mock.timers.tick(70);
    await flushImmediate();
    assert.equal(
        leftDrawer.querySelector('[data-sf-place-path="SiblingTop"]') !== null,
        true,
        "sibling fs-mutated with affectsPlaces: true must refresh Places even when window is inside docs/sub"
    );

    // 2e. core:fs:changed invalidates the 35ms Vault cache immediately before scheduled refresh runs.
    t.mock.timers.tick(10);
    vaultFiles.push({
        documentId: "d4",
        fileName: "fs-changed.md",
        isNom: false,
        relativePath: "docs/sub/fs-changed.md",
        sizeBytes: 18,
    });
    vaultHarness.emitEvent("core:fs:changed", {});
    t.mock.timers.tick(70);
    await flushImmediate();
    assert.equal(
        getPane(vaultHarness, vaultWin.windowId).textContent.includes("fs-changed.md"),
        true,
        "core:fs:changed must invalidate 35ms Vault cache and surface fs-changed.md"
    );

    vaultHandle.dispose();
});
