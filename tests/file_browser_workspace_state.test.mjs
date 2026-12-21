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
    VIEWPORT_ID,
} from "../ui/file_browser_model.js";
import { isRelevantConfigChange, resolveVaultTransition } from "../ui/file_browser_shell_events.js";
import { createInitialExplorerState } from "../ui/file_browser_state.js";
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

function createSystemFsFixture(directories = {}) {
    const dirMap = new Map(Object.entries(directories));
    return {
        async getCapabilities() {
            return {
                canChmod: true,
                canCompress: true,
                canOpenTerminal: true,
                canOpenWith: false,
                canRead: true,
                canRecents: true,
                canTrash: true,
                canWatch: false,
                canWrite: true,
                pathSeparator: "/",
                platform: "linux",
            };
        },
        async listDirectory(targetPath) {
            const entries = dirMap.get(targetPath);
            if (!entries) {
                throw new Error(`Directory not found: ${targetPath}`);
            }
            return { entries, parentPath: null, path: targetPath, truncated: false };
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
        async statPath(targetPath) {
            if (!dirMap.has(targetPath)) {
                return null;
            }
            return {
                childCount: dirMap.get(targetPath).length,
                createdAtMs: 1,
                extension: "",
                isDir: true,
                isExecutable: false,
                isHidden: false,
                isReadonly: false,
                isSymlink: false,
                mimeType: "inode/directory",
                modifiedAtMs: 1,
                name: targetPath.split("/").pop() || "/",
                path: targetPath,
                permissionsText: "drwxr-xr-x",
                sizeBytes: 0,
                symlinkTarget: null,
            };
        },
    };
}

test("clampSplitRatio and hasHostWorkspaceStateApi validate bounds and host API shape", () => {
    assert.equal(clampSplitRatio(undefined), DEFAULT_SPLIT_RATIO);
    assert.equal(clampSplitRatio(Number.NaN), DEFAULT_SPLIT_RATIO);
    assert.equal(clampSplitRatio(0.05), 0.2);
    assert.equal(clampSplitRatio(0.95), 0.8);
    assert.equal(clampSplitRatio(0.35791), 0.3579);

    assert.equal(hasHostWorkspaceStateApi({}, STRATOMICON_UI), false);
    assert.equal(
        hasHostWorkspaceStateApi(
            { state: { isEnabled: () => true, markDirty: () => {}, registerProvider: () => () => {} } },
            STRATOMICON_UI
        ),
        true
    );
    assert.equal(
        hasHostWorkspaceStateApi(
            { state: { isEnabled: () => true, markDirty: () => {}, registerProvider: () => () => {} } },
            { ...STRATOMICON_UI, splitWorkspace: { ...STRATOMICON_UI.splitWorkspace, serializeSplitWorkspace: undefined } }
        ),
        false
    );
});

test("captureExplorerWorkspaceState strips transient state, preserves splitRatio safely, and compacts under 64 KiB", () => {
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.capabilities.mode = "vault";
    state.splitRatio = 0.35;
    state.workspace.defaultLocation = createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault");

    STRATOMICON_UI.splitWorkspace.navigateTab(
        state.workspace,
        "left",
        createExplorerLocation({ kind: "directory", path: "notes", title: "notes" }, "Vault")
    );
    const leftTab = STRATOMICON_UI.splitWorkspace.getActiveTab(state.workspace, "left");
    const leftTabState = getExplorerTabState(leftTab);
    leftTabState.viewMode = "grid";
    leftTabState.searchOpen = true;
    leftTabState.searchQuery = "ephemeral";
    leftTabState.expandedDirs.add("notes/sub");

    STRATOMICON_UI.splitWorkspace.openSplit(
        state.workspace,
        createExplorerLocation({ kind: "directory", path: "assets", title: "assets" }, "Vault")
    );
    state.workspace.focusedPaneId = "right";

    // When another viewport owns Shell, capture must ignore Shell's splitRatio and keep plugin's splitRatio.
    const otherOwnerShell = {
        getViewportLayout: () => ({
            focusedPaneId: "left",
            split: true,
            splitRatio: 0.72,
            viewportId: "app-base:nom-workspace",
        }),
    };
    const capturedOtherOwner = captureExplorerWorkspaceState(state, otherOwnerShell);
    assert.equal(capturedOtherOwner.mode, "vault");
    assert.equal(capturedOtherOwner.splitRatio, 0.35);
    assert.equal(capturedOtherOwner.workspace.split, true);
    assert.equal(capturedOtherOwner.workspace.focusedPaneId, "right");
    assert.deepEqual(capturedOtherOwner.workspace.panes.left.tabs[0].state, { viewMode: "grid" });

    // When files-browser owns Shell and is split, capture reads live shell splitRatio.
    const filesOwnerShell = {
        getViewportLayout: () => ({
            focusedPaneId: "right",
            split: true,
            splitRatio: 0.62,
            viewportId: VIEWPORT_ID,
        }),
    };
    const capturedFilesOwner = captureExplorerWorkspaceState(state, filesOwnerShell);
    assert.equal(capturedFilesOwner.splitRatio, 0.62);

    // Oversized multi-tab + deep-history workspace must compact cleanly under MAX_SERIALIZED_STATE_BYTES.
    const hugeState = createInitialExplorerState(STRATOMICON_UI);
    hugeState.capabilities.mode = "system";
    hugeState.capabilities.homeLabel = "Home";
    hugeState.capabilities.homePath = "/home/stefan";
    const longSegment = "segment-unicode-äöü-".repeat(8);
    for (let tabIndex = 0; tabIndex < 24; tabIndex += 1) {
        if (tabIndex > 0) {
            STRATOMICON_UI.splitWorkspace.openTab(
                hugeState.workspace,
                "left",
                createExplorerLocation({ kind: "directory", path: `/home/stefan/t${tabIndex}` }, "Home")
            );
        }
        for (let histIndex = 0; histIndex < 24; histIndex += 1) {
            STRATOMICON_UI.splitWorkspace.navigateTab(
                hugeState.workspace,
                "left",
                createExplorerLocation(
                    { kind: "directory", path: `/home/stefan/${longSegment}/t${tabIndex}/h${histIndex}` },
                    "Home"
                )
            );
        }
    }
    const compacted = captureExplorerWorkspaceState(hugeState, otherOwnerShell);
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
    const runtime = {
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
            data: { mode: "system", splitRatio: 0.4, workspace: { focusedPaneId: "left", panes: { left: { activeTabIndex: 0, tabs: [] }, right: { activeTabIndex: 0, tabs: [] } }, split: false, version: 1 } },
            version: EXPLORER_WORKSPACE_STATE_VERSION,
        }),
        false
    );

    // Valid snapshot with missing directory, disallowed trash view, and deduplicated "notes" directory.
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

test("plugin integrates with context.state, preserves splitRatio across viewport switches, filters config events, and guards same-vault startup", async () => {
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

    const provider = harness.getRegisteredStateProvider();
    assert.ok(provider, "plugin must register a context.state provider when host supports context.state");

    // Mount Settings card and verify legacy toggle is hidden and host-managed status note updates live.
    const settingsContainer = harness.context.documentObject.createElement("div");
    harness.registered.settingsSections[0].mount(settingsContainer);
    const legacyToggleBtn = settingsContainer.querySelector("[data-sf-settings-restore-session]");
    const sessionNote = settingsContainer.querySelector("[data-sf-settings-session-state]");
    assert.ok(sessionNote, "Settings card must render host session-state note");
    assert.equal(legacyToggleBtn.parentNode.hidden, true, "legacy restore_session toggle must be hidden under context.state");
    assert.equal(sessionNote.hidden, false);
    assert.match(sessionNote.textContent, /enabled for this vault/i);

    harness.setHostStateEnabled(false);
    assert.match(sessionNote.textContent, /disabled for this vault/i);
    harness.setHostStateEnabled(true);
    assert.match(sessionNote.textContent, /enabled for this vault/i);

    // Activate files-browser viewport, navigate into "notes", open split, resize splitRatio, switch away & back.
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();

    const dirtyBefore = harness.getHostStateDirtyCount();
    const notesRow = harness.viewportHosts.left.querySelector('[data-sf-entry-path="notes"]');
    assert.ok(notesRow);
    notesRow.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();
    assert.ok(harness.getHostStateDirtyCount() > dirtyBefore, "navigating directory must call context.state.markDirty()");
    assert.equal(harness.configStore.has("session_left_path"), false, "host-state mode must not write session paths to config.nom");

    // Open split via left pane split button and commit a custom split ratio via Shell event.
    const splitButton = harness.viewportHosts.left.querySelector('[data-sf-toggle-split="left"]');
    assert.ok(splitButton);
    splitButton.click();
    await flushMicrotasks();

    const dirtyBeforeRatio = harness.getHostStateDirtyCount();
    harness.setSplitRatio(0.36);
    assert.ok(harness.getHostStateDirtyCount() > dirtyBeforeRatio, "viewport:split-ratio-changed must mark session state dirty");

    // Same-vault startup vault:opened must NOT wipe navigated tabs.
    harness.emitEvent("vault:opened", { vaultPath: "/vault-a" });
    await flushMicrotasks();
    assert.equal(harness.getTabsState().panes.left.tabs[0].title, "notes");

    // Unrelated core:config:changed must NOT reload vault files.
    const listCallsBeforeConfig = vaultListCalls;
    harness.emitEvent("core:config:changed", {
        event: { keys: ["left_panel_open"], scope: { kind: "module", name: "app" } },
    });
    await flushMicrotasks();
    assert.equal(vaultListCalls, listCallsBeforeConfig, "unrelated module config change must not trigger full pane reload");

    // Switch away to app-base and back to files-browser: split ratio 0.36 must be passed back to setViewportSplit.
    harness.context.shell.activateViewport("app-base:nom-workspace");
    await flushMicrotasks();
    harness.context.shell.activateViewport(VIEWPORT_ID);
    await flushMicrotasks();
    const lastSplitCall = harness.getSplitCalls().at(-1);
    assert.equal(lastSplitCall.split, true);
    assert.equal(lastSplitCall.ratio, 0.36);

    // Switching to a different vault resets Vault-mode tabs back to root.
    harness.setVaultContext({ vaultEpoch: 2, vaultPath: "/vault-b" });
    harness.emitEvent("vault:opened", { vaultPath: "/vault-b" });
    await flushMicrotasks();
    assert.equal(harness.getTabsState().panes.left.tabs[0].title, "Vault");

    handle.dispose();
});

test("real Stratomicon createShellHost persists and restores stratomicon-files workspace state across restarts, reset, toggle, and mode change", async (t) => {
    const shellHostPath = path.join(STRATOMICON_REPO_ROOT, "frontend", "shell_host.js");
    const mockDomPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "mock_dom.mjs");
    const shellHarnessPath = path.join(STRATOMICON_REPO_ROOT, "tests", "frontend", "helpers", "shell_harness.mjs");
    if (!fs.existsSync(shellHostPath) || !fs.existsSync(mockDomPath) || !fs.existsSync(shellHarnessPath)) {
        t.skip("Sibling Stratomicon shell_host test harness is not present.");
        return;
    }

    const [{ createShellHost }, { createMockDocumentFromIndexHtml }, { createSkeletonTransport }] =
        await Promise.all([
            import(pathToFileURL(shellHostPath).href),
            import(pathToFileURL(mockDomPath).href),
            import(pathToFileURL(shellHarnessPath).href),
        ]);
    const pluginModule = await import("../ui/stratomicon-files.js");
    const sharedWorkspaceState = new Map();

    const makePluginDescriptor = (approvedHostPermissions = []) => ({
        active: true,
        approvedHostPermissions,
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
        uiSlots: [],
        version: "0.1.0",
        wasmDeclared: false,
        wasmMode: "none",
    });

    const bootShell = async ({ approvedHostPermissions = [], systemFs = null } = {}) => {
        const documentObject = createMockDocumentFromIndexHtml();
        const globalObject = {
            addEventListener: documentObject.addEventListener.bind(documentObject),
            innerHeight: 900,
            innerWidth: 1400,
            localStorage: new Map(),
            navigator: { clipboard: { writeText: async () => {} } },
            removeEventListener: documentObject.removeEventListener.bind(documentObject),
        };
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
                return [makePluginDescriptor(approvedHostPermissions)];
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
            ...(systemFs
                ? {
                      async pluginSystemFsGetCapabilities() {
                          return systemFs.getCapabilities();
                      },
                      async pluginSystemFsListDirectory(_pluginId, targetPath) {
                          return systemFs.listDirectory(targetPath);
                      },
                      async pluginSystemFsListPlaces() {
                          return systemFs.listPlaces();
                      },
                      async pluginSystemFsListRecents() {
                          return systemFs.listRecents();
                      },
                      async pluginSystemFsListTrash() {
                          return systemFs.listTrash();
                      },
                      async pluginSystemFsStatPath(_pluginId, targetPath) {
                          return systemFs.statPath(targetPath);
                      },
                  }
                : {}),
        });
        // Share persisted per-vault state across simulated restarts.
        baseTransport.workspaceStateByVault.clear();
        for (const [key, value] of sharedWorkspaceState.entries()) {
            baseTransport.workspaceStateByVault.set(key, JSON.parse(JSON.stringify(value)));
        }

        const shell = createShellHost({
            documentObject,
            globalObject,
            importPluginModule: async () => pluginModule,
            sessionStateDebounceMs: 0,
        });
        await shell.bootstrap(baseTransport);
        await flushMicrotasks();

        const syncBack = () => {
            sharedWorkspaceState.clear();
            for (const [key, value] of baseTransport.workspaceStateByVault.entries()) {
                sharedWorkspaceState.set(key, JSON.parse(JSON.stringify(value)));
            }
        };
        return { documentObject, shell, syncBack, transport: baseTransport };
    };

    // Session 1: navigate, add tab, open split, switch view mode, persist state.
    const first = await bootShell();
    const filesRibbonBtn = first.documentObject.querySelector('[data-ribbon-action-id="files-ribbon"]');
    assert.ok(filesRibbonBtn, "files ribbon action must be registered in real ShellHost");
    filesRibbonBtn.click();
    await flushMicrotasks();

    const leftPaneHost = first.shell.elements.viewportPaneLeftHost;
    const docsRow = leftPaneHost.querySelector('[data-sf-entry-path="docs"]');
    assert.ok(docsRow, "docs directory should be listed in Vault root");
    docsRow.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();

    // Switch focused pane view mode via left footer cycle button (list -> grid).
    const viewModeBtn = first.documentObject.querySelector('[data-sf-footer-view-mode="true"]');
    assert.ok(viewModeBtn);
    viewModeBtn.click();
    await flushMicrotasks();

    // Open split pane and navigate right pane to "notes".
    const splitBtn = leftPaneHost.querySelector('[data-sf-toggle-split="left"]');
    assert.ok(splitBtn);
    splitBtn.click();
    await flushMicrotasks();

    const rightPaneHost = first.shell.elements.viewportPaneRightHost;
    const rightUpBtn = rightPaneHost.querySelector('[data-sf-nav-up="right"]');
    assert.ok(rightUpBtn);
    rightUpBtn.click();
    await flushMicrotasks();
    const notesRow = rightPaneHost.querySelector('[data-sf-entry-path="notes"]');
    assert.ok(notesRow);
    notesRow.dispatchEvent({ type: "dblclick" });
    await flushMicrotasks();

    // Adjust viewport split ratio via real Shell divider resize handle (Shift+ArrowLeft: 0.5 -> 0.4).
    const splitResizeHandle = first.shell.elements.viewportSplitResizeHandle;
    assert.ok(splitResizeHandle, "real ShellHost must expose viewportSplitResizeHandle");
    splitResizeHandle.dispatchEvent({ key: "ArrowLeft", shiftKey: true, type: "keydown" });
    await flushMicrotasks();

    // Wait for debounced session state flush and snapshot persisted store.
    await new Promise((resolve) => setTimeout(resolve, 25));
    await flushMicrotasks();
    first.syncBack();

    const persistedVault = sharedWorkspaceState.get("/tmp/demo-vault");
    assert.ok(persistedVault?.plugins?.[PLUGIN_ID], "Stratomicon workspace state must contain stratomicon-files entry");
    assert.equal(persistedVault.plugins[PLUGIN_ID].version, EXPLORER_WORKSPACE_STATE_VERSION);
    assert.equal(persistedVault.plugins[PLUGIN_ID].data.mode, "vault");
    assert.equal(persistedVault.plugins[PLUGIN_ID].data.splitRatio, 0.4);
    assert.equal(persistedVault.plugins[PLUGIN_ID].data.workspace.split, true);

    first.shell.dispose();

    // Session 2: simulated restart must auto-restore files-browser viewport, split panes, ratio, paths, and viewMode.
    const second = await bootShell();
    await new Promise((resolve) => setTimeout(resolve, 25));
    await flushMicrotasks();

    const restoredLeft = second.shell.elements.viewportPaneLeftHost;
    const restoredRight = second.shell.elements.viewportPaneRightHost;
    assert.ok(restoredLeft.querySelector('[data-sf-entry-path="docs/alpha.nom"]'), "left pane must restore 'docs'");
    assert.ok(restoredRight.querySelector('[data-sf-entry-path="notes/beta.nom"]'), "right pane must restore 'notes'");
    assert.ok(restoredLeft.querySelector(".sf-grid-view"), "left pane must restore per-tab grid viewMode");
    assert.equal(
        second.shell.elements.viewportSplitResizeHandle.getAttribute("aria-valuenow"),
        "40",
        "saved splitRatio 0.4 must restore onto Shell split divider"
    );

    // Reset saved state via Settings button clears saved state and resets explorer to single Home pane.
    const resetBtn = second.documentObject.getElementById("settings-reset-workspace-state-button");
    resetBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 25));
    await flushMicrotasks();
    second.syncBack();
    assert.equal(sharedWorkspaceState.has("/tmp/demo-vault"), false);

    // Toggle Restore workspace state OFF then ON via Settings checkbox.
    const restoreCheckbox = second.documentObject.getElementById("settings-restore-workspace-state-checkbox");
    restoreCheckbox.checked = false;
    restoreCheckbox.dispatchEvent({ type: "change" });
    await flushMicrotasks();
    restoreCheckbox.checked = true;
    restoreCheckbox.dispatchEvent({ type: "change" });
    await new Promise((resolve) => setTimeout(resolve, 25));
    await flushMicrotasks();
    second.syncBack();
    assert.ok(sharedWorkspaceState.get("/tmp/demo-vault")?.plugins?.[PLUGIN_ID]);
    second.shell.dispose();

    // Session 3: mode transition (saved Vault state, now booting with system_fs:read approved) resets cleanly and clears incompatible entry.
    const sysFs = createSystemFsFixture({ "/home/stefan": [] });
    const third = await bootShell({ approvedHostPermissions: ["system_fs:read"], systemFs: sysFs });
    await new Promise((resolve) => setTimeout(resolve, 25));
    await flushMicrotasks();
    third.syncBack();
    assert.equal(
        sharedWorkspaceState.get("/tmp/demo-vault")?.plugins?.[PLUGIN_ID],
        undefined,
        "incompatible Vault-mode saved state must be cleared when switching to System-FS mode"
    );
    third.shell.dispose();
});
