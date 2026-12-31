// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { PLUGIN_ID, resolveClipboardCapabilities } from "../ui/domain/file_browser_constants.js";
import { createExplorerLocation } from "../ui/domain/file_browser_model.js";
import { createInitialExplorerState } from "../ui/domain/file_browser_state.js";
import {
    buildClipboardWriteSpec,
    canPasteFromClipboardInfo,
    hydrateTransferCandidates,
    resolveClipboardPayloadEntries,
    sanitizeSiblingCutPaths,
} from "../ui/domain/file_browser_transfer_codec.js";
import {
    CLIPBOARD_TYPE_NOM_ENTITIES,
    CLIPBOARD_TYPE_SYSTEM_FS,
    CLIPBOARD_TYPE_TEXT,
    CLIPBOARD_TYPE_VAULT_FILES,
    createExplorerClipboardController,
} from "../ui/ops/file_browser_clipboard.js";
import { createMockPluginContext } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

function makeEntry(overrides = {}) {
    return {
        childCount: null,
        createdAtMs: null,
        documentId: null,
        extension: "txt",
        isDir: false,
        isExecutable: false,
        isHidden: false,
        isNom: false,
        isReadonly: false,
        isSymlink: false,
        mimeType: "text/plain",
        modifiedAtMs: 1_700_000_000_000,
        name: "note.txt",
        originalPath: null,
        path: "/home/stefan/Vault/docs/note.txt",
        permissionsText: null,
        sizeBytes: 42,
        symlinkTarget: null,
        trashId: null,
        ...overrides,
    };
}

function makeSystemState(overrides = {}) {
    const state = createInitialExplorerState(STRATOMICON_UI, overrides.windowId ?? "win-1");
    state.activeVaultPath = overrides.activeVaultPath !== undefined ? overrides.activeVaultPath : "/home/stefan/Vault";
    state.capabilities = {
        ...state.capabilities,
        canCopy: true,
        canCopyFolder: true,
        canMoveFolder: true,
        canWrite: true,
        homeLabel: "~",
        homePath: "/home/stefan",
        mode: "system",
        pathSeparator: "/",
        ...(overrides.capabilities ?? {}),
    };
    state.navigation.location = createExplorerLocation(
        { kind: "directory", path: overrides.currentDir ?? "/home/stefan/Work" },
        "~"
    );
    return state;
}

function makeVaultState(overrides = {}) {
    const state = createInitialExplorerState(STRATOMICON_UI, overrides.windowId ?? "win-1");
    state.activeVaultPath = "/home/stefan/Vault";
    state.capabilities = {
        ...state.capabilities,
        canCopy: true,
        canCopyFolder: true,
        canMoveFolder: true,
        canWrite: true,
        homeLabel: "Vault",
        homePath: "",
        mode: "vault",
        pathSeparator: "/",
        ...(overrides.capabilities ?? {}),
    };
    state.navigation.location = createExplorerLocation(
        { kind: "directory", path: overrides.currentDir ?? "archive" },
        "Vault"
    );
    return state;
}

test("resolveClipboardCapabilities enforces approved host permissions for external plugins and falls back on legacy hosts", () => {
    const approved = resolveClipboardCapabilities({
        plugin: {
            approvedHostPermissions: ["clipboard:read", "clipboard:write"],
            origin: "external",
            permissions: ["clipboard:read", "clipboard:write"],
        },
        shell: { clipboard: { getInfo() {}, read() {}, write() {} } },
    });
    assert.deepEqual(approved, { canRead: true, canWrite: true, hostManaged: true });

    const readOnly = resolveClipboardCapabilities({
        plugin: {
            approvedHostPermissions: ["clipboard:read"],
            origin: "external",
            permissions: ["clipboard:read", "clipboard:write"],
        },
        shell: { clipboard: { getInfo() {}, read() {}, write() {} } },
    });
    assert.deepEqual(readOnly, { canRead: true, canWrite: false, hostManaged: true });

    const unapproved = resolveClipboardCapabilities({
        plugin: {
            approvedHostPermissions: [],
            origin: "external",
            permissions: ["clipboard:read", "clipboard:write"],
        },
        shell: { clipboard: { getInfo() {}, read() {}, write() {} } },
    });
    assert.deepEqual(unapproved, { canRead: false, canWrite: false, hostManaged: true });

    const legacy = resolveClipboardCapabilities({
        plugin: { approvedHostPermissions: [], origin: "external", permissions: [] },
        shell: {},
    });
    assert.deepEqual(legacy, { canRead: true, canWrite: true, hostManaged: false });
});

test("buildClipboardWriteSpec produces dual in-vault Desktop offers, Vault nom-entity offers, and rejects symlinks/dotfiles from vault projection", () => {
    const sysState = makeSystemState();
    const inVaultFile = makeEntry({
        mimeType: "text/markdown",
        name: "plan.md",
        path: "/home/stefan/Vault/docs/plan.md",
    });
    const inVaultDir = makeEntry({
        extension: "",
        isDir: true,
        mimeType: "inode/directory",
        name: "guides",
        path: "/home/stefan/Vault/guides",
    });

    const dualBuilt = buildClipboardWriteSpec(sysState, [inVaultFile, inVaultDir], "copy");
    assert.ok(dualBuilt);
    assert.deepEqual(dualBuilt.spec.types, [
        CLIPBOARD_TYPE_SYSTEM_FS,
        CLIPBOARD_TYPE_VAULT_FILES,
        CLIPBOARD_TYPE_TEXT,
    ]);
    assert.equal(dualBuilt.spec.dataByType[CLIPBOARD_TYPE_SYSTEM_FS].entries.length, 2);
    assert.deepEqual(
        dualBuilt.spec.dataByType[CLIPBOARD_TYPE_VAULT_FILES].entries.map((entry) => entry.relativePath),
        ["docs/plan.md", "guides"]
    );
    assert.equal(
        dualBuilt.spec.dataByType[CLIPBOARD_TYPE_TEXT],
        "/home/stefan/Vault/docs/plan.md\n/home/stefan/Vault/guides"
    );
    assert.equal(dualBuilt.spec.hints.hasFolders, true);
    assert.equal(dualBuilt.spec.hints.mode, "system");
    assert.deepEqual(dualBuilt.spec.samePluginMeta, {
        mode: "system",
        paths: ["/home/stefan/Vault/docs/plan.md", "/home/stefan/Vault/guides"],
    });

    // Symlink or dotfile inside vault must NOT emit stratomicon/vault-files.
    const symlinkBuilt = buildClipboardWriteSpec(
        sysState,
        [makeEntry({ isSymlink: true, name: "link.md", path: "/home/stefan/Vault/docs/link.md" })],
        "copy"
    );
    assert.ok(symlinkBuilt);
    assert.deepEqual(symlinkBuilt.spec.types, [CLIPBOARD_TYPE_SYSTEM_FS, CLIPBOARD_TYPE_TEXT]);

    const dotfileBuilt = buildClipboardWriteSpec(
        sysState,
        [makeEntry({ isHidden: true, name: ".env", path: "/home/stefan/Vault/.env" })],
        "copy"
    );
    assert.ok(dotfileBuilt);
    assert.deepEqual(dotfileBuilt.spec.types, [CLIPBOARD_TYPE_SYSTEM_FS, CLIPBOARD_TYPE_TEXT]);

    // Vault mode emits stratomicon/vault-files + stratomicon/nom-entities for .nom documents + text/plain.
    const vaultState = makeVaultState();
    const nomEntry = makeEntry({
        documentId: "ent-1",
        extension: "nom",
        isNom: true,
        mimeType: "text/plain",
        name: "spec.nom",
        path: "docs/spec.nom",
    });
    const vaultBuilt = buildClipboardWriteSpec(vaultState, [nomEntry], "cut");
    assert.ok(vaultBuilt);
    assert.equal(vaultBuilt.spec.effect, "cut");
    assert.deepEqual(vaultBuilt.spec.types, [
        CLIPBOARD_TYPE_VAULT_FILES,
        CLIPBOARD_TYPE_NOM_ENTITIES,
        CLIPBOARD_TYPE_TEXT,
    ]);
    assert.deepEqual(vaultBuilt.spec.dataByType[CLIPBOARD_TYPE_NOM_ENTITIES].entities, [
        { directive: null, entityId: "ent-1", relativePath: "docs/spec.nom", title: "spec" },
    ]);

    // Vault mode without canCopyFolder skips directories on copy.
    const noFolderCopyState = makeVaultState({ capabilities: { canCopyFolder: false } });
    assert.equal(
        buildClipboardWriteSpec(
            noFolderCopyState,
            [makeEntry({ isDir: true, name: "docs", path: "docs" })],
            "copy"
        ),
        null
    );
});

test("canPasteFromClipboardInfo enforces backend mode, activeVaultPath, folder capabilities, and OS file lists", () => {
    const sysState = makeSystemState();
    assert.equal(
        canPasteFromClipboardInfo(sysState, {
            effect: "copy",
            hasContent: true,
            hints: { hasDirectories: false, osKind: "files" },
            sourceOrigin: "os",
            types: [CLIPBOARD_TYPE_SYSTEM_FS, CLIPBOARD_TYPE_TEXT],
        }),
        true,
        "Desktop mode must accept OS file lists"
    );
    assert.equal(
        canPasteFromClipboardInfo(sysState, {
            effect: "cut",
            hasContent: true,
            hints: { hasFolders: true },
            sourceOrigin: "internal",
            types: [CLIPBOARD_TYPE_VAULT_FILES],
        }),
        true,
        "Desktop mode with activeVaultPath must accept vault-files from app-docs"
    );
    assert.equal(
        canPasteFromClipboardInfo(
            makeSystemState({ capabilities: { canCopy: true, canCopyFolder: false } }),
            {
                effect: "copy",
                hasContent: true,
                hints: { hasDirectories: true },
                sourceOrigin: "internal",
                types: [CLIPBOARD_TYPE_SYSTEM_FS],
            }
        ),
        false,
        "Desktop mode must gate copied folders on canCopyFolder"
    );
    assert.equal(
        canPasteFromClipboardInfo(makeSystemState({ activeVaultPath: null }), {
            effect: "copy",
            hasContent: true,
            hints: { hasFolders: false },
            sourceOrigin: "internal",
            types: [CLIPBOARD_TYPE_VAULT_FILES],
        }),
        false,
        "Desktop mode without activeVaultPath must reject vault-only clipboard items"
    );
    assert.equal(
        canPasteFromClipboardInfo(sysState, {
            effect: "copy",
            hasContent: true,
            hints: {},
            sourceOrigin: "os",
            types: [CLIPBOARD_TYPE_TEXT],
        }),
        false,
        "Plain text alone must not enable file Paste"
    );

    const vaultState = makeVaultState({ capabilities: { canCopyFolder: false } });
    assert.equal(
        canPasteFromClipboardInfo(vaultState, {
            effect: "copy",
            hasContent: true,
            hints: { hasFolders: true },
            sourceOrigin: "internal",
            types: [CLIPBOARD_TYPE_VAULT_FILES],
        }),
        false,
        "Vault mode without canCopyFolder must disable pasting copied folders"
    );
    assert.equal(
        canPasteFromClipboardInfo(vaultState, {
            effect: "copy",
            hasContent: true,
            hints: {},
            sourceOrigin: "os",
            types: [CLIPBOARD_TYPE_SYSTEM_FS],
        }),
        false,
        "Vault mode cannot paste external OS system-fs paths"
    );
});

test("resolveClipboardPayloadEntries rejects traversal and BiDi paths while mapping app-docs vault entries into Desktop paths", async () => {
    const sysState = makeSystemState({ activeVaultPath: "/home/stefan/Vault" });
    const statted = [];
    const adapter = {
        async statPath(candidatePath) {
            statted.push(candidatePath);
            if (candidatePath === "/home/stefan/Vault/docs/guide.nom") {
                return makeEntry({ isNom: true, name: "guide.nom", path: candidatePath });
            }
            return null;
        },
    };
    const abort = new AbortController();
    const resolved = await resolveClipboardPayloadEntries(
        adapter,
        sysState,
        {
            dataByType: {
                [CLIPBOARD_TYPE_VAULT_FILES]: {
                    entries: [
                        { isDir: false, name: "guide.nom", relativePath: "docs/guide.nom" },
                        { isDir: false, name: "evil.txt", relativePath: "../escape.txt" },
                        { isDir: false, name: "bidi.txt", relativePath: "docs/\u202eevil.txt" },
                        { isDir: true, name: "notes", relativePath: "notes" },
                    ],
                },
            },
            types: [CLIPBOARD_TYPE_VAULT_FILES],
        },
        abort.signal
    );
    assert.deepEqual(
        resolved.map((entry) => ({ isDir: entry.isDir, path: entry.path })),
        [
            { isDir: false, path: "/home/stefan/Vault/docs/guide.nom" },
            { isDir: true, path: "/home/stefan/Vault/notes" },
        ]
    );
    assert.deepEqual(statted, ["/home/stefan/Vault/docs/guide.nom", "/home/stefan/Vault/notes"]);
});

test("createExplorerClipboardController coordinates cross-window Cut dimming, consumeCut, cancellation preservation, and permission guards", async () => {
    const harness = createMockPluginContext({
        enableVaultFilesV3: true,
        vaultPath: "/home/stefan/Vault",
    });
    const abortA = new AbortController();
    const abortB = new AbortController();
    const stateA = makeSystemState({ currentDir: "/home/stefan/Vault/docs", windowId: "win-a" });
    const stateB = makeSystemState({ currentDir: "/home/stefan/Vault/archive", windowId: "win-b" });
    const statusesA = [];
    const statusesB = [];
    let syncCountA = 0;
    let syncCountB = 0;
    let refreshCountA = 0;
    const transfers = [];
    let nextTransferResult = {
        cancelled: false,
        failed: [],
        outcomes: [{ destinationPath: "/home/stefan/Vault/archive/a.txt", errorCode: null, sourcePath: "/home/stefan/Vault/docs/a.txt", status: "ok" }],
        skipped: [],
        succeeded: [{ destinationPath: "/home/stefan/Vault/archive/a.txt", errorCode: null, sourcePath: "/home/stefan/Vault/docs/a.txt", status: "ok" }],
    };

    const adapterStub = {
        async statPath(pathText) {
            return makeEntry({ name: pathText.split("/").pop(), path: pathText });
        },
    };
    const fileOpsStub = {
        async executeTransfer(entries, targetDir, mode) {
            transfers.push({ entries: entries.map((e) => e.path), mode, targetDir });
            return nextTransferResult;
        },
    };

    const ctrlA = createExplorerClipboardController({
        adapter: adapterStub,
        context: harness.context,
        fileOps: fileOpsStub,
        getSelectedEntries: () => [makeEntry({ name: "a.txt", path: "/home/stefan/Vault/docs/a.txt" })],
        isInteractionBlocked: () => false,
        lifecycleSignal: abortA.signal,
        notifyStatus: (message, tone) => statusesA.push({ message, tone }),
        pluginId: PLUGIN_ID,
        scheduleRefresh: () => {
            refreshCountA += 1;
        },
        state: stateA,
        syncSelectionView: () => {
            syncCountA += 1;
        },
    });
    const ctrlB = createExplorerClipboardController({
        adapter: adapterStub,
        context: harness.context,
        fileOps: fileOpsStub,
        getSelectedEntries: () => [],
        isInteractionBlocked: () => false,
        lifecycleSignal: abortB.signal,
        notifyStatus: (message, tone) => statusesB.push({ message, tone }),
        pluginId: PLUGIN_ID,
        scheduleRefresh: () => {},
        state: stateB,
        syncSelectionView: () => {
            syncCountB += 1;
        },
    });

    const unsub = [
        harness.context.shell.on("clipboard:changed", (info) => {
            ctrlA.handleClipboardChanged(info);
            ctrlB.handleClipboardChanged(info);
        }),
        harness.context.shell.on("clipboard:consumed", (event) => {
            ctrlA.handleClipboardConsumed(event);
            ctrlB.handleClipboardConsumed(event);
        }),
        harness.context.shell.clipboard.onCutStateChange((cutState) => {
            ctrlA.handleCutStateChanged(cutState);
            ctrlB.handleCutStateChanged(cutState);
        }),
    ];

    try {
        // 1. Cut in Window A dims both Window A and sibling Window B via host cutKeys + onCutStateChange.
        const cutOk = await ctrlA.cutEntries([makeEntry({ name: "a.txt", path: "/home/stefan/Vault/docs/a.txt" })]);
        assert.equal(cutOk, true);
        assert.equal(stateA.clipboard.mode, "cut");
        assert.deepEqual(stateA.clipboard.paths, ["/home/stefan/Vault/docs/a.txt"]);
        assert.equal(harness.getHostCutState().active, true);
        assert.deepEqual([...harness.getHostCutState().keys], ["/home/stefan/Vault/docs/a.txt"]);
        assert.equal(stateB.clipboard.mode, "cut", "Sibling window must mirror active cut paths");
        assert.deepEqual(stateB.clipboard.paths, ["/home/stefan/Vault/docs/a.txt"]);
        assert.equal(ctrlB.canPaste(), true);
        assert.ok(syncCountA >= 1 && syncCountB >= 1);

        // 2. Cancelled paste in Window B preserves Cut state across both windows.
        nextTransferResult = { cancelled: true, failed: [], outcomes: [], skipped: [], succeeded: [] };
        const cancelledPaste = await ctrlB.pasteEntries();
        assert.equal(cancelledPaste.accepted, false);
        assert.equal(harness.getHostClipboardInfo().hasContent, true);
        assert.equal(stateA.clipboard.mode, "cut");
        assert.equal(stateB.clipboard.mode, "cut");

        // 3. Successful paste in Window B consumes Cut, clears dimming in both windows, and triggers refresh on A.
        nextTransferResult = {
            cancelled: false,
            failed: [],
            outcomes: [{ destinationPath: "/home/stefan/Vault/archive/a.txt", errorCode: null, sourcePath: "/home/stefan/Vault/docs/a.txt", status: "ok" }],
            skipped: [],
            succeeded: [{ destinationPath: "/home/stefan/Vault/archive/a.txt", errorCode: null, sourcePath: "/home/stefan/Vault/docs/a.txt", status: "ok" }],
        };
        const pasted = await ctrlB.pasteEntries();
        assert.equal(pasted.accepted, true);
        assert.equal(pasted.consumeCut, true);
        assert.equal(harness.getHostClipboardInfo().hasContent, false);
        assert.equal(harness.getHostCutState().active, false);
        assert.equal(stateA.clipboard.mode, "copy");
        assert.deepEqual(stateA.clipboard.paths, []);
        assert.equal(stateB.clipboard.mode, "copy");
        assert.deepEqual(stateB.clipboard.paths, []);
        assert.ok(refreshCountA >= 1, "Source window must refresh when cut item is consumed");
        assert.equal(transfers.at(-1).mode, "move");

        // 3b. Inactive host cut state update keeps clipboard clear; long >256B local cut paths stay intact in originating window.
        ctrlB.handleCutStateChanged({
            active: false,
            itemId: null,
            keys: [],
            revision: 99,
            sourceWindowId: null,
        });
        assert.equal(stateB.clipboard.mode, "copy");
        assert.deepEqual(stateB.clipboard.paths, []);

        const longPath = `/home/stefan/Vault/${"deep-folder-segment/".repeat(16)}long.txt`;
        assert.ok(Buffer.byteLength(longPath, "utf8") > 256);
        const longSpec = buildClipboardWriteSpec(stateA, [makeEntry({ name: "long.txt", path: longPath })], "cut");
        assert.equal(longSpec.spec.cutKeys, undefined, "paths > 256 UTF-8 bytes must be excluded from host cutKeys");
        await ctrlA.cutEntries([makeEntry({ name: "long.txt", path: longPath })]);
        assert.equal(stateA.clipboard.mode, "cut");
        assert.deepEqual(
            stateA.clipboard.paths,
            [longPath],
            "originating window must retain local cut dimming for >256B paths when host echoes empty cutKeys"
        );
        await harness.context.shell.clipboard.clear();

        // 3c. Out-of-order clipboard:consumed after clipboard:changed still refreshes the originating window.
        const refreshBeforeOutOfOrder = refreshCountA;
        ctrlA.handleClipboardConsumed({
            consumedByPluginId: "app-docs",
            id: "clip-out-of-order",
            sourcePluginId: PLUGIN_ID,
            sourceWindowId: "win-a",
        });
        assert.equal(
            refreshCountA,
            refreshBeforeOutOfOrder + 1,
            "Originating window must still schedule refresh if clipboard:changed cleared cut state first"
        );

        // 4. Unapproved clipboard permissions fail closed with actionable Settings -> Plugins guidance.
        const unapprovedHarness = createMockPluginContext({ approvedHostPermissions: [] });
        const deniedStatuses = [];
        const deniedCtrl = createExplorerClipboardController({
            adapter: adapterStub,
            context: unapprovedHarness.context,
            fileOps: fileOpsStub,
            getSelectedEntries: () => [],
            isInteractionBlocked: () => false,
            lifecycleSignal: abortA.signal,
            notifyStatus: (message, tone) => deniedStatuses.push({ message, tone }),
            pluginId: PLUGIN_ID,
            scheduleRefresh: () => {},
            state: makeSystemState(),
            syncSelectionView: () => {},
        });
        assert.equal(await deniedCtrl.copyEntries([makeEntry()]), false);
        assert.match(deniedStatuses.at(-1).message, /clipboard:write.*Settings -> Plugins/);
        assert.equal(deniedCtrl.canPaste(), false);
        const deniedPaste = await deniedCtrl.pasteEntries();
        assert.equal(deniedPaste.accepted, false);
        assert.match(deniedStatuses.at(-1).message, /clipboard:read.*Settings -> Plugins/);
    } finally {
        for (const dispose of unsub) {
            dispose();
        }
        abortA.abort();
        abortB.abort();
    }
});

test("clipboard builders, payload hydration, and sibling cut sync reject tilde shorthand paths", async () => {
    const sysState = makeSystemState();
    const tildeEntries = [
        makeEntry({ name: "~", path: "~" }),
        makeEntry({ name: "secret.txt", path: "~/secret.txt" }),
        makeEntry({ name: "win.txt", path: "~\\win.txt" }),
    ];
    assert.equal(
        buildClipboardWriteSpec(sysState, tildeEntries, "copy"),
        null,
        "buildClipboardWriteSpec must reject tilde shorthands in system mode"
    );

    const statted = [];
    const adapter = {
        async statPath(candidatePath) {
            statted.push(candidatePath);
            return makeEntry({ name: candidatePath.split("/").pop() || "file", path: candidatePath });
        },
    };
    const abort = new AbortController();
    const resolved = await resolveClipboardPayloadEntries(
        adapter,
        sysState,
        {
            dataByType: {
                [CLIPBOARD_TYPE_SYSTEM_FS]: {
                    entries: [
                        { isDir: false, name: "~", path: "~" },
                        { isDir: false, name: "secret.txt", path: "~/secret.txt" },
                        { isDir: false, name: "win.txt", path: "~\\win.txt" },
                        { isDir: false, name: "ok.txt", path: "/home/stefan/Vault/ok.txt" },
                    ],
                },
            },
            types: [CLIPBOARD_TYPE_SYSTEM_FS],
        },
        abort.signal
    );
    assert.deepEqual(
        resolved.map((entry) => entry.path),
        ["/home/stefan/Vault/ok.txt"],
        "resolveClipboardPayloadEntries must reject tilde shorthands"
    );
    assert.deepEqual(statted, ["/home/stefan/Vault/ok.txt"]);

    const ctrl = createExplorerClipboardController({
        adapter,
        context: { shell: {} },
        fileOps: { async executeTransfer() { return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] }; } },
        getSelectedEntries: () => [],
        isInteractionBlocked: () => false,
        lifecycleSignal: abort.signal,
        notifyStatus: () => {},
        pluginId: PLUGIN_ID,
        scheduleRefresh: () => {},
        state: sysState,
        syncSelectionView: () => {},
    });
    ctrl.handleCutStateChanged({
        active: true,
        itemId: "clip-tilde",
        keys: ["~", "~/secret.txt", "~\\win.txt"],
        revision: 1,
        sourceWindowId: "win-other",
    });
    assert.equal(sysState.clipboard.mode, "copy", "tilde-only host cut state must be ignored");
    assert.deepEqual(sysState.clipboard.paths, []);
    abort.abort();
});

test("copyEntries ignores stale write resolution when a newer clipboard cut superseded it", async () => {
    const abort = new AbortController();
    const state = makeSystemState({ windowId: "win-a" });
    state.clipboard = {
        clipboardId: "clip-newer-cut",
        entries: [],
        mode: "cut",
        paths: ["/home/stefan/Vault/docs/newer.txt"],
    };
    const emitted = [];
    const statuses = [];
    let resolveCopyWrite = null;
    let activeInfo = {
        effect: "cut",
        hasContent: true,
        id: "clip-newer-cut",
        sourcePluginId: PLUGIN_ID,
        sourceWindowId: "win-b",
        types: [CLIPBOARD_TYPE_SYSTEM_FS],
    };

    const ctrl = createExplorerClipboardController({
        adapter: { async statPath() { return null; } },
        context: {
            plugin: {
                approvedHostPermissions: ["clipboard:read", "clipboard:write"],
                origin: "external",
                permissions: ["clipboard:read", "clipboard:write"],
            },
            shell: {
                clipboard: {
                    getInfo: () => activeInfo,
                    async read() { return null; },
                    write() {
                        return new Promise((resolve) => {
                            resolveCopyWrite = resolve;
                        });
                    },
                },
                emit(topic, payload) {
                    emitted.push({ payload, topic });
                    return Promise.resolve();
                },
            },
        },
        fileOps: { async executeTransfer() { return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] }; } },
        getSelectedEntries: () => [],
        isInteractionBlocked: () => false,
        lifecycleSignal: abort.signal,
        notifyStatus: (message, tone) => statuses.push({ message, tone }),
        pluginId: PLUGIN_ID,
        scheduleRefresh: () => {},
        state,
        syncSelectionView: () => {},
    });

    const copyPromise = ctrl.copyEntries([makeEntry({ name: "old.txt", path: "/home/stefan/Vault/docs/old.txt" })]);
    resolveCopyWrite({
        effect: "copy",
        hasContent: true,
        id: "clip-stale-copy",
        sourcePluginId: PLUGIN_ID,
        sourceWindowId: "win-a",
        types: [CLIPBOARD_TYPE_SYSTEM_FS],
    });
    const copied = await copyPromise;
    assert.equal(copied, false, "superseded copy write must return false");
    assert.equal(state.clipboard.mode, "cut", "stale copy must NOT reset newer cut state");
    assert.deepEqual(state.clipboard.paths, ["/home/stefan/Vault/docs/newer.txt"]);
    assert.equal(emitted.length, 0, "stale copy must NOT broadcast sibling cut clear");
    assert.equal(statuses.length, 0, "stale copy must NOT emit stale Copied toast");
    abort.abort();
});

test("registerWindowClipboardTarget defers cut/copy broadcast and toast until matching clipboard:changed when canRead is true", async () => {
    const abort = new AbortController();
    const state = makeSystemState({ windowId: "win-1" });
    const emitted = [];
    const statuses = [];
    const selected = [makeEntry({ name: "report.md", path: "/home/stefan/Vault/docs/report.md" })];
    let registeredTarget = null;
    let currentInfo = {
        effect: "copy",
        hasContent: false,
        id: null,
        sourcePluginId: null,
        sourceWindowId: null,
        types: [],
    };

    const ctrl = createExplorerClipboardController({
        adapter: { async statPath() { return null; } },
        context: {
            plugin: {
                approvedHostPermissions: ["clipboard:read", "clipboard:write"],
                origin: "external",
                permissions: ["clipboard:read", "clipboard:write"],
            },
            shell: {
                clipboard: {
                    getInfo: () => currentInfo,
                    async read() { return null; },
                    async write() { return null; },
                },
                emit(topic, payload) {
                    emitted.push({ payload, topic });
                    return Promise.resolve();
                },
            },
        },
        fileOps: { async executeTransfer() { return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] }; } },
        getSelectedEntries: () => selected,
        isInteractionBlocked: () => false,
        lifecycleSignal: abort.signal,
        notifyStatus: (message, tone) => statuses.push({ message, tone }),
        pluginId: PLUGIN_ID,
        scheduleRefresh: () => {},
        state,
        syncSelectionView: () => {},
    });

    ctrl.registerWindowClipboardTarget({
        registerClipboardTarget(spec) {
            registeredTarget = spec;
            return () => {
                registeredTarget = null;
            };
        },
    });
    assert.ok(registeredTarget !== null);

    // 1. onCut returns spec (including host cutKeys) WITHOUT premature dimming or toast before host commits.
    const cutSpec = registeredTarget.onCut();
    assert.ok(cutSpec !== null);
    assert.deepEqual(cutSpec.cutKeys, ["/home/stefan/Vault/docs/report.md"]);
    assert.equal(state.clipboard.mode, "copy", "must not dim cut state before host clipboard:changed");
    assert.equal(emitted.length, 0, "must not emit legacy plugin clipboard-cut broadcast");
    assert.equal(statuses.length, 0, "must not toast Cut before host clipboard:changed");

    // 2. Host commits and fires matching clipboard:changed -> now dimming and toast fire without plugin event gossip.
    currentInfo = {
        effect: "cut",
        hasContent: true,
        id: "clip-50",
        sourcePluginId: PLUGIN_ID,
        sourceWindowId: "win-1",
        types: [CLIPBOARD_TYPE_SYSTEM_FS, CLIPBOARD_TYPE_VAULT_FILES],
    };
    ctrl.handleClipboardChanged(currentInfo);
    assert.equal(state.clipboard.mode, "cut");
    assert.equal(state.clipboard.clipboardId, "clip-50");
    assert.deepEqual(state.clipboard.paths, ["/home/stefan/Vault/docs/report.md"]);
    assert.equal(emitted.length, 0, "host tracks cut state natively without plugin clipboard-cut broadcast");
    assert.equal(statuses.length, 1);
    assert.equal(statuses[0].message, "Cut 1 item.");

    // 3. onCopy when host rejects (no matching clipboard:changed) preserves active cut state and emits no toast.
    const copySpec = registeredTarget.onCopy();
    assert.ok(copySpec !== null);
    assert.equal(state.clipboard.mode, "cut", "uncommitted onCopy must not clear cut state prematurely");
    assert.equal(statuses.length, 1, "uncommitted onCopy must not toast before clipboard:changed");

    // 4. Matching copy clipboard:changed commits copy clear + toast.
    currentInfo = {
        effect: "copy",
        hasContent: true,
        id: "clip-51",
        sourcePluginId: PLUGIN_ID,
        sourceWindowId: "win-1",
        types: [CLIPBOARD_TYPE_SYSTEM_FS, CLIPBOARD_TYPE_VAULT_FILES],
    };
    ctrl.handleClipboardChanged(currentInfo);
    assert.equal(state.clipboard.mode, "copy");
    assert.equal(emitted.length, 0);
    assert.equal(statuses.length, 2);
    assert.equal(statuses[1].message, "Copied 1 item to clipboard.");

    // 5. Write-only mode (canRead: false) falls back to immediate local commit/toast since clipboard:changed will not arrive.
    const writeOnlyState = makeSystemState({ windowId: "win-ro" });
    const writeOnlyStatuses = [];
    const writeOnlyEmitted = [];
    let writeOnlyTarget = null;
    const writeOnlyCtrl = createExplorerClipboardController({
        adapter: { async statPath() { return null; } },
        context: {
            plugin: {
                approvedHostPermissions: ["clipboard:write"],
                origin: "external",
                permissions: ["clipboard:read", "clipboard:write"],
            },
            shell: {
                clipboard: {
                    getInfo: () => ({ hasContent: false, id: null, types: [] }),
                    async read() { return null; },
                    async write() { return null; },
                },
                emit(topic, payload) {
                    writeOnlyEmitted.push({ payload, topic });
                    return Promise.resolve();
                },
            },
        },
        fileOps: { async executeTransfer() { return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] }; } },
        getSelectedEntries: () => selected,
        isInteractionBlocked: () => false,
        lifecycleSignal: abort.signal,
        notifyStatus: (message, tone) => writeOnlyStatuses.push({ message, tone }),
        pluginId: PLUGIN_ID,
        scheduleRefresh: () => {},
        state: writeOnlyState,
        syncSelectionView: () => {},
    });
    writeOnlyCtrl.registerWindowClipboardTarget({
        registerClipboardTarget(spec) {
            writeOnlyTarget = spec;
            return () => {};
        },
    });
    assert.ok(writeOnlyTarget.onCut() !== null);
    assert.equal(writeOnlyState.clipboard.mode, "cut");
    assert.equal(writeOnlyEmitted.length, 0);
    assert.equal(writeOnlyStatuses.length, 1);
    abort.abort();
});

test("legacy local paste broadcasts narrowed sibling cut paths on partial Cut and gates consumeCut on accepted", async () => {
    const abort = new AbortController();
    const state = makeSystemState({ currentDir: "/home/stefan/Vault/dest", windowId: "win-legacy" });
    const entryA = makeEntry({ name: "a.txt", path: "/home/stefan/Vault/src/a.txt" });
    const entryB = makeEntry({ name: "b.txt", path: "/home/stefan/Vault/src/b.txt" });
    const emitted = [];
    let nextResult = null;
    let mutateClipboardDuringTransfer = null;

    const ctrl = createExplorerClipboardController({
        adapter: { async statPath() { return null; } },
        context: {
            shell: {
                emit(topic, payload) {
                    emitted.push({ payload, topic });
                    return Promise.resolve();
                },
            },
        },
        fileOps: {
            async executeTransfer(_entries, _targetDir, _mode, options) {
                if (typeof mutateClipboardDuringTransfer === "function") {
                    mutateClipboardDuringTransfer();
                }
                options?.onBeforeRefresh?.(nextResult);
                return nextResult;
            },
        },
        getSelectedEntries: () => [],
        isInteractionBlocked: () => false,
        lifecycleSignal: abort.signal,
        notifyStatus: () => {},
        pluginId: PLUGIN_ID,
        scheduleRefresh: () => {},
        state,
        syncSelectionView: () => {},
    });

    await ctrl.cutEntries([entryA, entryB]);
    emitted.length = 0;

    // 1. Partial Cut completion moves only entryA -> narrows local remaining cut paths to [entryB.path].
    nextResult = {
        cancelled: false,
        failed: [{ destinationPath: null, errorCode: "eacces", sourcePath: entryB.path, status: "error" }],
        outcomes: [],
        skipped: [],
        succeeded: [{ destinationPath: "/home/stefan/Vault/dest/a.txt", errorCode: null, sourcePath: entryA.path, status: "ok" }],
    };
    const partial = await ctrl.pasteEntries();
    assert.equal(partial.accepted, true);
    assert.equal(partial.consumeCut, false);
    assert.deepEqual(state.clipboard.paths, [entryB.path]);
    assert.equal(emitted.length, 0, "legacy local paste keeps remaining cut paths locally without plugin event gossip");

    // 2. Failed paste where clipboard was cleared mid-await must report consumeCut: false (gated on accepted).
    mutateClipboardDuringTransfer = () => {
        state.clipboard.entries = [];
        state.clipboard.paths = [];
    };
    nextResult = {
        cancelled: true,
        failed: [],
        outcomes: [],
        skipped: [],
        succeeded: [],
    };
    const failed = await ctrl.pasteEntries();
    assert.equal(failed.accepted, false);
    assert.equal(failed.consumeCut, false, "consumeCut must require accepted === true");
    abort.abort();
});

test("staged registerWindowClipboardTarget survives unrelated clipboard:changed and ignores stale prior clipboard id", () => {
    const abort = new AbortController();
    const state = makeSystemState({ currentDir: "/home/stefan/Vault/docs", windowId: "win-1" });
    const entryA = makeEntry({ name: "a.txt", path: "/home/stefan/Vault/docs/a.txt" });
    const entryB = makeEntry({ name: "b.txt", path: "/home/stefan/Vault/docs/b.txt" });
    const emitted = [];
    const statuses = [];
    let activeInfo = {
        effect: "cut",
        hasContent: true,
        id: "clip-old",
        sourcePluginId: PLUGIN_ID,
        sourceWindowId: "win-1",
        types: [CLIPBOARD_TYPE_SYSTEM_FS],
    };
    let registeredTarget = null;
    let selected = [entryB];

    const ctrl = createExplorerClipboardController({
        adapter: { async statPath() { return null; } },
        context: {
            plugin: {
                approvedHostPermissions: ["clipboard:read", "clipboard:write"],
                origin: "external",
                permissions: ["clipboard:read", "clipboard:write"],
            },
            shell: {
                clipboard: {
                    getInfo: () => activeInfo,
                    async read() { return null; },
                    async write() { return activeInfo; },
                },
                emit(topic, payload) {
                    emitted.push({ payload, topic });
                    return Promise.resolve();
                },
            },
        },
        fileOps: { async executeTransfer() { return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] }; } },
        getSelectedEntries: () => selected,
        isInteractionBlocked: () => false,
        lifecycleSignal: abort.signal,
        notifyStatus: (message, tone) => statuses.push({ message, tone }),
        pluginId: PLUGIN_ID,
        scheduleRefresh: () => {},
        state,
        syncSelectionView: () => {},
    });
    ctrl.registerWindowClipboardTarget({
        registerClipboardTarget(spec) {
            registeredTarget = spec;
            return () => {};
        },
    });
    state.clipboard.mode = "cut";
    state.clipboard.clipboardId = "clip-old";
    state.clipboard.paths = [entryA.path];

    // Stage a new cut of entryB while host currently holds clip-old.
    const spec = registeredTarget.onCut();
    assert.ok(spec !== null);
    assert.equal(statuses.length, 0);

    // 1. Unrelated clipboard:changed from another plugin/OS must NOT drop pendingTargetWrite.
    ctrl.handleClipboardChanged({
        effect: "copy",
        hasContent: true,
        id: "clip-other",
        sourcePluginId: "app-docs",
        sourceWindowId: "docs-1",
        types: ["text/plain"],
    });
    assert.equal(statuses.length, 0, "unrelated clipboard:changed must not falsely commit staged cut");

    // 2. Delayed same-window clipboard:changed carrying the stale clip-old ID must NOT falsely commit.
    ctrl.handleClipboardChanged(activeInfo);
    assert.equal(statuses.length, 0, "stale prior clipboard ID must not commit newly staged cut");

    // 3. Matching new clipboard ID commits cut dimming, broadcast, and toast cleanly.
    activeInfo = {
        effect: "cut",
        hasContent: true,
        id: "clip-new",
        sourcePluginId: PLUGIN_ID,
        sourceWindowId: "win-1",
        types: [CLIPBOARD_TYPE_SYSTEM_FS],
    };
    ctrl.handleClipboardChanged(activeInfo);
    assert.equal(state.clipboard.mode, "cut");
    assert.equal(state.clipboard.clipboardId, "clip-new");
    assert.deepEqual(state.clipboard.paths, [entryB.path]);
    assert.equal(statuses.length, 1);
    assert.equal(emitted.length, 0);

    // 4. Malformed non-array cutState.keys fails closed without throwing.
    assert.deepEqual(sanitizeSiblingCutPaths(null, "system"), []);
    assert.deepEqual(sanitizeSiblingCutPaths(undefined, "vault"), []);
    assert.doesNotThrow(() => {
        ctrl.handleCutStateChanged({
            active: true,
            itemId: "clip-malformed",
            keys: null,
            sourceWindowId: "win-2",
        });
    });
    assert.equal(state.clipboard.mode, "copy", "malformed cutState from another item must clear stale cut state");
    abort.abort();
});

test("concurrent cut paste deduplicates by payload id and legacy lock, preserves superseding cut dimming, invalidates stale pendingTargetWrite on vault switch, and avoids getInfo in write-only mode", async (t) => {
    const abort = new AbortController();
    t.after(() => abort.abort());

    // 1. Concurrent double pasteEntries() for same cut payload.id must reject the second call immediately.
    const state = makeSystemState({ currentDir: "/home/stefan/Vault/dest", windowId: "win-race" });
    let transferCalls = 0;
    let resolveTransfer = null;
    const consumeCutIds = [];
    const cutPayload = {
        dataByType: {
            [CLIPBOARD_TYPE_SYSTEM_FS]: {
                entries: [{ isDir: false, name: "a.txt", path: "/home/stefan/Vault/src/a.txt" }],
            },
        },
        effect: "cut",
        id: "clip-cut-1",
        types: [CLIPBOARD_TYPE_SYSTEM_FS],
    };
    const ctrl = createExplorerClipboardController({
        adapter: {
            async statPath(candidatePath) {
                return makeEntry({ name: "a.txt", path: candidatePath });
            },
        },
        context: {
            plugin: {
                approvedHostPermissions: ["clipboard:read", "clipboard:write"],
                origin: "external",
                permissions: ["clipboard:read", "clipboard:write"],
            },
            shell: {
                clipboard: {
                    async consumeCut(id) {
                        consumeCutIds.push(id);
                    },
                    getInfo: () => ({
                        effect: "cut",
                        hasContent: true,
                        id: "clip-cut-1",
                        sourcePluginId: PLUGIN_ID,
                        sourceWindowId: "win-race",
                        types: [CLIPBOARD_TYPE_SYSTEM_FS],
                    }),
                    async read() {
                        return cutPayload;
                    },
                    async write() {
                        return null;
                    },
                },
            },
        },
        fileOps: {
            executeTransfer() {
                transferCalls += 1;
                return new Promise((resolve) => {
                    resolveTransfer = resolve;
                });
            },
        },
        getSelectedEntries: () => [makeEntry({ name: "staged.txt", path: "/home/stefan/Vault/src/staged.txt" })],
        isInteractionBlocked: () => false,
        lifecycleSignal: abort.signal,
        notifyStatus: () => {},
        pluginId: PLUGIN_ID,
        scheduleRefresh: () => {},
        state,
        syncSelectionView: () => {},
    });

    state.clipboard = {
        clipboardId: "clip-cut-1",
        entries: [makeEntry({ name: "a.txt", path: "/home/stefan/Vault/src/a.txt" })],
        mode: "cut",
        paths: ["/home/stefan/Vault/src/a.txt"],
    };

    const pasteFirst = ctrl.pasteEntries();
    await Promise.resolve();
    const pasteWhileStatting = await ctrl.pasteEntries();
    assert.equal(
        pasteWhileStatting.accepted,
        false,
        "concurrent double paste during payload hydration must be rejected immediately"
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(transferCalls, 1, "first paste must start exactly one move batch");
    const pasteWhileTransferring = await ctrl.pasteEntries();
    assert.equal(
        pasteWhileTransferring.accepted,
        false,
        "concurrent double paste while transfer is in-flight must be rejected immediately"
    );
    assert.equal(transferCalls, 1, "concurrent double paste must not start a second move batch");

    // 2. Superseding cut made while pasteFirst is in-flight must NOT lose .sf-item-cut dimming after consumeCut.
    state.clipboard = {
        clipboardId: "clip-cut-2",
        entries: [makeEntry({ name: "b.txt", path: "/home/stefan/Vault/src/b.txt" })],
        mode: "cut",
        paths: ["/home/stefan/Vault/src/b.txt"],
    };
    resolveTransfer({
        cancelled: false,
        failed: [],
        outcomes: [
            {
                destinationPath: "/home/stefan/Vault/dest/a.txt",
                errorCode: null,
                sourcePath: "/home/stefan/Vault/src/a.txt",
                status: "ok",
            },
        ],
        skipped: [],
        succeeded: [
            {
                destinationPath: "/home/stefan/Vault/dest/a.txt",
                errorCode: null,
                sourcePath: "/home/stefan/Vault/src/a.txt",
                status: "ok",
            },
        ],
    });
    const firstResult = await pasteFirst;
    assert.equal(firstResult.accepted, true);
    assert.equal(firstResult.consumeCut, true);
    assert.deepEqual(consumeCutIds, ["clip-cut-1"]);
    assert.equal(state.clipboard.mode, "cut", "superseding cut must preserve cut dimming after prior consumeCut");
    assert.equal(state.clipboard.clipboardId, "clip-cut-2");
    assert.deepEqual(state.clipboard.paths, ["/home/stefan/Vault/src/b.txt"]);

    // 3. Vault switch (historyEpoch bump) invalidates pendingTargetWrite; clearCutState() also clears pendingTargetWrite.
    let registeredTarget = null;
    ctrl.registerWindowClipboardTarget({
        registerClipboardTarget(spec) {
            registeredTarget = spec;
            return () => {};
        },
    });
    assert.ok(registeredTarget !== null);
    assert.ok(registeredTarget.onCut() !== null);
    state.historyEpoch += 1;
    state.clipboard = { clipboardId: null, entries: [], mode: "copy", paths: [] };
    ctrl.handleClipboardChanged({
        effect: "cut",
        hasContent: true,
        id: "clip-vault-a",
        sourcePluginId: PLUGIN_ID,
        sourceWindowId: "win-race",
        types: [CLIPBOARD_TYPE_SYSTEM_FS],
    });
    assert.equal(state.clipboard.mode, "copy", "vault switch must prevent committing stale Vault A pendingTargetWrite");
    assert.deepEqual(state.clipboard.paths, []);

    assert.ok(registeredTarget.onCut() !== null);
    ctrl.clearCutState();
    ctrl.handleClipboardChanged({
        effect: "cut",
        hasContent: true,
        id: "clip-cleared-pending",
        sourcePluginId: PLUGIN_ID,
        sourceWindowId: "win-race",
        types: [CLIPBOARD_TYPE_SYSTEM_FS],
    });
    assert.equal(state.clipboard.mode, "copy", "clearCutState must clear staged pendingTargetWrite");

    // 4. Legacy local cut-paste lock prevents simultaneous move batches on double pasteEntries().
    const legacyState = makeSystemState({ currentDir: "/home/stefan/Vault/dest", windowId: "win-legacy-lock" });
    legacyState.clipboard = {
        clipboardId: null,
        entries: [makeEntry({ name: "legacy.txt", path: "/home/stefan/Vault/src/legacy.txt" })],
        mode: "cut",
        paths: ["/home/stefan/Vault/src/legacy.txt"],
    };
    let legacyCalls = 0;
    let resolveLegacy = null;
    const legacyCtrl = createExplorerClipboardController({
        adapter: { async statPath() { return null; } },
        context: { shell: {} },
        fileOps: {
            executeTransfer() {
                legacyCalls += 1;
                return new Promise((resolve) => {
                    resolveLegacy = resolve;
                });
            },
        },
        getSelectedEntries: () => [],
        isInteractionBlocked: () => false,
        lifecycleSignal: abort.signal,
        notifyStatus: () => {},
        pluginId: PLUGIN_ID,
        scheduleRefresh: () => {},
        state: legacyState,
        syncSelectionView: () => {},
    });
    const legacyFirst = legacyCtrl.pasteEntries();
    const legacySecond = await legacyCtrl.pasteEntries();
    assert.equal(legacySecond.accepted, false, "legacy cut-paste lock must reject concurrent double paste");
    assert.equal(legacyCalls, 1);
    resolveLegacy({ cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] });
    await legacyFirst;

    // 5. Write-only grant (canRead: false, canWrite: true) must NOT call shell.clipboard.getInfo() inside copyEntries/cutEntries.
    let getInfoCalls = 0;
    const writeOnlyState = makeSystemState({ windowId: "win-wo" });
    const writeOnlyCtrl = createExplorerClipboardController({
        adapter: { async statPath() { return null; } },
        context: {
            plugin: {
                approvedHostPermissions: ["clipboard:write"],
                origin: "external",
                permissions: ["clipboard:read", "clipboard:write"],
            },
            shell: {
                clipboard: {
                    getInfo() {
                        getInfoCalls += 1;
                        throw Object.assign(new Error("permission_denied"), { code: "permission_denied" });
                    },
                    async read() {
                        return null;
                    },
                    async write() {
                        return {
                            effect: "cut",
                            hasContent: true,
                            id: "clip-wo-1",
                            sourcePluginId: PLUGIN_ID,
                            sourceWindowId: "win-wo",
                            types: [CLIPBOARD_TYPE_SYSTEM_FS],
                        };
                    },
                },
            },
        },
        fileOps: { async executeTransfer() { return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] }; } },
        getSelectedEntries: () => [],
        isInteractionBlocked: () => false,
        lifecycleSignal: abort.signal,
        notifyStatus: () => {},
        pluginId: PLUGIN_ID,
        scheduleRefresh: () => {},
        state: writeOnlyState,
        syncSelectionView: () => {},
    });
    const woOk = await writeOnlyCtrl.cutEntries([makeEntry({ name: "wo.txt", path: "/home/stefan/Vault/wo.txt" })]);
    assert.equal(woOk, true, "write-only cutEntries must succeed without calling getInfo()");
    assert.equal(getInfoCalls, 0, "isClipboardWriteStillCurrent must skip getInfo() when clipboardCaps.canRead is false");
    assert.equal(writeOnlyState.clipboard.mode, "cut");
});

test("hydrateTransferCandidates drops trashed entries by default (Wave 1A regression)", async (t) => {
    const abort = new AbortController();
    t.after(() => abort.abort());
    const adapter = {
        async statPath(candidatePath) {
            if (candidatePath.endsWith("trashed.txt")) {
                return makeEntry({ name: "trashed.txt", path: candidatePath, trashId: "trash-42" });
            }
            return makeEntry({ name: "live.txt", path: candidatePath, trashId: null });
        },
    };
    const hydrated = await hydrateTransferCandidates(
        adapter,
        [
            { entityId: null, isDir: false, name: "trashed.txt", path: "/home/stefan/Vault/trashed.txt" },
            { entityId: null, isDir: false, name: "live.txt", path: "/home/stefan/Vault/live.txt" },
        ],
        abort.signal
    );
    assert.ok(Array.isArray(hydrated));
    assert.deepEqual(
        hydrated.map((entry) => entry.path),
        ["/home/stefan/Vault/live.txt"],
        "hydrateTransferCandidates must drop statted entries with non-null trashId"
    );
});
