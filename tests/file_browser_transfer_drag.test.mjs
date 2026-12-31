// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { createExplorerLocation } from "../ui/domain/file_browser_model.js";
import { createInitialExplorerState } from "../ui/domain/file_browser_state.js";
import {
    canPinDirectoryPaths,
    resolveIncomingTransferTarget,
} from "../ui/shell/file_browser_transfer_hit_test.js";
import { navigateLocation } from "../ui/domain/file_browser_workspace.js";
import {
    buildEntryDragSpec,
    createExplorerTransferDragController,
    TRANSFER_TYPE_SYSTEM_FS,
    TRANSFER_TYPE_VAULT_FILES,
} from "../ui/shell/file_browser_transfer_drag.js";
import { buildLeftPanelDom } from "../ui/views/file_browser_chrome_view.js";
import { buildPaneDom } from "../ui/views/file_browser_pane_view.js";
import { MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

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

test("buildEntryDragSpec bounds samePluginMeta <= 28_000 UTF-8 bytes, bounds payload in O(N) with count parity, and rejects tilde paths", () => {
    const { state } = createMountedState({ activeVaultPath: "/home/stefan/Vault" });

    // 1. Tilde shorthand outgoing paths are rejected.
    assert.equal(
        buildEntryDragSpec(state, [makeEntry({ name: "secret.txt", path: "~/secret.txt" })]) === null,
        true,
        "buildEntryDragSpec must reject tilde shorthands"
    );

    // 2. 25 entries with long paths (< 160 count) must cap samePluginMeta <= 28_000 UTF-8 bytes and set truncated: true.
    const longEntries = Array.from({ length: 25 }, (_, index) => {
        const segment = `${"a".repeat(1450)}-${index}.txt`;
        return makeEntry({ name: segment, path: `/home/stefan/Vault/docs/${segment}` });
    });
    const longSpec = buildEntryDragSpec(state, longEntries);
    assert.ok(longSpec !== null);
    const metaBytes = new TextEncoder().encode(JSON.stringify(longSpec.samePluginMeta)).byteLength;
    assert.equal(metaBytes <= 28_000, true, `expected samePluginMeta <= 28_000 bytes, got ${metaBytes}`);
    assert.equal(longSpec.samePluginMeta.truncated, true, "byte-capped samePluginMeta must set truncated: true");
    assert.equal(longSpec.samePluginMeta.entries.length < 25, true);

    // 3. > 160 short entries still set truncated: true and cap at 160.
    const manyShort = Array.from({ length: 165 }, (_, index) =>
        makeEntry({ name: `f-${index}.txt`, path: `/home/stefan/Vault/docs/f-${index}.txt` })
    );
    const manyShortSpec = buildEntryDragSpec(state, manyShort);
    assert.ok(manyShortSpec !== null);
    assert.equal(manyShortSpec.samePluginMeta.truncated, true);
    assert.equal(manyShortSpec.samePluginMeta.entries.length, 160);

    // 4. Payload exceeding 240_000 bytes trims entries and aligns itemCount & preview.count with boundedPayload.entries.length.
    const hugeEntries = Array.from({ length: 220 }, (_, index) => {
        const segment = `${"b".repeat(800)}-${index}.txt`;
        return makeEntry({ name: segment, path: `/home/stefan/Vault/docs/${segment}` });
    });
    const hugeSpec = buildEntryDragSpec(state, hugeEntries);
    assert.ok(hugeSpec !== null);
    const payloadBytes = new TextEncoder().encode(JSON.stringify(hugeSpec.payload)).byteLength;
    assert.equal(payloadBytes <= 240_000, true, `expected payload <= 240_000 bytes, got ${payloadBytes}`);
    assert.equal(hugeSpec.payload.entries.length < hugeEntries.length, true);
    assert.equal(hugeSpec.itemCount, hugeSpec.payload.entries.length, "itemCount must match bounded payload count");
    assert.equal(hugeSpec.preview.count, hugeSpec.payload.entries.length, "preview.count must match bounded payload count");
    assert.equal(hugeSpec.preview.label, `${hugeSpec.payload.entries.length} items`);
});

test("resolveIncomingTransferTarget honors supportsFolderCopy for Vault folder Ctrl-drag and System canCopyFolder: false", () => {
    const vaultWithFolderCopy = createMountedState({
        capabilities: { canCopy: true, canCopyFolder: true, canMoveFolder: true, canTrash: false, mode: "vault" },
        currentPath: "archive",
    });
    const folderCopyOffer = {
        allowedEffects: ["move", "copy"],
        hints: { allDirs: true, hasFolders: true, kinds: ["folder"], mode: "vault" },
        isSamePlugin: true,
        isSameWindow: false,
        itemCount: 1,
        localX: 400,
        localY: 300,
        requestedEffect: "copy",
        samePluginMeta: {
            entries: [{ isDir: true, path: "docs/sub" }],
            mode: "vault",
            sourceDir: "docs",
            truncated: false,
        },
        types: [TRANSFER_TYPE_VAULT_FILES],
    };
    const vaultMatch = resolveIncomingTransferTarget(vaultWithFolderCopy.state, folderCopyOffer);
    assert.equal(vaultMatch?.kind, "directory", "Vault mode with canCopyFolder: true must accept folder Ctrl-Copy");
    assert.equal(vaultMatch?.effect, "copy");

    const systemNoFolderCopy = createMountedState({
        capabilities: { canCopy: true, canCopyFolder: false, canMoveFolder: true, mode: "system" },
        currentPath: "/home/stefan/Vault/archive",
    });
    const sysMatch = resolveIncomingTransferTarget(systemNoFolderCopy.state, {
        ...folderCopyOffer,
        hints: { allDirs: true, hasFolders: true, kinds: ["folder"], mode: "system" },
        samePluginMeta: {
            entries: [{ isDir: true, path: "/home/stefan/Vault/docs/sub" }],
            mode: "system",
            sourceDir: "/home/stefan/Vault/docs",
            truncated: false,
        },
        types: [TRANSFER_TYPE_SYSTEM_FS],
    });
    assert.equal(sysMatch, null, "System mode with canCopyFolder: false must reject folder Ctrl-Copy");
});

test("createExplorerTransferDragController enforces tilde guard, 256 candidate cap, historyEpoch/abort checks, drag token, and sync throw cleanup", async () => {
    const { state } = createMountedState({
        activeVaultPath: "/home/stefan/Vault",
        currentPath: "/home/stefan/Vault/archive",
    });
    const lifecycleController = new AbortController();
    const droppedTransfers = [];
    const statted = [];
    let registeredSpec = null;
    let startDragImpl = null;

    const windowShell = {
        registerDropTarget(spec) {
            registeredSpec = spec;
            return () => {
                registeredSpec = null;
            };
        },
        startDrag(pointerEvent, spec) {
            return startDragImpl(pointerEvent, spec);
        },
    };
    state.windowShell = windowShell;

    const controller = {
        actions: {
            async executeDroppedTransfer(entries, targetDir, mode) {
                droppedTransfers.push({ count: entries.length, mode, paths: entries.map((e) => e.path), targetDir });
                return { failed: [], outcomes: [], skipped: [], succeeded: entries.map((e) => ({ sourcePath: e.path })) };
            },
            async pinFolders() {},
            async trashDroppedEntries() { return true; },
        },
        isInteractionBlocked: () => false,
        async refreshAllPanes() {},
    };
    let onStat = null;
    const adapter = {
        async statPath(pathValue) {
            statted.push(pathValue);
            onStat?.(pathValue);
            return makeEntry({ name: pathValue.split("/").pop() || "file", path: pathValue });
        },
    };

    const transferDrag = createExplorerTransferDragController({
        adapter,
        controller,
        lifecycleSignal: lifecycleController.signal,
        state,
    });
    transferDrag.registerDropTarget(windowShell);

    // 1. Incoming drop rejects tilde shorthands and caps candidates at 256.
    const incomingEntries = [
        { isDir: false, name: "tilde-home", path: "~" },
        { isDir: false, name: "tilde-posix", path: "~/secret.txt" },
        { isDir: false, name: "tilde-win", path: "~\\secret.txt" },
        ...Array.from({ length: 270 }, (_, index) => ({
            isDir: false,
            name: `f-${index}.txt`,
            path: `/home/stefan/Vault/src/f-${index}.txt`,
        })),
    ];
    const cappedDrop = await registeredSpec.onDrop({
        allowedEffects: ["move"],
        effect: "move",
        hints: { kinds: ["file"], mode: "system" },
        isSamePlugin: true,
        isSameWindow: false,
        itemCount: incomingEntries.length,
        localX: 350,
        localY: 250,
        payload: { entries: incomingEntries },
        requestedEffect: "move",
        sourcePluginId: "stratomicon-files",
        sourceWindowId: "win-2",
        types: [TRANSFER_TYPE_SYSTEM_FS],
    });
    assert.equal(cappedDrop.accepted, true);
    assert.equal(droppedTransfers[0].count, 256, "drop candidates must be capped at 256");
    assert.equal(
        droppedTransfers[0].paths.some((itemPath) => itemPath.startsWith("~")),
        false,
        "incoming tilde shorthands must be rejected"
    );

    // 2. historyEpoch change during statPath aborts commitIncomingTransfer before executeDroppedTransfer.
    droppedTransfers.length = 0;
    onStat = () => {
        state.historyEpoch += 1;
    };
    const epochResult = await registeredSpec.onDrop({
        allowedEffects: ["move"],
        effect: "move",
        hints: { kinds: ["file"], mode: "system" },
        isSamePlugin: true,
        isSameWindow: false,
        itemCount: 1,
        localX: 350,
        localY: 250,
        payload: { entries: [{ isDir: false, name: "a.txt", path: "/home/stefan/Vault/src/a.txt" }] },
        requestedEffect: "move",
        sourcePluginId: "stratomicon-files",
        sourceWindowId: "win-2",
        types: [TRANSFER_TYPE_SYSTEM_FS],
    });
    assert.equal(epochResult.accepted, false, "historyEpoch change mid-drop must reject transfer");
    assert.equal(droppedTransfers.length, 0);
    onStat = null;

    // 2b. Aborting lifecycleSignal inside a statPath chunk stops before next chunk and rejects drop.
    const abortableCtrl = new AbortController();
    const abortStatted = [];
    let abortDropSpec = null;
    const abortDrag = createExplorerTransferDragController({
        adapter: {
            async statPath(pathValue) {
                abortStatted.push(pathValue);
                if (abortStatted.length === 1) {
                    abortableCtrl.abort();
                }
                return makeEntry({ name: pathValue.split("/").pop() || "file", path: pathValue });
            },
        },
        controller,
        lifecycleSignal: abortableCtrl.signal,
        state,
    });
    abortDrag.registerDropTarget({
        registerDropTarget(spec) {
            abortDropSpec = spec;
            return () => {};
        },
    });
    const twelveEntries = Array.from({ length: 12 }, (_, index) => ({
        isDir: false,
        name: `chunk-${index}.txt`,
        path: `/home/stefan/Vault/src/chunk-${index}.txt`,
    }));
    const abortedDrop = await abortDropSpec.onDrop({
        allowedEffects: ["move"],
        effect: "move",
        hints: { kinds: ["file"], mode: "system" },
        isSamePlugin: true,
        isSameWindow: false,
        itemCount: twelveEntries.length,
        localX: 350,
        localY: 250,
        payload: { entries: twelveEntries },
        requestedEffect: "move",
        sourcePluginId: "stratomicon-files",
        sourceWindowId: "win-2",
        types: [TRANSFER_TYPE_SYSTEM_FS],
    });
    assert.equal(abortedDrop.accepted, false, "mid-chunk abort must reject drop");
    assert.equal(abortStatted.length <= 8, true, "must not start second chunk after abort");
    assert.equal(droppedTransfers.length, 0);
    abortDrag.dispose();

    // 3. Synchronous throw in windowShell.startDrag cleans up .sf-item-dragging cleanly.
    const nodeA = state.pane.refs.contentHost;
    startDragImpl = () => {
        throw new Error("sync drag start boom");
    };
    assert.doesNotThrow(() => {
        transferDrag.startEntryDrag(
            /** @type {any} */ ({ button: 0, clientX: 250, clientY: 150, pointerId: 1 }),
            [makeEntry({ name: "a.txt", path: "/home/stefan/Vault/archive/a.txt" })],
            nodeA
        );
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(nodeA.classList.contains("sf-item-dragging"), false, "sync throw must clear .sf-item-dragging");

    // 4. Overlapping drags: settling drag #1 must NOT clear .sf-item-dragging owned by drag #2.
    const nodeB = state.pane.refs.body;
    let resolveDrag1 = null;
    let resolveDrag2 = null;
    startDragImpl = () =>
        new Promise((resolve) => {
            if (!resolveDrag1) {
                resolveDrag1 = resolve;
            } else {
                resolveDrag2 = resolve;
            }
        });
    assert.equal(
        transferDrag.startEntryDrag(
            /** @type {any} */ ({ button: 0, clientX: 250, clientY: 150, pointerId: 1 }),
            [makeEntry({ name: "a.txt", path: "/home/stefan/Vault/archive/a.txt" })],
            nodeA
        ),
        true
    );
    assert.equal(
        transferDrag.startEntryDrag(
            /** @type {any} */ ({ button: 0, clientX: 260, clientY: 160, pointerId: 2 }),
            [makeEntry({ name: "b.txt", path: "/home/stefan/Vault/archive/b.txt" })],
            nodeB
        ),
        true
    );
    assert.equal(nodeB.classList.contains("sf-item-dragging"), true);
    resolveDrag1({ accepted: false, cancelled: true, effect: "none", targetWindowId: null });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
        nodeB.classList.contains("sf-item-dragging"),
        true,
        "settling stale drag #1 must not strip dragging class from active drag #2"
    );
    resolveDrag2({ accepted: false, cancelled: true, effect: "none", targetWindowId: null });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(nodeB.classList.contains("sf-item-dragging"), false);

    transferDrag.dispose();
});

test("transfer hit-test uses O(1) elementFromPoint fast path without querySelectorAll scan and memoizes pinnedKeys by array identity", () => {
    const { documentObject, leftRefs, paneRefs, state } = createMountedState({
        currentPath: "/home/stefan/Vault/docs",
    });
    const folderRow = documentObject.createElement("div");
    folderRow.setAttribute("data-sf-drop-dir", "/home/stefan/Vault/docs/sub");
    folderRow.setBoundingRect({ bottom: 160, height: 40, left: 220, right: 600, top: 120, width: 380 });
    const innerLabel = documentObject.createElement("span");
    folderRow.appendChild(innerLabel);
    paneRefs.contentHost.appendChild(folderRow);

    let queryAllCalls = 0;
    const origQueryAll = paneRefs.root.querySelectorAll.bind(paneRefs.root);
    paneRefs.root.querySelectorAll = (selector) => {
        queryAllCalls += 1;
        return origQueryAll(selector);
    };

    // Wire elementFromPoint on ownerDocument so O(1) fast path runs without scanning querySelectorAll.
    documentObject.elementFromPoint = (x, y) => (x === 300 && y === 140 ? innerLabel : null);
    const offer = {
        allowedEffects: ["move", "copy"],
        hints: { allDirs: false, hasFolders: false, kinds: ["file"], mode: "system" },
        isSamePlugin: true,
        isSameWindow: true,
        itemCount: 1,
        localX: 300,
        localY: 140,
        requestedEffect: "move",
        samePluginMeta: {
            entries: [{ isDir: false, path: "/home/stefan/Vault/docs/note.md" }],
            mode: "system",
            sourceDir: "/home/stefan/Vault/docs",
            truncated: false,
        },
        types: [TRANSFER_TYPE_SYSTEM_FS],
    };
    const fastHit = resolveIncomingTransferTarget(state, offer);
    assert.equal(fastHit?.kind, "directory");
    assert.equal(fastHit?.path, "/home/stefan/Vault/docs/sub");
    assert.equal(queryAllCalls, 0, "O(1) elementFromPoint fast path must avoid querySelectorAll scan");

    // Verify memoized pinnedKeys respects pinnedPaths updates when array reference changes.
    state.config.pinnedPaths = ["/home/stefan/Vault/docs/sub"];
    assert.equal(canPinDirectoryPaths(state, ["/home/stefan/Vault/docs/sub"]), false);
    assert.equal(canPinDirectoryPaths(state, ["/home/stefan/Vault/docs/other"]), true);
    state.config.pinnedPaths = ["/home/stefan/Vault/docs/other"];
    assert.equal(canPinDirectoryPaths(state, ["/home/stefan/Vault/docs/sub"]), true);
    assert.equal(canPinDirectoryPaths(state, ["/home/stefan/Vault/docs/other"]), false);

    // Overflowing sidebar clips out-of-viewport leftRefs items cleanly even with elementFromPoint.
    leftRefs.root.scrollHeight = 900;
    leftRefs.root.clientHeight = 600;
    assert.equal(resolveIncomingTransferTarget(state, { ...offer, localX: 50, localY: 750 }), null);
});
