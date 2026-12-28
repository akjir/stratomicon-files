// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
    createExplorerLocation,
    getExplorerViewState,
    PLUGIN_ID,
    WINDOW_SLOT_ID,
    WINDOW_TYPE_ID,
} from "../ui/file_browser_model.js";
import { isRelevantConfigChange, resolveVaultTransition } from "../ui/file_browser_shell_events.js";
import { createInitialExplorerState } from "../ui/file_browser_state.js";
import { navigateLocation } from "../ui/file_browser_workspace.js";
import {
    captureExplorerWorkspaceState,
    captureSingleWindowCloseState,
    EXPLORER_WORKSPACE_STATE_VERSION,
    hasHostWorkspaceStateApi,
    MAX_SERIALIZED_STATE_BYTES,
    resetExplorerWorkspaceState,
    restoreExplorerWorkspaceState,
} from "../ui/file_browser_workspace_state.js";
import { activate } from "../ui/stratomicon-files.js";
import { createMockPluginContext } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI, STRATOMICON_UI_ENTRY_PATH } from "./helpers/stratomicon_ui.mjs";

const STRATOMICON_REPO_ROOT = path.resolve(path.dirname(STRATOMICON_UI_ENTRY_PATH), "..", "..");

async function flushMicrotasks(rounds = 8) {
    for (let index = 0; index < rounds; index += 1) {
        await new Promise((resolve) => setImmediate(resolve));
    }
}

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

test("hasHostWorkspaceStateApi validates required context.state methods", () => {
    assert.equal(hasHostWorkspaceStateApi({}), false);
    assert.equal(
        hasHostWorkspaceStateApi({
            state: { isEnabled: () => true, markDirty: () => {}, registerProvider: () => () => {} },
        }),
        true
    );
    assert.equal(
        hasHostWorkspaceStateApi({
            state: { isEnabled: () => true, markDirty: () => {} },
        }),
        false
    );
});

test("captureExplorerWorkspaceState strips transient state, merges sibling windows, and compacts under 64 KiB", () => {
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.windowId = "win-1";
    state.capabilities.mode = "vault";
    state.navigation.defaultLocation = createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault");

    navigateLocation(
        state.navigation,
        createExplorerLocation({ kind: "directory", path: "notes", title: "notes" }, "Vault")
    );
    const viewState = getExplorerViewState(state.navigation);
    viewState.viewMode = "grid";
    viewState.searchOpen = true;
    viewState.searchQuery = "ephemeral";
    viewState.expandedDirs.add("notes/sub");

    state.siblingWindowStates.set("win-2", {
        history: [createExplorerLocation({ kind: "directory", path: "assets", title: "assets" }, "Vault")],
        historyIndex: 0,
        location: createExplorerLocation({ kind: "directory", path: "assets", title: "assets" }, "Vault"),
        state: { viewMode: "columns" },
        version: 1,
    });

    const captured = captureExplorerWorkspaceState(state);
    assert.equal(captured.mode, "vault");
    assert.equal(captured.windows["win-1"].location.data.path, "notes");
    assert.deepEqual(captured.windows["win-1"].state, { viewMode: "grid" });
    assert.equal(captured.windows["win-2"].location.data.path, "assets");
    assert.deepEqual(captured.windows["win-2"].state, { viewMode: "columns" });

    const singleClose = captureSingleWindowCloseState(state);
    assert.equal(singleClose.mode, "vault");
    assert.equal(singleClose.window.location.data.path, "notes");

    // Oversized multi-window + deep-history payload must compact cleanly under MAX_SERIALIZED_STATE_BYTES.
    const hugeState = createInitialExplorerState(STRATOMICON_UI);
    hugeState.windowId = "win-main";
    hugeState.capabilities.mode = "system";
    hugeState.capabilities.homeLabel = "Home";
    hugeState.capabilities.homePath = "/home/stefan";
    const longSegment = "segment-unicode-äöü-".repeat(8);
    for (let histIndex = 0; histIndex < 40; histIndex += 1) {
        navigateLocation(
            hugeState.navigation,
            createExplorerLocation(
                { kind: "directory", path: `/home/stefan/${longSegment}/main/h${histIndex}` },
                "Home"
            )
        );
    }
    for (let sibIndex = 0; sibIndex < 15; sibIndex += 1) {
        const siblingHistory = [];
        for (let histIndex = 0; histIndex < 24; histIndex += 1) {
            siblingHistory.push(
                createExplorerLocation(
                    { kind: "directory", path: `/home/stefan/${longSegment}/s${sibIndex}/h${histIndex}` },
                    "Home"
                )
            );
        }
        hugeState.siblingWindowStates.set(`win-sib-${sibIndex}`, {
            history: siblingHistory,
            historyIndex: siblingHistory.length - 1,
            location: siblingHistory[siblingHistory.length - 1],
            state: { viewMode: "list" },
            version: 1,
        });
    }
    const compacted = captureExplorerWorkspaceState(hugeState);
    const encodedBytes = Buffer.byteLength(JSON.stringify(compacted), "utf8");
    assert.ok(
        encodedBytes <= MAX_SERIALIZED_STATE_BYTES,
        `expected <= ${MAX_SERIALIZED_STATE_BYTES} bytes, got ${encodedBytes}`
    );
    assert.ok(compacted.windows["win-main"], "own window snapshot must survive compaction");
});

test("restoreExplorerWorkspaceState reconciles per-window snapshots, migrates legacy v1 split state, and handles superseded restores", async () => {
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.windowId = "win-2";
    state.capabilities = {
        ...state.capabilities,
        canRecents: true,
        canTrash: false,
        homeLabel: "Vault",
        homePath: "",
        mode: "vault",
    };
    state.navigation.defaultLocation = createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault");

    const statCalls = [];
    const existingDirs = new Set(["notes", "assets"]);
    const adapter = {
        async listDirectory(targetPath) {
            if (!existingDirs.has(targetPath)) {
                throw new Error("missing");
            }
            return { entries: [], parentPath: null, path: targetPath, truncated: false };
        },
        async statPath(targetPath) {
            statCalls.push(targetPath);
            return existingDirs.has(targetPath) ? { isDir: true } : null;
        },
    };
    const abortController = new AbortController();
    let refreshedAll = 0;
    const runtime = {
        clearSelection: STRATOMICON_UI.selection.clearSelection,
        isActiveOwner: () => false,
        lifecycleSignal: abortController.signal,
        loader: {
            cancelPaneSearchJob() {},
            async refreshAllPanes() {
                refreshedAll += 1;
            },
        },
        renderChromeOnly() {},
        shell: {},
        state,
        syncWindowHeader() {},
    };

    // Wrong version or mismatched mode must return false.
    assert.equal(
        await restoreExplorerWorkspaceState(runtime, adapter, { data: { mode: "vault", windows: {} }, version: 99 }),
        false
    );
    assert.equal(
        await restoreExplorerWorkspaceState(runtime, adapter, {
            data: {
                defaultWindow: {
                    history: [createExplorerLocation({ kind: "directory", path: "/home/stefan" }, "Home")],
                    historyIndex: 0,
                    location: createExplorerLocation({ kind: "directory", path: "/home/stefan" }, "Home"),
                    state: {},
                    version: 1,
                },
                mode: "system",
                windows: {},
            },
            version: EXPLORER_WORKSPACE_STATE_VERSION,
        }),
        false
    );

    const savedV2 = {
        data: {
            defaultWindow: {
                history: [createExplorerLocation({ kind: "directory", path: "notes" }, "Vault")],
                historyIndex: 0,
                location: createExplorerLocation({ kind: "directory", path: "notes" }, "Vault"),
                state: { viewMode: "list" },
                version: 1,
            },
            mode: "vault",
            windows: {
                "win-1": {
                    history: [createExplorerLocation({ kind: "directory", path: "notes" }, "Vault")],
                    historyIndex: 0,
                    location: createExplorerLocation({ kind: "directory", path: "notes" }, "Vault"),
                    state: { viewMode: "list" },
                    version: 1,
                },
                "win-2": {
                    history: [
                        createExplorerLocation({ kind: "directory", path: "deleted-dir" }, "Vault"),
                        createExplorerLocation({ kind: "directory", path: "" }, "Vault"),
                        createExplorerLocation({ kind: "directory", path: "assets" }, "Vault"),
                    ],
                    historyIndex: 2,
                    location: createExplorerLocation({ kind: "directory", path: "assets" }, "Vault"),
                    state: { viewMode: "columns" },
                    version: 1,
                },
            },
        },
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    };

    const ok = await restoreExplorerWorkspaceState(runtime, adapter, savedV2);
    assert.equal(ok, true);
    assert.equal(state.navigation.location.data.path, "assets");
    assert.equal(getExplorerViewState(state.navigation).viewMode, "columns");
    assert.equal(state.navigation.history.length, 2, "vault root '' and 'assets' survive; 'deleted-dir' pruned");
    assert.equal(statCalls.filter((item) => item === "assets").length, 1, "directory probes must be deduplicated");
    assert.equal(state.dirtyWhileInactive, true);
    assert.equal(refreshedAll, 0);

    // Explicit launchParams location must NOT be overwritten by host workspace-state restore!
    state.launchLocationApplied = true;
    navigateLocation(
        state.navigation,
        createExplorerLocation({ kind: "directory", path: "notes" }, "Vault"),
        { replaceHistory: true }
    );
    assert.equal(await restoreExplorerWorkspaceState(runtime, adapter, savedV2), undefined);
    assert.equal(state.navigation.location.data.path, "notes", "explicit launchParams directory must stay intact");
    state.launchLocationApplied = false;

    // Superseded mid-await restore must return undefined (NOT false) so host does not wipe saved state.
    const releaseGates = [];
    const slowAdapter = {
        async statPath() {
            await new Promise((resolve) => {
                releaseGates.push(resolve);
            });
            return { isDir: true };
        },
    };
    const pendingRestore = restoreExplorerWorkspaceState(runtime, slowAdapter, savedV2);
    await flushMicrotasks(2);
    state.sessionRestoreEpoch += 1;
    for (const release of releaseGates) {
        release();
    }
    assert.equal(await pendingRestore, undefined);

    // Legacy v1 split-workspace snapshot migrates cleanly without failing.
    const legacyV1 = {
        data: {
            mode: "vault",
            splitRatio: 0.45,
            workspace: {
                focusedPaneId: "right",
                panes: {
                    left: {
                        activeTabIndex: 0,
                        tabs: [
                            {
                                history: [createExplorerLocation({ kind: "directory", path: "gone-left" }, "Vault")],
                                historyIndex: 0,
                                location: createExplorerLocation({ kind: "directory", path: "gone-left" }, "Vault"),
                                state: {},
                            },
                        ],
                    },
                    right: {
                        activeTabIndex: 0,
                        tabs: [
                            {
                                history: [createExplorerLocation({ kind: "directory", path: "assets" }, "Vault")],
                                historyIndex: 0,
                                location: createExplorerLocation({ kind: "directory", path: "assets" }, "Vault"),
                                state: { viewMode: "grid" },
                            },
                        ],
                    },
                },
                split: true,
                version: 1,
            },
        },
        version: 1,
    };
    assert.equal(await restoreExplorerWorkspaceState(runtime, adapter, legacyV1), true);
    assert.equal(state.navigation.location.data.path, "assets");
    assert.equal(getExplorerViewState(state.navigation).viewMode, "grid");

    // Reset restores single Home location and clears session flags.
    await resetExplorerWorkspaceState(runtime);
    assert.equal(state.navigation.history.length, 1);
    assert.equal(state.navigation.location.data.path, "");
    assert.equal(state.sessionRestoreApplied, false);
});

test("isRelevantConfigChange and resolveVaultTransition filter unrelated events and preserve same-vault startup", () => {
    assert.equal(
        isRelevantConfigChange({ event: { keys: ["left_panel_open"], scope: { kind: "module", name: "app" } } }, PLUGIN_ID),
        false
    );
    assert.equal(
        isRelevantConfigChange({ event: { keys: ["theme"], scope: { kind: "module", name: "global" } } }, PLUGIN_ID),
        false
    );
    assert.equal(
        isRelevantConfigChange({ event: { keys: ["sort_by"], scope: { kind: "plugin", name: "other-plugin" } } }, PLUGIN_ID),
        false
    );
    assert.equal(
        isRelevantConfigChange({ event: { keys: ["sort_by"], scope: { kind: "plugin", name: PLUGIN_ID } } }, PLUGIN_ID),
        true
    );
    assert.equal(
        isRelevantConfigChange({ event: { keys: [], scope: { kind: "module", name: "app" } } }, PLUGIN_ID),
        true,
        "empty keys indicates full raw config.nom reload"
    );
    assert.equal(isRelevantConfigChange(null, PLUGIN_ID), true);

    const state = { activeVaultEpoch: 2, activeVaultPath: "/vault-a" };
    assert.equal(
        resolveVaultTransition(state, { getVaultEpoch: () => 2, getVaultSnapshot: () => ({ vaultPath: "/vault-a" }) }, { vaultPath: "/vault-a" }),
        false,
        "same vault path and epoch must not trigger vault-change reset"
    );
    assert.equal(
        resolveVaultTransition(state, { getVaultEpoch: () => 3, getVaultSnapshot: () => ({ vaultPath: "/vault-b" }) }, { vaultPath: "/vault-b" }),
        true,
        "changed vault path/epoch must trigger vault-change reset"
    );
    assert.equal(state.activeVaultPath, "/vault-b");
    assert.equal(state.activeVaultEpoch, 3);
});

test("plugin isolates Settings from context.state, spawns multi-window siblings, coordinates close-state, and executes cross-window transfers", async () => {
    let vaultListCalls = 0;
    const harness = createMockPluginContext({
        enableHostState: true,
        files: [
            { documentId: "doc-1", fileName: "readme.nom", isNom: true, relativePath: "notes/readme.nom", sizeBytes: 10 },
            { documentId: "doc-2", fileName: "logo.png", isNom: false, relativePath: "assets/logo.png", sizeBytes: 20 },
        ],
        folders: ["notes", "assets"],
        initialConfig: { restore_session: true },
        listVaultFiles() {
            vaultListCalls += 1;
            return null;
        },
        vaultPath: "/vault-a",
    });
    // Use default live vault list so moves are reflected immediately.
    const liveFiles = [
        { documentId: "doc-1", fileName: "readme.nom", isNom: true, relativePath: "notes/readme.nom", sizeBytes: 10 },
        { documentId: "doc-2", fileName: "logo.png", isNom: false, relativePath: "assets/logo.png", sizeBytes: 20 },
    ];
    harness.context.transport.listVaultFiles = async () => {
        vaultListCalls += 1;
        return [...liveFiles];
    };
    const origMoveVaultFile = harness.context.files.moveVaultFile;
    harness.context.files.moveVaultFile = async (oldPath, newPath) => {
        const res = await origMoveVaultFile(oldPath, newPath);
        for (let idx = 0; idx < liveFiles.length; idx += 1) {
            if (liveFiles[idx].relativePath === oldPath) {
                liveFiles[idx] = {
                    ...liveFiles[idx],
                    fileName: newPath.split("/").pop(),
                    relativePath: newPath,
                };
            }
        }
        return res;
    };

    const handle = await activate(harness.context);
    await flushMicrotasks();

    // Mounting only Settings must NOT register context.state provider.
    assert.equal(harness.getRegisteredStateProvider(), null);
    const unmountSettings = harness.mountSettings();
    await flushMicrotasks();
    assert.equal(harness.getRegisteredStateProvider(), null);
    const sessionNote = harness.settingsHost.querySelector("[data-sf-settings-session-state]");
    assert.ok(sessionNote);
    assert.match(sessionNote.textContent, /enabled for this vault/i);
    unmountSettings();

    // Mount Window 1 and navigate to "notes".
    const win1 = harness.mountWindow({ windowId: "win-1" });
    await flushMicrotasks();
    assert.ok(harness.getRegisteredStateProvider());
    assert.equal(win1.windowContainer.querySelector(".sf-tabbar"), null, "no tab bar should exist");
    assert.equal(win1.windowContainer.querySelector("[data-sf-split-gutter]"), null, "no split gutter should exist");

    const dirtyBefore = harness.getHostStateDirtyCount();
    const notesRow = win1.getPaneRoot().querySelector('[data-sf-entry-path="notes"]');
    assert.ok(notesRow);
    notesRow.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.ok(harness.getHostStateDirtyCount() > dirtyBefore);
    assert.equal(harness.configStore.has("session_path"), false);

    // Click "New Files window" toolbar button to spawn sibling Window 2 at "notes", then navigate it to "assets".
    const newWinBtn = win1.getPaneRoot().querySelector('[data-sf-new-window="main"]');
    assert.ok(newWinBtn, "New Files window toolbar button must exist");
    newWinBtn.click();
    await flushMicrotasks();
    assert.equal(harness.getMountedWindows().length, 2, "New Files window must mount a second sibling window");
    const win2Record = harness.getMountedWindows().find((win) => win.windowId !== "win-1");
    assert.ok(win2Record);
    const win2Pane = harness.getPaneRoot(win2Record.windowId);
    assert.ok(win2Pane.querySelector('[data-sf-entry-path="notes/readme.nom"]'), "spawned window must open at source directory");

    // Navigate Window 2 up to Vault root, then into "assets".
    win2Pane.querySelector('[data-sf-nav-up="main"]').click();
    await flushMicrotasks();
    win2Pane.querySelector('[data-sf-entry-path="assets"]').dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.ok(win2Pane.querySelector('[data-sf-entry-path="assets/logo.png"]'));

    // Cross-window drag & drop: drag notes/readme.nom from Window 1 into Window 2 ("assets").
    const win2Body = win2Pane.querySelector('[data-sf-pane-body="main"]');
    win2Pane.setBoundingRect(makeRect(0, 0, 600, 600));
    win2Body.setBoundingRect(makeRect(0, 60, 600, 540));
    const readmeRow = win1.getPaneRoot().querySelector('[data-sf-entry-path="notes/readme.nom"]');
    assert.ok(readmeRow);
    readmeRow.dispatchEvent({ button: 0, clientX: 50, clientY: 100, pointerId: 1, type: "pointerdown" });
    assert.ok(harness.getActiveTransferDrag(), "pointerdown on row must start host-brokered transfer drag");

    const dropRes = await harness.dropTransfer(win2Record.windowId, { localX: 200, localY: 200 });
    await flushMicrotasks();
    assert.equal(dropRes.accepted, true);
    assert.equal(dropRes.effect, "move");
    assert.deepEqual(harness.movedFiles, [{ newPath: "assets/readme.nom", oldPath: "notes/readme.nom" }]);
    assert.ok(win2Pane.querySelector('[data-sf-entry-path="assets/readme.nom"]'), "target window must show moved file");
    assert.equal(win1.getPaneRoot().querySelector('[data-sf-entry-path="notes/readme.nom"]'), null, "source window must refresh after cross-window move");

    // External app-docs drop into Window 1 ("notes") moves assets/logo.png into notes/.
    const win1Body = win1.getPaneRoot().querySelector('[data-sf-pane-body="main"]');
    win1.getPaneRoot().setBoundingRect(makeRect(0, 0, 600, 600));
    win1Body.setBoundingRect(makeRect(0, 60, 600, 540));
    const appDocsDrop = await harness.dispatchExternalTransferDrop("win-1", {
        hints: { kinds: ["file"] },
        localX: 200,
        localY: 200,
        payload: { entries: [{ displayName: "logo.png", entityId: "doc-2", kind: "file", relativePath: "assets/logo.png" }] },
        sourcePluginId: "app-docs",
        types: ["stratomicon/vault-files"],
    });
    await flushMicrotasks();
    assert.equal(appDocsDrop.accepted, true);
    assert.ok(win1.getPaneRoot().querySelector('[data-sf-entry-path="notes/logo.png"]'));

    // Capture close state for Window 1 and restore via restoredState.
    const capturedClose = win1.captureCloseState();
    assert.equal(capturedClose.window.location.data.path, "notes");

    // Unrelated core:config:changed must NOT reload vault files.
    const listCallsBeforeConfig = vaultListCalls;
    harness.emitEvent("core:config:changed", {
        event: { keys: ["left_panel_open"], scope: { kind: "module", name: "app" } },
    });
    await flushMicrotasks();
    assert.equal(vaultListCalls, listCallsBeforeConfig);

    // Reopen Window 1 via restoredState restores "notes".
    win1.close();
    await flushMicrotasks();
    const restoredWin = harness.mountWindow({ restoredState: capturedClose, windowId: "win-1-restored" });
    await flushMicrotasks(12);
    assert.ok(restoredWin.getPaneRoot().querySelector('[data-sf-entry-path="notes/logo.png"]'));

    handle.dispose();
});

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
        version: "0.1.0",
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
    assert.equal(doc1.querySelector(".sf-tabbar"), null);
    assert.equal(doc1.querySelector("[data-sf-split-gutter]"), null);
    assert.equal(doc2.querySelector(".sf-tabbar"), null);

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
    const switcherPill1 = first.documentObject.getElementById("tile-active-window-pill");
    assert.ok(switcherPill1, "Top bar Fast Switcher pill must exist");
    switcherPill1.click();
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
    second.documentObject.getElementById("tile-active-window-pill")?.click();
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
                    version: "0.1.0",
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
        async pluginResolveSystemFileOpen(callerPluginId, filePath, mimeType) {
            resolvedSystemOpens.push({ callerPluginId, filePath, mimeType });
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
    documentObject.getElementById("tile-active-window-pill")?.click();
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
