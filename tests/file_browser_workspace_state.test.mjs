// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { electCommandOwner } from "../ui/file_browser_commands.js";
import { createFileExplorerController } from "../ui/file_browser_controller.js";
import { createPaneLoader } from "../ui/file_browser_loader.js";
import {
    createExplorerLocation,
    getExplorerViewState,
    PLUGIN_ID,
    WINDOW_SLOT_ID,
    WINDOW_TYPE_ID,
} from "../ui/file_browser_model.js";
import {
    applyLegacySessionRestore,
    computeAddedHiddenPlaces,
    computeAddedPinnedPaths,
    computeToggledPinnedPaths,
} from "../ui/file_browser_session.js";
import { mountStandaloneSettingsSurface as directMountSettings } from "../ui/file_browser_settings_surface.js";
import { isRelevantConfigChange, resolveVaultTransition } from "../ui/file_browser_shell_events.js";
import { mountStandaloneSettingsSurface, syncWindowShellHeader } from "../ui/file_browser_shell_surfaces.js";
import { createInitialExplorerState } from "../ui/file_browser_state.js";
import { navigateLocation } from "../ui/file_browser_workspace.js";
import {
    captureExplorerWorkspaceState,
    captureSingleWindowCloseState,
    EXPLORER_WORKSPACE_STATE_VERSION,
    hasHostWorkspaceStateApi,
    MAX_SERIALIZED_STATE_BYTES,
    registerExplorerWorkspaceStateProvider,
    resetExplorerWorkspaceState,
    restoreExplorerWorkspaceState,
    sanitizeSerializedWindowSnapshot,
} from "../ui/file_browser_workspace_state.js";
import { createVaultFallbackAdapter } from "../ui/fs_adapter_vault.js";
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
        state: { viewMode: "list" },
        version: 1,
    });

    const captured = captureExplorerWorkspaceState(state);
    assert.equal(captured.mode, "vault");
    assert.equal(captured.windows["win-1"].location.data.path, "notes");
    assert.deepEqual(captured.windows["win-1"].state, { viewMode: "grid" });
    assert.equal(captured.windows["win-2"].location.data.path, "assets");
    assert.deepEqual(captured.windows["win-2"].state, { viewMode: "list" });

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
                    state: { viewMode: "grid" },
                    version: 1,
                },
            },
        },
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    };

    const ok = await restoreExplorerWorkspaceState(runtime, adapter, savedV2);
    assert.equal(ok, true);
    assert.equal(state.navigation.location.data.path, "assets");
    assert.equal(getExplorerViewState(state.navigation).viewMode, "grid");
    assert.equal(state.navigation.history.length, 2, "vault root '' and 'assets' survive; 'deleted-dir' pruned");
    assert.equal(statCalls.filter((item) => item === "assets").length, 1, "directory probes must be deduplicated");
    assert.equal(state.dirtyWhileInactive, true);
    assert.equal(refreshedAll, 0);

    // Legacy persisted "columns" per-window viewMode hydrates cleanly to null (inheriting default viewMode).
    const legacyColumnsSaved = {
        data: {
            defaultWindow: savedV2.data.defaultWindow,
            mode: "vault",
            windows: {
                "win-2": {
                    ...savedV2.data.windows["win-2"],
                    state: { viewMode: "columns" },
                },
            },
        },
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    };
    assert.equal(await restoreExplorerWorkspaceState(runtime, adapter, legacyColumnsSaved), true);
    assert.equal(
        getExplorerViewState(state.navigation).viewMode,
        null,
        "legacy persisted columns viewMode must clear to null"
    );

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

test("session hidden_places and pinned_paths enforce strict mode-compatible validation", () => {
    const sysState = createInitialExplorerState(STRATOMICON_UI);
    sysState.capabilities = {
        ...sysState.capabilities,
        homeLabel: "~",
        homePath: "/home/stefan",
        mode: "system",
    };
    const overLimitSystem = `/${"a".repeat(512)}`;
    const unsafeSystemInputs = [
        "",
        "   ",
        " /home/stefan/Music ",
        "~",
        "~/Documents",
        "~\\Downloads",
        "/home/stefan/../etc",
        "/home/stefan/\u202eMusic",
        "/home/stefan/\x00bad",
        "notes/vault-only",
        overLimitSystem,
    ];
    for (const candidate of unsafeSystemInputs) {
        assert.equal(
            computeAddedHiddenPlaces(sysState, candidate),
            null,
            `computeAddedHiddenPlaces(system) must reject ${JSON.stringify(candidate)}`
        );
        assert.equal(
            computeAddedPinnedPaths(sysState, [candidate]),
            null,
            `computeAddedPinnedPaths(system) must reject ${JSON.stringify(candidate)}`
        );
        assert.equal(
            computeToggledPinnedPaths(sysState, candidate),
            null,
            `computeToggledPinnedPaths(system) must reject ${JSON.stringify(candidate)}`
        );
    }

    assert.deepEqual(computeAddedHiddenPlaces(sysState, "/home/stefan/Music"), ["/home/stefan/Music"]);
    assert.deepEqual(computeAddedHiddenPlaces(sysState, "/"), ["/"]);
    assert.deepEqual(computeAddedHiddenPlaces(sysState, "C:\\Users\\Stefan\\Music"), ["C:\\Users\\Stefan\\Music"]);
    assert.deepEqual(
        computeAddedPinnedPaths(sysState, ["~/Documents", "/home/stefan/Work", "notes/sub", "C:\\Projects"]),
        ["/home/stefan/Work", "C:\\Projects"]
    );
    assert.deepEqual(computeToggledPinnedPaths(sysState, "/home/stefan/Work"), ["/home/stefan/Work"]);
    sysState.config.pinnedPaths = ["C:\\Projects"];
    assert.deepEqual(
        computeToggledPinnedPaths(sysState, "c:/projects"),
        [],
        "Windows drive case-folding unpin must still work for valid system path"
    );

    const vaultState = createInitialExplorerState(STRATOMICON_UI);
    vaultState.capabilities = {
        ...vaultState.capabilities,
        homeLabel: "Vault",
        homePath: "",
        mode: "vault",
    };
    const unsafeVaultInputs = [
        "",
        "   ",
        "../escape",
        ".stratomicon/config.nom",
        "/home/stefan/Music",
        "C:\\Users\\Stefan",
        "notes/\u202ehidden",
        "notes/\x07bell",
        "a".repeat(257),
    ];
    for (const candidate of unsafeVaultInputs) {
        assert.equal(
            computeAddedHiddenPlaces(vaultState, candidate),
            null,
            `computeAddedHiddenPlaces(vault) must reject ${JSON.stringify(candidate)}`
        );
        assert.equal(
            computeAddedPinnedPaths(vaultState, [candidate]),
            null,
            `computeAddedPinnedPaths(vault) must reject ${JSON.stringify(candidate)}`
        );
        assert.equal(
            computeToggledPinnedPaths(vaultState, candidate),
            null,
            `computeToggledPinnedPaths(vault) must reject ${JSON.stringify(candidate)}`
        );
    }
    assert.deepEqual(computeAddedHiddenPlaces(vaultState, "archive"), ["archive"]);
    assert.deepEqual(computeAddedPinnedPaths(vaultState, ["/etc", "projects/2026"]), ["projects/2026"]);
    assert.deepEqual(computeToggledPinnedPaths(vaultState, "projects/2026"), ["projects/2026"]);
});

test("applyLegacySessionRestore aborts without clobbering on concurrent navigation or vault switch", async () => {
    const createLegacyRuntime = () => {
        const state = createInitialExplorerState(STRATOMICON_UI);
        state.capabilities = {
            ...state.capabilities,
            homeLabel: "Vault",
            homePath: "",
            mode: "vault",
        };
        state.config.restoreSession = true;
        state.config.sessionPath = "saved-dir";
        const homeLocation = createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault");
        state.navigation.defaultLocation = homeLocation;
        const abortController = new AbortController();
        return {
            homeLocation,
            runtime: {
                lifecycleSignal: abortController.signal,
                loader: /** @type {any} */ ({}),
                notifyStatus() {},
                async persistOption() {},
                renderChromeOnly() {},
                state,
                syncSelectionView() {},
            },
            state,
        };
    };

    // 1. Concurrent user navigation bumps state.sessionRestoreEpoch while verifyDirectoryExists is pending.
    {
        const { homeLocation, runtime, state } = createLegacyRuntime();
        let releaseStat = () => {};
        const adapter = /** @type {any} */ ({
            async statPath() {
                await new Promise((resolve) => {
                    releaseStat = resolve;
                });
                return { isDir: true };
            },
        });
        const pending = applyLegacySessionRestore(runtime, adapter, homeLocation);
        await flushMicrotasks(2);
        navigateLocation(
            state.navigation,
            createExplorerLocation({ kind: "directory", path: "user-picked" }, "Vault")
        );
        state.sessionRestoreEpoch += 1;
        releaseStat();
        const applied = await pending;
        assert.equal(applied, false, "superseded legacy restore must return false");
        assert.equal(
            state.navigation.location.data.path,
            "user-picked",
            "concurrent user navigation must not be clobbered by stale legacy restore"
        );
        assert.equal(state.sessionRestoreApplied, false);
    }

    // 2. Concurrent vault switch bumps state.historyEpoch while verifyDirectoryExists is pending.
    {
        const { homeLocation, runtime, state } = createLegacyRuntime();
        let releaseStat = () => {};
        const adapter = /** @type {any} */ ({
            async statPath() {
                await new Promise((resolve) => {
                    releaseStat = resolve;
                });
                return { isDir: true };
            },
        });
        const pending = applyLegacySessionRestore(runtime, adapter, homeLocation);
        await flushMicrotasks(2);
        navigateLocation(
            state.navigation,
            createExplorerLocation({ kind: "directory", path: "new-vault-root" }, "Vault"),
            { replaceHistory: true }
        );
        state.historyEpoch += 1;
        releaseStat();
        const applied = await pending;
        assert.equal(applied, false, "vault-switched legacy restore must return false");
        assert.equal(
            state.navigation.location.data.path,
            "new-vault-root",
            "concurrent vault switch must not be clobbered by stale legacy restore"
        );
        assert.equal(state.sessionRestoreApplied, false);
    }

    // 3. Uncontended legacy restore succeeds cleanly.
    {
        const { homeLocation, runtime, state } = createLegacyRuntime();
        const adapter = /** @type {any} */ ({
            async statPath(targetPath) {
                return targetPath === "saved-dir" ? { isDir: true } : null;
            },
        });
        const applied = await applyLegacySessionRestore(runtime, adapter, homeLocation);
        assert.equal(applied, true);
        assert.equal(state.navigation.location.data.path, "saved-dir");
        assert.equal(state.sessionRestoreApplied, true);
    }
});

test("sanitizeSerializedWindowSnapshot strictly projects keys, strips __proto__, validates mode paths, and bounds history", async () => {
    // 1. JSON.parse payload with own "__proto__", extra arbitrary keys, transient state, and >64 history entries.
    const longHistory = Array.from({ length: 80 }, (_unused, index) => ({
        data: { path: `dir-${index}` },
        icon: null,
        key: `dir-${index}`,
        kind: "directory",
        title: `dir-${index}`,
        tooltip: `dir-${index}`,
    }));
    const poisonedJson = JSON.stringify({
        __proto__: { polluted: true },
        arbitrarySecret: "drop-me",
        history: longHistory,
        historyIndex: 75,
        location: {
            __proto__: { locPolluted: true },
            data: { __proto__: { dataPolluted: true }, extraData: 123, path: "dir-75" },
            extraLoc: "drop-me",
            icon: null,
            key: "dir-75",
            kind: "directory",
            title: "dir-75\u0007\u202e",
            tooltip: "dir-75",
        },
        state: {
            __proto__: { statePolluted: true },
            expandedDirs: ["dir-1"],
            searchQuery: "secret-search",
            viewMode: "grid",
        },
        version: 1,
    });
    const parsedPoison = JSON.parse(poisonedJson);
    const cleanVault = sanitizeSerializedWindowSnapshot(parsedPoison, "vault");
    assert.ok(cleanVault !== null, "valid vault snapshot must sanitize cleanly");
    assert.equal(cleanVault.version, 1);
    assert.deepEqual(Object.keys(cleanVault).sort(), ["history", "historyIndex", "location", "state", "version"]);
    assert.equal(Object.hasOwn(cleanVault, "__proto__"), false);
    assert.equal(Object.hasOwn(cleanVault, "arbitrarySecret"), false);
    assert.equal(Object.hasOwn(cleanVault.location, "__proto__"), false);
    assert.equal(Object.hasOwn(cleanVault.location, "extraLoc"), false);
    assert.equal(Object.hasOwn(cleanVault.location.data, "__proto__"), false);
    assert.deepEqual(Object.keys(cleanVault.location.data), ["path"]);
    assert.equal(cleanVault.location.data.path, "dir-75");
    assert.equal(cleanVault.location.title, "dir-75", "control and BiDi chars must be stripped from title");
    assert.equal(Object.hasOwn(cleanVault.state, "__proto__"), false);
    assert.deepEqual(cleanVault.state, { viewMode: "grid" });
    assert.equal(cleanVault.history.length, 64, "history must be bounded to <= 64 entries");
    assert.equal(cleanVault.history[cleanVault.historyIndex].data.path, "dir-75");

    // 2. Empty or all-invalid history falls back to non-empty [location] with historyIndex 0.
    const emptyHist = sanitizeSerializedWindowSnapshot(
        {
            history: [],
            historyIndex: 5,
            location: createExplorerLocation({ kind: "directory", path: "" }, "Vault"),
            state: { viewMode: "columns" },
            version: 1,
        },
        "vault"
    );
    assert.ok(emptyHist !== null, "vault root '' must be valid in vault mode");
    assert.equal(emptyHist.history.length, 1);
    assert.equal(emptyHist.historyIndex, 0);
    assert.equal(emptyHist.location.data.path, "");
    assert.deepEqual(emptyHist.state, {});

    // 3. Rejects mode-incompatible paths, traversal, unexpanded tilde in system mode, empty system path, and bad versions.
    const invalidCases = [
        { mode: "system", raw: { history: [], historyIndex: 0, location: { data: { path: "" }, kind: "directory" }, state: {}, version: 1 } },
        { mode: "system", raw: { history: [], historyIndex: 0, location: { data: { path: "~/Documents" }, kind: "directory" }, state: {}, version: 1 } },
        { mode: "system", raw: { history: [], historyIndex: 0, location: { data: { path: "notes" }, kind: "directory" }, state: {}, version: 1 } },
        { mode: "system", raw: { history: [], historyIndex: 0, location: { data: { path: "/home/stefan/../etc" }, kind: "directory" }, state: {}, version: 1 } },
        { mode: "vault", raw: { history: [], historyIndex: 0, location: { data: { path: "/home/stefan" }, kind: "directory" }, state: {}, version: 1 } },
        { mode: "vault", raw: { history: [], historyIndex: 0, location: { data: { path: "../escape" }, kind: "directory" }, state: {}, version: 1 } },
        { mode: "vault", raw: { history: [], historyIndex: 0, location: { data: { path: "notes" }, kind: "directory" }, state: {}, version: 2 } },
        { mode: "vault", raw: { history: [], historyIndex: 0, location: { kind: "evil" }, state: {}, version: 1 } },
    ];
    for (const item of invalidCases) {
        assert.equal(
            sanitizeSerializedWindowSnapshot(item.raw, /** @type {"system" | "vault"} */ (item.mode)),
            null,
            `must reject invalid snapshot for mode=${item.mode}`
        );
    }

    // 4. captureExplorerWorkspaceState & seedSiblingWindowStates sanitize sibling snapshots.
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.windowId = "win-own";
    state.capabilities.mode = "vault";
    state.navigation.defaultLocation = createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault");
    state.siblingWindowStates.set("win-poisoned", parsedPoison);
    state.siblingWindowStates.set(
        "win-cross-mode",
        /** @type {any} */ ({
            history: [createExplorerLocation({ kind: "directory", path: "/home/stefan" }, "Home")],
            historyIndex: 0,
            location: createExplorerLocation({ kind: "directory", path: "/home/stefan" }, "Home"),
            state: {},
            version: 1,
        })
    );
    const captured = captureExplorerWorkspaceState(state);
    assert.equal(Object.hasOwn(captured.windows, "win-cross-mode"), false, "cross-mode sibling must be dropped");
    assert.equal(Object.hasOwn(captured.windows, "win-poisoned"), true);
    assert.equal(Object.hasOwn(captured.windows["win-poisoned"], "__proto__"), false);
    assert.equal(Object.hasOwn(captured.windows["win-poisoned"], "arbitrarySecret"), false);
    assert.deepEqual(captured.windows["win-poisoned"].state, { viewMode: "grid" });

    // Restore seeds sanitized siblings only.
    const restoreState = createInitialExplorerState(STRATOMICON_UI);
    restoreState.windowId = "win-own";
    restoreState.capabilities.mode = "vault";
    restoreState.navigation.defaultLocation = createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault");
    const restoreRuntime = {
        clearSelection: STRATOMICON_UI.selection.clearSelection,
        isActiveOwner: () => false,
        lifecycleSignal: new AbortController().signal,
        loader: /** @type {any} */ ({ cancelPaneSearchJob() {}, async refreshAllPanes() {} }),
        renderChromeOnly() {},
        shell: /** @type {any} */ ({}),
        state: restoreState,
        syncShellHeader() {},
    };
    const restoreAdapter = /** @type {any} */ ({
        async statPath() {
            return { isDir: true };
        },
    });
    const seededResult = await restoreExplorerWorkspaceState(restoreRuntime, restoreAdapter, {
        data: {
            defaultWindow: createExplorerLocation({ kind: "directory", path: "" }, "Vault"),
            mode: "vault",
            windows: {
                "win-bad-sib": {
                    history: [],
                    historyIndex: 0,
                    location: { data: { path: "../evil" }, kind: "directory" },
                    state: {},
                    version: 1,
                },
                "win-good-sib": parsedPoison,
                "win-own": {
                    history: [createExplorerLocation({ kind: "directory", path: "" }, "Vault")],
                    historyIndex: 0,
                    location: createExplorerLocation({ kind: "directory", path: "" }, "Vault"),
                    state: {},
                    version: 1,
                },
            },
        },
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    });
    assert.equal(seededResult, true);
    assert.equal(restoreState.siblingWindowStates.has("win-bad-sib"), false);
    assert.equal(restoreState.siblingWindowStates.has("win-good-sib"), true);
    const seededSibling = restoreState.siblingWindowStates.get("win-good-sib");
    assert.equal(Object.hasOwn(seededSibling, "__proto__"), false);
    assert.equal(Object.hasOwn(seededSibling, "arbitrarySecret"), false);
    assert.equal(seededSibling.history.length, 64);
});

test("workspace state resets launchLocationApplied, guards close-undo autoRestore, nests restoringSession depth, and bounds history verification", async () => {
    // 1. resetExplorerWorkspaceState clears launchLocationApplied in both inactive-default and active paths.
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.windowId = "win-1";
    state.capabilities.mode = "vault";
    state.navigation.defaultLocation = createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault");
    let activeOwner = false;
    const refreshGates = [];
    const runtime = {
        clearSelection: STRATOMICON_UI.selection.clearSelection,
        isActiveOwner: () => activeOwner,
        lifecycleSignal: new AbortController().signal,
        loader: /** @type {any} */ ({
            cancelPaneSearchJob() {},
            async refreshAllPanes() {
                await new Promise((resolve) => {
                    refreshGates.push(resolve);
                });
            },
        }),
        renderChromeOnly() {},
        shell: /** @type {any} */ ({}),
        state,
        syncShellHeader() {},
    };
    state.launchLocationApplied = true;
    await resetExplorerWorkspaceState(runtime);
    assert.equal(
        state.launchLocationApplied,
        false,
        "resetExplorerWorkspaceState must reset launchLocationApplied even on inactive already-default early return"
    );

    // 2. registerExplorerWorkspaceStateProvider sets autoRestore based on launchLocationApplied and sessionRestoreApplied.
    let registeredProvider = null;
    const mockContext = /** @type {any} */ ({
        state: {
            isEnabled: () => true,
            markDirty() {},
            registerProvider(provider) {
                registeredProvider = provider;
                return () => {};
            },
        },
    });
    const okAdapter = /** @type {any} */ ({
        async statPath() {
            return { isDir: true };
        },
    });
    state.launchLocationApplied = false;
    state.sessionRestoreApplied = false;
    registerExplorerWorkspaceStateProvider(mockContext, runtime, okAdapter);
    assert.equal(registeredProvider.autoRestore, true);

    state.launchLocationApplied = true;
    registerExplorerWorkspaceStateProvider(mockContext, runtime, okAdapter);
    assert.equal(registeredProvider.autoRestore, false, "launchLocationApplied must suppress autoRestore");

    state.launchLocationApplied = false;
    state.sessionRestoreApplied = true;
    registerExplorerWorkspaceStateProvider(mockContext, runtime, okAdapter);
    assert.equal(
        registeredProvider.autoRestore,
        false,
        "close-undo sessionRestoreApplied must suppress immediate autoRestore"
    );

    // 2b. End-to-end close-undo restoredState must NOT be clobbered by host autoRestore on registerProvider.
    let autoRestoreInvoked = 0;
    const closeUndoHarness = createMockPluginContext({
        files: [
            { documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "notes/a.nom", sizeBytes: 10 },
            { documentId: "d2", fileName: "b.nom", isNom: true, relativePath: "assets/b.nom", sizeBytes: 10 },
        ],
        folders: ["notes", "assets"],
        state: {
            async clear() {
                return true;
            },
            isEnabled: () => true,
            async load() {
                return null;
            },
            markDirty() {},
            registerProvider(provider) {
                if (provider.autoRestore) {
                    autoRestoreInvoked += 1;
                    void provider.restore({
                        data: {
                            defaultWindow: {
                                history: [createExplorerLocation({ kind: "directory", path: "assets" }, "Vault")],
                                historyIndex: 0,
                                location: createExplorerLocation({ kind: "directory", path: "assets" }, "Vault"),
                                state: {},
                                version: 1,
                            },
                            mode: "vault",
                            windows: {
                                "win-undo": {
                                    history: [createExplorerLocation({ kind: "directory", path: "assets" }, "Vault")],
                                    historyIndex: 0,
                                    location: createExplorerLocation({ kind: "directory", path: "assets" }, "Vault"),
                                    state: {},
                                    version: 1,
                                },
                            },
                        },
                        version: EXPLORER_WORKSPACE_STATE_VERSION,
                    });
                }
                return () => {};
            },
            async runRestore() {
                return false;
            },
            async save() {
                return true;
            },
        },
        vaultPath: "/vault-close-undo",
    });
    const closeUndoHandle = await activate(closeUndoHarness.context);
    const closeUndoWin = closeUndoHarness.mountWindow({
        restoredState: {
            mode: "vault",
            window: {
                history: [createExplorerLocation({ kind: "directory", path: "notes" }, "Vault")],
                historyIndex: 0,
                location: createExplorerLocation({ kind: "directory", path: "notes" }, "Vault"),
                state: {},
                version: 1,
            },
        },
        windowId: "win-undo",
    });
    await flushMicrotasks(12);
    assert.equal(autoRestoreInvoked, 0, "close-undo window must register provider with autoRestore=false");
    assert.equal(
        closeUndoWin.getPaneRoot().querySelector('[data-sf-entry-path="notes/a.nom"]') !== null,
        true,
        "close-undo restored directory 'notes' must stay active"
    );
    closeUndoHandle.dispose();

    // 3. Nested restoringSession depth counter keeps restoringSession=true until ALL overlapping operations finish.
    activeOwner = true;
    state.launchLocationApplied = false;
    state.sessionRestoreApplied = false;
    const restorePromise = restoreExplorerWorkspaceState(runtime, okAdapter, {
        data: {
            mode: "vault",
            window: {
                history: [createExplorerLocation({ kind: "directory", path: "notes" }, "Vault")],
                historyIndex: 0,
                location: createExplorerLocation({ kind: "directory", path: "notes" }, "Vault"),
                state: {},
                version: 1,
            },
        },
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    });
    await flushMicrotasks(4);
    assert.equal(state.restoringSession, true);
    assert.equal(refreshGates.length, 1);

    const resetPromise = resetExplorerWorkspaceState(runtime);
    await flushMicrotasks(4);
    assert.equal(state.restoringSession, true);
    assert.equal(refreshGates.length, 2);

    // Finish the first operation while the second is still awaiting refreshAllPanes.
    refreshGates[0]();
    await restorePromise;
    assert.equal(
        state.restoringSession,
        true,
        "first finally must not clear restoringSession while overlapping reset is still active"
    );

    refreshGates[1]();
    await resetPromise;
    assert.equal(state.restoringSession, false, "restoringSession must clear once depth returns to 0");
    assert.equal(state.launchLocationApplied, false);

    // 4. Bounded history verification (<= 64 history entries) + legacy v1 tab location inference.
    const statCalls = [];
    const countingAdapter = /** @type {any} */ ({
        async statPath(targetPath) {
            statCalls.push(targetPath);
            return { isDir: true };
        },
    });
    activeOwner = false;
    const hugeHistory = Array.from({ length: 150 }, (_unused, index) =>
        createExplorerLocation({ kind: "directory", path: `folder-${index}` }, "Vault")
    );
    const boundedResult = await restoreExplorerWorkspaceState(runtime, countingAdapter, {
        data: {
            mode: "vault",
            window: {
                history: hugeHistory,
                historyIndex: 149,
                location: hugeHistory[149],
                state: {},
                version: 1,
            },
        },
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    });
    assert.equal(boundedResult, true);
    assert.ok(
        statCalls.length <= 64,
        `expected <= 64 bounded directory verification probes, got ${statCalls.length}`
    );
    assert.equal(state.navigation.location.data.path, "folder-149");

    // Legacy v1 split tab lacking .location must infer active location from history[clampedHistoryIndex].
    statCalls.length = 0;
    const legacyHistory = Array.from({ length: 80 }, (_unused, index) =>
        createExplorerLocation({ kind: "directory", path: `v1-dir-${index}` }, "Vault")
    );
    const legacyV1NoLocation = {
        data: {
            mode: "vault",
            workspace: {
                focusedPaneId: "left",
                panes: {
                    left: {
                        activeTabIndex: 0,
                        tabs: [
                            {
                                history: legacyHistory,
                                historyIndex: 75,
                                state: { viewMode: "grid" },
                            },
                        ],
                    },
                },
                split: false,
                version: 1,
            },
        },
        version: 1,
    };
    const v1Result = await restoreExplorerWorkspaceState(runtime, countingAdapter, legacyV1NoLocation);
    assert.equal(v1Result, true, "legacy v1 tab lacking .location must verify and restore inferred location");
    assert.equal(state.navigation.location.data.path, "v1-dir-75");
    assert.equal(statCalls.includes("v1-dir-75"), true, "inferred v1 tab location must be probed");
    assert.ok(statCalls.length <= 64, `expected <= 64 probes for v1 tab, got ${statCalls.length}`);
});

test("createPaneLoader runs Places and Pane in parallel (coalescing Vault RPCs), syncs late Places chrome, and clears pending debounce timers", async () => {
    // 1. Vault mode coalesces refreshAllPanes() into a SINGLE listVaultFiles/listFolders snapshot RPC.
    let vaultFileCalls = 0;
    let vaultFolderCalls = 0;
    const vaultHarness = createMockPluginContext({
        files: [{ documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "docs/a.nom", sizeBytes: 10 }],
        folders: ["docs"],
        vaultPath: "/vault-coalesce",
    });
    vaultHarness.context.transport.listVaultFiles = async () => {
        vaultFileCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return [{ documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "docs/a.nom", sizeBytes: 10 }];
    };
    vaultHarness.context.transport.listFolders = async () => {
        vaultFolderCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return ["docs"];
    };
    const vaultAdapter = createVaultFallbackAdapter(vaultHarness.context);
    const vaultState = createInitialExplorerState(STRATOMICON_UI);
    vaultState.capabilities = await vaultAdapter.getCapabilities();
    let vaultPaneRenders = 0;
    const vaultLoader = createPaneLoader({
        adapter: vaultAdapter,
        getSelected: () => [],
        isActiveOwner: () => true,
        isInitialized: () => true,
        lifecycleSignal: new AbortController().signal,
        logWarning: () => {},
        notifyStatus: () => {},
        renderPaneOnly: () => {
            vaultPaneRenders += 1;
        },
        resolveViewMode: () => "list",
        state: vaultState,
        syncSelectionView: () => {},
    });
    await vaultLoader.refreshAllPanes();
    assert.equal(vaultFileCalls, 1, "parallel refreshAllPanes must coalesce Vault listVaultFiles into 1 RPC");
    assert.equal(vaultFolderCalls, 1, "parallel refreshAllPanes must coalesce Vault listFolders into 1 RPC");
    assert.equal(vaultPaneRenders, 1, "coalesced Vault refresh should render once");

    // 2. System mode launches listPlaces and listDirectory in parallel and syncs chrome/header when Places finishes after Pane renders.
    const sysState = createInitialExplorerState(STRATOMICON_UI);
    sysState.capabilities = {
        ...sysState.capabilities,
        canWatch: true,
        homeLabel: "Home",
        homePath: "/home/stefan",
        mode: "system",
    };
    navigateLocation(
        sysState.navigation,
        createExplorerLocation({ kind: "directory", path: "/home/stefan", title: "Home" }, "Home"),
        { replaceHistory: true }
    );
    let releasePlaces = () => {};
    let releaseListDir = () => {};
    let placesStarted = 0;
    let listDirStarted = 0;
    const renderEvents = [];
    const sysAdapter = /** @type {any} */ ({
        async cancelJob() {
            return false;
        },
        async listDirectory(dirPath) {
            listDirStarted += 1;
            await new Promise((resolve) => {
                releaseListDir = resolve;
            });
            return { entries: [], parentPath: "/", path: dirPath, truncated: false };
        },
        async listOpenWithApps() {
            return [];
        },
        async listPlaces() {
            placesStarted += 1;
            await new Promise((resolve) => {
                releasePlaces = resolve;
            });
            return [{ icon: "home", id: "home", kind: "home", label: "Stefan", path: "/home/stefan" }];
        },
        async unwatchDirectory() {},
        async watchDirectory() {
            return "watch-1";
        },
    });
    const sysLoader = createPaneLoader({
        adapter: sysAdapter,
        getSelected: () => [],
        isActiveOwner: () => true,
        isInitialized: () => true,
        lifecycleSignal: new AbortController().signal,
        logWarning: () => {},
        notifyStatus: () => {},
        renderPaneOnly: () => {
            renderEvents.push(sysState.places.length);
        },
        resolveViewMode: () => "list",
        state: sysState,
        syncSelectionView: () => {},
    });

    const parallelRefresh = sysLoader.refreshAllPanes();
    await flushMicrotasks(2);
    assert.equal(placesStarted, 1, "listPlaces must start immediately");
    assert.equal(listDirStarted, 1, "listDirectory must start in parallel without waiting for listPlaces");

    // Resolve listDirectory FIRST -> pane renders with 0 places.
    releaseListDir();
    await flushMicrotasks(4);
    assert.deepEqual(renderEvents, [0], "pane must render immediately when listDirectory finishes first");

    // Resolve listPlaces SECOND -> loader must sync chrome/header now that places updated after pane render.
    releasePlaces();
    await parallelRefresh;
    assert.deepEqual(renderEvents, [0, 1], "late listPlaces completion must trigger chrome/header sync");

    // 3. refreshPane clears pending fsRefreshTimerId so queued watch events do not abort an active navigation refresh.
    const timerState = createInitialExplorerState(STRATOMICON_UI);
    timerState.capabilities = {
        ...timerState.capabilities,
        canWatch: true,
        homeLabel: "Home",
        homePath: "/home/stefan",
        mode: "system",
    };
    timerState.pane.watchId = "watch-live";
    timerState.pane.watchedPath = "/home/stefan";
    let slowListCalls = 0;
    const timerAdapter = /** @type {any} */ ({
        async cancelJob() {
            return false;
        },
        async listDirectory(dirPath) {
            slowListCalls += 1;
            await new Promise((resolve) => setTimeout(resolve, 90));
            return { entries: [], parentPath: "/", path: dirPath, truncated: false };
        },
        async listOpenWithApps() {
            return [];
        },
        async listPlaces() {
            return [];
        },
        async unwatchDirectory() {},
        async watchDirectory() {
            return "watch-live";
        },
    });
    const timerLoader = createPaneLoader({
        adapter: timerAdapter,
        getSelected: () => [],
        isActiveOwner: () => true,
        isInitialized: () => true,
        lifecycleSignal: new AbortController().signal,
        logWarning: () => {},
        notifyStatus: () => {},
        renderPaneOnly: () => {},
        resolveViewMode: () => "list",
        state: timerState,
        syncSelectionView: () => {},
    });

    timerLoader.handleFsChangedEvent({ event: { watchId: "watch-live" } });
    assert.equal(timerState.pane.fsRefreshTimerId !== null, true, "watch event must queue fsRefreshTimerId");
    const navRefreshPromise = timerLoader.refreshPane();
    assert.equal(timerState.pane.fsRefreshTimerId, null, "refreshPane must clear pending fsRefreshTimerId immediately");
    const navOutcome = await navRefreshPromise;
    assert.equal(navOutcome, "ok", "queued fsRefreshTimerId must not fire mid-load and turn refreshPane into aborted");
    assert.equal(slowListCalls, 1, "only one listDirectory call should run");

    // 4. refreshAllPanes clears pending state.refreshTimerId so queued debounced refresh cannot abort active refresh.
    slowListCalls = 0;
    timerLoader.scheduleRefresh();
    assert.equal(timerState.refreshTimerId !== null, true, "scheduleRefresh must queue state.refreshTimerId");
    const allRefreshPromise = timerLoader.refreshAllPanes();
    assert.equal(timerState.refreshTimerId, null, "refreshAllPanes must clear pending state.refreshTimerId immediately");
    await allRefreshPromise;
    assert.equal(slowListCalls, 1, "queued refreshTimerId must not fire mid-load and re-run listDirectory");
});

test("multi-window Command Palette retains owner without churn on sibling close, reconciles silent closes via getOpenWindows, and guards async command dispatch", async () => {
    const harness = createMockPluginContext({
        enableHostState: true,
        files: [
            { documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "notes/a.nom", sizeBytes: 10 },
        ],
        folders: ["notes"],
        vaultPath: "/vault-cmd",
    });

    let registerCommandCalls = 0;
    let disposeCommandCalls = 0;
    const origRegisterCommand = harness.context.shell.registerCommand;
    harness.context.shell.registerCommand = (spec) => {
        registerCommandCalls += 1;
        const dispose = origRegisterCommand(spec);
        return () => {
            disposeCommandCalls += 1;
            dispose();
        };
    };

    const emittedEvents = [];
    const origEmit = harness.context.shell.emit;
    harness.context.shell.emit = (eventName, payload) => {
        emittedEvents.push({ eventName, payload });
        return origEmit(eventName, payload);
    };

    const handle = await activate(harness.context);

    // 1. Mounting Window 1 emits window-state-request ONLY once (post-initialize), not redundantly pre-init.
    const win1 = harness.mountWindow({ windowId: "win-1" });
    await flushMicrotasks(12);
    const stateRequestsWin1 = emittedEvents.filter(
        (item) => item.eventName === `${PLUGIN_ID}:window-state-request` && item.payload?.requesterWindowId === "win-1"
    );
    assert.equal(stateRequestsWin1.length, 1, "window mount must emit window-state-request only once post-initialize");
    const commandsAfterWin1 = harness.registered.commands.length;
    assert.equal(commandsAfterWin1, 6, "Window 1 must register all 6 Command Palette commands");
    const regCallsAfterWin1 = registerCommandCalls;

    // 2. Mounting Window 2 and Window 3 must NOT register duplicate commands while Window 1 owns them.
    const win2 = harness.mountWindow({ windowId: "win-2" });
    const win3 = harness.mountWindow({ windowId: "win-3" });
    await flushMicrotasks(12);
    assert.equal(harness.registered.commands.length, 6, "sibling windows must not register duplicate commands");
    assert.equal(registerCommandCalls, regCallsAfterWin1, "non-elected sibling windows must not invoke registerCommand");

    // 3. Closing non-owner Window 3 must NOT tear down or re-register Window 1's commands.
    const regCallsBeforeClose3 = registerCommandCalls;
    const disposeCallsBeforeClose3 = disposeCommandCalls;
    win3.close();
    await flushMicrotasks(12);
    assert.equal(disposeCommandCalls, disposeCallsBeforeClose3, "closing a non-owner sibling must not dispose owner commands");
    assert.equal(registerCommandCalls, regCallsBeforeClose3, "closing a non-owner sibling must not re-register owner commands");
    assert.equal(harness.registered.commands.length, 6);

    // 4. onCaptureCloseState emits window-closed while the bridge is still alive before teardown.
    const closedEventsBeforeCapture = emittedEvents.filter(
        (item) => item.eventName === `${PLUGIN_ID}:window-closed` && item.payload?.windowId === "win-2"
    ).length;
    win2.captureCloseState();
    const closedEventsAfterCapture = emittedEvents.filter(
        (item) => item.eventName === `${PLUGIN_ID}:window-closed` && item.payload?.windowId === "win-2"
    ).length;
    assert.equal(
        closedEventsAfterCapture,
        closedEventsBeforeCapture + 1,
        "onCaptureCloseState must emit window-closed before bridge teardown"
    );

    // Re-register Window 2's snapshot via broadcast, then test command dispatch preferring getFocusedWindowId over hasFocus.
    const win4 = harness.mountWindow({ windowId: "win-4" });
    await flushMicrotasks(12);
    harness.context.documentObject.hasFocus = () => true;
    harness.focusWindow("win-4");
    const forwardedBefore = emittedEvents.filter((item) => item.eventName === `${PLUGIN_ID}:run-command`).length;
    const toggleHiddenCmd = harness.registered.commands.find((cmd) => cmd.id === "toggle-hidden");
    assert.ok(toggleHiddenCmd);
    toggleHiddenCmd.run();
    await flushMicrotasks(12);
    const forwardedAfter = emittedEvents.filter((item) => item.eventName === `${PLUGIN_ID}:run-command`);
    assert.equal(
        forwardedAfter.length,
        forwardedBefore + 1,
        "dispatchMultiWindowCommand must prefer shell.getFocusedWindowId over documentObject.hasFocus"
    );
    assert.equal(forwardedAfter.at(-1)?.payload?.targetWindowId, "win-4");

    // 5. Async getFocusedWindowId resolution/rejection after owner unmount must NOT execute or forward.
    let releaseFocusedId = () => {};
    let rejectFocusedId = () => {};
    const origGetFocused = harness.context.shell.getFocusedWindowId;
    harness.context.shell.getFocusedWindowId = () =>
        new Promise((resolve, reject) => {
            releaseFocusedId = resolve;
            rejectFocusedId = reject;
        });
    const spawnedBeforeUnmountedRun = harness.spawnedWindows.length;
    const openShortcutsCmd = harness.registered.commands.find((cmd) => cmd.id === "open-shortcuts");
    openShortcutsCmd.run();
    // Unmount Window 1 while getFocusedWindowId is still pending -> Window 2 must become elected owner!
    win1.close();
    rejectFocusedId(new Error("Host closed"));
    await flushMicrotasks(12);
    assert.equal(
        harness.context.documentObject.body.querySelector(".skit-modal-backdrop") === null,
        true,
        "unmounted owner must not open shortcuts modal when getFocusedWindowId rejects after close"
    );
    assert.equal(harness.spawnedWindows.length, spawnedBeforeUnmountedRun);

    // Window 2 (lexicographically smallest of [win-2, win-4]) must now own all 6 commands.
    harness.context.shell.getFocusedWindowId = origGetFocused;
    await flushMicrotasks(12);
    assert.equal(harness.registered.commands.length, 6, "surviving elected window win-2 must claim Command Palette ownership");

    // 6. Silent owner disappearance without window-closed event is reconciled via getOpenWindows on visibilitychange/focus.
    const origGetOpenWindows = harness.context.shell.getOpenWindows;
    harness.context.shell.emit = (eventName, payload) => {
        if (eventName === `${PLUGIN_ID}:window-closed`) {
            return;
        }
        return origEmit(eventName, payload);
    };
    win2.close();
    await flushMicrotasks(8);
    assert.equal(harness.registered.commands.length, 0, "closing win-2 silently leaves 0 commands until reconciliation");
    harness.context.documentObject.visibilityState = "visible";
    harness.context.documentObject.dispatchEvent({ type: "visibilitychange" });
    await flushMicrotasks(12);
    assert.equal(
        harness.registered.commands.length,
        6,
        "visibilitychange reconciliation via getOpenWindows must elect surviving win-4 after silent owner close"
    );
    const providerAfterSilentClose = harness.getRegisteredStateProvider();
    const capturedAfterPrune = providerAfterSilentClose?.capture?.();
    assert.equal(
        Object.hasOwn(capturedAfterPrune?.windows ?? {}, "win-2"),
        false,
        "getOpenWindows reconciliation must prune dead window IDs from siblingWindowStates"
    );
    harness.context.shell.getOpenWindows = origGetOpenWindows;

    handle.dispose();
});

test("syncWindowShellHeader reverts cached fields on RPC rejection without clobbering newer writes", async () => {
    const state = createInitialExplorerState(STRATOMICON_UI, "win-hdr");
    state.initialized = true;
    state.capabilities.mode = "vault";
    state.navigation.location = createExplorerLocation({ kind: "directory", path: "notes", title: "notes" }, "Vault");

    let failActions = true;
    let failTitle = true;
    let failSubtitle = true;
    let failBadge = true;
    let titleCalls = 0;
    let actionsCalls = 0;
    let subtitleCalls = 0;
    let badgeCalls = 0;
    /** @type {Array<{ reject: (err: Error) => void, resolve: () => void, title: string }>} */
    const deferredTitleCalls = [];

    const windowShell = /** @type {any} */ ({
        setHeaderActions() {
            actionsCalls += 1;
            if (failActions) {
                return Promise.reject(new Error("rate limited"));
            }
            return Promise.resolve();
        },
        setHeaderBadge() {
            badgeCalls += 1;
            if (failBadge) {
                return Promise.reject(new Error("rate limited"));
            }
            return Promise.resolve();
        },
        setSubtitle() {
            subtitleCalls += 1;
            if (failSubtitle) {
                return Promise.reject(new Error("rate limited"));
            }
            return Promise.resolve();
        },
        setTitle(nextTitle) {
            titleCalls += 1;
            if (failTitle) {
                return Promise.reject(new Error("rate limited"));
            }
            let resolve = () => {};
            let reject = () => {};
            const promise = new Promise((res, rej) => {
                resolve = res;
                reject = rej;
            });
            deferredTitleCalls.push({ reject, resolve, title: nextTitle });
            return promise;
        },
    });
    state.windowShell = windowShell;
    state.windowSurfaceRefs = /** @type {any} */ ({
        headerActionsBound: false,
        headerMetaSynced: false,
        lastHeaderBadge: null,
        lastHeaderSubtitle: null,
        lastHeaderTitle: "",
    });
    const controller = /** @type {any} */ ({
        actions: { openNewWindow() {}, openShortcutsModal() {} },
    });

    // 1. Rejected RPCs revert cached header flags so the next sync retries cleanly.
    syncWindowShellHeader(state, controller);
    await flushMicrotasks(4);
    assert.equal(state.windowSurfaceRefs.headerActionsBound, false, "failed setHeaderActions must revert headerActionsBound");
    assert.equal(state.windowSurfaceRefs.headerMetaSynced, false, "failed header meta RPCs must revert headerMetaSynced");
    assert.equal(state.windowSurfaceRefs.lastHeaderTitle, "", "failed setTitle must revert lastHeaderTitle");

    failActions = false;
    failTitle = false;
    failSubtitle = false;
    failBadge = false;
    syncWindowShellHeader(state, controller);
    assert.equal(actionsCalls, 2, "next sync must retry setHeaderActions");
    assert.equal(titleCalls, 2, "next sync must retry setTitle");
    assert.equal(subtitleCalls, 2, "next sync must retry setSubtitle");
    assert.equal(badgeCalls, 2, "next sync must retry setHeaderBadge");

    // 2. Older setTitle rejection must NOT revert a newer setTitle value.
    state.navigation.location = createExplorerLocation({ kind: "directory", path: "assets", title: "assets" }, "Vault");
    syncWindowShellHeader(state, controller);
    assert.equal(state.windowSurfaceRefs.lastHeaderTitle, "assets");
    deferredTitleCalls[0].reject(new Error("stale title failed"));
    deferredTitleCalls[1].resolve();
    await flushMicrotasks(4);
    assert.equal(
        state.windowSurfaceRefs.lastHeaderTitle,
        "assets",
        "stale title RPC rejection must not clobber newer title"
    );
    assert.equal(state.windowSurfaceRefs.headerMetaSynced, true);
});

test("electCommandOwner, settings surface re-export, and pre-init navigation guard preserve deterministic contracts", async () => {
    assert.equal(electCommandOwner("win-1", ["win-1", "win-2", "win-3"]), true);
    assert.equal(electCommandOwner("win-2", ["win-1", "win-2", "win-3"]), false);
    assert.equal(electCommandOwner("win-2", ["win-2", "win-3"]), true);
    assert.equal(electCommandOwner(null, ["win-1"]), true);
    assert.equal(
        mountStandaloneSettingsSurface === directMountSettings,
        true,
        "file_browser_shell_surfaces.js must explicitly re-export mountStandaloneSettingsSurface"
    );

    // Pre-init navigation must not mutate state.navigation before initialize() completes.
    const harness = createMockPluginContext({
        files: [{ documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "notes/a.nom", sizeBytes: 10 }],
        folders: ["notes"],
    });
    const state = createInitialExplorerState(STRATOMICON_UI, "win-preinit");
    const lifecycle = new AbortController();
    const overlays = STRATOMICON_UI.overlays.createOverlayService({
        documentObject: harness.context.documentObject,
        globalObject: harness.context.globalObject,
        shell: harness.context.shell,
    });
    const controller = createFileExplorerController({
        context: harness.context,
        documentObject: harness.context.documentObject,
        lifecycleSignal: lifecycle.signal,
        overlays,
        pluginId: PLUGIN_ID,
        renderAll: () => {},
        renderChromeOnly: () => {},
        state,
    });
    controller.actions.navigatePath("notes");
    await flushMicrotasks(4);
    assert.equal(state.navigation.location.data.path, "", "pre-init navigation must not mutate state.navigation");
    assert.equal(state.navigation.history.length, 1);
    assert.equal(typeof controller.refreshInspectorPreview, "function", "controller must expose refreshInspectorPreview");
    lifecycle.abort();
    overlays.dispose();
});

test("Step 5 command ownership releases commands before window-closed, preserves closedWindowId across focus races, and avoids stealing on Undo Close", async () => {
    const events = [];
    const activeCommands = new Set();
    const openWindowsList = [];
    let emitHandlers = new Map();

    const makeWindowHarness = (windowId, initialOpen) => {
        const harness = createMockPluginContext({
            files: [{ documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "a.nom", sizeBytes: 10 }],
            folders: [],
        });
        openWindowsList.push({ pluginId: PLUGIN_ID, windowId });
        harness.context.shell.getOpenWindows = async () => [...openWindowsList];
        harness.context.shell.registerCommand = (spec) => {
            events.push(`reg:${windowId}:${spec.id}`);
            if (activeCommands.has(spec.id)) {
                // Simulate external IframeSandbox: synchronously returns disposer while host drops duplicate!
                events.push(`dup-drop:${windowId}:${spec.id}`);
                return () => {
                    events.push(`noop-unreg:${windowId}:${spec.id}`);
                };
            }
            activeCommands.add(spec.id);
            return () => {
                events.push(`unreg:${windowId}:${spec.id}`);
                activeCommands.delete(spec.id);
            };
        };
        const origEmit = harness.context.shell.emit;
        harness.context.shell.emit = (topic, payload) => {
            events.push(`emit:${windowId}:${topic}`);
            for (const [subWinId, map] of emitHandlers.entries()) {
                if (subWinId === windowId) continue;
                const listeners = map.get(topic);
                if (listeners) {
                    for (const fn of [...listeners]) {
                        fn(payload);
                    }
                }
            }
            return origEmit(topic, payload);
        };
        const origOn = harness.context.shell.on;
        harness.context.shell.on = (topic, handler) => {
            if (!emitHandlers.has(windowId)) {
                emitHandlers.set(windowId, new Map());
            }
            const map = emitHandlers.get(windowId);
            if (!map.has(topic)) map.set(topic, new Set());
            map.get(topic).add(handler);
            const unsub = origOn(topic, handler);
            return () => {
                map.get(topic)?.delete(handler);
                unsub();
            };
        };
        if (initialOpen) {
            return harness;
        }
        return harness;
    };

    const h1 = makeWindowHarness("win-2", true);
    const mod = await import("../ui/stratomicon-files.js");
    const act1 = await mod.activate(h1.context);
    const w1 = h1.mountWindow({ windowId: "win-2" });
    await flushMicrotasks(8);
    assert.equal(activeCommands.size, 6, "first open window win-2 owns all 6 commands");

    // 1. Undo Close mounts lexicographically smaller win-1 while win-2 already owns commands:
    // win-1 must NOT attempt duplicate registration over active win-2.
    const h2 = makeWindowHarness("win-1", false);
    const act2 = await mod.activate(h2.context);
    const w2 = h2.mountWindow({ windowId: "win-1" });
    await flushMicrotasks(8);
    assert.equal(
        events.some((entry) => entry.startsWith("dup-drop:win-1:")),
        false,
        "newly mounted smaller window win-1 must not register duplicates while older win-2 is active"
    );

    // 2. Closing win-2 calls onCaptureCloseState BEFORE unmounting; win-2 must unregister its commands
    // BEFORE emitting window-closed, and focus arriving immediately on win-1 must preserve closedWindowId exclusion!
    const closeCapturePromise = Promise.resolve().then(() => {
        const captured = h1.captureCloseState("win-2");
        // Immediately fire focus on win-1 while win-2 is still listed in openWindowsList (race window)!
        h2.context.globalObject.dispatchEvent?.({ type: "focus" });
        return captured;
    });
    await closeCapturePromise;
    await flushMicrotasks(8);

    const firstUnregIdx = events.findIndex((entry) => entry.startsWith("unreg:win-2:"));
    const closeEmitIdx = events.findIndex((entry) => entry === "emit:win-2:stratomicon-files:window-closed");
    assert.ok(firstUnregIdx >= 0 && closeEmitIdx > firstUnregIdx, "win-2 must dispose commands before emitting window-closed");
    assert.equal(
        events.some((entry) => entry.startsWith("dup-drop:")),
        false,
        "surviving win-1 must claim freed commands cleanly with zero duplicate drops"
    );
    assert.equal(activeCommands.size, 6, "surviving win-1 must hold all 6 commands even across concurrent focus race");

    // Complete unmount of win-2 and clean up.
    const idx2 = openWindowsList.findIndex((item) => item.windowId === "win-2");
    if (idx2 >= 0) openWindowsList.splice(idx2, 1);
    h1.unmountWindow(w1.windowId);
    act1.dispose();
    h2.unmountWindow(w2.windowId);
    act2.dispose();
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
