// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";
import { buildLeftPanelDom } from "../ui/file_browser_chrome_view.js";
import { createExplorerLocation } from "../ui/file_browser_model.js";
import { buildPaneDom } from "../ui/file_browser_pane_view.js";
import { createInitialExplorerState } from "../ui/file_browser_state.js";
import {
    buildEntryDragSpec,
    createExplorerTransferDragController,
    resolveIncomingTransferTarget,
    TRANSFER_TYPE_SYSTEM_FS,
    TRANSFER_TYPE_VAULT_FILES,
} from "../ui/file_browser_transfer_drag.js";
import { navigateLocation } from "../ui/file_browser_workspace.js";

function makeEntry(overrides = {}) {
    const isDir = Boolean(overrides.isDir);
    const name = overrides.name ?? (isDir ? "docs" : "note.md");
    const path = overrides.path ?? `/home/stefan/Vault/${name}`;
    return {
        childCount: isDir ? 0 : null,
        createdAtMs: 1796550000000,
        documentId: null,
        extension: isDir ? "" : name.split(".").pop() ?? "",
        isDir,
        isExecutable: false,
        isHidden: false,
        isNom: !isDir && name.endsWith(".nom"),
        isReadonly: false,
        isSymlink: false,
        mimeType: isDir ? "inode/directory" : "text/markdown",
        modifiedAtMs: 1796551000000,
        name,
        originalPath: null,
        path,
        permissionsText: null,
        sizeBytes: isDir ? 0 : 120,
        symlinkTarget: null,
        trashId: null,
        ...overrides,
    };
}

function makeCapabilities(overrides = {}) {
    return {
        canChmod: false,
        canCompress: false,
        canCopy: true,
        canDeleteNonNom: true,
        canMoveFolder: true,
        canOpenTerminal: true,
        canOpenWith: true,
        canRecents: true,
        canReveal: false,
        canTrash: true,
        canWatch: false,
        canWrite: true,
        homeLabel: "~",
        homePath: "/home/stefan",
        mode: "system",
        pathSeparator: "/",
        platform: "linux",
        ...overrides,
    };
}

function createMountedState(options = {}) {
    const documentObject = new MockDocument();
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.windowId = options.windowId ?? "win-1";
    state.capabilities = makeCapabilities(options.capabilities);
    state.activeVaultPath = "activeVaultPath" in options ? options.activeVaultPath : "/home/stefan/Vault";
    const initialPath =
        options.currentPath ?? (state.capabilities.mode === "vault" ? "docs" : "/home/stefan/Vault/docs");
    const loc = createExplorerLocation(
        { kind: "directory", path: initialPath, title: initialPath.split("/").pop() || "Vault" },
        state.capabilities.homeLabel
    );
    navigateLocation(state.navigation, loc, { replaceHistory: true });

    const leftRefs = buildLeftPanelDom(documentObject, STRATOMICON_UI);
    const paneRefs = buildPaneDom(documentObject, STRATOMICON_UI);
    documentObject.body.append(leftRefs.root, paneRefs.root);
    state.leftRefs = leftRefs;
    state.pane.refs = paneRefs;

    leftRefs.root.setBoundingRect({ bottom: 600, height: 600, left: 0, right: 200, top: 0, width: 200 });
    paneRefs.root.setBoundingRect({ bottom: 600, height: 600, left: 200, right: 900, top: 0, width: 700 });
    paneRefs.body.setBoundingRect({ bottom: 600, height: 520, left: 200, right: 900, top: 80, width: 700 });
    paneRefs.contentHost.setBoundingRect({ bottom: 600, height: 520, left: 200, right: 900, top: 80, width: 700 });

    return { documentObject, leftRefs, paneRefs, state };
}

test("buildEntryDragSpec advertises dual system-fs + vault-files types for in-vault Desktop paths and vault-files only in Vault mode", () => {
    const { state } = createMountedState({ activeVaultPath: "/home/stefan/Vault" });

    // In-vault Desktop file offers both system-fs-entries and vault-files with app-docs relativePath.
    const inVaultFile = makeEntry({
        documentId: "doc-42",
        name: "plan.md",
        path: "/home/stefan/Vault/docs/plan.md",
    });
    const dualSpec = buildEntryDragSpec(state, [inVaultFile]);
    assert.ok(dualSpec);
    assert.deepEqual(dualSpec.types, [TRANSFER_TYPE_SYSTEM_FS, TRANSFER_TYPE_VAULT_FILES]);
    assert.deepEqual(dualSpec.allowedEffects, ["move", "copy"]);
    assert.equal(dualSpec.preview.icon, "file-text");
    assert.equal(dualSpec.preview.label, "plan.md");
    assert.equal(dualSpec.payload.entries[0].relativePath, "docs/plan.md");
    assert.equal(dualSpec.payload.entries[0].entityId, "doc-42");
    assert.deepEqual(dualSpec.hints.kinds, ["file"]);

    // Mixed in-vault + out-of-vault or symlink entry omits stratomicon/vault-files.
    const externalFile = makeEntry({ name: "photo.png", path: "/home/stefan/Pictures/photo.png" });
    const externalSpec = buildEntryDragSpec(state, [inVaultFile, externalFile]);
    assert.ok(externalSpec);
    assert.deepEqual(externalSpec.types, [TRANSFER_TYPE_SYSTEM_FS]);
    assert.equal(externalSpec.preview.label, "2 items");

    const symlinkInVault = makeEntry({
        isSymlink: true,
        name: "link.md",
        path: "/home/stefan/Vault/docs/link.md",
    });
    assert.deepEqual(buildEntryDragSpec(state, [symlinkInVault])?.types, [TRANSFER_TYPE_SYSTEM_FS]);

    // Trashed entries cannot start a transfer drag.
    assert.equal(buildEntryDragSpec(state, [makeEntry({ trashId: "trash-1" })]), null);

    // Vault mode advertises only stratomicon/vault-files and omits copy for folders.
    const vaultCtx = createMountedState({
        capabilities: { canCopy: true, canMoveFolder: true, canTrash: false, mode: "vault" },
        currentPath: "docs",
    });
    const vaultFolderSpec = buildEntryDragSpec(vaultCtx.state, [
        makeEntry({ isDir: true, name: "sub", path: "docs/sub" }),
    ]);
    assert.ok(vaultFolderSpec);
    assert.deepEqual(vaultFolderSpec.types, [TRANSFER_TYPE_VAULT_FILES]);
    assert.deepEqual(vaultFolderSpec.allowedEffects, ["move"]);
    assert.equal(vaultFolderSpec.preview.icon, "folder");
});

test("resolveIncomingTransferTarget resolves folders, pane body, sidebar places, Trash, and pin zone while enforcing self/parent guards", () => {
    const { documentObject, leftRefs, paneRefs, state } = createMountedState({
        currentPath: "/home/stefan/Vault/docs",
    });

    const folderRow = documentObject.createElement("div");
    folderRow.setAttribute("data-sf-drop-dir", "/home/stefan/Vault/docs/sub");
    folderRow.setBoundingRect({ bottom: 160, height: 40, left: 220, right: 600, top: 120, width: 380 });
    paneRefs.contentHost.appendChild(folderRow);

    const trashButton = documentObject.createElement("button");
    trashButton.setAttribute("data-sf-drop-trash", "true");
    trashButton.setBoundingRect({ bottom: 120, height: 32, left: 10, right: 180, top: 88, width: 170 });
    leftRefs.viewsList.appendChild(trashButton);

    leftRefs.pinnedHeading.setBoundingRect({ bottom: 260, height: 24, left: 10, right: 180, top: 236, width: 170 });

    // Same-window Move onto pane body is rejected as no-op when dragged item's parent === current dir.
    const sameParentOffer = {
        allowedEffects: ["move", "copy"],
        hints: { allDirs: false, hasFolders: false, kinds: ["file"], mode: "system" },
        isSamePlugin: true,
        isSameWindow: true,
        itemCount: 1,
        localX: 400,
        localY: 300,
        requestedEffect: "move",
        samePluginMeta: {
            entries: [{ isDir: false, path: "/home/stefan/Vault/docs/note.md" }],
            mode: "system",
            sourceDir: "/home/stefan/Vault/docs",
            truncated: false,
        },
        types: [TRANSFER_TYPE_SYSTEM_FS, TRANSFER_TYPE_VAULT_FILES],
    };
    assert.equal(resolveIncomingTransferTarget(state, sameParentOffer), null);

    // Same-window Ctrl-Copy onto pane body is accepted (duplicates into folder).
    const sameParentCopy = resolveIncomingTransferTarget(state, { ...sameParentOffer, requestedEffect: "copy" });
    assert.equal(sameParentCopy?.kind, "directory");
    assert.equal(sameParentCopy?.effect, "copy");
    assert.equal(sameParentCopy?.isPaneBody, true);

    // Same-window Move from an expanded nested child onto pane body IS accepted (promotes to parent).
    const nestedChildMove = resolveIncomingTransferTarget(state, {
        ...sameParentOffer,
        samePluginMeta: {
            entries: [{ isDir: false, path: "/home/stefan/Vault/docs/sub/deep.md" }],
            mode: "system",
            sourceDir: "/home/stefan/Vault/docs",
            truncated: false,
        },
    });
    assert.equal(nestedChildMove?.kind, "directory");
    assert.equal(nestedChildMove?.path, "/home/stefan/Vault/docs");

    // Hovering child folder accepts Move into folder, unless dragging that folder itself.
    const folderHit = resolveIncomingTransferTarget(state, { ...sameParentOffer, localX: 300, localY: 140 });
    assert.equal(folderHit?.kind, "directory");
    assert.equal(folderHit?.path, "/home/stefan/Vault/docs/sub");

    const selfFolderDrop = resolveIncomingTransferTarget(state, {
        ...sameParentOffer,
        localX: 300,
        localY: 140,
        samePluginMeta: {
            entries: [{ isDir: true, path: "/home/stefan/Vault/docs/sub" }],
            mode: "system",
            sourceDir: "/home/stefan/Vault/docs",
            truncated: false,
        },
    });
    assert.equal(selfFolderDrop, null, "folder cannot drop onto itself");

    // Cross-window app-docs vault-files offer is accepted onto Desktop System-FS pane body.
    const appDocsOffer = {
        allowedEffects: ["move"],
        hints: { kinds: ["file"] },
        isSamePlugin: false,
        isSameWindow: false,
        itemCount: 1,
        localX: 400,
        localY: 300,
        requestedEffect: "move",
        sourcePluginId: "app-docs",
        sourceWindowId: "win-app-docs-1",
        types: [TRANSFER_TYPE_VAULT_FILES],
    };
    const appDocsMatch = resolveIncomingTransferTarget(state, appDocsOffer);
    assert.equal(appDocsMatch?.kind, "directory");
    assert.equal(appDocsMatch?.path, "/home/stefan/Vault/docs");

    // Hovering Trash accepts same-plugin System-FS entries; hovering PINNED heading accepts unpinned folder.
    const trashHit = resolveIncomingTransferTarget(state, { ...sameParentOffer, localX: 50, localY: 100 });
    assert.equal(trashHit?.kind, "trash");

    const pinHit = resolveIncomingTransferTarget(state, {
        ...sameParentOffer,
        hints: { allDirs: true, hasFolders: true, kinds: ["folder"], mode: "system" },
        localX: 50,
        localY: 245,
        samePluginMeta: {
            entries: [{ isDir: true, path: "/home/stefan/Vault/docs/sub" }],
            mode: "system",
            sourceDir: "/home/stefan/Vault/docs",
            truncated: false,
        },
    });
    assert.equal(pinHit?.kind, "pin");
});

test("createExplorerTransferDragController commits app-docs drops, rejects unsafe traversal payloads, and cleans up CSS highlights", async () => {
    const { paneRefs, state } = createMountedState({
        activeVaultPath: "/home/stefan/Vault",
        currentPath: "/home/stefan/Vault/archive",
    });
    const lifecycleController = new AbortController();
    const droppedTransfers = [];
    let refreshedCount = 0;

    let registeredSpec = null;
    let resolveStartDrag = null;
    const windowShell = {
        registerDropTarget(spec) {
            registeredSpec = spec;
            return () => {
                registeredSpec = null;
            };
        },
        startDrag() {
            return new Promise((resolve) => {
                resolveStartDrag = resolve;
            });
        },
    };
    state.windowShell = windowShell;

    const controller = {
        actions: {
            async executeDroppedTransfer(entries, targetDir, mode) {
                droppedTransfers.push({ entries, mode, targetDir });
                return { failed: [], outcomes: [], skipped: [], succeeded: entries.map((e) => ({ sourcePath: e.path })) };
            },
            async pinFolders() {},
            async trashDroppedEntries() {
                return true;
            },
        },
        isInteractionBlocked: () => false,
        async refreshAllPanes() {
            refreshedCount += 1;
        },
    };
    const adapter = {
        async statPath(pathValue) {
            return makeEntry({ name: pathValue.split("/").pop(), path: pathValue });
        },
    };

    const transferDrag = createExplorerTransferDragController({
        adapter,
        controller,
        lifecycleSignal: lifecycleController.signal,
        state,
    });
    transferDrag.registerDropTarget(windowShell);
    assert.ok(registeredSpec);

    // 1. Incoming app-docs drop resolves relativePath -> activeVaultPath system path and filters traversal paths.
    const overResult = registeredSpec.onDragOver({
        allowedEffects: ["move"],
        hints: { kinds: ["file"] },
        isSamePlugin: false,
        isSameWindow: false,
        itemCount: 2,
        localX: 350,
        localY: 250,
        requestedEffect: "move",
        sourcePluginId: "app-docs",
        sourceWindowId: "win-app-docs-1",
        types: [TRANSFER_TYPE_VAULT_FILES],
    });
    assert.equal(overResult.accepted, true);
    assert.equal(paneRefs.body.classList.contains("sf-drop-target-pane"), true);

    const dropResult = await registeredSpec.onDrop({
        allowedEffects: ["move"],
        effect: "move",
        hints: { kinds: ["file"] },
        isSamePlugin: false,
        isSameWindow: false,
        itemCount: 2,
        localX: 350,
        localY: 250,
        payload: {
            entries: [
                { displayName: "guide.md", entityId: "doc-9", kind: "file", relativePath: "docs/guide.md" },
                { displayName: "evil.md", entityId: null, kind: "file", relativePath: "../etc/passwd" },
                { displayName: "internal.nom", entityId: null, kind: "file", relativePath: ".stratomicon/config.nom" },
            ],
        },
        requestedEffect: "move",
        sourcePluginId: "app-docs",
        sourceWindowId: "win-app-docs-1",
        types: [TRANSFER_TYPE_VAULT_FILES],
    });
    assert.equal(dropResult.accepted, true);
    assert.equal(paneRefs.body.classList.contains("sf-drop-target-pane"), false);
    assert.equal(droppedTransfers.length, 1);
    assert.equal(droppedTransfers[0].targetDir, "/home/stefan/Vault/archive");
    assert.deepEqual(
        droppedTransfers[0].entries.map((entry) => entry.path),
        ["/home/stefan/Vault/docs/guide.md"]
    );

    // 2. Outgoing drag marks dragging class, suppresses click, and refreshes source window on cross-window move.
    const sourceNode = state.pane.refs.contentHost;
    const started = transferDrag.startEntryDrag(
        /** @type {any} */ ({ button: 0, clientX: 250, clientY: 150, pointerId: 1 }),
        [makeEntry({ name: "plan.md", path: "/home/stefan/Vault/archive/plan.md" })],
        sourceNode
    );
    assert.equal(started, true);
    assert.equal(sourceNode.classList.contains("sf-item-dragging"), true);

    resolveStartDrag({ accepted: true, cancelled: false, effect: "move", targetWindowId: "win-2" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(sourceNode.classList.contains("sf-item-dragging"), false);
    assert.equal(transferDrag.shouldSuppressClick(), true);
    assert.equal(refreshedCount, 1);

    transferDrag.dispose();
    assert.equal(registeredSpec, null);
});
