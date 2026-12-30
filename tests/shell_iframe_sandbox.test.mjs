// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { PLUGIN_ID, WINDOW_SLOT_ID, WINDOW_TYPE_ID } from "../ui/domain/file_browser_constants.js";
import { EXPLORER_WORKSPACE_STATE_VERSION } from "../ui/shell/file_browser_workspace_state.js";
import { activate } from "../ui/stratomicon-files.js";
import { STRATOMICON_UI_ENTRY_PATH } from "./helpers/stratomicon_ui.mjs";

const STRATOMICON_REPO_ROOT = path.resolve(path.dirname(STRATOMICON_UI_ENTRY_PATH), "..", "..");
function makeRect(left, top, width, height) {
    return {
        bottom: top + height,
        height,
        left,
        right: left + width,
        top,
        width,
    };
}
function attachRect(element, rect) {
    element.getBoundingClientRect = () => ({ ...rect });
}

test("real Stratomicon Tile Shell createShellHost runs multi-window stratomicon-files iframes, persists both windows, and executes host-brokered cross-window drag & drop", async (t) => {
    const shellHostPath = path.join(STRATOMICON_REPO_ROOT, "frontend", "shell", "host.js");
    const mockDomPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "mock_dom.mjs");
    const shellHarnessPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "shell_harness.mjs");
    const sandboxBridgePath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "sandbox_bridge.mjs");
    if (
        !fs.existsSync(shellHostPath) ||
        !fs.existsSync(mockDomPath) ||
        !fs.existsSync(shellHarnessPath) ||
        !fs.existsSync(sandboxBridgePath)
    ) {
        t.skip("Sibling Stratomicon Tile Shell sandbox test harness is not present.");
        return;
    }

    const [
        { createShellHost },
        { createMockDocumentFromIndexHtml },
        { createSkeletonTransport },
        { createSandboxTestHarness, settleSandboxMessages },
    ] = await Promise.all([
        import(pathToFileURL(shellHostPath).href),
        import(pathToFileURL(mockDomPath).href),
        import(pathToFileURL(shellHarnessPath).href),
        import(pathToFileURL(sandboxBridgePath).href),
    ]);
    const pluginModule = await import("../ui/stratomicon-files.js");
    const sharedWorkspaceState = new Map();
    const sharedVaultFiles = [
        { documentId: "d1", fileName: "alpha.nom", isNom: true, relativePath: "docs/alpha.nom", sizeBytes: 12 },
        { documentId: "d2", fileName: "beta.nom", isNom: true, relativePath: "notes/beta.nom", sizeBytes: 24 },
    ];
    const sharedVaultFolders = ["docs", "notes"];
    const movedVaultFiles = [];

    const makePluginDescriptor = () => ({
        active: true,
        approvedHostPermissions: [],
        enabled: true,
        id: PLUGIN_ID,
        name: "Files",
        origin: "external",
        packageSha256: "test-sha-files-010",
        permissions: [
            "config:read",
            "config:write",
            "file:read",
            "file:write",
            "system_fs:read",
            "system_fs:write",
            "system_fs:trash",
            "os:launch",
        ],
        required: false,
        riskLevel: "high",
        status: "active",
        ui: { entry: "ui/stratomicon-files.js", styles: null, tagName: null },
        uiSlots: [
            {
                capabilities: [],
                default: false,
                icon: "folder",
                id: WINDOW_SLOT_ID,
                minHeight: 260,
                minWidth: 360,
                order: 35,
                placement: "top",
                region: "window",
                tagName: null,
                title: "Files",
                windowMode: "multi",
            },
            {
                capabilities: [],
                default: false,
                icon: null,
                id: "files-settings",
                minHeight: null,
                minWidth: null,
                order: 40,
                placement: "none",
                region: "settings",
                tagName: null,
                title: "Files",
                windowMode: "single",
            },
        ],
        version: "0.10.0",
        wasmDeclared: false,
        wasmMode: "none",
    });

    const coreWindows = new Map();
    const appDocsStubModule = {
        activate(context) {
            const dispose = context.shell.registerWindowType({
                default: false,
                icon: "documents",
                id: "app-docs:editor",
                mount(windowContext) {
                    coreWindows.set(windowContext.windowId, windowContext);
                    return () => coreWindows.delete(windowContext.windowId);
                },
                order: 10,
                placement: "none",
                title: "Documents",
                windowMode: "multi",
            });
            return { dispose };
        },
    };

    const bootShell = async () => {
        const documentObject = createMockDocumentFromIndexHtml();
        const stageElement = documentObject.getElementById("tile-stage");
        if (stageElement) {
            stageElement.clientWidth = 1156;
            stageElement.clientHeight = 762;
            attachRect(stageElement, makeRect(44, 38, 1156, 762));
        }
        const sandbox = createSandboxTestHarness({
            baseGlobal: {
                addEventListener: documentObject.addEventListener.bind(documentObject),
                innerHeight: 900,
                innerWidth: 1400,
                localStorage: new Map(),
                navigator: { clipboard: { writeText: async () => {} } },
                removeEventListener: documentObject.removeEventListener.bind(documentObject),
            },
            modulesByPluginId: { [PLUGIN_ID]: pluginModule },
            testContext: t,
        });
        const baseTransport = createSkeletonTransport({
            async getConfigSection() {
                return {};
            },
            async listFolders() {
                return [...sharedVaultFolders];
            },
            async listPlugins() {
                return [
                    {
                        active: true,
                        approvedHostPermissions: [],
                        enabled: true,
                        id: "app-docs",
                        name: "Documents",
                        origin: "core",
                        permissions: ["file:read", "file:write"],
                        required: false,
                        riskLevel: "low",
                        status: "active",
                        ui: { entry: "ui/app-docs-stub.js", styles: null, tagName: null },
                        uiSlots: [
                            {
                                capabilities: [],
                                default: false,
                                icon: "documents",
                                id: "editor",
                                order: 10,
                                placement: "none",
                                region: "window",
                                title: "Documents",
                                windowMode: "multi",
                            },
                        ],
                        version: "0.16.0",
                    },
                    makePluginDescriptor(),
                ];
            },
            async listVaultFiles() {
                return [...sharedVaultFiles];
            },
            async pluginMoveVaultFile(_callerPluginId, oldPath, newPath) {
                movedVaultFiles.push({ newPath, oldPath });
                for (let idx = 0; idx < sharedVaultFiles.length; idx += 1) {
                    if (sharedVaultFiles[idx].relativePath === oldPath) {
                        sharedVaultFiles[idx] = {
                            ...sharedVaultFiles[idx],
                            fileName: newPath.split("/").pop(),
                            relativePath: newPath,
                        };
                    }
                }
                return {
                    fileName: newPath.split("/").pop(),
                    isNom: newPath.endsWith(".nom"),
                    newRelativePath: newPath,
                    oldRelativePath: oldPath,
                    sizeBytes: 12,
                };
            },
            async openVault(rawPath) {
                return {
                    entities: [],
                    files: [...sharedVaultFiles],
                    folders: [...sharedVaultFolders],
                    stats: { blockCount: 0, brokenLinkCount: 0, entityCount: 0, entityCountsByDirective: {}, linkCount: 0 },
                    vaultPath: rawPath ?? "/tmp/demo-vault",
                };
            },
        });
        baseTransport.workspaceStateByVault.clear();
        for (const [key, value] of sharedWorkspaceState.entries()) {
            baseTransport.workspaceStateByVault.set(key, JSON.parse(JSON.stringify(value)));
        }

        const shell = createShellHost({
            documentObject,
            fetchPluginAssetText: sandbox.fetchPluginAssetText,
            globalObject: sandbox.globalObject,
            importPluginModule: async (entryUrl) =>
                String(entryUrl ?? "").includes("app-docs-stub") ? appDocsStubModule : pluginModule,
            onSandboxIframeMounted: sandbox.onSandboxIframeMounted,
            sessionStateDebounceMs: 0,
        });
        await shell.bootstrap(baseTransport);
        await settleSandboxMessages(10);

        const syncBack = () => {
            sharedWorkspaceState.clear();
            for (const [key, value] of baseTransport.workspaceStateByVault.entries()) {
                sharedWorkspaceState.set(key, JSON.parse(JSON.stringify(value)));
            }
        };
        return { documentObject, sandbox, shell, syncBack, transport: baseTransport };
    };

    const waitForCondition = async (predicate, maxRounds = 120) => {
        for (let round = 0; round < maxRounds; round += 1) {
            const value = predicate();
            if (value) {
                return value;
            }
            await settleSandboxMessages(2);
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return predicate();
    };

    // Session 1: spawn TWO stratomicon-files windows side-by-side in the real Tile Shell.
    const first = await bootShell();
    const win1 = first.shell.workspaceStore.spawnWindow(WINDOW_TYPE_ID);
    const win2 = first.shell.workspaceStore.spawnWindow(WINDOW_TYPE_ID, {
        axis: "row",
        targetWindowId: win1.windowId,
        workspaceId: 1,
    });
    assert.ok(win1 && win2 && win1.windowId !== win2.windowId, "multi-mode must spawn two distinct Files windows");

    const frame1 = await waitForCondition(() =>
        first.sandbox.frames.find((frame) => frame.initPayload.windowId === win1.windowId)
    );
    const frame2 = await waitForCondition(() =>
        first.sandbox.frames.find((frame) => frame.initPayload.windowId === win2.windowId)
    );
    assert.ok(frame1 && frame2);
    const doc1 = frame1.frameDocument;
    const doc2 = frame2.frameDocument;

    // Neither window should render legacy tabs or internal vertical split DOM.
    const docsRow1 = await waitForCondition(() => doc1.querySelector('[data-sf-entry-path="docs"]'));
    const notesRow2 = await waitForCondition(() => doc2.querySelector('[data-sf-entry-path="notes"]'));
    assert.ok(docsRow1 && notesRow2);
    assert.equal(doc1.querySelector(".sf-tabbar") === null, true);
    assert.equal(doc1.querySelector("[data-sf-split-gutter]") === null, true);
    assert.equal(doc2.querySelector(".sf-tabbar") === null, true);

    // Navigate Window 1 -> docs, Window 2 -> notes.
    docsRow1.dispatchEvent({ bubbles: true, type: "dblclick" });
    notesRow2.dispatchEvent({ bubbles: true, type: "dblclick" });
    await waitForCondition(() => doc1.querySelector('[data-sf-entry-path="docs/alpha.nom"]'));
    await waitForCondition(() => doc2.querySelector('[data-sf-entry-path="notes/beta.nom"]'));

    // Verify real Stratomicon workspaceStore and Fast Window Switcher show each window's current folder, never "Files".
    await waitForCondition(
        () =>
            first.shell.workspaceStore.getWindow(win1.windowId)?.title === "docs" &&
            first.shell.workspaceStore.getWindow(win2.windowId)?.title === "notes",
        120
    );
    const switcherTrigger1 =
        first.documentObject.getElementById("tile-ribbon-switcher-btn") ??
        first.documentObject.getElementById("tile-active-window-pill");
    assert.ok(switcherTrigger1, "Fast Switcher trigger must exist");
    switcherTrigger1.click();
    const switcherTitles1 = first.documentObject
        .querySelectorAll(".tile-switcher-row-title")
        .map((node) => node.textContent?.replace(/Focused$/, "").trim());
    assert.ok(
        switcherTitles1.includes("docs") && switcherTitles1.includes("notes"),
        `Fast Window Switcher must display current folders 'docs' and 'notes', got ${JSON.stringify(switcherTitles1)}`
    );
    assert.equal(
        switcherTitles1.includes("Files"),
        false,
        "Fast Window Switcher must not display generic 'Files' title for navigated windows"
    );
    first.documentObject.querySelector(".tile-switcher-header .tile-win-btn")?.click();

    // Wait for per-window context.state (version 2) to persist BOTH windows.
    await waitForCondition(() => {
        const persisted = first.transport.workspaceStateByVault.get("/tmp/demo-vault")?.plugins?.[PLUGIN_ID];
        const windows = persisted?.data?.windows ?? {};
        return (
            persisted?.version === EXPLORER_WORKSPACE_STATE_VERSION &&
            windows[win1.windowId]?.location?.data?.path === "docs" &&
            windows[win2.windowId]?.location?.data?.path === "notes"
        );
    }, 140);
    first.syncBack();

    // Perform REAL host-brokered cross-window drag & drop: Window 1 (docs/alpha.nom) -> Window 2 (notes).
    attachRect(frame1.iframe, makeRect(44, 69, 575, 731));
    attachRect(frame2.iframe, makeRect(625, 69, 575, 731));
    const pane2Root = doc2.querySelector('[data-sf-pane="main"]');
    const pane2Body = doc2.querySelector('[data-sf-pane-body="main"]');
    const pane2Content = doc2.querySelector('[data-sf-content-host="main"]');
    attachRect(pane2Root, makeRect(0, 0, 575, 731));
    attachRect(pane2Body, makeRect(0, 80, 575, 651));
    attachRect(pane2Content, makeRect(0, 80, 575, 651));

    first.shell.workspaceStore.focusWindow(win1.windowId);
    await settleSandboxMessages(10);
    const alphaRow = doc1.querySelector('[data-sf-entry-path="docs/alpha.nom"]');
    assert.ok(alphaRow);
    // Start pointer drag inside iframe 1 at local (60, 120), move into iframe 2 at host (800, 260) -> iframe 1 local (756, 191).
    alphaRow.dispatchEvent({ bubbles: true, button: 0, clientX: 60, clientY: 120, pointerId: 1, type: "pointerdown" });
    doc1.dispatchEvent({ bubbles: true, button: 0, clientX: 756, clientY: 191, pointerId: 1, type: "pointermove" });
    await settleSandboxMessages(30);
    doc1.dispatchEvent({ bubbles: true, button: 0, clientX: 756, clientY: 191, pointerId: 1, type: "pointerup" });

    await waitForCondition(() => movedVaultFiles.length === 1, 140);
    assert.deepEqual(movedVaultFiles, [{ newPath: "notes/alpha.nom", oldPath: "docs/alpha.nom" }]);
    assert.ok(
        await waitForCondition(() => doc2.querySelector('[data-sf-entry-path="notes/alpha.nom"]')),
        "Window 2 must display notes/alpha.nom after cross-window move"
    );
    assert.ok(
        await waitForCondition(() => doc1.querySelector('[data-sf-entry-path="docs/alpha.nom"]') === null),
        "Window 1 must remove docs/alpha.nom after cross-window move"
    );

    // Also verify Core app-docs -> external stratomicon-files cross-window drag & drop (notes/beta.nom -> Window 1 "docs").
    const appDocsWin = first.shell.workspaceStore.spawnWindow("app-docs:editor", { workspaceId: 2 });
    assert.ok(appDocsWin);
    first.shell.workspaceStore.switchWorkspace(1);
    await settleSandboxMessages(15);
    const appDocsCtx = coreWindows.get(appDocsWin.windowId);
    assert.ok(appDocsCtx);
    const pane1Root = doc1.querySelector('[data-sf-pane="main"]');
    const pane1Body = doc1.querySelector('[data-sf-pane-body="main"]');
    const pane1Content = doc1.querySelector('[data-sf-content-host="main"]');
    attachRect(pane1Root, makeRect(0, 0, 575, 731));
    attachRect(pane1Body, makeRect(0, 80, 575, 651));
    attachRect(pane1Content, makeRect(0, 80, 575, 651));

    const coreDragPromise = appDocsCtx.windowShell.startDrag(
        { button: 0, clientX: 100, clientY: 100, ctrlKey: false, pointerId: 2, type: "pointerdown" },
        {
            allowedEffects: ["move"],
            hints: { kinds: ["file"] },
            itemCount: 1,
            payload: { entries: [{ displayName: "beta.nom", entityId: "d2", kind: "file", relativePath: "notes/beta.nom" }] },
            preview: { count: 1, icon: "file-text", label: "beta.nom" },
            types: ["stratomicon/vault-files"],
        }
    );
    first.documentObject.dispatchEvent({ button: 0, clientX: 250, clientY: 250, ctrlKey: false, pointerId: 2, type: "pointermove" });
    await settleSandboxMessages(25);
    first.documentObject.dispatchEvent({ button: 0, clientX: 250, clientY: 250, ctrlKey: false, pointerId: 2, type: "pointerup" });
    await settleSandboxMessages(25);
    const coreDragResult = await coreDragPromise;
    assert.equal(coreDragResult.accepted, true);
    assert.equal(coreDragResult.targetWindowId, win1.windowId);
    assert.deepEqual(movedVaultFiles[1], { newPath: "docs/beta.nom", oldPath: "notes/beta.nom" });

    first.shell.dispose();
    await settleSandboxMessages(5);
    first.sandbox.dispose();

    // Session 2: simulated restart restores BOTH Files windows to their persisted independent directories!
    const second = await bootShell();
    const restoredFrame1 = await waitForCondition(() =>
        second.sandbox.frames.find((frame) => frame.initPayload.windowId === win1.windowId)
    );
    const restoredFrame2 = await waitForCondition(() =>
        second.sandbox.frames.find((frame) => frame.initPayload.windowId === win2.windowId)
    );
    assert.ok(restoredFrame1 && restoredFrame2, "Session 2 must restore both Files window iframes");
    assert.ok(
        await waitForCondition(() => restoredFrame1.frameDocument.querySelector('[data-sf-entry-path="docs/beta.nom"]')),
        "Window 1 must restore 'docs'"
    );
    assert.ok(
        await waitForCondition(() => restoredFrame2.frameDocument.querySelector('[data-sf-entry-path="notes/alpha.nom"]')),
        "Window 2 must restore 'notes'"
    );
    await waitForCondition(
        () =>
            second.shell.workspaceStore.getWindow(win1.windowId)?.title === "docs" &&
            second.shell.workspaceStore.getWindow(win2.windowId)?.title === "notes",
        120
    );
    (
        second.documentObject.getElementById("tile-ribbon-switcher-btn") ??
        second.documentObject.getElementById("tile-active-window-pill")
    )?.click();
    const switcherTitles2 = second.documentObject
        .querySelectorAll(".tile-switcher-row-title")
        .map((node) => node.textContent?.replace(/Focused$/, "").trim());
    assert.ok(
        switcherTitles2.includes("docs") && switcherTitles2.includes("notes"),
        `Restored Fast Window Switcher must display 'docs' and 'notes', got ${JSON.stringify(switcherTitles2)}`
    );
    second.documentObject.querySelector(".tile-switcher-header .tile-win-btn")?.click();

    second.shell.dispose();
    await settleSandboxMessages(5);
    second.sandbox.dispose();
});

test("real Stratomicon Tile Shell verifies Settings iframe auto-height, Settings launcher, and System-FS shell.openSystemFile routing", async (t) => {
    const shellHostPath = path.join(STRATOMICON_REPO_ROOT, "frontend", "shell", "host.js");
    const mockDomPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "mock_dom.mjs");
    const shellHarnessPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "shell_harness.mjs");
    const sandboxBridgePath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "sandbox_bridge.mjs");
    if (
        !fs.existsSync(shellHostPath) ||
        !fs.existsSync(mockDomPath) ||
        !fs.existsSync(shellHarnessPath) ||
        !fs.existsSync(sandboxBridgePath)
    ) {
        t.skip("Sibling Stratomicon Tile Shell sandbox test harness is not present.");
        return;
    }

    const [
        { createShellHost },
        { createMockDocumentFromIndexHtml },
        { createSkeletonTransport },
        { createSandboxTestHarness, settleSandboxMessages },
    ] = await Promise.all([
        import(pathToFileURL(shellHostPath).href),
        import(pathToFileURL(mockDomPath).href),
        import(pathToFileURL(shellHarnessPath).href),
        import(pathToFileURL(sandboxBridgePath).href),
    ]);
    const pluginModule = await import("../ui/stratomicon-files.js");
    const grantTokenWebp = "W".repeat(44);
    const resolvedSystemOpens = [];
    const openedSystemImages = [];
    const launchedOsApps = [];

    const appImagesModule = {
        activate(context) {
            const dispose = context.shell.registerWindowType({
                icon: "image",
                id: "app-images:viewer",
                mount: () => () => {},
                onOpenSystemFile: (payload) => {
                    openedSystemImages.push({
                        displayPath: payload?.systemFile?.displayPath ?? null,
                        fileName: payload?.systemFile?.fileName ?? null,
                        grantToken: payload?.systemFile?.grantToken ?? null,
                        mimeType: payload?.systemFile?.mimeType ?? null,
                    });
                },
                order: 20,
                placement: "none",
                title: "Image viewer",
                windowMode: "multi",
            });
            return { dispose };
        },
    };

    const documentObject = createMockDocumentFromIndexHtml();
    const sandbox = createSandboxTestHarness({
        baseGlobal: {
            addEventListener: documentObject.addEventListener.bind(documentObject),
            innerHeight: 900,
            innerWidth: 1400,
            localStorage: new Map(),
            navigator: { clipboard: { writeText: async () => {} }, userActivation: { isActive: true } },
            removeEventListener: documentObject.removeEventListener.bind(documentObject),
        },
        modulesByPluginId: { [PLUGIN_ID]: pluginModule },
        testContext: t,
    });
    const baseTransport = createSkeletonTransport({
        async getConfigSection() {
            return {};
        },
        async listFolders() {
            return [];
        },
        async listPlugins() {
            return [
                {
                    active: true,
                    approvedHostPermissions: [],
                    enabled: true,
                    fileHandlers: [
                        {
                            extensions: [".webp"],
                            mimeTypes: ["image/webp"],
                            mode: "view",
                            priority: 100,
                            windowSlot: "viewer",
                        },
                    ],
                    id: "app-images",
                    name: "Images",
                    origin: "core",
                    permissions: ["file:read"],
                    required: false,
                    riskLevel: "low",
                    status: "active",
                    ui: { entry: "ui/app-images.js", styles: null, tagName: null },
                    uiSlots: [
                        {
                            capabilities: [],
                            default: false,
                            icon: "image",
                            id: "viewer",
                            order: 20,
                            placement: "none",
                            region: "window",
                            title: "Image viewer",
                            windowMode: "multi",
                        },
                    ],
                    version: "0.16.0",
                },
                {
                    active: true,
                    approvedHostPermissions: ["system_fs:read", "os:launch"],
                    enabled: true,
                    id: PLUGIN_ID,
                    name: "Files",
                    origin: "external",
                    packageSha256: "test-sha-files-010",
                    permissions: [
                        "config:read",
                        "config:write",
                        "file:read",
                        "file:write",
                        "system_fs:read",
                        "system_fs:write",
                        "system_fs:trash",
                        "os:launch",
                    ],
                    required: false,
                    riskLevel: "high",
                    status: "active",
                    ui: { entry: "ui/stratomicon-files.js", styles: null, tagName: null },
                    uiSlots: [
                        {
                            capabilities: [],
                            default: false,
                            icon: "folder",
                            id: WINDOW_SLOT_ID,
                            minHeight: 260,
                            minWidth: 360,
                            order: 35,
                            placement: "top",
                            region: "window",
                            tagName: null,
                            title: "Files",
                            windowMode: "multi",
                        },
                        {
                            capabilities: [],
                            default: false,
                            icon: null,
                            id: "files-settings",
                            minHeight: null,
                            minWidth: null,
                            order: 40,
                            placement: "none",
                            region: "settings",
                            tagName: null,
                            title: "Files",
                            windowMode: "single",
                        },
                    ],
                    version: "0.10.0",
                    wasmDeclared: false,
                    wasmMode: "none",
                },
            ];
        },
        async listVaultFiles() {
            return [];
        },
        async openVault(rawPath) {
            return {
                entities: [],
                files: [],
                folders: [],
                stats: { blockCount: 0, brokenLinkCount: 0, entityCount: 0, entityCountsByDirective: {}, linkCount: 0 },
                vaultPath: rawPath ?? "/tmp/demo-vault",
            };
        },
        async pluginResolveSystemFileOpen(callerPluginId, filePath, mimeType, siblings = null) {
            resolvedSystemOpens.push({ callerPluginId, filePath, mimeType, siblings });
            return {
                displayPath: filePath,
                fileName: "photo.webp",
                grantToken: grantTokenWebp,
                kind: "plugin_handled",
                mimeType: "image/webp",
                pluginId: "app-images",
                sizeBytes: 4096,
                windowSlot: "viewer",
            };
        },
        async pluginSystemFsGetCapabilities() {
            return {
                canChmod: false,
                canCompress: false,
                canOpenTerminal: false,
                canOpenWith: true,
                canRead: true,
                canRecents: false,
                canTrash: false,
                canWatch: false,
                canWrite: false,
                pathSeparator: "/",
                platform: "linux",
            };
        },
        async pluginSystemFsListDirectory(_pluginId, dirPath) {
            return {
                entries: [
                    {
                        childCount: null,
                        createdAtMs: 1700000000000,
                        extension: "webp",
                        isDir: false,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: false,
                        mimeType: "image/webp",
                        modifiedAtMs: 1700000000000,
                        name: "photo.webp",
                        path: "/home/stefan/Pictures/photo.webp",
                        permissionsText: "rw-r--r--",
                        sizeBytes: 4096,
                        symlinkTarget: null,
                    },
                    {
                        childCount: null,
                        createdAtMs: 1700000005000,
                        extension: "webp",
                        isDir: false,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: false,
                        mimeType: "image/webp",
                        modifiedAtMs: 1700000005000,
                        name: "alpha.webp",
                        path: "/home/stefan/Pictures/alpha.webp",
                        permissionsText: "rw-r--r--",
                        sizeBytes: 2048,
                        symlinkTarget: null,
                    },
                    {
                        childCount: null,
                        createdAtMs: 1700000000000,
                        extension: "webp",
                        isDir: false,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: true,
                        mimeType: "image/webp",
                        modifiedAtMs: 1700000000000,
                        name: "link.webp",
                        path: "/home/stefan/Pictures/link.webp",
                        permissionsText: "lrwxrwxrwx",
                        sizeBytes: 4096,
                        symlinkTarget: "/home/stefan/Pictures/photo.webp",
                    },
                ],
                parentPath: "/home/stefan",
                path: dirPath,
                truncated: false,
            };
        },
        async pluginSystemFsListOpenWithApps() {
            return [{ id: "loupe.desktop", isDefault: true, name: "Image Viewer" }];
        },
        async pluginSystemFsListPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Pictures", path: "/home/stefan/Pictures" }];
        },
        async pluginSystemFsOpenWithApp(callerPluginId, filePath, appId) {
            launchedOsApps.push({ appId, callerPluginId, filePath });
            return null;
        },
        resolveSystemFileUrl: (token) => `stratomicon://system-file/${token}`,
        revokeSystemFileGrant: async () => true,
    });

    const waitForCondition = async (predicate, maxRounds = 120) => {
        for (let round = 0; round < maxRounds; round += 1) {
            const value = predicate();
            if (value) {
                return value;
            }
            await settleSandboxMessages(2);
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return predicate();
    };

    const shell = createShellHost({
        documentObject,
        fetchPluginAssetText: sandbox.fetchPluginAssetText,
        globalObject: sandbox.globalObject,
        importPluginModule: async (entryUrl) =>
            String(entryUrl ?? "").includes("app-images") ? appImagesModule : pluginModule,
        onSandboxIframeMounted(info) {
            sandbox.onSandboxIframeMounted(info);
            const mountedFrame = sandbox.frames.at(-1);
            if (mountedFrame?.surface === "settings") {
                const root = mountedFrame.frameDocument?.getElementById("plugin-root");
                if (root) {
                    Object.defineProperty(root, "scrollHeight", { configurable: true, get: () => 412 });
                    root.getBoundingClientRect = () => ({
                        bottom: 412,
                        height: 412,
                        left: 0,
                        right: 640,
                        top: 0,
                        width: 640,
                    });
                }
            }
        },
        sessionStateDebounceMs: 0,
    });
    t.after(() => {
        shell.dispose();
        sandbox.dispose();
    });

    await shell.bootstrap(baseTransport);
    await settleSandboxMessages(10);

    // 1. Open Settings -> Files, verify auto-height, and launch window via the Settings button.
    shell.elements.ribbonSettingsButton.click();
    const settingsTabBtn = await waitForCondition(() =>
        shell.elements.settingsPluginNavList.querySelector("button")
    );
    assert.ok(settingsTabBtn, "Settings modal must list Files plugin section");
    assert.equal(settingsTabBtn.textContent?.trim(), "Files");
    settingsTabBtn.click();

    const settingsFrame = await waitForCondition(() =>
        sandbox.frames.find((frame) => frame.surface === "settings" && frame.pluginId === PLUGIN_ID)
    );
    assert.ok(settingsFrame, "Settings tab must mount isolated settings iframe");
    const settingsIframeEl = shell.elements.settingsPluginPanes.querySelector("iframe.plugin-sandbox-iframe-settings");
    assert.ok(settingsIframeEl, "Settings host must apply plugin-sandbox-iframe-settings class");
    await waitForCondition(() => settingsIframeEl.style.height === "412px", 120);
    assert.equal(settingsIframeEl.style.height, "412px", "Settings iframe must auto-resize via surface.reportHeight");

    const launchBtn = await waitForCondition(() =>
        settingsFrame.frameDocument.querySelector('[data-sf-settings-open-files="true"]')
    );
    assert.ok(launchBtn, "Settings card must render Open Files button");
    assert.equal(launchBtn.textContent, "Open Files");
    launchBtn.click();

    const windowFrame = await waitForCondition(() =>
        sandbox.frames.find((frame) => frame.surface === "window" && frame.pluginId === PLUGIN_ID)
    );
    assert.ok(windowFrame, "Settings launcher button must spawn stratomicon-files window in real Tile Shell");
    await waitForCondition(() => shell.elements.settingsModal.hidden === true, 120);
    assert.equal(shell.elements.settingsModal.hidden, true, "Settings modal must close after spawning window");

    // 2. Double-clicking out-of-vault photo.webp routes over plugin-bridge/1 shell.openSystemFile -> app-images!
    const photoRow = await waitForCondition(() =>
        windowFrame.frameDocument.querySelector('[data-sf-entry-path="/home/stefan/Pictures/photo.webp"]')
    );
    assert.ok(photoRow, "System-FS photo.webp row must render in real window iframe");
    photoRow.dispatchEvent({ bubbles: true, type: "dblclick" });
    await waitForCondition(() => openedSystemImages.length === 1, 120);
    assert.deepEqual(resolvedSystemOpens, [
        {
            callerPluginId: PLUGIN_ID,
            filePath: "/home/stefan/Pictures/photo.webp",
            mimeType: "image/webp",
            siblings: [
                "/home/stefan/Pictures/alpha.webp",
                "/home/stefan/Pictures/photo.webp",
            ],
        },
    ]);
    assert.deepEqual(openedSystemImages, [
        {
            displayPath: "/home/stefan/Pictures/photo.webp",
            fileName: "photo.webp",
            grantToken: grantTokenWebp,
            mimeType: "image/webp",
        },
    ]);
    assert.deepEqual(launchedOsApps, [], "plugin-handled .webp must not invoke OS external launcher");

    // 3. Re-focus files-browser, verify Fast Window Switcher shows current System-FS folder, and double-click symlink.
    const filesRecord = shell.workspaceStore.getAllWindows().find((win) => win.typeId === WINDOW_TYPE_ID);
    assert.ok(filesRecord);
    await waitForCondition(
        () =>
            shell.workspaceStore.getWindow(filesRecord.windowId)?.title === "Pictures" &&
            shell.workspaceStore.getWindow(filesRecord.windowId)?.subtitle === "/home/stefan/Pictures",
        120
    );
    (
        documentObject.getElementById("tile-ribbon-switcher-btn") ??
        documentObject.getElementById("tile-active-window-pill")
    )?.click();
    const systemSwitcherTitles = documentObject
        .querySelectorAll(".tile-switcher-row-title")
        .map((node) => node.textContent?.replace(/Focused$/, "").trim());
    assert.ok(
        systemSwitcherTitles.includes("Pictures"),
        `Fast Window Switcher must display current System-FS folder 'Pictures', got ${JSON.stringify(systemSwitcherTitles)}`
    );
    documentObject.querySelector(".tile-switcher-header .tile-win-btn")?.click();
    shell.workspaceStore.focusWindow(filesRecord.windowId);
    const symlinkRow = windowFrame.frameDocument.querySelector('[data-sf-entry-path="/home/stefan/Pictures/link.webp"]');
    assert.ok(symlinkRow);
    symlinkRow.dispatchEvent({ bubbles: true, type: "dblclick" });
    await waitForCondition(() => launchedOsApps.length === 1, 120);
    assert.equal(resolvedSystemOpens.length, 1, "symlink must not call pluginResolveSystemFileOpen");
    assert.deepEqual(launchedOsApps, [
        { appId: null, callerPluginId: PLUGIN_ID, filePath: "/home/stefan/Pictures/link.webp" },
    ]);
});

test("real Stratomicon createShellHost + IframeSandbox (plugin-bridge/1) bridges multi-window Files clipboard, app-docs interop, and OS file-list paste", async (t) => {
    const shellHostPath = path.join(STRATOMICON_REPO_ROOT, "frontend", "shell", "host.js");
    const mockDomPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "mock_dom.mjs");
    const shellHarnessPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "shell_harness.mjs");
    const sandboxBridgePath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "sandbox_bridge.mjs");
    if (
        !fs.existsSync(shellHostPath) ||
        !fs.existsSync(mockDomPath) ||
        !fs.existsSync(shellHarnessPath) ||
        !fs.existsSync(sandboxBridgePath)
    ) {
        t.skip("Sibling Stratomicon Tile Shell sandbox test harness is not present.");
        return;
    }
    const [
        { createShellHost },
        { createMockDocumentFromIndexHtml },
        { createSkeletonTransport },
        { createSandboxTestHarness, settleSandboxMessages },
    ] = await Promise.all([
        import(pathToFileURL(shellHostPath).href),
        import(pathToFileURL(mockDomPath).href),
        import(pathToFileURL(shellHarnessPath).href),
        import(pathToFileURL(sandboxBridgePath).href),
    ]);
    const pluginModule = await import("../ui/stratomicon-files.js");

    const diskFiles = new Map([
        ["/home/stefan/Vault/docs/spec.nom", "NOM 1.0.0\n"],
        ["/home/stefan/Vault/docs/readme.txt", "hello"],
        ["/home/stefan/Downloads/os-file.txt", "from-os"],
    ]);
    const movedVaultFiles = [];
    const copiedVaultFiles = [];
    const copiedSystemEntries = [];
    const writtenOsClipboardFiles = [];
    const writtenOsClipboardTexts = [];
    let osSnapshot = { byteLength: 0, fingerprint: "empty-0", itemCount: 0, kind: "empty", paths: null, text: null };
    let coreShell = null;

    const appDocsStub = {
        activate(context) {
            coreShell = context.shell;
            const dispose = context.shell.registerWindowType({
                default: false,
                icon: "documents",
                id: "app-docs:editor",
                mount() {},
                order: 10,
                placement: "none",
                title: "Documents",
                windowMode: "multi",
            });
            return { dispose };
        },
    };

    const documentObject = createMockDocumentFromIndexHtml();
    const stageElement = documentObject.getElementById("tile-stage");
    if (stageElement) {
        stageElement.clientWidth = 1156;
        stageElement.clientHeight = 762;
        attachRect(stageElement, makeRect(44, 38, 1156, 762));
    }
    const sandbox = createSandboxTestHarness({
        baseGlobal: {
            addEventListener: documentObject.addEventListener.bind(documentObject),
            innerHeight: 900,
            innerWidth: 1400,
            localStorage: new Map(),
            navigator: { clipboard: { writeText: async () => {} }, userActivation: { isActive: true } },
            removeEventListener: documentObject.removeEventListener.bind(documentObject),
        },
        modulesByPluginId: { [PLUGIN_ID]: pluginModule },
        testContext: t,
    });

    const listDirEntries = (dirPath) => {
        if (dirPath === "/home/stefan/Vault") {
            return [
                { childCount: 2, createdAtMs: 1700000000000, extension: "", isDir: true, isExecutable: false, isHidden: false, isReadonly: false, isSymlink: false, mimeType: "inode/directory", modifiedAtMs: 1700000000000, name: "docs", path: "/home/stefan/Vault/docs", permissionsText: "rwxr-xr-x", sizeBytes: 0, symlinkTarget: null },
                { childCount: 0, createdAtMs: 1700000000000, extension: "", isDir: true, isExecutable: false, isHidden: false, isReadonly: false, isSymlink: false, mimeType: "inode/directory", modifiedAtMs: 1700000000000, name: "archive", path: "/home/stefan/Vault/archive", permissionsText: "rwxr-xr-x", sizeBytes: 0, symlinkTarget: null },
            ];
        }
        const prefix = `${dirPath}/`;
        const entries = [];
        for (const fullPath of diskFiles.keys()) {
            if (!fullPath.startsWith(prefix)) {
                continue;
            }
            const rest = fullPath.slice(prefix.length);
            if (!rest.includes("/")) {
                entries.push({
                    childCount: null,
                    createdAtMs: 1700000000000,
                    extension: rest.includes(".") ? rest.split(".").pop() : "",
                    isDir: false,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "text/plain",
                    modifiedAtMs: 1700000000000,
                    name: rest,
                    path: fullPath,
                    permissionsText: "rw-r--r--",
                    sizeBytes: diskFiles.get(fullPath).length,
                    symlinkTarget: null,
                });
            }
        }
        return entries;
    };

    const baseTransport = createSkeletonTransport({
        async getConfigSection() {
            return {};
        },
        async listFolders() {
            return ["archive", "docs"];
        },
        async listPlugins() {
            return [
                {
                    active: true,
                    approvedHostPermissions: ["clipboard:read", "clipboard:write"],
                    enabled: true,
                    id: "app-docs",
                    name: "Documents",
                    origin: "core",
                    permissions: ["clipboard:read", "clipboard:write", "file:read", "file:write"],
                    required: false,
                    riskLevel: "low",
                    status: "active",
                    ui: { entry: "ui/app-docs-stub.js", styles: null, tagName: null },
                    uiSlots: [{ capabilities: [], default: false, icon: "documents", id: "editor", order: 10, placement: "none", region: "window", title: "Documents", windowMode: "multi" }],
                    version: "0.37.0",
                },
                {
                    active: true,
                    approvedHostPermissions: ["clipboard:read", "clipboard:write", "system_fs:read", "system_fs:write"],
                    enabled: true,
                    id: PLUGIN_ID,
                    name: "Files",
                    origin: "external",
                    permissions: [
                        "clipboard:read",
                        "clipboard:write",
                        "config:read",
                        "config:write",
                        "file:read",
                        "file:write",
                        "system_fs:read",
                        "system_fs:write",
                    ],
                    required: false,
                    riskLevel: "high",
                    status: "active",
                    ui: { entry: "ui/stratomicon-files.js", styles: "ui/stratomicon-files.css", tagName: null },
                    uiSlots: [{ capabilities: [], default: false, icon: "folder", id: "files-browser", minHeight: 260, minWidth: 360, order: 35, placement: "top", region: "window", title: "Files", windowMode: "multi" }],
                    version: "0.10.0",
                    wasmDeclared: false,
                    wasmMode: "none",
                },
            ];
        },
        async listVaultFiles() {
            return [];
        },
        async openVault() {
            return {
                entities: [],
                files: [],
                folders: ["archive", "docs"],
                stats: { blockCount: 0, brokenLinkCount: 0, entityCount: 0, entityCountsByDirective: {}, linkCount: 0 },
                vaultPath: "/home/stefan/Vault",
            };
        },
        async pluginCopyVaultFile(_caller, sourcePath, destinationPath) {
            copiedVaultFiles.push({ destinationPath, sourcePath });
            const absSrc = `/home/stefan/Vault/${sourcePath}`;
            const absDst = `/home/stefan/Vault/${destinationPath}`;
            diskFiles.set(absDst, diskFiles.get(absSrc) ?? "copied");
            return { fileName: destinationPath.split("/").pop(), isNom: false, newRelativePath: destinationPath, oldRelativePath: sourcePath, sizeBytes: 5 };
        },
        async pluginMoveVaultFile(_caller, oldPath, newPath) {
            movedVaultFiles.push({ newPath, oldPath });
            const absSrc = `/home/stefan/Vault/${oldPath}`;
            const absDst = `/home/stefan/Vault/${newPath}`;
            diskFiles.set(absDst, diskFiles.get(absSrc) ?? "moved");
            diskFiles.delete(absSrc);
            return { fileName: newPath.split("/").pop(), isNom: false, newRelativePath: newPath, oldRelativePath: oldPath, sizeBytes: 5 };
        },
        async pluginSystemFsCopyEntries(_caller, sourcePaths, targetDir) {
            copiedSystemEntries.push({ sourcePaths: [...sourcePaths], targetDir });
            return sourcePaths.map((sourcePath) => {
                const name = sourcePath.split("/").pop();
                const dest = `${targetDir}/${name}`;
                diskFiles.set(dest, diskFiles.get(sourcePath) ?? "copied");
                return { destinationPath: dest, errorCode: null, sourcePath, status: "ok" };
            });
        },
        async pluginSystemFsGetCapabilities() {
            return { canChmod: false, canCompress: false, canOpenTerminal: false, canOpenWith: false, canRead: true, canRecents: false, canTrash: false, canWatch: false, canWrite: true, pathSeparator: "/", platform: "linux" };
        },
        async pluginSystemFsListDirectory(_caller, dirPath) {
            return { entries: listDirEntries(dirPath), parentPath: "/home/stefan/Vault", path: dirPath, truncated: false };
        },
        async pluginSystemFsListPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Vault", path: "/home/stefan/Vault" }];
        },
        async pluginSystemFsMoveEntries(_caller, sourcePaths, targetDir) {
            return sourcePaths.map((sourcePath) => {
                const name = sourcePath.split("/").pop();
                const dest = `${targetDir}/${name}`;
                diskFiles.set(dest, diskFiles.get(sourcePath) ?? "moved");
                diskFiles.delete(sourcePath);
                return { destinationPath: dest, errorCode: null, sourcePath, status: "ok" };
            });
        },
        async pluginSystemFsStatPath(_caller, candidatePath) {
            if (!diskFiles.has(candidatePath)) {
                return null;
            }
            const slash = candidatePath.lastIndexOf("/");
            const name = candidatePath.slice(slash + 1);
            return { childCount: null, createdAtMs: 1700000000000, extension: "txt", isDir: false, isExecutable: false, isHidden: false, isReadonly: false, isSymlink: false, mimeType: "text/plain", modifiedAtMs: 1700000000000, name, path: candidatePath, permissionsText: "rw-r--r--", sizeBytes: diskFiles.get(candidatePath).length, symlinkTarget: null };
        },
        async readClipboardFingerprint() {
            return { byteLength: osSnapshot.byteLength, fingerprint: osSnapshot.fingerprint, itemCount: osSnapshot.itemCount, kind: osSnapshot.kind };
        },
        async readClipboardSnapshot() {
            return { ...osSnapshot };
        },
        async writeClipboardFiles(paths) {
            writtenOsClipboardFiles.push([...paths]);
            const joined = paths.join("\n");
            osSnapshot = {
                byteLength: joined.length,
                fingerprint: `os-files-self-${writtenOsClipboardFiles.length}`,
                itemCount: paths.length,
                kind: "files",
                paths: [...paths],
                text: null,
            };
            return true;
        },
        async writeClipboardText(text) {
            writtenOsClipboardTexts.push(text);
            osSnapshot = {
                byteLength: text.length,
                fingerprint: `os-text-self-${writtenOsClipboardTexts.length}`,
                itemCount: 1,
                kind: "text",
                paths: null,
                text,
            };
            return true;
        },
    });

    const waitFor = async (predicate, maxRounds = 120) => {
        for (let round = 0; round < maxRounds; round += 1) {
            const value = predicate();
            if (value) {
                return value;
            }
            await settleSandboxMessages(2);
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return predicate();
    };

    const shell = createShellHost({
        documentObject,
        fetchPluginAssetText: sandbox.fetchPluginAssetText,
        globalObject: sandbox.globalObject,
        importPluginModule: async (entryUrl) =>
            String(entryUrl ?? "").includes("app-docs") ? appDocsStub : pluginModule,
        onSandboxIframeMounted: sandbox.onSandboxIframeMounted,
        sessionStateDebounceMs: 0,
    });
    t.after(async () => {
        shell.dispose();
        await settleSandboxMessages(15);
        sandbox.dispose();
    });

    await shell.bootstrap(baseTransport);
    await settleSandboxMessages(20);

    const winAId = coreShell.spawnWindow(WINDOW_TYPE_ID, {
        launchParams: { kind: "directory", path: "/home/stefan/Vault/docs" },
    });
    const winBId = coreShell.spawnWindow(WINDOW_TYPE_ID, {
        launchParams: { kind: "directory", path: "/home/stefan/Vault/docs" },
    });
    const winCId = coreShell.spawnWindow(WINDOW_TYPE_ID, {
        launchParams: { kind: "directory", path: "/home/stefan/Vault/archive" },
    });
    const frameA = await waitFor(() => sandbox.frames.find((frame) => frame.initPayload?.windowId === winAId));
    const frameB = await waitFor(() => sandbox.frames.find((frame) => frame.initPayload?.windowId === winBId));
    const frameC = await waitFor(() => sandbox.frames.find((frame) => frame.initPayload?.windowId === winCId));
    assert.ok(frameA && frameB && frameC);

    const rowA = await waitFor(() =>
        frameA.frameDocument.querySelector('[data-sf-entry-path="/home/stefan/Vault/docs/readme.txt"]')
    );
    await waitFor(() =>
        frameB.frameDocument.querySelector('[data-sf-entry-path="/home/stefan/Vault/docs/readme.txt"]')
    );
    await waitFor(() =>
        frameC.frameDocument.querySelector('[data-sf-crumb-path="/home/stefan/Vault/archive"]')
    );

    // 1. Cut readme.txt in Window A over plugin-bridge/1 -> dims in BOTH Window A and sibling Window B, and exposes dual vault+system types to app-docs!
    coreShell.focusWindow(winAId);
    rowA.click();
    await settleSandboxMessages(10);
    frameA.frameDocument.dispatchEvent({ ctrlKey: true, key: "x", type: "keydown" });

    await waitFor(() =>
        frameA.frameDocument.querySelector('[data-sf-entry-path="/home/stefan/Vault/docs/readme.txt"]')?.classList.contains("sf-item-cut")
    );
    await waitFor(() =>
        frameB.frameDocument.querySelector('[data-sf-entry-path="/home/stefan/Vault/docs/readme.txt"]')?.classList.contains("sf-item-cut")
    );
    const liveInfo = coreShell.clipboard.getInfo();
    assert.equal(liveInfo.effect, "cut");
    assert.equal(liveInfo.types.includes("stratomicon/system-fs-entries"), true);
    assert.equal(liveInfo.types.includes("stratomicon/vault-files"), true);
    assert.deepEqual(
        writtenOsClipboardFiles,
        [["/home/stefan/Vault/docs/readme.txt"]],
        "Desktop cut must write the native OS file list via writeClipboardFiles"
    );
    assert.deepEqual(
        writtenOsClipboardTexts,
        [],
        "Native OS file-list write must take priority over plain-text fallback"
    );

    // 1b. Returning focus runs syncFromOs() -> self-write SHA-256 fingerprint suppression must preserve internal cut + dual vault representation and sibling dimming!
    await coreShell.clipboard.syncFromOs();
    const afterFocusInfo = coreShell.clipboard.getInfo();
    assert.equal(afterFocusInfo.sourceOrigin, "internal");
    assert.equal(afterFocusInfo.effect, "cut");
    assert.equal(afterFocusInfo.types.includes("stratomicon/system-fs-entries"), true);
    assert.equal(afterFocusInfo.types.includes("stratomicon/vault-files"), true);
    assert.equal(
        frameA.frameDocument.querySelector('[data-sf-entry-path="/home/stefan/Vault/docs/readme.txt"]')?.classList.contains("sf-item-cut"),
        true,
        "Window A cut dimming must survive syncFromOs self-write poll"
    );
    assert.equal(
        frameB.frameDocument.querySelector('[data-sf-entry-path="/home/stefan/Vault/docs/readme.txt"]')?.classList.contains("sf-item-cut"),
        true,
        "Window B cut dimming must survive syncFromOs self-write poll"
    );

    // 2. Focus Window C (archive) and run Shell clipboard paste -> moves via Vault bridge, consumes Cut, and clears dimming in Window A and B!
    coreShell.focusWindow(winCId);
    await settleSandboxMessages(10);
    const pasteOutcome = await coreShell.clipboard.paste({ surface: "global" });
    assert.equal(pasteOutcome.accepted, true, "Shell paste targeting external Files iframe must succeed");
    assert.equal(pasteOutcome.consumeCut, true);
    assert.deepEqual(movedVaultFiles, [{ newPath: "archive/readme.txt", oldPath: "docs/readme.txt" }]);
    assert.equal(coreShell.clipboard.getInfo().hasContent, false);
    await waitFor(() =>
        !frameB.frameDocument.querySelector('[data-sf-entry-path="/home/stefan/Vault/docs/readme.txt"]')?.classList.contains("sf-item-cut")
    );

    // 3. app-docs copies spec.nom -> paste into Files Window C over plugin-bridge/1 copies via Vault bridge.
    await coreShell.clipboard.write({
        dataByType: {
            "stratomicon/vault-files": {
                entries: [{ isDir: false, name: "spec.nom", relativePath: "docs/spec.nom" }],
            },
        },
        effect: "copy",
        types: ["stratomicon/vault-files"],
    });
    const docsPaste = await coreShell.clipboard.paste({ surface: "global" });
    assert.equal(docsPaste.accepted, true);
    assert.deepEqual(copiedVaultFiles, [{ destinationPath: "archive/spec.nom", sourcePath: "docs/spec.nom" }]);

    // 4. External OS file manager copies /home/stefan/Downloads/os-file.txt -> syncFromOs + paste into Files Window C copies via systemFs.copyEntries.
    osSnapshot = {
        byteLength: 34,
        fingerprint: "os-files-1",
        itemCount: 1,
        kind: "files",
        paths: ["/home/stefan/Downloads/os-file.txt"],
        text: null,
    };
    await coreShell.clipboard.syncFromOs();
    const osPaste = await coreShell.clipboard.paste({ surface: "global" });
    assert.equal(osPaste.accepted, true);
    assert.deepEqual(copiedSystemEntries, [
        { sourcePaths: ["/home/stefan/Downloads/os-file.txt"], targetDir: "/home/stefan/Vault/archive" },
    ]);
});

test("real Stratomicon Tile Shell IframeSandbox delivers plugin-bridge/1 central thumbnails and Tier B previews end-to-end", async (t) => {
    const shellHostPath = path.join(STRATOMICON_REPO_ROOT, "frontend", "shell", "host.js");
    const mockDomPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "mock_dom.mjs");
    const shellHarnessPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "shell_harness.mjs");
    const sandboxBridgePath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "sandbox_bridge.mjs");
    if (
        !fs.existsSync(shellHostPath) ||
        !fs.existsSync(mockDomPath) ||
        !fs.existsSync(shellHarnessPath) ||
        !fs.existsSync(sandboxBridgePath)
    ) {
        t.skip("Sibling Stratomicon Tile Shell sandbox test harness is not present.");
        return;
    }

    const [
        { createShellHost },
        { createMockDocumentFromIndexHtml },
        { createSkeletonTransport },
        { createSandboxTestHarness, settleSandboxMessages },
    ] = await Promise.all([
        import(pathToFileURL(shellHostPath).href),
        import(pathToFileURL(mockDomPath).href),
        import(pathToFileURL(shellHarnessPath).href),
        import(pathToFileURL(sandboxBridgePath).href),
    ]);
    const pluginModule = await import("../ui/stratomicon-files.js");
    const PNG_1X1_BASE64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8l8AAAAASUVORK5CYII=";
    const documentObject = createMockDocumentFromIndexHtml();
    const stageElement = documentObject.getElementById("tile-stage");
    if (stageElement) {
        stageElement.clientWidth = 1156;
        stageElement.clientHeight = 762;
        attachRect(stageElement, makeRect(44, 38, 1156, 762));
    }

    const sandbox = createSandboxTestHarness({
        baseGlobal: {
            addEventListener: documentObject.addEventListener.bind(documentObject),
            innerHeight: 900,
            innerWidth: 1400,
            localStorage: new Map(),
            navigator: { clipboard: { writeText: async () => {} } },
            removeEventListener: documentObject.removeEventListener.bind(documentObject),
        },
        modulesByPluginId: { [PLUGIN_ID]: pluginModule },
        testContext: t,
    });

    const thumbnailRpcCalls = [];
    const previewRpcCalls = [];
    const baseTransport = createSkeletonTransport({
        async getConfigSection() {
            return {};
        },
        async listFolders() {
            return ["assets"];
        },
        async listPlugins() {
            return [
                {
                    active: true,
                    approvedHostPermissions: [],
                    enabled: true,
                    id: PLUGIN_ID,
                    name: "Files",
                    origin: "external",
                    packageSha256: "test-sha-files-thumbs",
                    permissions: [
                        "config:read",
                        "config:write",
                        "file:read",
                        "file:write",
                        "system_fs:read",
                        "system_fs:write",
                        "system_fs:trash",
                        "os:launch",
                    ],
                    required: false,
                    riskLevel: "high",
                    status: "active",
                    ui: { entry: "ui/stratomicon-files.js", styles: null, tagName: null },
                    uiSlots: [
                        {
                            capabilities: [],
                            default: false,
                            icon: "folder",
                            id: WINDOW_SLOT_ID,
                            minHeight: 260,
                            minWidth: 360,
                            order: 35,
                            placement: "top",
                            region: "window",
                            tagName: null,
                            title: "Files",
                            windowMode: "multi",
                        },
                    ],
                    version: "0.10.0",
                    wasmDeclared: false,
                    wasmMode: "none",
                },
            ];
        },
        async listVaultFiles() {
            return [
                {
                    documentId: null,
                    fileName: "hero.png",
                    isNom: false,
                    mimeType: "image/png",
                    modifiedAtMs: 1796551000000,
                    relativePath: "hero.png",
                    sizeBytes: 2048,
                },
            ];
        },
        async openVault(rawPath) {
            return {
                entities: [],
                files: [
                    {
                        documentId: null,
                        fileName: "hero.png",
                        isNom: false,
                        mimeType: "image/png",
                        modifiedAtMs: 1796551000000,
                        relativePath: "hero.png",
                        sizeBytes: 2048,
                    },
                ],
                folders: ["assets"],
                stats: { blockCount: 0, brokenLinkCount: 0, entityCount: 0, entityCountsByDirective: {}, linkCount: 0 },
                vaultPath: rawPath ?? "/tmp/thumb-vault",
            };
        },
        async pluginGetVaultThumbnail(_callerPluginId, relativePath, size) {
            thumbnailRpcCalls.push({ relativePath, size });
            return {
                animated: false,
                bytesBase64: PNG_1X1_BASE64,
                cacheHit: false,
                contentType: "image/png",
                etag: '"real-thumb"',
                height: 64,
                providerId: "os:linux:glycin",
                sourceHeight: 480,
                sourceWidth: 640,
                status: "ready",
                width: 64,
            };
        },
        async pluginInspectVaultFilePreview(_callerPluginId, relativePath) {
            previewRpcCalls.push(relativePath);
            return {
                animated: false,
                coverRelativePath: null,
                excerptLines: [],
                fileName: "hero.png",
                height: 480,
                kind: "image",
                metadata: [{ key: "dimensions", label: "Dimensions", value: "640 × 480" }],
                mimeType: "image/png",
                sizeBytes: 2048,
                thumbnailSupported: true,
                title: "hero",
                width: 640,
            };
        },
    });

    const waitForCondition = async (predicate, maxRounds = 120) => {
        for (let round = 0; round < maxRounds; round += 1) {
            const value = predicate();
            if (value) {
                return value;
            }
            await settleSandboxMessages(2);
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return predicate();
    };

    const shell = createShellHost({
        documentObject,
        fetchPluginAssetText: sandbox.fetchPluginAssetText,
        globalObject: sandbox.globalObject,
        importPluginModule: async () => pluginModule,
        onSandboxIframeMounted: sandbox.onSandboxIframeMounted,
        sessionStateDebounceMs: 0,
    });
    t.after(async () => {
        shell.dispose();
        await settleSandboxMessages(8);
        sandbox.dispose();
    });

    await shell.bootstrap(baseTransport);
    await settleSandboxMessages(10);

    const spawned = shell.workspaceStore.spawnWindow(WINDOW_TYPE_ID);
    assert.ok(spawned);
    const frame = await waitForCondition(() =>
        sandbox.frames.find((entry) => entry.initPayload.windowId === spawned.windowId)
    );
    assert.ok(frame);

    // 1. List row loads sm thumbnail over plugin-bridge/1 and materializes a real sandbox blob: URL.
    const rowImg = await waitForCondition(() => {
        const row = frame.frameDocument.querySelector('[data-sf-entry-path="hero.png"]');
        const img = row?.querySelector(".sf-row-thumb-img");
        return img && typeof img.src === "string" && img.src.startsWith("blob:") ? img : null;
    });
    assert.ok(rowImg, "real sandbox iframe must load sm row thumbnail over plugin-bridge/1");
    assert.equal(rowImg.tagName, "IMG");
    assert.ok(thumbnailRpcCalls.some((call) => call.relativePath === "hero.png" && call.size === "sm"));

    // 2. Selecting hero.png triggers previews.inspect RPC and renders Tier B dimensions in Right drawer.
    frame.frameDocument.querySelector('[data-sf-entry-path="hero.png"]')?.click();
    await waitForCondition(() => previewRpcCalls.includes("hero.png"), 120);
    assert.deepEqual(previewRpcCalls, ["hero.png"]);

    // 3. Disposing the window revokes all real sandbox FrameUrl thumbnail blob: URLs without leaks.
    assert.ok(frame.createdBlobUrls.length >= 1, "sandbox FrameUrl must materialize at least one blob URL");
    shell.workspaceStore.closeWindow(spawned.windowId);
    await waitForCondition(() => frame.revokedBlobUrls.length >= frame.createdBlobUrls.length, 120);
    assert.equal(
        frame.revokedBlobUrls.length,
        frame.createdBlobUrls.length,
        "sandbox teardown must revoke all thumbnail blob URLs"
    );
});

test("real Stratomicon Tile Shell createShellHost routes shell.openExternalLink('local_path') to sandboxed stratomicon-files on spawn and reuse", async (t) => {
    const shellHostPath = path.join(STRATOMICON_REPO_ROOT, "frontend", "shell", "host.js");
    const mockDomPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "mock_dom.mjs");
    const shellHarnessPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "shell_harness.mjs");
    const sandboxBridgePath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "sandbox_bridge.mjs");
    if (
        !fs.existsSync(shellHostPath) ||
        !fs.existsSync(mockDomPath) ||
        !fs.existsSync(shellHarnessPath) ||
        !fs.existsSync(sandboxBridgePath)
    ) {
        t.skip("Sibling Stratomicon Tile Shell sandbox test harness is not present.");
        return;
    }

    const [
        { createShellHost },
        { createMockDocumentFromIndexHtml },
        { createSkeletonTransport },
        { createSandboxTestHarness, settleSandboxMessages },
    ] = await Promise.all([
        import(pathToFileURL(shellHostPath).href),
        import(pathToFileURL(mockDomPath).href),
        import(pathToFileURL(shellHarnessPath).href),
        import(pathToFileURL(sandboxBridgePath).href),
    ]);
    const pluginModule = await import("../ui/stratomicon-files.js");
    let appDocsShell = null;
    const revealedByOs = [];

    const appDocsStubModule = {
        activate(context) {
            appDocsShell = context.shell;
            const dispose = context.shell.registerWindowType({
                default: false,
                icon: "documents",
                id: "app-docs:editor",
                mount() {
                    return () => {};
                },
                order: 10,
                placement: "none",
                title: "Documents",
                windowMode: "multi",
            });
            return { dispose };
        },
    };

    const documentObject = createMockDocumentFromIndexHtml();
    const stageElement = documentObject.getElementById("tile-stage");
    if (stageElement) {
        stageElement.clientWidth = 1156;
        stageElement.clientHeight = 762;
        attachRect(stageElement, makeRect(44, 38, 1156, 762));
    }
    const sandbox = createSandboxTestHarness({
        baseGlobal: {
            addEventListener: documentObject.addEventListener.bind(documentObject),
            innerHeight: 900,
            innerWidth: 1400,
            localStorage: new Map(),
            navigator: { clipboard: { writeText: async () => {} } },
            removeEventListener: documentObject.removeEventListener.bind(documentObject),
        },
        modulesByPluginId: { [PLUGIN_ID]: pluginModule },
        testContext: t,
    });
    const sharedVaultFiles = [
        { documentId: "d1", fileName: "alpha.nom", isNom: true, relativePath: "docs/alpha.nom", sizeBytes: 12 },
        { documentId: "d2", fileName: "beta.nom", isNom: true, relativePath: "notes/beta.nom", sizeBytes: 24 },
    ];
    const sharedVaultFolders = ["docs", "notes"];
    const baseTransport = createSkeletonTransport({
        async getConfigSection() {
            return {};
        },
        async listFolders() {
            return [...sharedVaultFolders];
        },
        async listLinkHandlers() {
            return [
                {
                    availablePlugins: [
                        {
                            handlerId: `plugin:${PLUGIN_ID}`,
                            origin: "external",
                            pluginId: PLUGIN_ID,
                            pluginName: "Files",
                            windowSlot: WINDOW_SLOT_ID,
                        },
                    ],
                    configuredHandler: `plugin:${PLUGIN_ID}`,
                    defaultPluginId: PLUGIN_ID,
                    effectiveHandler: `plugin:${PLUGIN_ID}`,
                    target: "local_path",
                },
            ];
        },
        async listPlugins() {
            return [
                {
                    active: true,
                    approvedHostPermissions: [],
                    enabled: true,
                    id: "app-docs",
                    name: "Documents",
                    origin: "core",
                    permissions: ["file:read", "file:write"],
                    required: false,
                    riskLevel: "low",
                    status: "active",
                    ui: { entry: "ui/app-docs-stub.js", styles: null, tagName: null },
                    uiSlots: [
                        {
                            capabilities: [],
                            default: false,
                            icon: "documents",
                            id: "editor",
                            order: 10,
                            placement: "none",
                            region: "window",
                            title: "Documents",
                            windowMode: "multi",
                        },
                    ],
                    version: "0.16.0",
                },
                {
                    active: true,
                    approvedHostPermissions: [],
                    enabled: true,
                    id: PLUGIN_ID,
                    linkHandlers: [{ priority: 100, targets: ["local_path"], windowSlot: WINDOW_SLOT_ID }],
                    name: "Files",
                    origin: "external",
                    packageSha256: "test-sha-files-link-010",
                    permissions: ["config:read", "config:write", "file:read", "file:write"],
                    required: false,
                    riskLevel: "high",
                    status: "active",
                    ui: { entry: "ui/stratomicon-files.js", styles: null, tagName: null },
                    uiSlots: [
                        {
                            capabilities: [],
                            default: false,
                            icon: "folder",
                            id: WINDOW_SLOT_ID,
                            minHeight: 260,
                            minWidth: 360,
                            order: 35,
                            placement: "top",
                            region: "window",
                            tagName: null,
                            title: "Files",
                            windowMode: "multi",
                        },
                    ],
                    version: "0.13.0",
                    wasmDeclared: false,
                    wasmMode: "none",
                },
            ];
        },
        async listVaultFiles() {
            return [...sharedVaultFiles];
        },
        async openLocalPathInFileManager(targetPath) {
            revealedByOs.push(targetPath);
        },
        async openVault(rawPath) {
            return {
                entities: [],
                files: [...sharedVaultFiles],
                folders: [...sharedVaultFolders],
                stats: { blockCount: 0, brokenLinkCount: 0, entityCount: 0, entityCountsByDirective: {}, linkCount: 0 },
                vaultPath: rawPath ?? "/tmp/demo-vault",
            };
        },
    });

    const shell = createShellHost({
        documentObject,
        fetchPluginAssetText: sandbox.fetchPluginAssetText,
        globalObject: sandbox.globalObject,
        importPluginModule: async (entryUrl) =>
            String(entryUrl ?? "").includes("app-docs-stub") ? appDocsStubModule : pluginModule,
        onSandboxIframeMounted: sandbox.onSandboxIframeMounted,
        sessionStateDebounceMs: 0,
    });
    const waitForCondition = async (predicate, maxRounds = 120) => {
        for (let round = 0; round < maxRounds; round += 1) {
            const value = predicate();
            if (value) {
                return value;
            }
            await settleSandboxMessages(2);
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return predicate();
    };

    try {
        await shell.bootstrap(baseTransport);
        await settleSandboxMessages(10);
        assert.ok(appDocsShell !== null, "app-docs shell API must be active");

        // 1. Fresh spawn via shell.openExternalLink("local_path", ...) opens Files iframe and reveals docs/alpha.nom.
        const spawnedOk = await appDocsShell.openExternalLink(
            "local_path",
            "file:///tmp/demo-vault/docs/alpha.nom",
            { label: "Alpha" }
        );
        assert.equal(spawnedOk, true);
        assert.equal(revealedByOs.length, 0, "plugin link_handler must bypass OS file manager");

        const filesFrame = await waitForCondition(() =>
            sandbox.frames.find((frame) => frame.initPayload.slotId === WINDOW_SLOT_ID)
        );
        assert.ok(filesFrame !== undefined, "Files iframe must mount on local_path link");
        const alphaRow = await waitForCondition(() =>
            filesFrame.frameDocument.querySelector('[data-sf-entry-path="docs/alpha.nom"]')
        );
        assert.ok(alphaRow !== null, "Files iframe must open parent folder docs/");
        await waitForCondition(
            () =>
                filesFrame.frameDocument
                    .querySelector('[data-sf-entry-path="docs/alpha.nom"]')
                    ?.getAttribute("aria-selected") === "true"
        );
        assert.equal(
            filesFrame.frameDocument
                .querySelector('[data-sf-entry-path="docs/alpha.nom"]')
                ?.getAttribute("aria-selected"),
            "true",
            "Files iframe must select revealed file alpha.nom"
        );

        // 2. Subsequent local_path link reuses the existing Files iframe via host-only shell:open-link.
        const reusedOk = await appDocsShell.openExternalLink(
            "local_path",
            "/tmp/demo-vault/notes/beta.nom",
            { label: "Beta" }
        );
        assert.equal(reusedOk, true);
        assert.equal(
            sandbox.frames.filter((frame) => frame.initPayload.slotId === WINDOW_SLOT_ID).length,
            1,
            "second local_path link must reuse existing Files iframe"
        );
        const betaRow = await waitForCondition(() =>
            filesFrame.frameDocument.querySelector('[data-sf-entry-path="notes/beta.nom"]')
        );
        assert.ok(betaRow !== null, "existing Files iframe must navigate to notes/ via shell:open-link");
        await waitForCondition(
            () =>
                filesFrame.frameDocument
                    .querySelector('[data-sf-entry-path="notes/beta.nom"]')
                    ?.getAttribute("aria-selected") === "true"
        );
        assert.equal(
            filesFrame.frameDocument
                .querySelector('[data-sf-entry-path="notes/beta.nom"]')
                ?.getAttribute("aria-selected"),
            "true"
        );
    } finally {
        shell.dispose();
    }
});

test("real Stratomicon Tile Shell verifies STRAT-PLUGIN-023 host openContextMenu (classic, radial_default, Shift fallback, 32-item Open with cap) and cross-plugin Open in Files", async (t) => {
    const shellHostPath = path.join(STRATOMICON_REPO_ROOT, "frontend", "shell", "host.js");
    const mockDomPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "mock_dom.mjs");
    const shellHarnessPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "shell_harness.mjs");
    const sandboxBridgePath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "sandbox_bridge.mjs");
    if (
        !fs.existsSync(shellHostPath) ||
        !fs.existsSync(mockDomPath) ||
        !fs.existsSync(shellHarnessPath) ||
        !fs.existsSync(sandboxBridgePath)
    ) {
        t.skip("Sibling Stratomicon Tile Shell sandbox test harness is not present.");
        return;
    }

    const [
        { createShellHost },
        { createMockDocumentFromIndexHtml },
        { createSkeletonTransport },
        { createSandboxTestHarness, settleSandboxMessages },
    ] = await Promise.all([
        import(pathToFileURL(shellHostPath).href),
        import(pathToFileURL(mockDomPath).href),
        import(pathToFileURL(shellHarnessPath).href),
        import(pathToFileURL(sandboxBridgePath).href),
    ]);
    const pluginModule = await import("../ui/stratomicon-files.js");

    let contextMenuMode = "classic";
    let appDocsShell = null;
    const launchedApps = [];
    const fortyApps = Array.from({ length: 40 }, (_, idx) => ({
        id: `app-${idx}.desktop`,
        isDefault: idx === 15,
        name: `App ${idx}`,
    }));
    const vaultRoot = "/home/stefan/Vault";

    const appDocsStubModule = {
        activate(context) {
            appDocsShell = context.shell;
            const dispose = context.shell.registerWindowType({
                default: true,
                icon: "documents",
                id: "app-docs:workspace",
                mount: () => () => {},
                order: 10,
                placement: "top",
                title: "Docs",
                windowMode: "multi",
            });
            return { dispose };
        },
    };

    const documentObject = createMockDocumentFromIndexHtml();
    const sandbox = createSandboxTestHarness({
        baseGlobal: {
            addEventListener: documentObject.addEventListener.bind(documentObject),
            innerHeight: 900,
            innerWidth: 1400,
            localStorage: new Map(),
            navigator: { clipboard: { writeText: async () => {} }, userActivation: { isActive: true } },
            removeEventListener: documentObject.removeEventListener.bind(documentObject),
        },
        modulesByPluginId: { [PLUGIN_ID]: pluginModule },
        testContext: t,
    });

    const baseTransport = createSkeletonTransport({
        async getConfigSection(scope) {
            if (scope?.kind === "module" && scope?.name === "app") {
                return { context_menu_mode: contextMenuMode };
            }
            return {};
        },
        async getVaultSnapshot() {
            return {
                documents: [],
                fileCount: 2,
                files: [
                    { documentId: "doc-1", fileName: "note.nom", isNom: true, relativePath: "docs/note.nom", sizeBytes: 120 },
                    { documentId: null, fileName: "readme.md", isNom: false, relativePath: "docs/readme.md", sizeBytes: 240 },
                ],
                folders: ["docs"],
                vaultName: "Vault",
                vaultPath: vaultRoot,
            };
        },
        async listFolders() {
            return ["docs"];
        },
        async listPlugins() {
            return [
                {
                    active: true,
                    approvedHostPermissions: [],
                    enabled: true,
                    id: "app-docs",
                    name: "Docs",
                    origin: "core",
                    permissions: ["config:read", "file:read", "file:write"],
                    required: true,
                    riskLevel: "low",
                    status: "active",
                    ui: { entry: "ui/app-docs.js", styles: null, tagName: null },
                    uiSlots: [{ default: true, icon: "documents", id: "workspace", order: 10, placement: "top", region: "window", title: "Docs", windowMode: "multi" }],
                    version: "0.1.0",
                    wasmMode: "none",
                },
                {
                    active: true,
                    approvedHostPermissions: [
                        "clipboard:read",
                        "clipboard:write",
                        "os:launch",
                        "system_fs:read",
                        "system_fs:trash",
                        "system_fs:write",
                    ],
                    enabled: true,
                    id: PLUGIN_ID,
                    name: "Files",
                    origin: "external",
                    permissions: [
                        "clipboard:read",
                        "clipboard:write",
                        "config:read",
                        "config:write",
                        "file:read",
                        "file:write",
                        "os:launch",
                        "system_fs:read",
                        "system_fs:trash",
                        "system_fs:write",
                    ],
                    required: false,
                    riskLevel: "high",
                    status: "active",
                    ui: { entry: "ui/stratomicon-files.js", styles: "ui/stratomicon-files.css", tagName: null },
                    uiSlots: [
                        {
                            default: false,
                            icon: "folder",
                            id: "files-browser",
                            minHeight: 260,
                            minWidth: 360,
                            order: 35,
                            placement: "top",
                            region: "window",
                            title: "Files",
                            windowMode: "multi",
                        },
                    ],
                    version: "0.13.0",
                    wasmMode: "none",
                },
            ];
        },
        async listVaultFiles() {
            return [
                { documentId: "doc-1", fileName: "note.nom", isNom: true, relativePath: "docs/note.nom", sizeBytes: 120 },
                { documentId: null, fileName: "readme.md", isNom: false, relativePath: "docs/readme.md", sizeBytes: 240 },
            ];
        },
        async openVault() {
            return {
                entities: [],
                files: [
                    { documentId: "doc-1", fileName: "note.nom", isNom: true, relativePath: "docs/note.nom", sizeBytes: 120 },
                    { documentId: null, fileName: "readme.md", isNom: false, relativePath: "docs/readme.md", sizeBytes: 240 },
                ],
                folders: ["docs"],
                stats: { blockCount: 0, brokenLinkCount: 0, entityCount: 0, entityCountsByDirective: {}, linkCount: 0 },
                vaultPath: vaultRoot,
            };
        },
        async pluginSystemFsGetCapabilities() {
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
        async pluginSystemFsListDirectory(_callerPluginId, dirPath) {
            if (dirPath === `${vaultRoot}/docs`) {
                return {
                    entries: [
                        {
                            childCount: null,
                            createdAtMs: 1_700_000_000_000,
                            extension: "nom",
                            isDir: false,
                            isExecutable: false,
                            isHidden: false,
                            isReadonly: false,
                            isSymlink: false,
                            mimeType: "text/plain",
                            modifiedAtMs: 1_700_000_000_000,
                            name: "note.nom",
                            path: `${vaultRoot}/docs/note.nom`,
                            permissionsText: "-rw-r--r--",
                            sizeBytes: 120,
                            symlinkTarget: null,
                        },
                        {
                            childCount: null,
                            createdAtMs: 1_700_000_000_000,
                            extension: "md",
                            isDir: false,
                            isExecutable: false,
                            isHidden: false,
                            isReadonly: false,
                            isSymlink: false,
                            mimeType: "text/markdown",
                            modifiedAtMs: 1_700_000_000_000,
                            name: "readme.md",
                            path: `${vaultRoot}/docs/readme.md`,
                            permissionsText: "-rw-r--r--",
                            sizeBytes: 240,
                            symlinkTarget: null,
                        },
                    ],
                    parentPath: vaultRoot,
                    path: `${vaultRoot}/docs`,
                    truncated: false,
                };
            }
            return {
                entries: [
                    {
                        childCount: 2,
                        createdAtMs: 1_700_000_000_000,
                        extension: "",
                        isDir: true,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: false,
                        mimeType: "inode/directory",
                        modifiedAtMs: 1_700_000_000_000,
                        name: "docs",
                        path: `${vaultRoot}/docs`,
                        permissionsText: "drwxr-xr-x",
                        sizeBytes: 0,
                        symlinkTarget: null,
                    },
                    {
                        childCount: null,
                        createdAtMs: 1_700_000_000_000,
                        extension: "txt",
                        isDir: false,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: false,
                        mimeType: "text/plain",
                        modifiedAtMs: 1_700_000_000_000,
                        name: "outside.txt",
                        path: `${vaultRoot}/outside.txt`,
                        permissionsText: "-rw-r--r--",
                        sizeBytes: 64,
                        symlinkTarget: null,
                    },
                ],
                parentPath: "/home/stefan",
                path: vaultRoot,
                truncated: false,
            };
        },
        async pluginSystemFsListOpenWithApps() {
            return fortyApps;
        },
        async pluginSystemFsListPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Home", path: vaultRoot }];
        },
        async pluginSystemFsOpenWithApp(_callerPluginId, filePath, appId) {
            launchedApps.push({ appId, filePath });
            return null;
        },
        async pluginSystemFsStatPath(_callerPluginId, targetPath) {
            if (targetPath === vaultRoot || targetPath === `${vaultRoot}/docs`) {
                return {
                    childCount: 1,
                    createdAtMs: 1_700_000_000_000,
                    extension: "",
                    isDir: true,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "inode/directory",
                    modifiedAtMs: 1_700_000_000_000,
                    name: path.posix.basename(targetPath),
                    path: targetPath,
                    permissionsText: "drwxr-xr-x",
                    sizeBytes: 0,
                    symlinkTarget: null,
                };
            }
            return null;
        },
        async pluginSystemFsTrashEntries() {
            return null;
        },
    });
    const stage = documentObject.getElementById("tile-stage");
    stage.clientWidth = 1200;
    stage.clientHeight = 800;
    stage.getBoundingClientRect = () => ({ bottom: 800, height: 800, left: 0, right: 1200, top: 0, width: 1200 });

    const waitForCondition = async (predicate, maxRounds = 120) => {
        for (let round = 0; round < maxRounds; round += 1) {
            const value = predicate();
            if (value) {
                return value;
            }
            await settleSandboxMessages(2);
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return predicate();
    };

    const shell = createShellHost({
        documentObject,
        fetchPluginAssetText: sandbox.fetchPluginAssetText,
        globalObject: sandbox.globalObject,
        importPluginModule: async (entryUrl) =>
            String(entryUrl).includes("app-docs") ? appDocsStubModule : pluginModule,
        onSandboxIframeMounted: sandbox.onSandboxIframeMounted,
        sessionStateDebounceMs: 0,
    });
    t.after(() => {
        shell.dispose();
        sandbox.dispose();
    });
    await shell.bootstrap(baseTransport);
    await settleSandboxMessages(10);
    assert.ok(appDocsShell !== null);
    const filesWindowId = appDocsShell.spawnWindow(`${PLUGIN_ID}:files-browser`);
    assert.ok(typeof filesWindowId === "string" && filesWindowId.length > 0);
    const frame = await waitForCondition(() =>
        sandbox.frames.find((entry) => entry.initPayload.windowId === filesWindowId)
    );
    assert.ok(frame !== null);
    const outsideRow = await waitForCondition(() =>
        frame.frameDocument.querySelector(`[data-sf-entry-path="${vaultRoot}/outside.txt"]`)
    );
    assert.ok(outsideRow !== null);

    // 1. Classic mode: right-clicking file with 40 Open with apps opens Tier 4 host menu preserving Trash & Open with.
    appDocsShell.focusWindow(filesWindowId);
    outsideRow.dispatchEvent({
        altKey: false,
        buttons: 2,
        clientX: 40,
        clientY: 60,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        type: "contextmenu",
    });
    const hostMenu = await waitForCondition(() => {
        const candidate = documentObject.body.querySelector(".context-menu");
        return candidate && !candidate.hidden ? candidate : null;
    }, 120);
    assert.ok(hostMenu !== null, "host Tier 4 classic context menu must open outside iframe");
    const hostLabels = hostMenu.querySelectorAll(".context-menu-label").map((node) => node.textContent);
    assert.equal(hostLabels.includes("Open with"), true);
    assert.equal(
        hostLabels.includes("Trash"),
        true,
        `top-level Trash must survive 40-app Open with budget cap, got ${JSON.stringify(hostLabels)}`
    );
    assert.equal(
        frame.frameDocument.body.querySelector('[data-sf-context-menu="true"]') === null,
        true,
        "local in-iframe context menu must not mount when host openContextMenu is available"
    );

    // Triggering Open with -> App 15 (default) routes selection back through host-only shell:context-menu-select.
    const openWithBtn = hostMenu
        .querySelectorAll(".context-menu-item")
        .find((btn) => btn.querySelector(".context-menu-label")?.textContent === "Open with");
    assert.ok(openWithBtn !== undefined);
    openWithBtn.dispatchEvent({ type: "mouseenter" });
    const submenuEl = await waitForCondition(() => documentObject.body.querySelector(".context-menu-submenu"), 40);
    assert.ok(submenuEl !== null);
    const defaultAppBtn = submenuEl
        .querySelectorAll(".context-menu-item")
        .find((btn) => btn.querySelector(".context-menu-label")?.textContent === "App 15 (default)");
    assert.ok(defaultAppBtn !== undefined);
    defaultAppBtn.click();
    await waitForCondition(() => launchedApps.length === 1, 80);
    assert.deepEqual(launchedApps[0], { appId: "app-15.desktop", filePath: `${vaultRoot}/outside.txt` });

    // 2. Radial default mode: unmodified right-click opens host radial pie; Shift+Right-Click falls back to classic.
    contextMenuMode = "radial_default";
    const modeSelect = documentObject.getElementById("settings-context-menu-mode-select");
    assert.ok(modeSelect !== null);
    modeSelect.value = "radial_default";
    modeSelect.dispatchEvent({ type: "change" });
    await settleSandboxMessages(5);

    outsideRow.dispatchEvent({
        altKey: false,
        buttons: 2,
        clientX: 80,
        clientY: 90,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        type: "contextmenu",
    });
    const radialOverlay = await waitForCondition(() => {
        const el = documentObject.body.querySelector(".radial-menu-overlay");
        return el && !el.hidden ? el : null;
    }, 80);
    assert.ok(radialOverlay !== null, "radial_default mode must open host radial pie menu from Files iframe");
    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    await settleSandboxMessages(10);

    outsideRow.dispatchEvent({
        altKey: false,
        buttons: 2,
        clientX: 80,
        clientY: 90,
        ctrlKey: false,
        metaKey: false,
        shiftKey: true,
        type: "contextmenu",
    });
    const shiftClassicMenu = await waitForCondition(() => {
        const candidate = documentObject.body.querySelector(".context-menu");
        return candidate && !candidate.hidden ? candidate : null;
    }, 80);
    assert.ok(shiftClassicMenu !== null, "Shift+Right-Click in radial_default mode must open classic menu");
    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });

    // 3. Cross-plugin contextual action: app-docs opens a vault-file context menu -> includes Open in Files -> navigates Files iframe!
    await waitForCondition(
        () =>
            shell.commandRegistry
                ?.listAllActions?.({ context: "vault-file" })
                ?.some((entry) => entry.id === `${PLUGIN_ID}:open-in-files`),
        80
    );
    contextMenuMode = "classic";
    modeSelect.value = "classic";
    modeSelect.dispatchEvent({ type: "change" });
    await settleSandboxMessages(5);
    appDocsShell.openContextMenu({
        clientX: 120,
        clientY: 140,
        context: {
            data: { extension: "md", relativePath: "docs/readme.md" },
            kind: "vault-file",
        },
        items: [{ label: "Docs action", onSelect() {} }],
    });
    const appDocsMenu = await waitForCondition(() => {
        const candidate = documentObject.body.querySelector(".context-menu");
        return candidate && !candidate.hidden ? candidate : null;
    }, 60);
    assert.ok(appDocsMenu !== null);
    const openInFilesBtn = appDocsMenu
        .querySelectorAll(".context-menu-item")
        .find((btn) => btn.querySelector(".context-menu-label")?.textContent === "Open in Files");
    assert.ok(openInFilesBtn !== undefined, "app-docs vault-file menu must receive Open in Files from Files plugin");
    openInFilesBtn.click();

    const focusedReadme = await waitForCondition(() => {
        const row = frame.frameDocument.querySelector(`[data-sf-entry-path="${vaultRoot}/docs/readme.md"]`);
        return row && row.classList.contains("sf-item-selected") ? row : null;
    }, 120);
    assert.ok(focusedReadme !== null, "clicking Open in Files in app-docs must navigate Files window and select target file");

    // Also verify vault-folder context from app-docs navigates back to vault root ("") cleanly.
    appDocsShell.openContextMenu({
        clientX: 120,
        clientY: 140,
        context: {
            data: { folderPath: "" },
            kind: "vault-folder",
        },
        items: [{ label: "Docs folder action", onSelect() {} }],
    });
    const appDocsFolderMenu = await waitForCondition(() => {
        const candidate = documentObject.body.querySelector(".context-menu");
        return candidate && !candidate.hidden ? candidate : null;
    }, 60);
    assert.ok(appDocsFolderMenu !== null);
    const openFolderInFilesBtn = appDocsFolderMenu
        .querySelectorAll(".context-menu-item")
        .find((btn) => btn.querySelector(".context-menu-label")?.textContent === "Open in Files");
    assert.ok(openFolderInFilesBtn !== undefined, "app-docs vault-folder menu must receive Open in Files");
    openFolderInFilesBtn.click();
    const returnedOutsideRow = await waitForCondition(() =>
        frame.frameDocument.querySelector(`[data-sf-entry-path="${vaultRoot}/outside.txt"]`),
        120
    );
    assert.ok(returnedOutsideRow !== null, "clicking Open in Files on vault-folder root must navigate Files back to vault root");

    shell.dispose();
    await settleSandboxMessages(5);
    sandbox.dispose();
});

test("real Stratomicon Tile Shell enforces external systemFs activation/focus guards and restores onCaptureCloseState via layout Undo", async (t) => {
    const shellHostPath = path.join(STRATOMICON_REPO_ROOT, "frontend", "shell", "host.js");
    const mockDomPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "mock_dom.mjs");
    const shellHarnessPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "shell_harness.mjs");
    const sandboxBridgePath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "sandbox_bridge.mjs");
    if (
        !fs.existsSync(shellHostPath) ||
        !fs.existsSync(mockDomPath) ||
        !fs.existsSync(shellHarnessPath) ||
        !fs.existsSync(sandboxBridgePath)
    ) {
        t.skip("Sibling Stratomicon Tile Shell sandbox test harness is not present.");
        return;
    }

    const [
        { createShellHost },
        { createMockDocumentFromIndexHtml },
        { createSkeletonTransport },
        { createSandboxTestHarness, settleSandboxMessages },
    ] = await Promise.all([
        import(pathToFileURL(shellHostPath).href),
        import(pathToFileURL(mockDomPath).href),
        import(pathToFileURL(shellHarnessPath).href),
        import(pathToFileURL(sandboxBridgePath).href),
    ]);
    const pluginModule = await import("../ui/stratomicon-files.js");

    const vaultRoot = "/home/stefan/Vault";
    const userActivation = { isActive: true };
    const openedTerminals = [];
    const chmodCalls = [];
    let appDocsShell = null;
    let appDocsWindowId = null;

    const appDocsStubModule = {
        activate(context) {
            appDocsShell = context.shell;
            const dispose = context.shell.registerWindowType({
                default: true,
                icon: "documents",
                id: "app-docs:workspace",
                mount: (winCtx) => {
                    appDocsWindowId = winCtx.windowId;
                    return () => {};
                },
                order: 10,
                placement: "top",
                title: "Docs",
                windowMode: "multi",
            });
            return { dispose };
        },
    };

    const documentObject = createMockDocumentFromIndexHtml();
    const sandbox = createSandboxTestHarness({
        baseGlobal: {
            addEventListener: documentObject.addEventListener.bind(documentObject),
            innerHeight: 900,
            innerWidth: 1400,
            localStorage: new Map(),
            navigator: { clipboard: { writeText: async () => {} }, userActivation },
            removeEventListener: documentObject.removeEventListener.bind(documentObject),
        },
        modulesByPluginId: { [PLUGIN_ID]: pluginModule },
        testContext: t,
    });

    const baseTransport = createSkeletonTransport({
        async getConfigSection() {
            return {};
        },
        async getVaultSnapshot() {
            return {
                documents: [],
                fileCount: 0,
                files: [],
                folders: ["docs"],
                vaultName: "Vault",
                vaultPath: vaultRoot,
            };
        },
        async listFolders() {
            return ["docs"];
        },
        async listPlugins() {
            return [
                {
                    active: true,
                    approvedHostPermissions: [],
                    enabled: true,
                    id: "app-docs",
                    name: "Docs",
                    origin: "core",
                    permissions: ["config:read", "file:read", "file:write"],
                    required: true,
                    riskLevel: "low",
                    status: "active",
                    ui: { entry: "ui/app-docs.js", styles: null, tagName: null },
                    uiSlots: [{ default: true, icon: "documents", id: "workspace", order: 10, placement: "top", region: "window", title: "Docs", windowMode: "multi" }],
                    version: "0.1.0",
                    wasmMode: "none",
                },
                {
                    active: true,
                    approvedHostPermissions: [
                        "clipboard:read",
                        "clipboard:write",
                        "os:launch",
                        "system_fs:read",
                        "system_fs:trash",
                        "system_fs:write",
                    ],
                    enabled: true,
                    id: PLUGIN_ID,
                    name: "Files",
                    origin: "external",
                    permissions: [
                        "clipboard:read",
                        "clipboard:write",
                        "config:read",
                        "config:write",
                        "file:read",
                        "file:write",
                        "os:launch",
                        "system_fs:read",
                        "system_fs:trash",
                        "system_fs:write",
                    ],
                    required: false,
                    riskLevel: "high",
                    status: "active",
                    ui: { entry: "ui/stratomicon-files.js", styles: "ui/stratomicon-files.css", tagName: null },
                    uiSlots: [
                        {
                            default: false,
                            icon: "folder",
                            id: WINDOW_SLOT_ID,
                            minHeight: 260,
                            minWidth: 360,
                            order: 35,
                            placement: "top",
                            region: "window",
                            title: "Files",
                            windowMode: "multi",
                        },
                    ],
                    version: "0.18.0",
                    wasmMode: "none",
                },
            ];
        },
        async listVaultFiles() {
            return [];
        },
        async openVault() {
            return {
                entities: [],
                files: [],
                folders: ["docs"],
                stats: { blockCount: 0, brokenLinkCount: 0, entityCount: 0, entityCountsByDirective: {}, linkCount: 0 },
                vaultPath: vaultRoot,
            };
        },
        async pluginSystemFsGetCapabilities() {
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
        async pluginSystemFsListDirectory(_callerPluginId, dirPath) {
            if (dirPath === `${vaultRoot}/docs`) {
                return {
                    entries: [
                        {
                            childCount: null,
                            createdAtMs: 1_700_000_000_000,
                            extension: "sh",
                            isDir: false,
                            isExecutable: false,
                            isHidden: false,
                            isReadonly: false,
                            isSymlink: false,
                            mimeType: "text/x-shellscript",
                            modifiedAtMs: 1_700_000_000_000,
                            name: "run.sh",
                            path: `${vaultRoot}/docs/run.sh`,
                            permissionsText: "-rw-r--r--",
                            sizeBytes: 64,
                            symlinkTarget: null,
                        },
                    ],
                    parentPath: vaultRoot,
                    path: `${vaultRoot}/docs`,
                    truncated: false,
                };
            }
            return {
                entries: [
                    {
                        childCount: 1,
                        createdAtMs: 1_700_000_000_000,
                        extension: "",
                        isDir: true,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: false,
                        mimeType: "inode/directory",
                        modifiedAtMs: 1_700_000_000_000,
                        name: "docs",
                        path: `${vaultRoot}/docs`,
                        permissionsText: "drwxr-xr-x",
                        sizeBytes: 0,
                        symlinkTarget: null,
                    },
                ],
                parentPath: "/home/stefan",
                path: vaultRoot,
                truncated: false,
            };
        },
        async pluginSystemFsListOpenWithApps() {
            return [];
        },
        async pluginSystemFsListPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Home", path: vaultRoot }];
        },
        async pluginSystemFsOpenTerminal(_callerPluginId, directoryPath) {
            openedTerminals.push(directoryPath);
            return null;
        },
        async pluginSystemFsSetExecutable(_callerPluginId, filePath, executable) {
            chmodCalls.push({ executable, filePath });
            return null;
        },
        async pluginSystemFsStatPath(_callerPluginId, targetPath) {
            if (targetPath === vaultRoot || targetPath === `${vaultRoot}/docs`) {
                return {
                    childCount: 1,
                    createdAtMs: 1_700_000_000_000,
                    extension: "",
                    isDir: true,
                    isExecutable: false,
                    isHidden: false,
                    isReadonly: false,
                    isSymlink: false,
                    mimeType: "inode/directory",
                    modifiedAtMs: 1_700_000_000_000,
                    name: path.posix.basename(targetPath),
                    path: targetPath,
                    permissionsText: "drwxr-xr-x",
                    sizeBytes: 0,
                    symlinkTarget: null,
                };
            }
            return null;
        },
    });

    const stage = documentObject.getElementById("tile-stage");
    stage.clientWidth = 1200;
    stage.clientHeight = 800;
    stage.getBoundingClientRect = () => ({ bottom: 800, height: 800, left: 0, right: 1200, top: 0, width: 1200 });

    const waitForCondition = async (predicate, maxRounds = 120) => {
        for (let round = 0; round < maxRounds; round += 1) {
            const value = predicate();
            if (value) {
                return value;
            }
            await settleSandboxMessages(2);
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return predicate();
    };

    const shell = createShellHost({
        documentObject,
        fetchPluginAssetText: sandbox.fetchPluginAssetText,
        globalObject: sandbox.globalObject,
        importPluginModule: async (entryUrl) =>
            String(entryUrl).includes("app-docs") ? appDocsStubModule : pluginModule,
        onSandboxIframeMounted: sandbox.onSandboxIframeMounted,
        sessionStateDebounceMs: 0,
    });
    t.after(() => {
        shell.dispose();
        sandbox.dispose();
    });

    await shell.bootstrap(baseTransport);
    await settleSandboxMessages(10);
    assert.ok(appDocsShell !== null);
    const filesWindowId = appDocsShell.spawnWindow(WINDOW_TYPE_ID);
    assert.ok(typeof filesWindowId === "string" && filesWindowId.length > 0);
    const frame = await waitForCondition(() =>
        sandbox.frames.find((entry) => entry.initPayload.windowId === filesWindowId)
    );
    assert.ok(frame !== null);
    const docsRow = await waitForCondition(() =>
        frame.frameDocument.querySelector(`[data-sf-entry-path="${vaultRoot}/docs"]`)
    );
    assert.ok(docsRow !== null);

    // Navigate into docs/.
    docsRow.dispatchEvent({ bubbles: true, type: "dblclick" });
    const runScriptRow = await waitForCondition(() =>
        frame.frameDocument.querySelector(`[data-sf-entry-path="${vaultRoot}/docs/run.sh"]`)
    );
    assert.ok(runScriptRow !== null);

    // 1. Focused + active userActivation -> systemFs.openTerminal and systemFs.setExecutable succeed.
    shell.workspaceStore.focusWindow(filesWindowId);
    await settleSandboxMessages(5);
    frame.frameDocument.dispatchEvent({
        ctrlKey: true,
        key: "Enter",
        shiftKey: true,
        type: "keydown",
    });
    await waitForCondition(() => openedTerminals.length === 1, 80);
    assert.deepEqual(openedTerminals, [`${vaultRoot}/docs`]);

    runScriptRow.dispatchEvent({
        altKey: false,
        buttons: 2,
        clientX: 40,
        clientY: 60,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        type: "contextmenu",
    });
    const hostMenu = await waitForCondition(() => {
        const candidate = documentObject.body.querySelector(".context-menu");
        return candidate && !candidate.hidden ? candidate : null;
    }, 80);
    assert.ok(hostMenu !== null);
    const makeExecBtn = hostMenu
        .querySelectorAll(".context-menu-item")
        .find((btn) => btn.querySelector(".context-menu-label")?.textContent === "Make executable");
    assert.ok(makeExecBtn !== undefined);
    makeExecBtn.click();
    await waitForCondition(() => chmodCalls.length === 1, 80);
    assert.deepEqual(chmodCalls[0], { executable: true, filePath: `${vaultRoot}/docs/run.sh` });

    // 2. Without active userActivation, external systemFs.openTerminal is rejected with permission_denied and surfaces error cleanly.
    userActivation.isActive = false;
    frame.frameDocument.dispatchEvent({
        ctrlKey: true,
        key: "Enter",
        shiftKey: true,
        type: "keydown",
    });
    const activationErr = await waitForCondition(() => {
        const feedback = frame.frameDocument.querySelector("[data-sf-status-feedback]");
        return feedback?.getAttribute("data-sf-tone") === "error" ? feedback.textContent : null;
    }, 80);
    assert.ok(
        typeof activationErr === "string" && activationErr.includes("active user interaction"),
        `expected user activation error in status bar, got ${JSON.stringify(activationErr)}`
    );
    assert.equal(openedTerminals.length, 1, "rejected openTerminal must not reach backend transport");

    // 3. When focus leaves Files to app-docs, external systemFs.openTerminal is rejected on missing interactive focus.
    userActivation.isActive = true;
    if (appDocsWindowId) {
        shell.workspaceStore.focusWindow(appDocsWindowId);
        await settleSandboxMessages(5);
    }
    frame.frameDocument.dispatchEvent({
        ctrlKey: true,
        key: "Enter",
        shiftKey: true,
        type: "keydown",
    });
    const focusErr = await waitForCondition(() => {
        const feedback = frame.frameDocument.querySelector("[data-sf-status-feedback]");
        return feedback?.getAttribute("data-sf-tone") === "error" &&
            feedback.textContent.includes("active focus")
            ? feedback.textContent
            : null;
    }, 80);
    assert.ok(
        typeof focusErr === "string" && focusErr.includes("active focus"),
        `expected active-focus error in status bar, got ${JSON.stringify(focusErr)}`
    );
    assert.equal(openedTerminals.length, 1);

    // 4. Closing Files window captures onCaptureCloseState over plugin-bridge/1, and shell:undo-layout restores docs/.
    shell.workspaceStore.focusWindow(filesWindowId);
    await settleSandboxMessages(5);
    const filesTile = documentObject.querySelector(`[data-window-id="${filesWindowId}"]`);
    const closeBtn = filesTile?.querySelector(".tile-window-close-btn") ?? null;
    assert.ok(closeBtn !== null, "mounted Files tile must expose close button");
    const framesBeforeClose = sandbox.frames.length;
    closeBtn.click();
    await waitForCondition(() => shell.workspaceStore.getWindow(filesWindowId) === null, 120);

    const undone = shell.commandRegistry.executeCommand("shell:undo-layout");
    assert.equal(undone, true, "shell:undo-layout must restore closed Files window");
    const restoredFrame = await waitForCondition(
        () =>
            sandbox.frames
                .slice(framesBeforeClose)
                .find((entry) => entry.initPayload.slotId === WINDOW_SLOT_ID) ?? null,
        120
    );
    assert.ok(restoredFrame !== null, "undo-layout must spawn a restored Files iframe");
    const restoredRunScript = await waitForCondition(() =>
        restoredFrame.frameDocument.querySelector(`[data-sf-entry-path="${vaultRoot}/docs/run.sh"]`),
        120
    );
    assert.ok(
        restoredRunScript !== null,
        "restored Files iframe must reopen directly inside docs/ captured via onCaptureCloseState"
    );

    shell.dispose();
    await settleSandboxMessages(5);
    sandbox.dispose();
});
