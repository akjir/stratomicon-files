// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import {
    buildClipboardWriteSpec,
    canPasteFromClipboardInfo,
    CLIPBOARD_TYPE_NOM_ENTITIES,
    CLIPBOARD_TYPE_SYSTEM_FS,
    CLIPBOARD_TYPE_TEXT,
    CLIPBOARD_TYPE_VAULT_FILES,
    createExplorerClipboardController,
    resolveClipboardCapabilities,
    resolveClipboardPayloadEntries,
} from "../ui/file_browser_clipboard.js";
import { createExplorerLocation, PLUGIN_ID } from "../ui/file_browser_model.js";
import { createInitialExplorerState } from "../ui/file_browser_state.js";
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
        harness.context.shell.on(`${PLUGIN_ID}:clipboard-cut`, (payload) => {
            ctrlA.handleSiblingCutSync(payload);
            ctrlB.handleSiblingCutSync(payload);
        }),
    ];

    try {
        // 1. Cut in Window A dims both Window A and sibling Window B.
        const cutOk = await ctrlA.cutEntries([makeEntry({ name: "a.txt", path: "/home/stefan/Vault/docs/a.txt" })]);
        assert.equal(cutOk, true);
        assert.equal(stateA.clipboard.mode, "cut");
        assert.deepEqual(stateA.clipboard.paths, ["/home/stefan/Vault/docs/a.txt"]);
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
        assert.equal(stateA.clipboard.mode, "copy");
        assert.deepEqual(stateA.clipboard.paths, []);
        assert.equal(stateB.clipboard.mode, "copy");
        assert.deepEqual(stateB.clipboard.paths, []);
        assert.ok(refreshCountA >= 1, "Source window must refresh when cut item is consumed");
        assert.equal(transfers.at(-1).mode, "move");

        // 3b. Late committed sibling cut broadcast after clipboard cleared must not resurrect stale dimming.
        ctrlB.handleSiblingCutSync({
            clear: false,
            clipboardId: "clip-stale-99",
            mode: "system",
            paths: ["/home/stefan/Vault/docs/a.txt"],
            sourceWindowId: "win-a",
        });
        assert.equal(
            stateB.clipboard.mode,
            "copy",
            "Committed cut broadcast must be ignored when host clipboard is empty"
        );
        assert.deepEqual(stateB.clipboard.paths, []);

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
