// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { createVaultFallbackAdapter } from "../ui/adapters/fs_adapter_vault.js";
import {
    hasHostWorkspaceStateApi,
    hasWindowStateProvider,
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
import { createExplorerCommandManager } from "../ui/shell/file_browser_commands.js";
import { createFileExplorerController } from "../ui/shell/file_browser_controller.js";
import { resolveVaultTransition } from "../ui/shell/file_browser_shell_events.js";
import { syncWindowShellHeader } from "../ui/shell/file_browser_shell_surfaces.js";
import {
    captureExplorerWindowState,
    captureSingleWindowCloseState,
    EXPLORER_WORKSPACE_STATE_VERSION,
    MAX_SERIALIZED_STATE_BYTES,
    registerExplorerWindowStateProvider,
    resetExplorerWindowState,
    restoreExplorerWindowState,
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

test("hasHostWorkspaceStateApi and hasWindowStateProvider validate 0.5.0 state APIs", () => {
    assert.equal(hasHostWorkspaceStateApi({}), false);
    assert.equal(hasHostWorkspaceStateApi({ state: { isEnabled: () => true } }), true);
    assert.equal(hasHostWorkspaceStateApi({ state: {} }), false);
    assert.equal(hasWindowStateProvider(null), false);
    assert.equal(hasWindowStateProvider({}), false);
    assert.equal(hasWindowStateProvider({ registerStateProvider: () => () => {} }), true);
});

test("captureExplorerWindowState strips transient state and compacts deep history under 64 KiB", () => {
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

    const captured = captureExplorerWindowState(state);
    assert.equal(captured.mode, "vault");
    assert.equal(captured.window.location.data.path, "notes");
    assert.deepEqual(captured.window.state, { viewMode: "grid" });

    const singleClose = captureSingleWindowCloseState(state);
    assert.equal(singleClose.mode, "vault");
    assert.equal(singleClose.window.location.data.path, "notes");

    // Oversized deep-history payload must compact cleanly under MAX_SERIALIZED_STATE_BYTES.
    const hugeState = createInitialExplorerState(STRATOMICON_UI);
    hugeState.windowId = "win-main";
    hugeState.capabilities.mode = "system";
    hugeState.capabilities.homeLabel = "Home";
    hugeState.capabilities.homePath = "/home/stefan";
    const longSegment = "segment-unicode-äöü-".repeat(16);
    for (let histIndex = 0; histIndex < 64; histIndex += 1) {
        navigateLocation(
            hugeState.navigation,
            createExplorerLocation(
                { kind: "directory", path: `/home/stefan/${longSegment}/main/h${histIndex}` },
                "Home"
            )
        );
    }
    const compacted = captureExplorerWindowState(hugeState);
    const encodedBytes = Buffer.byteLength(JSON.stringify(compacted), "utf8");
    assert.ok(
        encodedBytes <= MAX_SERIALIZED_STATE_BYTES,
        `expected <= ${MAX_SERIALIZED_STATE_BYTES} bytes, got ${encodedBytes}`
    );
    assert.ok(compacted.window.location.data.path.endsWith("/h63"), "active location must survive compaction");
});

test("restoreExplorerWindowState reconciles per-window snapshots, migrates legacy v1/v2 state, and handles superseded restores", async () => {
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
        await restoreExplorerWindowState(runtime, adapter, { data: { mode: "vault", windows: {} }, version: 99 }),
        false
    );
    assert.equal(
        await restoreExplorerWindowState(runtime, adapter, {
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

    const ok = await restoreExplorerWindowState(runtime, adapter, savedV2);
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
    assert.equal(await restoreExplorerWindowState(runtime, adapter, legacyColumnsSaved), true);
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
    assert.equal(await restoreExplorerWindowState(runtime, adapter, savedV2), undefined);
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
    const pendingRestore = restoreExplorerWindowState(runtime, slowAdapter, savedV2);
    await flushMicrotasks(2);
    state.sessionRestoreEpoch += 1;
    for (const release of releaseGates) {
        release();
    }
    assert.equal(await pendingRestore, undefined);

    // Retired pre-0.10.0 v1 split-workspace snapshot fails closed cleanly.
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
    assert.equal(await restoreExplorerWindowState(runtime, adapter, legacyV1), false);

    // Reset restores single Home location and clears session flags.
    await resetExplorerWindowState(runtime);
    assert.equal(state.navigation.history.length, 1);
    assert.equal(state.navigation.location.data.path, "");
    assert.equal(state.sessionRestoreApplied, false);
});

test("resolveVaultTransition preserves same-vault startup and detects epoch/path switches", () => {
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
    assert.ok(harness.getRegisteredStateProvider("win-1"));
    assert.equal(win1.windowContainer.querySelector(".sf-tabbar") === null, true, "no tab bar should exist");
    assert.equal(win1.windowContainer.querySelector("[data-sf-split-gutter]") === null, true, "no split gutter should exist");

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
    assert.equal(win1.getPaneRoot().querySelector('[data-sf-entry-path="notes/readme.nom"]') === null, true, "source window must refresh after cross-window move");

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
    assert.equal(
        harness.registered.commands.some((entry) => entry.id === "new-folder"),
        true,
        "captureCloseState alone must not dispose commands on a still-open window"
    );

    // Unrelated core:settings:changed must NOT reload vault files.
    const listCallsBeforeConfig = vaultListCalls;
    harness.emitEvent("core:settings:changed", {
        event: {
            bucket: "device",
            keys: ["left_panel_open"],
            scope: { kind: "global", name: "app" },
            type: "settings_changed",
        },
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

    // 4. captureExplorerWindowState returns strictly sanitized single-window payload without prototype keys.
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.windowId = "win-own";
    state.capabilities.mode = "vault";
    state.navigation.defaultLocation = createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault");
    const captured = captureExplorerWindowState(state);
    assert.equal(captured.mode, "vault");
    assert.equal(Object.hasOwn(captured.window, "__proto__"), false);
    assert.equal(captured.window.location.data.path, "");

    // Restore accepts sanitized single-window payload while rejecting cross-mode payloads.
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
    const restoredPoisoned = await restoreExplorerWindowState(restoreRuntime, restoreAdapter, {
        data: { mode: "vault", window: parsedPoison },
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    });
    assert.equal(restoredPoisoned, true);
    assert.equal(restoreState.navigation.location.data.path, "dir-75");
    assert.equal(getExplorerViewState(restoreState.navigation).viewMode, "grid");
});

test("workspace state resets launchLocationApplied, guards close-undo autoRestore, nests restoringSession depth, and bounds history verification", async () => {
    // 1. resetExplorerWindowState clears launchLocationApplied in both inactive-default and active paths.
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
    await resetExplorerWindowState(runtime);
    assert.equal(
        state.launchLocationApplied,
        false,
        "resetExplorerWindowState must reset launchLocationApplied even on inactive already-default early return"
    );

    // 2. registerExplorerWindowStateProvider sets autoRestore based on launchLocationApplied and sessionRestoreApplied.
    let registeredProvider = null;
    let markDirtyCalls = 0;
    const mockWindowShell = /** @type {any} */ ({
        registerStateProvider(provider) {
            registeredProvider = provider;
            const dispose = () => {};
            return Object.assign(dispose, {
                dispose,
                markDirty() {
                    markDirtyCalls += 1;
                },
            });
        },
    });
    const okAdapter = /** @type {any} */ ({
        async statPath() {
            return { isDir: true };
        },
    });
    state.launchLocationApplied = false;
    state.sessionRestoreApplied = false;
    const handle = registerExplorerWindowStateProvider(mockWindowShell, runtime, okAdapter);
    assert.equal(registeredProvider.autoRestore, true);
    handle.markDirty();
    assert.equal(markDirtyCalls, 1);

    state.launchLocationApplied = true;
    registerExplorerWindowStateProvider(mockWindowShell, runtime, okAdapter);
    assert.equal(registeredProvider.autoRestore, false, "launchLocationApplied must suppress autoRestore");

    state.launchLocationApplied = false;
    state.sessionRestoreApplied = true;
    registerExplorerWindowStateProvider(mockWindowShell, runtime, okAdapter);
    assert.equal(
        registeredProvider.autoRestore,
        false,
        "close-undo sessionRestoreApplied must suppress immediate autoRestore"
    );

    // 2b. End-to-end close-undo restoredState must NOT be clobbered by host autoRestore on registerStateProvider.
    const closeUndoHarness = createMockPluginContext({
        enableHostState: true,
        files: [
            { documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "notes/a.nom", sizeBytes: 10 },
            { documentId: "d2", fileName: "b.nom", isNom: true, relativePath: "assets/b.nom", sizeBytes: 10 },
        ],
        folders: ["notes", "assets"],
        initialWindowStates: {
            "win-undo": {
                data: {
                    mode: "vault",
                    window: {
                        history: [createExplorerLocation({ kind: "directory", path: "assets" }, "Vault")],
                        historyIndex: 0,
                        location: createExplorerLocation({ kind: "directory", path: "assets" }, "Vault"),
                        state: {},
                        version: 1,
                    },
                },
                version: EXPLORER_WORKSPACE_STATE_VERSION,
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
    assert.equal(
        closeUndoHarness.getRegisteredStateProvider("win-undo")?.autoRestore,
        false,
        "close-undo window must register per-window provider with autoRestore=false"
    );
    assert.equal(
        closeUndoWin.getPaneRoot().querySelector('[data-sf-entry-path="notes/a.nom"]') !== null,
        true,
        "close-undo restored directory 'notes' must stay active"
    );
    closeUndoHandle.dispose();

    // 3. Nested restoringSession depth stays true during synchronous commit/header sync,
    // then clears BEFORE awaiting refreshAllPanes so concurrent user navigations are not dropped.
    activeOwner = true;
    state.launchLocationApplied = false;
    state.sessionRestoreApplied = false;
    const restoringFlagsDuringHeaderSync = [];
    const committedPaneTracker = {
        entriesRef: /** @type {any} */ ([{ path: "stale" }]),
        locationKey: "vault|directory|stale|",
        snapshot: /** @type {any} */ ({ location: { kind: "directory", data: { path: "stale" } } }),
    };
    let disposeWatchesCalls = 0;
    const commitRuntime = {
        ...runtime,
        committedPane: committedPaneTracker,
        loader: /** @type {any} */ ({
            cancelPaneSearchJob() {},
            async disposeWatches() {
                disposeWatchesCalls += 1;
            },
            async refreshAllPanes() {
                await new Promise((resolve) => {
                    refreshGates.push(resolve);
                });
            },
        }),
        syncShellHeader() {
            restoringFlagsDuringHeaderSync.push(state.restoringSession);
        },
    };
    const restorePromise = restoreExplorerWindowState(commitRuntime, okAdapter, {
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
    assert.deepEqual(
        restoringFlagsDuringHeaderSync,
        [true],
        "restoringSession must be true during synchronous commit/header sync"
    );
    assert.equal(
        state.restoringSession,
        false,
        "restoringSession must clear BEFORE awaiting refreshAllPanes so user navigations during async listing persist"
    );
    assert.equal(committedPaneTracker.locationKey, null, "commitSessionNavigation must clear committedPane tracker");
    assert.equal(refreshGates.length, 1);

    const resetPromise = resetExplorerWindowState(commitRuntime);
    await flushMicrotasks(4);
    assert.equal(state.restoringSession, false);
    assert.equal(refreshGates.length, 2);

    refreshGates[0]();
    await restorePromise;
    refreshGates[1]();
    await resetPromise;
    assert.equal(state.restoringSession, false);
    assert.equal(state.launchLocationApplied, false);

    // 3b. Inactive commit clears committedPane and disposes stale watches.
    activeOwner = false;
    committedPaneTracker.locationKey = "vault|directory|old|";
    committedPaneTracker.entriesRef = /** @type {any} */ ([{ path: "old" }]);
    committedPaneTracker.snapshot = /** @type {any} */ ({ location: { kind: "directory", data: { path: "old" } } });
    const disposeWatchesBefore = disposeWatchesCalls;
    await restoreExplorerWindowState(commitRuntime, okAdapter, {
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
    assert.equal(committedPaneTracker.locationKey, null, "inactive commit must clear committedPane");
    assert.equal(disposeWatchesCalls, disposeWatchesBefore + 1, "inactive commit must dispose stale watches");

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
    const boundedResult = await restoreExplorerWindowState(runtime, countingAdapter, {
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

    // Retired pre-0.10.0 v1 split snapshot fails closed without probing directories.
    statCalls.length = 0;
    const legacyV1NoLocation = {
        data: {
            mode: "vault",
            workspace: {
                focusedPaneId: "left",
                panes: {
                    left: {
                        activeTabIndex: 0,
                        tabs: [{ history: [createExplorerLocation({ kind: "directory", path: "v1-dir-0" }, "Vault")], historyIndex: 0 }],
                    },
                },
                split: false,
                version: 1,
            },
        },
        version: 1,
    };
    const v1Result = await restoreExplorerWindowState(runtime, countingAdapter, legacyV1NoLocation);
    assert.equal(v1Result, false, "retired v1 split snapshot must fail closed");
    assert.equal(statCalls.length, 0, "retired v1 split snapshot must not probe directories");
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

test("multi-window host-routed commands route to focused window without sibling event gossip and survive sibling closes", async () => {
    const harness = createMockPluginContext({
        enableHostState: true,
        files: [
            { documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "notes/a.nom", sizeBytes: 10 },
        ],
        folders: ["notes"],
        vaultPath: "/vault-cmd",
    });

    const emittedEvents = [];
    const origEmit = harness.context.shell.emit;
    harness.context.shell.emit = (eventName, payload) => {
        emittedEvents.push({ eventName, payload });
        return origEmit(eventName, payload);
    };

    const handle = await activate(harness.context);

    // 1. Mounting Window 1 registers 6 host-routed Command Palette commands without window-state gossip.
    const win1 = harness.mountWindow({ windowId: "win-1" });
    await flushMicrotasks(12);
    assert.equal(harness.registered.commands.length, 6, "Window 1 must register all 6 Command Palette commands");
    const newWindowCmd = harness.registered.commands.find((cmd) => cmd.id === "new-window");
    const toggleHiddenCmd = harness.registered.commands.find((cmd) => cmd.id === "toggle-hidden");
    assert.equal(newWindowCmd?.routing, "spawn_or_focus");
    assert.equal(toggleHiddenCmd?.routing, "focused_window");
    assert.equal(toggleHiddenCmd?.windowTypeId, `${PLUGIN_ID}:files-browser`);

    // 2. Mounting sibling windows deduplicates entries in host registry and emits zero legacy gossip.
    const win2 = harness.mountWindow({ windowId: "win-2" });
    const win3 = harness.mountWindow({ windowId: "win-3" });
    await flushMicrotasks(12);
    assert.equal(harness.registered.commands.length, 6, "host must deduplicate sibling window commands");
    assert.equal(
        emittedEvents.some((item) => item.eventName !== `${PLUGIN_ID}:fs-mutated`),
        false,
        "0.5.0 windows must not emit legacy window-state, window-closed, or run-command gossip"
    );

    // 3. Focusing Window 2 and running cycle-view-mode updates Window 2 only while Window 1 stays list.
    harness.focusWindow("win-2");
    await harness.executeCommand("cycle-view-mode");
    await flushMicrotasks(12);
    assert.equal(win2.getPaneRoot().querySelector(".sf-grid-view") !== null, true, "focused Window 2 must switch to grid");
    assert.equal(win1.getPaneRoot().querySelector(".sf-list-view") !== null, true, "unfocused Window 1 must stay list");

    // 4. Closing Window 2 and Window 3 leaves Window 1 registered and executable.
    win3.close();
    win2.close();
    await flushMicrotasks(12);
    assert.equal(harness.registered.commands.length, 6, "surviving Window 1 retains all 6 commands");
    harness.focusWindow("win-1");
    await harness.executeCommand("cycle-view-mode");
    await flushMicrotasks(12);
    assert.equal(win1.getPaneRoot().querySelector(".sf-grid-view") !== null, true, "surviving Window 1 executes command");

    // 5. Closing last window disposes all command holders cleanly.
    win1.close();
    await flushMicrotasks(12);
    assert.equal(harness.registered.commands.length, 0, "closing last window disposes all command registrations");

    handle.dispose();
});

test("syncWindowShellHeader delegates header metadata dedup to host and reverts headerActionsBound on rejection", async () => {
    const state = createInitialExplorerState(STRATOMICON_UI, "win-hdr");
    state.initialized = true;
    state.capabilities.mode = "vault";
    state.navigation.location = createExplorerLocation({ kind: "directory", path: "notes", title: "notes" }, "Vault");

    let failActions = true;
    let titleCalls = 0;
    let actionsCalls = 0;
    let subtitleCalls = 0;
    let badgeCalls = 0;
    let lastTitle = "";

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
            return Promise.resolve();
        },
        setSubtitle() {
            subtitleCalls += 1;
            return Promise.resolve();
        },
        setTitle(nextTitle) {
            titleCalls += 1;
            lastTitle = nextTitle;
            return Promise.resolve();
        },
    });
    state.windowShell = windowShell;
    state.windowSurfaceRefs = /** @type {any} */ ({
        headerActionsBound: false,
    });
    const controller = /** @type {any} */ ({
        actions: { openNewWindow() {}, openShortcutsModal() {} },
    });

    // 1. Rejected setHeaderActions reverts headerActionsBound so the next sync retries cleanly.
    syncWindowShellHeader(state, controller);
    await flushMicrotasks(4);
    assert.equal(state.windowSurfaceRefs.headerActionsBound, false, "failed setHeaderActions must revert headerActionsBound");

    failActions = false;
    syncWindowShellHeader(state, controller);
    await flushMicrotasks(4);
    assert.equal(actionsCalls, 2, "next sync must retry setHeaderActions");
    assert.equal(state.windowSurfaceRefs.headerActionsBound, true);
    assert.equal(titleCalls, 2);
    assert.equal(subtitleCalls, 2);
    assert.equal(badgeCalls, 2);
    assert.equal(lastTitle, "notes");

    // 2. Subsequent sync does NOT re-send setHeaderActions once bound, while forwarding updated title to host.
    state.navigation.location = createExplorerLocation({ kind: "directory", path: "assets", title: "assets" }, "Vault");
    syncWindowShellHeader(state, controller);
    assert.equal(actionsCalls, 2, "already-bound header actions must not re-send");
    assert.equal(lastTitle, "assets");
});

test("createExplorerCommandManager, settings surface re-export, and pre-init navigation guard preserve deterministic contracts", async () => {
    const registeredCommands = [];
    const registeredActions = [];
    const cmdAbort = new AbortController();
    const cmdState = createInitialExplorerState(STRATOMICON_UI, "win-cmd");
    cmdState.windowMounted = true;
    const manager = createExplorerCommandManager({
        controller: /** @type {any} */ ({ actions: { menuActions: {} } }),
        shell: /** @type {any} */ ({
            registerAction(spec) {
                registeredActions.push(spec);
                return () => {};
            },
            registerCommand(spec) {
                registeredCommands.push(spec);
                return () => {};
            },
        }),
        signal: cmdAbort.signal,
        state: cmdState,
    });
    manager.start();
    manager.start();
    assert.equal(registeredCommands.length, 6, "start() must be idempotent");
    assert.equal(registeredActions.length, 1, "start() must register open-in-files once");
    assert.equal(registeredActions[0].routing, "spawn_or_focus");
    manager.dispose();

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

test("deferred settings.watch updates arriving during in-flight local persistOption settle cleanly without being dropped", async () => {
    const harness = createMockPluginContext({
        files: [
            { documentId: "d1", fileName: "visible.nom", isNom: true, relativePath: "visible.nom", sizeBytes: 10 },
            { documentId: "d2", fileName: ".secret.txt", isNom: false, relativePath: ".secret.txt", sizeBytes: 5 },
        ],
        folders: ["notes"],
        initialConfig: { show_hidden: false },
    });
    const origSettingsSet = harness.context.settings.set;
    let releaseControllerWrite = null;
    harness.context.settings.set = (key, value, writeOptions) => {
        assert.equal(writeOptions?.bucket, "device", "Files settings writes must target the device bucket");
        if (key === "pinned_paths") {
            return new Promise((resolve) => {
                releaseControllerWrite = async () => {
                    const snapshot = await origSettingsSet(key, value, writeOptions);
                    resolve(snapshot);
                };
            });
        }
        return origSettingsSet(key, value, writeOptions);
    };

    const handle = await activate(harness.context);
    const win = harness.mountWindow({ windowId: "win-cfg-race" });
    await flushMicrotasks(12);
    assert.equal(
        win.getPaneRoot().querySelector('[data-sf-entry-path=".secret.txt"]') === null,
        true,
        "hidden file starts hidden"
    );

    // Select "notes" and press Ctrl+P so controller.persistOption("pinned_paths", ...) is in flight.
    const notesRow = win.getPaneRoot().querySelector('[data-sf-entry-path="notes"]');
    assert.equal(notesRow !== null, true);
    notesRow.click();
    await flushMicrotasks(2);
    harness.context.documentObject.dispatchEvent({ ctrlKey: true, key: "p", type: "keydown" });
    await flushMicrotasks(4);
    assert.equal(releaseControllerWrite !== null, true, "Ctrl+P must invoke controller persistOption");

    // Sibling Settings flips show_hidden: true while controller's persistOption is still in flight.
    await origSettingsSet("show_hidden", true, { bucket: "device" });
    await flushMicrotasks(4);
    assert.equal(
        win.getPaneRoot().querySelector('[data-sf-entry-path=".secret.txt"]') === null,
        true,
        "in-flight local persistOption must defer external settings.watch until write settles"
    );

    // Once the local write settles, the deferred settings.watch reload must pick up show_hidden: true.
    await releaseControllerWrite();
    await flushMicrotasks(12);
    assert.equal(
        win.getPaneRoot().querySelector('[data-sf-entry-path=".secret.txt"]') !== null,
        true,
        "deferred settings.watch update must flush once local controller persistOption settles"
    );

    handle.dispose();
});

test("observeTileVisibility defers hidden stacked tile refreshes and watchVault coalesces vault changes", async () => {
    let vaultListCalls = 0;
    const harness = createMockPluginContext({
        files: [
            { documentId: "d1", fileName: "alpha.nom", isNom: true, relativePath: "alpha.nom", sizeBytes: 10 },
        ],
        folders: ["notes"],
    });
    const origListFiles = harness.context.transport.listVaultFiles;
    harness.context.transport.listVaultFiles = async () => {
        vaultListCalls += 1;
        return origListFiles();
    };

    const handle = await activate(harness.context);
    const win = harness.mountWindow({ windowId: "win-tile-vis" });
    await flushMicrotasks(12);
    const callsAfterBoot = vaultListCalls;

    // 1. Hiding the stacked tile via stratomicon:tile-visibility defers background vault/settings reloads.
    win.windowContainer.dispatchEvent({ detail: { hidden: true, visible: false }, type: "stratomicon:tile-visibility" });
    await harness.context.settings.set("show_hidden", true, { bucket: "device" });
    await flushMicrotasks(8);
    assert.equal(
        vaultListCalls,
        callsAfterBoot,
        "hidden stacked tile must defer pane reload until visible again"
    );

    // 1b. App-level document visibilitychange -> visible must NOT flush a still-hidden stacked tile.
    harness.context.documentObject.visibilityState = "visible";
    harness.context.documentObject.dispatchEvent({ type: "visibilitychange" });
    await flushMicrotasks(8);
    assert.equal(
        vaultListCalls,
        callsAfterBoot,
        "document visibilitychange must not reload a tile that is still hidden in its stack"
    );

    // 2. Showing the tile again flushes the deferred dirty reload cleanly.
    win.windowContainer.dispatchEvent({ detail: { hidden: false, visible: true }, type: "stratomicon:tile-visibility" });
    await flushMicrotasks(12);
    assert.equal(
        vaultListCalls > callsAfterBoot,
        true,
        "returning stacked tile to visible must flush deferred reload"
    );

    // 3. Burst watchVault delta/full events coalesce into a bounded reload.
    const callsBeforeBurst = vaultListCalls;
    harness.emitEvent("core:file:changed", { path: "alpha.nom" });
    harness.emitEvent("core:sync:completed", {});
    await new Promise((resolve) => setTimeout(resolve, 110));
    await flushMicrotasks(8);
    assert.equal(
        vaultListCalls > callsBeforeBurst,
        true,
        "shell.watchVault must deliver coalesced delta/full batches to refresh the pane"
    );

    handle.dispose();
});

test("restoreExplorerWindowState sanitizes untrusted snapshots before statPath, enforces <=56 KiB compaction fallback, and skips redundant Home listing on auto-restore", async () => {
    // 1. Untrusted snapshot with version !== 1, unsafe path, or __proto__ is rejected BEFORE adapter.statPath is probed.
    const secState = createInitialExplorerState(STRATOMICON_UI, "win-sec");
    secState.capabilities.mode = "vault";
    secState.navigation.defaultLocation = createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault");
    let statCalls = 0;
    const secAdapter = /** @type {any} */ ({
        async statPath() {
            statCalls += 1;
            return { isDir: true };
        },
    });
    const secRuntime = {
        clearSelection: STRATOMICON_UI.selection.clearSelection,
        isActiveOwner: () => false,
        lifecycleSignal: new AbortController().signal,
        loader: /** @type {any} */ ({ cancelPaneSearchJob() {}, async disposeWatches() {}, async refreshAllPanes() {} }),
        renderChromeOnly() {},
        shell: /** @type {any} */ ({}),
        state: secState,
        syncShellHeader() {},
    };
    const badVersionResult = await restoreExplorerWindowState(secRuntime, secAdapter, {
        data: {
            mode: "vault",
            window: {
                history: [{ data: { path: "notes" }, kind: "directory", title: "notes" }],
                historyIndex: 0,
                location: { data: { path: "notes" }, kind: "directory", title: "notes" },
                state: {},
                version: 99,
            },
        },
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    });
    assert.equal(badVersionResult, false, "untrusted snapshot with version !== 1 must be rejected by sanitizer");
    assert.equal(statCalls, 0, "sanitization must reject invalid snapshot BEFORE calling adapter.statPath");

    const traversalResult = await restoreExplorerWindowState(secRuntime, secAdapter, {
        data: {
            mode: "vault",
            window: {
                history: [{ data: { path: "../escape" }, kind: "directory", title: "escape" }],
                historyIndex: 0,
                location: { data: { path: "../escape" }, kind: "directory", title: "escape" },
                state: {},
                version: 1,
            },
        },
        version: EXPLORER_WORKSPACE_STATE_VERSION,
    });
    assert.equal(traversalResult, false, "traversal snapshot must fail closed via sanitizeSerializedWindowSnapshot");
    assert.equal(statCalls, 0);

    // 2. serializeSingleWindow omits redundant tooltip and compactWindowPayloadToByteBudget guarantees <= 56_000 bytes even on >30 KiB single-location paths.
    const normalState = createInitialExplorerState(STRATOMICON_UI, "win-compact");
    normalState.capabilities.mode = "system";
    normalState.capabilities.homeLabel = "Home";
    normalState.capabilities.homePath = "/home/stefan";
    normalState.navigation.defaultLocation = createExplorerLocation(
        { kind: "directory", path: "/home/stefan", title: "Home", tooltip: "/home/stefan" },
        "Home"
    );
    navigateLocation(
        normalState.navigation,
        createExplorerLocation({ kind: "directory", path: "/home/stefan/docs", title: "docs", tooltip: "/home/stefan/docs" }, "Home")
    );
    const compactPayload = captureExplorerWindowState(normalState);
    assert.equal(
        Object.hasOwn(compactPayload.window.location, "tooltip"),
        false,
        "serializeSingleWindow must omit redundant tooltip reconstructed on hydrate"
    );

    // Pathological single location whose path + title exceed MAX_SERIALIZED_STATE_BYTES falls back to minimal home snapshot.
    const extremePath = `/home/stefan/${"x".repeat(35_000)}`;
    normalState.navigation.location = {
        data: { path: extremePath },
        icon: "folder",
        key: extremePath,
        kind: "directory",
        title: "t".repeat(10_000),
        tooltip: extremePath,
    };
    normalState.navigation.history = [normalState.navigation.location];
    normalState.navigation.historyIndex = 0;
    const boundedFallback = captureExplorerWindowState(normalState);
    const fallbackBytes = Buffer.byteLength(JSON.stringify(boundedFallback), "utf8");
    assert.equal(
        fallbackBytes <= MAX_SERIALIZED_STATE_BYTES,
        true,
        `final compaction fallback must fit <= ${MAX_SERIALIZED_STATE_BYTES} bytes, got ${fallbackBytes}`
    );
    assert.equal(
        boundedFallback.window.location.data.path,
        "/home/stefan",
        "over-budget single location must fall back to minimal home snapshot"
    );

    // 3. Cold-boot window with saved host window state must NOT list/watch Home before restoring its saved directory.
    const listedDirs = [];
    const watchedDirs = [];
    const sysRestoreHarness = createMockPluginContext({
        enableHostState: true,
        initialWindowStates: {
            "win-fast-restore": {
                data: {
                    mode: "system",
                    window: {
                        history: [createExplorerLocation({ kind: "directory", path: "/home/stefan/projects" }, "~")],
                        historyIndex: 0,
                        location: createExplorerLocation({ kind: "directory", path: "/home/stefan/projects" }, "~"),
                        state: { viewMode: "grid" },
                        version: 1,
                    },
                },
                version: EXPLORER_WORKSPACE_STATE_VERSION,
            },
        },
        systemFs: {
            async getCapabilities() {
                return {
                    canChmod: false,
                    canCompress: false,
                    canCopy: true,
                    canMoveFolder: true,
                    canOpenTerminal: false,
                    canOpenWith: false,
                    canRead: true,
                    canRecents: false,
                    canReveal: false,
                    canTrash: false,
                    canWatch: true,
                    canWrite: true,
                    homePath: "/home/stefan",
                    pathSeparator: "/",
                    platform: "linux",
                };
            },
            async listDirectory(dirPath) {
                listedDirs.push(dirPath);
                return {
                    entries:
                        dirPath === "/home/stefan/projects"
                            ? [{ isDir: false, name: "plan.txt", path: "/home/stefan/projects/plan.txt", sizeBytes: 10 }]
                            : [{ isDir: true, name: "projects", path: "/home/stefan/projects", sizeBytes: 0 }],
                    parentPath: "/home/stefan",
                    path: dirPath,
                    truncated: false,
                };
            },
            async listPlaces() {
                return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
            },
            async statPath(targetPath) {
                return targetPath === "/home/stefan/projects" ? { isDir: true, name: "projects", path: targetPath } : null;
            },
            async unwatchDirectory() {
                return true;
            },
            async watchDirectory(dirPath) {
                watchedDirs.push(dirPath);
                return `w-${watchedDirs.length}`;
            },
        },
    });
    const sysRestoreHandle = await activate(sysRestoreHarness.context);
    const restoredWin = sysRestoreHarness.mountWindow({ windowId: "win-fast-restore" });
    await flushMicrotasks(12);
    assert.equal(
        restoredWin.getPaneRoot().querySelector('[data-sf-entry-path="/home/stefan/projects/plan.txt"]') !== null,
        true,
        "restored window must render saved projects directory"
    );
    assert.deepEqual(
        listedDirs,
        ["/home/stefan/projects"],
        "auto-restored window must list saved directory directly without listing Home (~) first"
    );
    assert.deepEqual(
        watchedDirs,
        ["/home/stefan/projects"],
        "auto-restored window must watch saved directory directly without watching Home (~) first"
    );
    sysRestoreHandle.dispose();
});
