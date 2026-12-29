// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { createVaultFallbackAdapter } from "../ui/adapters/fs_adapter_vault.js";
import {
    hasHostWorkspaceStateApi,
    isRelevantConfigChange,
    PLUGIN_ID,
} from "../ui/domain/file_browser_constants.js";
import { createExplorerLocation, getExplorerViewState } from "../ui/domain/file_browser_model.js";
import { createInitialExplorerState } from "../ui/domain/file_browser_state.js";
import { navigateLocation } from "../ui/domain/file_browser_workspace.js";
import { createPaneLoader } from "../ui/ops/file_browser_loader.js";
import {
    applyLegacySessionRestore,
    computeAddedHiddenPlaces,
    computeAddedPinnedPaths,
    computeToggledPinnedPaths,
} from "../ui/ops/file_browser_session.js";
import { electCommandOwner } from "../ui/shell/file_browser_commands.js";
import { createFileExplorerController } from "../ui/shell/file_browser_controller.js";
import {
    mountStandaloneSettingsSurface as directMountSettings,
    mountStandaloneSettingsSurface,
} from "../ui/shell/file_browser_settings_surface.js";
import { resolveVaultTransition } from "../ui/shell/file_browser_shell_events.js";
import { syncWindowShellHeader } from "../ui/shell/file_browser_shell_surfaces.js";
import {
    captureExplorerWorkspaceState,
    captureSingleWindowCloseState,
    EXPLORER_WORKSPACE_STATE_VERSION,
    MAX_SERIALIZED_STATE_BYTES,
    registerExplorerWorkspaceStateProvider,
    resetExplorerWorkspaceState,
    restoreExplorerWorkspaceState,
    sanitizeSerializedWindowSnapshot,
} from "../ui/shell/file_browser_workspace_state.js";
import { activate } from "../ui/stratomicon-files.js";
import { createMockPluginContext } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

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
