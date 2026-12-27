// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
    createExplorerLocation,
    getExplorerTabState,
    PLUGIN_ID,
    WINDOW_SLOT_ID,
    WINDOW_TYPE_ID,
} from "../ui/file_browser_model.js";
import { isRelevantConfigChange, resolveVaultTransition } from "../ui/file_browser_shell_events.js";
import { createInitialExplorerState } from "../ui/file_browser_state.js";
import { getActiveTab, navigateTab, openSplit, openTab } from "../ui/file_browser_workspace.js";
import {
    captureExplorerWorkspaceState,
    clampSplitRatio,
    DEFAULT_SPLIT_RATIO,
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

test("clampSplitRatio and hasHostWorkspaceStateApi validate bounds and host API shape", () => {
    assert.equal(clampSplitRatio(undefined), DEFAULT_SPLIT_RATIO);
    assert.equal(clampSplitRatio(Number.NaN), DEFAULT_SPLIT_RATIO);
    assert.equal(clampSplitRatio(0.05), 0.2);
    assert.equal(clampSplitRatio(0.95), 0.8);
    assert.equal(clampSplitRatio(0.35791), 0.3579);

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

test("captureExplorerWorkspaceState strips transient state, preserves splitRatio safely, and compacts under 64 KiB", () => {
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.capabilities.mode = "vault";
    state.splitRatio = 0.35;
    state.workspace.defaultLocation = createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault");

    navigateTab(
        state.workspace,
        "left",
        createExplorerLocation({ kind: "directory", path: "notes", title: "notes" }, "Vault")
    );
    const leftTab = getActiveTab(state.workspace, "left");
    const leftTabState = getExplorerTabState(leftTab);
    leftTabState.viewMode = "grid";
    leftTabState.searchOpen = true;
    leftTabState.searchQuery = "ephemeral";
    leftTabState.expandedDirs.add("notes/sub");

    openSplit(
        state.workspace,
        createExplorerLocation({ kind: "directory", path: "assets", title: "assets" }, "Vault")
    );
    state.workspace.focusedPaneId = "right";

    const captured = captureExplorerWorkspaceState(state);
    assert.equal(captured.mode, "vault");
    assert.equal(captured.splitRatio, 0.35);
    assert.equal(captured.workspace.split, true);
    assert.equal(captured.workspace.focusedPaneId, "right");
    assert.deepEqual(captured.workspace.panes.left.tabs[0].state, { viewMode: "grid" });

    state.splitRatio = 0.62;
    const capturedResized = captureExplorerWorkspaceState(state);
    assert.equal(capturedResized.splitRatio, 0.62);

    // Oversized multi-tab + deep-history workspace must compact cleanly under MAX_SERIALIZED_STATE_BYTES.
    const hugeState = createInitialExplorerState(STRATOMICON_UI);
    hugeState.capabilities.mode = "system";
    hugeState.capabilities.homeLabel = "Home";
    hugeState.capabilities.homePath = "/home/stefan";
    const longSegment = "segment-unicode-äöü-".repeat(8);
    for (let tabIndex = 0; tabIndex < 24; tabIndex += 1) {
        if (tabIndex > 0) {
            openTab(
                hugeState.workspace,
                "left",
                createExplorerLocation({ kind: "directory", path: `/home/stefan/t${tabIndex}` }, "Home")
            );
        }
        for (let histIndex = 0; histIndex < 24; histIndex += 1) {
            navigateTab(
                hugeState.workspace,
                "left",
                createExplorerLocation(
                    { kind: "directory", path: `/home/stefan/${longSegment}/t${tabIndex}/h${histIndex}` },
                    "Home"
                )
            );
        }
    }
    const compacted = captureExplorerWorkspaceState(hugeState);
    const encodedBytes = Buffer.byteLength(JSON.stringify(compacted), "utf8");
    assert.ok(
        encodedBytes <= MAX_SERIALIZED_STATE_BYTES,
        `expected <= ${MAX_SERIALIZED_STATE_BYTES} bytes, got ${encodedBytes}`
    );
    assert.ok(compacted.workspace.panes.left.tabs.length >= 1);
});

test("restoreExplorerWorkspaceState reconciles paths, collapses empty split panes, and handles broken or superseded state", async () => {
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.capabilities = {
        ...state.capabilities,
        canRecents: true,
        canTrash: false,
        homeLabel: "Vault",
        homePath: "",
        mode: "vault",
    };
    state.workspace.defaultLocation = createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault");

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
    let releasedRight = 0;
    let refreshedAll = 0;
    let appliedSplitCount = 0;
    const runtime = {
        applySplitLayout() {
            appliedSplitCount += 1;
        },
        clearSelection: STRATOMICON_UI.selection.clearSelection,
        isActiveOwner: () => false,
        lifecycleSignal: abortController.signal,
        loader: {
            cancelPaneSearchJob() {},
            async refreshAllPanes() {
                refreshedAll += 1;
            },
            async releaseRightPaneResources() {
                releasedRight += 1;
            },
        },
        renderChromeOnly() {},
        shell: {},
        state,
        syncShellTabs() {},
    };

    // Wrong version or mismatched mode must return false.
    assert.equal(
        await restoreExplorerWorkspaceState(runtime, adapter, { data: { mode: "vault", workspace: {} }, version: 99 }),
        false
    );
    assert.equal(
        await restoreExplorerWorkspaceState(runtime, adapter, {
            data: {
                mode: "system",
                splitRatio: 0.4,
                workspace: {
                    focusedPaneId: "left",
                    panes: { left: { activeTabIndex: 0, tabs: [] }, right: { activeTabIndex: 0, tabs: [] } },
                    split: false,
                    version: 1,
                },
            },
            version: EXPLORER_WORKSPACE_STATE_VERSION,
        }),
        false
    );

    const saved = {
        data: {
            mode: "vault",
            splitRatio: 0.37,
            workspace: {
                focusedPaneId: "right",
                panes: {
                    left: {
                        activeTabIndex: 0,
                        tabs: [
                            {
                                history: [
                                    createExplorerLocation({ kind: "directory", path: "deleted-dir" }, "Vault"),
                                    createExplorerLocation({ kind: "directory", path: "" }, "Vault"),
                                    createExplorerLocation({ kind: "directory", path: "notes" }, "Vault"),
                                ],
                                historyIndex: 2,
                                location: createExplorerLocation({ kind: "directory", path: "notes" }, "Vault"),
                                state: { viewMode: "columns" },
                            },
                            {
                                history: [createExplorerLocation({ kind: "trash" }, "Vault")],
                                historyIndex: 0,
                                location: createExplorerLocation({ kind: "trash" }, "Vault"),
                                state: {},
                            },
                            {
                                history: [createExplorerLocation({ kind: "recents" }, "Vault")],
                                historyIndex: 0,
                                location: createExplorerLocation({ kind: "recents" }, "Vault"),
                                state: {},
                            },
                        ],
                    },
                    right: {
                        activeTabIndex: 0,
                        tabs: [
                            {
                                history: [createExplorerLocation({ kind: "directory", path: "deleted-only" }, "Vault")],
                                historyIndex: 0,
                                location: createExplorerLocation({ kind: "directory", path: "deleted-only" }, "Vault"),
                                state: {},
                            },
                        ],
                    },
                },
                split: true,
                version: 1,
            },
        },
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    };

    const ok = await restoreExplorerWorkspaceState(runtime, adapter, saved);
    assert.equal(ok, true);
    assert.equal(state.splitRatio, 0.37);
    assert.equal(state.workspace.split, false, "empty right pane after pruning deleted dir must collapse split");
    assert.equal(state.workspace.panes.left.tabs.length, 2, "trash tab pruned because canTrash is false");
    assert.equal(state.workspace.panes.left.tabs[0].location.data.path, "notes");
    assert.equal(getExplorerTabState(state.workspace.panes.left.tabs[0]).viewMode, "columns");
    assert.equal(state.workspace.panes.left.tabs[0].history.length, 2, "vault root '' and 'notes' survive; 'deleted-dir' pruned");
    assert.equal(state.workspace.panes.left.tabs[1].location.kind, "recents");
    assert.equal(statCalls.filter((item) => item === "notes").length, 1, "directory probes must be deduplicated");
    assert.equal(releasedRight, 1);
    assert.equal(state.dirtyWhileInactive, true);
    assert.equal(refreshedAll, 0);
    assert.equal(appliedSplitCount, 0);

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
    const pendingRestore = restoreExplorerWorkspaceState(runtime, slowAdapter, saved);
    await flushMicrotasks(2);
    state.sessionRestoreEpoch += 1;
    for (const release of releaseGates) {
        release();
    }
    assert.equal(await pendingRestore, undefined);

    // Empty left pane with surviving right pane must promote right pane to left and collapse split.
    const leftEmptySaved = {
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
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    };
    assert.equal(await restoreExplorerWorkspaceState(runtime, adapter, leftEmptySaved), true);
    assert.equal(state.workspace.split, false);
    assert.equal(state.workspace.focusedPaneId, "left");
    assert.equal(state.workspace.panes.left.tabs[0].location.data.path, "assets");
    assert.equal(getExplorerTabState(state.workspace.panes.left.tabs[0]).viewMode, "grid");

    // Reset restores single Home tab, unsplit, default ratio 0.5, and clears session flags.
    await resetExplorerWorkspaceState(runtime);
    assert.equal(state.workspace.split, false);
    assert.equal(state.splitRatio, DEFAULT_SPLIT_RATIO);
    assert.equal(state.workspace.panes.left.tabs.length, 1);
    assert.equal(state.workspace.panes.left.tabs[0].location.data.path, "");
    assert.equal(state.sessionRestoreApplied, false);
    assert.equal(state.startSplitApplied, false);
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

test("plugin lazily isolates Settings iframe from context.state and persists splitRatio, tabs, and close-state on window mount", async () => {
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
            return [
                { documentId: "doc-1", fileName: "readme.nom", isNom: true, relativePath: "notes/readme.nom", sizeBytes: 10 },
                { documentId: "doc-2", fileName: "logo.png", isNom: false, relativePath: "assets/logo.png", sizeBytes: 20 },
            ];
        },
        vaultPath: "/vault-a",
    });

    const handle = await activate(harness.context);
    await flushMicrotasks();

    // Mounting only Settings (isolated Settings iframe) must NOT register context.state provider!
    assert.equal(harness.getRegisteredStateProvider(), null, "activate() must not register context.state before window mount");
    const unmountSettings = harness.mountSettings();
    await flushMicrotasks();
    assert.equal(harness.getRegisteredStateProvider(), null, "Settings iframe must not register context.state provider");

    const legacyToggleBtn = harness.settingsHost.querySelector("[data-sf-settings-restore-session]");
    const sessionNote = harness.settingsHost.querySelector("[data-sf-settings-session-state]");
    assert.ok(sessionNote, "Settings card must render host session-state note");
    assert.equal(legacyToggleBtn.parentNode.hidden, true, "legacy restore_session toggle must be hidden under context.state");
    assert.equal(sessionNote.hidden, false);
    assert.match(sessionNote.textContent, /enabled for this vault/i);

    harness.setHostStateEnabled(false);
    assert.match(sessionNote.textContent, /disabled for this vault/i);
    harness.setHostStateEnabled(true);
    assert.match(sessionNote.textContent, /enabled for this vault/i);
    unmountSettings();

    // Mounting files-browser window initializes explorer runtime and registers context.state provider.
    const win = harness.mountWindow();
    await flushMicrotasks();

    const provider = harness.getRegisteredStateProvider();
    assert.ok(provider, "mounted files-browser window must register context.state provider");

    const dirtyBefore = harness.getHostStateDirtyCount();
    const notesRow = harness.getPaneRoot("left").querySelector('[data-sf-entry-path="notes"]');
    assert.ok(notesRow);
    notesRow.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.ok(harness.getHostStateDirtyCount() > dirtyBefore, "navigating directory must call context.state.markDirty()");
    assert.equal(harness.configStore.has("session_left_path"), false, "host-state mode must not write session paths to config.nom");

    // Open in-window vertical split and resize via split gutter keyboard ArrowLeft (0.5 -> 0.45).
    const splitButton = harness.getPaneRoot("left").querySelector('[data-sf-toggle-split="left"]');
    assert.ok(splitButton);
    splitButton.click();
    await flushMicrotasks();
    assert.ok(harness.getPaneRoot("right"), "split toggle must mount right pane inside window");

    const gutter = harness.getWindowContainer().querySelector('[data-sf-split-gutter="true"]');
    assert.ok(gutter && gutter.hidden === false, "split gutter must be visible when split");
    const dirtyBeforeRatio = harness.getHostStateDirtyCount();
    gutter.dispatchEvent({ key: "ArrowLeft", preventDefault() {}, type: "keydown" });
    assert.ok(harness.getHostStateDirtyCount() > dirtyBeforeRatio, "split gutter resize must mark state dirty");
    assert.equal(gutter.getAttribute("aria-valuenow"), "45");

    // Capture close state for Tile Shell Undo and verify round-trip snapshot.
    const capturedClose = win.captureCloseState();
    assert.equal(capturedClose.splitRatio, 0.45);
    assert.equal(capturedClose.workspace.split, true);

    // Same-vault startup core:vault:opened must NOT wipe navigated tabs.
    harness.emitEvent("core:vault:opened", { vaultPath: "/vault-a" });
    await flushMicrotasks();
    const leftActiveTab = harness.getPaneRoot("left").querySelector(".sf-tab-active");
    assert.equal(leftActiveTab?.textContent?.trim(), "notes");

    // Unrelated core:config:changed must NOT reload vault files.
    const listCallsBeforeConfig = vaultListCalls;
    harness.emitEvent("core:config:changed", {
        event: { keys: ["left_panel_open"], scope: { kind: "module", name: "app" } },
    });
    await flushMicrotasks();
    assert.equal(vaultListCalls, listCallsBeforeConfig, "unrelated module config change must not trigger full pane reload");

    // Switching to a different vault resets Vault-mode tabs back to root.
    harness.setVaultContext({ vaultEpoch: 2, vaultPath: "/vault-b" });
    harness.emitEvent("core:vault:opened", { vaultPath: "/vault-b" });
    await flushMicrotasks();
    assert.equal(harness.getPaneRoot("left").querySelector(".sf-tab-active")?.textContent?.trim(), "Vault");

    // Reopen window using captured close state (Tile Shell layout Undo) restores split + ratio + directory!
    win.close();
    await flushMicrotasks();
    harness.mountWindow({ restoredState: capturedClose });
    await flushMicrotasks(12);
    assert.ok(harness.getPaneRoot("right"), "restoredState must reopen vertical split");
    assert.equal(harness.getPaneRoot("left").querySelector(".sf-tab-active")?.textContent?.trim(), "notes");
    assert.equal(
        harness.getWindowContainer().querySelector('[data-sf-split-gutter="true"]').getAttribute("aria-valuenow"),
        "45"
    );

    handle.dispose();
});

test("real Stratomicon Tile Shell createShellHost runs stratomicon-files inside isolated plugin-bridge/1 iframe sandbox and persists context.state across restarts", async (t) => {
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

    const makePluginDescriptor = () => ({
        active: true,
        approvedHostPermissions: [],
        enabled: true,
        id: PLUGIN_ID,
        name: "Stratomicon files",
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
                title: "Stratomicon files",
                windowMode: "single",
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
                title: "Stratomicon files",
                windowMode: "single",
            },
        ],
        version: "0.1.0",
        wasmDeclared: false,
        wasmMode: "none",
    });

    const bootShell = async () => {
        const documentObject = createMockDocumentFromIndexHtml();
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
        const vaultFiles = [
            { documentId: "d1", fileName: "alpha.nom", isNom: true, relativePath: "docs/alpha.nom", sizeBytes: 12 },
            { documentId: "d2", fileName: "beta.nom", isNom: true, relativePath: "notes/beta.nom", sizeBytes: 24 },
        ];
        const vaultFolders = ["docs", "notes"];
        const baseTransport = createSkeletonTransport({
            async getConfigSection() {
                return {};
            },
            async listFolders() {
                return [...vaultFolders];
            },
            async listPlugins() {
                return [makePluginDescriptor()];
            },
            async listVaultFiles() {
                return [...vaultFiles];
            },
            async openVault(rawPath) {
                return {
                    entities: [],
                    files: [...vaultFiles],
                    folders: [...vaultFolders],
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
            importPluginModule: async () => pluginModule,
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

    // Session 1: spawn stratomicon-files window in real isolated iframe sandbox, navigate, split, resize, persist.
    const first = await bootShell();
    const spawned = first.shell.workspaceStore.spawnWindow(WINDOW_TYPE_ID);
    assert.ok(spawned, "stratomicon-files window type must be registered and spawnable in real Tile Shell");

    const windowFrame = await waitForCondition(() =>
        first.sandbox.frames.find((frame) => frame.surface === "window" && frame.pluginId === PLUGIN_ID)
    );
    assert.ok(windowFrame, "real Tile Shell must mount stratomicon-files inside an isolated window iframe");
    const frameDoc = windowFrame.frameDocument;

    const docsRow = await waitForCondition(() => frameDoc.querySelector('[data-sf-entry-path="docs"]'));
    assert.ok(docsRow, "docs folder must render inside isolated window iframe");
    docsRow.dispatchEvent({ bubbles: true, type: "dblclick" });
    await waitForCondition(() => frameDoc.querySelector('[data-sf-entry-path="docs/alpha.nom"]'));

    const splitBtn = frameDoc.querySelector('[data-sf-toggle-split="left"]');
    assert.ok(splitBtn, "in-window split button must exist");
    splitBtn.click();

    const rightPane = await waitForCondition(() => frameDoc.querySelector('[data-sf-pane="right"]'));
    assert.ok(rightPane, "in-window right split pane must mount");
    const rightUpBtn = await waitForCondition(() => rightPane.querySelector('[data-sf-nav-up="right"]'));
    assert.ok(rightUpBtn);
    rightUpBtn.click();
    const notesRow = await waitForCondition(() => rightPane.querySelector('[data-sf-entry-path="notes"]'));
    assert.ok(notesRow);
    notesRow.dispatchEvent({ bubbles: true, type: "dblclick" });
    await waitForCondition(() => rightPane.querySelector('[data-sf-entry-path="notes/beta.nom"]'));

    const gutter = frameDoc.querySelector('[data-sf-split-gutter="true"]');
    assert.ok(gutter);
    gutter.dispatchEvent({ key: "ArrowLeft", preventDefault() {}, type: "keydown" });
    gutter.dispatchEvent({ key: "ArrowLeft", preventDefault() {}, type: "keydown" });
    await waitForCondition(() => {
        const persisted = first.transport.workspaceStateByVault.get("/tmp/demo-vault")?.plugins?.[PLUGIN_ID];
        return persisted?.data?.splitRatio === 0.4 && persisted?.data?.workspace?.split === true;
    }, 120);
    first.syncBack();

    const persistedVault = sharedWorkspaceState.get("/tmp/demo-vault");
    assert.ok(persistedVault?.plugins?.[PLUGIN_ID], "Stratomicon workspace state must contain stratomicon-files entry");
    assert.equal(persistedVault.plugins[PLUGIN_ID].version, EXPLORER_WORKSPACE_STATE_VERSION);
    assert.equal(persistedVault.plugins[PLUGIN_ID].data.mode, "vault");
    assert.equal(persistedVault.plugins[PLUGIN_ID].data.splitRatio, 0.4);
    assert.equal(persistedVault.plugins[PLUGIN_ID].data.workspace.split, true);

    first.shell.dispose();
    first.sandbox.dispose();

    // Session 2: simulated restart restores Tile Window + isolated iframe + split panes + splitRatio 0.4.
    const second = await bootShell();
    const restoredFrame = await waitForCondition(() =>
        second.sandbox.frames.find((frame) => frame.surface === "window" && frame.pluginId === PLUGIN_ID)
    );
    assert.ok(restoredFrame, "Session 2 must restore stratomicon-files window iframe");
    const restoredDoc = restoredFrame.frameDocument;
    assert.ok(
        await waitForCondition(() => restoredDoc.querySelector('[data-sf-entry-path="docs/alpha.nom"]')),
        "left pane must restore 'docs'"
    );
    assert.ok(
        await waitForCondition(() => restoredDoc.querySelector('[data-sf-entry-path="notes/beta.nom"]')),
        "right pane must restore 'notes'"
    );
    assert.equal(
        restoredDoc.querySelector('[data-sf-split-gutter="true"]')?.getAttribute("aria-valuenow"),
        "40",
        "saved splitRatio 0.4 must restore onto in-window split gutter"
    );

    second.shell.dispose();
    second.sandbox.dispose();
});
