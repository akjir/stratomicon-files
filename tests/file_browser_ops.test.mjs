// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { createExplorerLocation, getExplorerViewState } from "../ui/domain/file_browser_model.js";
import {
    clearRefreshTimer,
    createInitialExplorerState,
    createPaneRuntimeState,
    resetPaneRuntimeState,
    trimPaneRuntimeCaches,
    usesStratomiconFileHandling,
} from "../ui/domain/file_browser_state.js";
import { navigateLocation } from "../ui/domain/file_browser_workspace.js";
import {
    applyInitialLocalPathTarget,
    createOpenLinkCoordinationState,
    recordPendingLaunchLinkEcho,
    runOpenLocalPathLink,
} from "../ui/ops/file_browser_links.js";
import { createPaneLoader } from "../ui/ops/file_browser_loader.js";
import { createFileOperations } from "../ui/ops/file_browser_ops.js";
import {
    collectOpenSiblingPaths,
    copyPathText,
    createMoveUndoAction,
    createUndoHistoryController,
    deduplicateValidSystemPaths,
} from "../ui/ops/file_browser_ops_helpers.js";
import {
    hideSidebarPlace,
    pinSidebarFolders,
    reorderSidebarPinnedPath,
    toggleSidebarPin,
} from "../ui/ops/file_browser_session.js";
import { createExplorerThumbnailService } from "../ui/ops/file_browser_thumbnails.js";
import { createMockThumbnailsApi, MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

const { createOverlayService } = STRATOMICON_UI.overlays;
function makeEntry(overrides = {}) {
    const path = overrides.path ?? "/home/stefan/file.txt";
    const name = overrides.name ?? path.split(/[\\/]/).pop() ?? "file.txt";
    const isDir = Boolean(overrides.isDir);
    return {
        childCount: isDir ? 0 : null,
        createdAtMs: 1796550000000,
        documentId: null,
        extension: isDir ? "" : name.includes(".") ? name.split(".").pop().toLowerCase() : "",
        isDir,
        isExecutable: false,
        isHidden: name.startsWith("."),
        isNom: !isDir && name.endsWith(".nom"),
        isReadonly: false,
        isSymlink: false,
        mimeType: isDir ? "inode/directory" : "text/plain",
        modifiedAtMs: 1796551000000,
        name,
        originalPath: null,
        path,
        permissionsText: isDir ? "rwxr-xr-x" : "rw-r--r--",
        sizeBytes: isDir ? 0 : 64,
        symlinkTarget: null,
        trashId: null,
        ...overrides,
    };
}
function makeCapabilities(overrides = {}) {
    return {
        canChmod: true,
        canCompress: true,
        canCopy: true,
        canDeleteNonNom: true,
        canMoveFolder: true,
        canOpenTerminal: true,
        canOpenWith: true,
        canRecents: true,
        canReveal: false,
        canTrash: true,
        canWatch: true,
        canWrite: true,
        homeLabel: "~",
        homePath: "/home/stefan",
        mode: "system",
        pathSeparator: "/",
        platform: "linux",
        ...overrides,
    };
}
function createOpsHarness(options = {}) {
    const documentObject = new MockDocument();
    const lifecycleController = new AbortController();
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.capabilities = makeCapabilities(options.capabilities);
    const initialPath = options.initialPath ?? (state.capabilities.mode === "vault" ? "" : "/home/stefan");
    const defaultLocation = createExplorerLocation(
        {
            kind: "directory",
            path: initialPath,
            title: state.capabilities.homeLabel,
            tooltip: initialPath || state.capabilities.homeLabel,
        },
        state.capabilities.homeLabel
    );
    state.navigation.defaultLocation = defaultLocation;
    navigateLocation(state.navigation, defaultLocation, { replaceHistory: true });

    const statuses = [];
    const navigated = [];
    let refreshCount = 0;
    const clipboardWritten = [];

    const adapter = {
        async cancelJob() {
            return false;
        },
        async compressEntries() {},
        async copyEntries(entries, targetDir) {
            const ok = entries.map((entry) => ({
                destinationPath: `${targetDir ? `${targetDir}/` : ""}${entry.name}`,
                errorCode: null,
                sourcePath: entry.path,
                status: "ok",
            }));
            return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
        },
        async createDirectory() {},
        async createFile() {},
        async deletePermanently() {},
        async duplicateEntries(entries) {
            return entries.map((entry) => `${entry.name} copy`);
        },
        async emptyTrash() {},
        async getCapabilities() {
            return state.capabilities;
        },
        async listDirectory(path) {
            return { entries: [], parentPath: null, path, truncated: false };
        },
        async listOpenWithApps() {
            return [];
        },
        async listPlaces() {
            return [];
        },
        async listRecents() {
            return [];
        },
        async listTrash() {
            return [];
        },
        async moveEntries(entries, targetDir) {
            const ok = entries.map((entry) => ({
                destinationPath: `${targetDir ? `${targetDir}/` : ""}${entry.name}`,
                errorCode: null,
                sourcePath: entry.path,
                status: "ok",
            }));
            return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
        },
        async openEntry() {},
        async openTerminal() {},
        async renameEntry() {
            return null;
        },
        async restoreTrashEntries() {},
        async revealInExplorer() {},
        async searchDirectory() {
            return [];
        },
        async setExecutable() {},
        async statPath() {
            return null;
        },
        async trashEntries() {},
        async unwatchDirectory() {},
        async watchDirectory() {
            return null;
        },
        ...options.adapter,
    };

    const overlays = options.overlays ?? createOverlayService({ documentObject, shell: options.shell ?? {} });
    const globalObject =
        "globalObject" in options
            ? options.globalObject
            : {
                  navigator: {
                      clipboard: {
                          async writeText(text) {
                              clipboardWritten.push(text);
                          },
                      },
                  },
              };

    const ops = createFileOperations({
        adapter,
        documentObject,
        globalObject,
        lifecycleSignal: lifecycleController.signal,
        navigatePane: async (location) => {
            navigated.push({ location });
            navigateLocation(state.navigation, location);
        },
        notifyStatus: (message, tone = "info", undoHandler = null) => {
            statuses.push({ message, tone, undoHandler });
        },
        overlays,
        refreshAllPanes: async () => {
            refreshCount += 1;
            if (typeof options.onRefresh === "function") {
                await options.onRefresh();
            }
        },
        shell: options.shell ?? null,
        state,
    });

    return {
        adapter,
        clipboardWritten,
        documentObject,
        getRefreshCount: () => refreshCount,
        lifecycleController,
        navigated,
        ops,
        overlays,
        state,
        statuses,
    };
}

test("executeTransfer groups move Undo by parentDir, validates Undo/Redo failure, and surfaces mixed selfTargetCount", async () => {
    const moveCalls = [];
    let failNextMove = false;
    const harness = createOpsHarness({
        adapter: {
            async moveEntries(entries, targetDir, options) {
                moveCalls.push({ entries: entries.map((e) => e.path), options, targetDir });
                if (failNextMove) {
                    const f = entries.map((e) => ({
                        destinationPath: null,
                        errorCode: "system_fs_conflict",
                        sourcePath: e.path,
                        status: "error",
                    }));
                    return { failed: f, outcomes: f, skipped: [], succeeded: [] };
                }
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}/${e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
        },
    });

    const a1 = makeEntry({ name: "a1.txt", path: "/srcA/a1.txt" });
    const a2 = makeEntry({ name: "a2.txt", path: "/srcA/a2.txt" });
    const b1 = makeEntry({ name: "b1.txt", path: "/srcB/b1.txt" });
    const selfDir = makeEntry({ isDir: true, name: "dest", path: "/dest" });

    await harness.ops.executeTransfer([a1, a2, b1, selfDir], "/dest", "move");
    assert.equal(moveCalls.length, 1);
    const moveNotice = harness.statuses[harness.statuses.length - 1];
    assert.equal(moveNotice.tone, "warn");
    assert.ok(moveNotice.message.includes("Moved 3 items"), `expected moved count, got ${moveNotice.message}`);
    assert.ok(moveNotice.message.includes("targeting"), `expected self-target warning, got ${moveNotice.message}`);
    assert.equal(typeof moveNotice.undoHandler, "function");

    // Undo groups a1 & a2 into ONE call for /srcA and ONE call for /srcB, passing conflictPolicy: "fail".
    moveCalls.length = 0;
    await harness.ops.runUndo();
    assert.equal(moveCalls.length, 2, "must batch Undo moveEntries by unique parentDir");
    assert.deepEqual(moveCalls[0], {
        entries: ["/dest/a1.txt", "/dest/a2.txt"],
        options: { conflictPolicy: "fail" },
        targetDir: "/srcA",
    });
    assert.deepEqual(moveCalls[1], {
        entries: ["/dest/b1.txt"],
        options: { conflictPolicy: "fail" },
        targetDir: "/srcB",
    });

    // Redo fails when host reports conflict and must NOT push back to undoStack or claim "Redid".
    failNextMove = true;
    await harness.ops.runRedo();
    assert.equal(harness.state.undoStack.length, 0);
    assert.equal(harness.statuses[harness.statuses.length - 1].tone, "error");
    assert.ok(harness.statuses[harness.statuses.length - 1].message.includes("system_fs_conflict"));
});

test("runUndo/runRedo enforce re-entrancy lock, historyEpoch guard, stack caps, and stale toast isolation", async () => {
    const harness = createOpsHarness();
    let releaseFirstUndo = null;
    let undoExecutions = 0;

    // 1. Push 35 actions -> undoStack capped at 30.
    for (let index = 0; index < 35; index += 1) {
        harness.state.undoStack.push({
            label: `op-${index}`,
            redo: async () => {},
            undo: async () => {},
        });
    }
    // Push via renameEntry to trigger pushUndoAction cap and bind toast Undo handler.
    const renamed = makeEntry({ name: "first.txt", path: "/home/stefan/first.txt" });
    harness.overlays.prompt = async () => "second.txt";
    await harness.ops.renameEntry(renamed);
    assert.equal(harness.state.undoStack.length, 30, "undoStack must be capped at MAX_UNDO_HISTORY");
    const firstToastUndo = harness.statuses[harness.statuses.length - 1].undoHandler;
    assert.equal(typeof firstToastUndo, "function");

    // Push a second rename so firstToastUndo is now stale!
    harness.overlays.prompt = async () => "third.txt";
    await harness.ops.renameEntry(makeEntry({ name: "second.txt", path: "/home/stefan/second.txt" }));
    const stackBeforeStaleClick = harness.state.undoStack.length;
    firstToastUndo();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
        harness.state.undoStack.length,
        stackBeforeStaleClick,
        "clicking an older toast Undo must NOT undo a newer operation"
    );

    // 2. Re-entrancy lock: second concurrent runUndo while first is awaiting is ignored.
    harness.state.undoStack.push({
        label: "slow-op",
        redo: async () => {},
        undo: () =>
            new Promise((resolve) => {
                undoExecutions += 1;
                releaseFirstUndo = resolve;
            }),
    });
    const firstRun = harness.ops.runUndo();
    const secondRun = harness.ops.runUndo();
    assert.equal(undoExecutions, 1, "concurrent runUndo must be ignored while undoInProgress");
    releaseFirstUndo();
    await Promise.all([firstRun, secondRun]);
    assert.equal(harness.state.redoStack.length, 1);

    // 3. historyEpoch change mid-await prevents pushing stale action to redoStack and skips refresh.
    const refreshBeforeEpoch = harness.getRefreshCount();
    harness.state.historyEpoch = 1;
    harness.state.undoStack.push({
        label: "vault-switched-op",
        redo: async () => {},
        undo: async () => {
            harness.state.historyEpoch = 2;
        },
    });
    const redoLenBefore = harness.state.redoStack.length;
    await harness.ops.runUndo();
    assert.equal(harness.state.redoStack.length, redoLenBefore, "stale epoch must not push onto redoStack");
    assert.equal(harness.getRefreshCount(), refreshBeforeEpoch, "stale epoch must skip refreshAllPanes");

    // 4. redoStack is also capped at 30.
    harness.state.redoStack.length = 0;
    for (let index = 0; index < 30; index += 1) {
        harness.state.redoStack.push({ label: `r-${index}`, redo: async () => {}, undo: async () => {} });
    }
    harness.state.undoStack.push({ label: "overflow-redo", redo: async () => {}, undo: async () => {} });
    await harness.ops.runUndo();
    assert.equal(harness.state.redoStack.length, 30, "redoStack must be capped at MAX_UNDO_HISTORY");
});

test("createFile prevents Vault 0-byte truncation (case-insensitively), captures targetDir, and createFolder validates post-prompt", async () => {
    const createdFiles = [];
    const createdDirs = [];
    let promptSpec = null;
    const harness = createOpsHarness({
        adapter: {
            async createDirectory(parent, name) {
                createdDirs.push({ name, parent });
            },
            async createFile(parent, name) {
                createdFiles.push({ name, parent });
            },
        },
        capabilities: makeCapabilities({ mode: "vault" }),
        initialPath: "docs",
    });
    harness.state.pane.entries = [
        makeEntry({ name: "Notes.txt", path: "docs/Notes.txt" }),
    ];

    // 1. Validate rejects existing sibling case-insensitively AND post-prompt guard blocks non-validating host prompt!
    harness.overlays.prompt = async (spec) => {
        promptSpec = spec;
        return "notes.txt";
    };
    await harness.ops.createFile();
    assert.ok(promptSpec.validate("notes.txt"), "validate must reject case-insensitive duplicate in Vault");
    assert.equal(createdFiles.length, 0, "createFile must NEVER truncate existing file even if prompt bypasses validate");
    assert.equal(harness.statuses[harness.statuses.length - 1].tone, "error");

    // 2. Capturing targetDir before prompt preserves original target even if window navigates during prompt.
    harness.overlays.prompt = async () => {
        navigateLocation(
            harness.state.navigation,
            createExplorerLocation({ kind: "directory", path: "other", title: "other" }, "Vault")
        );
        return "fresh.txt";
    };
    await harness.ops.createFile();
    assert.deepEqual(createdFiles, [{ name: "fresh.txt", parent: "docs" }]);

    // 3. createFolder rejects path traversal returned from non-validating host prompt.
    harness.overlays.prompt = async () => "../escape";
    await harness.ops.createFolder();
    assert.equal(createdDirs.length, 0);
    assert.equal(harness.statuses[harness.statuses.length - 1].tone, "error");
});

test("createFileOperations omits standalone duplicateEntries and copyPathText translates clipboard:write permission_denied", async () => {
    const harness = createOpsHarness({
        capabilities: makeCapabilities({ mode: "vault" }),
        initialPath: "docs",
    });
    assert.equal("duplicateEntries" in harness.ops, false, "fileOps must omit removed duplicateEntries");

    const deniedStatuses = [];
    const abort = new AbortController();
    await copyPathText({
        globalObject: undefined,
        lifecycleSignal: abort.signal,
        notifyStatus: (message, tone) => deniedStatuses.push({ message, tone }),
        shell: {
            async copyText() {
                throw Object.assign(new Error("Plugin lacks clipboard:write"), { code: "permission_denied" });
            },
        },
        text: "/home/stefan/note.txt",
    });
    assert.equal(deniedStatuses.length, 1);
    assert.equal(deniedStatuses[0].tone, "error");
    assert.match(deniedStatuses[0].message, /clipboard:write.*Settings -> Plugins/);
});

test("deletePermanently, trashEntries, emptyTrash, compressEntries, openEntry, copyPath, and previewEntry enforce safety guards", async () => {
    let confirmCalls = 0;
    let deletedCalls = 0;
    let emptiedTrash = false;
    let trashedBatches = [];
    let compressedCalls = [];
    let openCalls = [];

    // 1. Vault deletePermanently pre-checks non-.nom files before confirmation.
    const vaultHarness = createOpsHarness({
        adapter: {
            async deletePermanently() {
                deletedCalls += 1;
            },
        },
        capabilities: makeCapabilities({ canDeleteNonNom: false, canTrash: false, mode: "vault" }),
    });
    vaultHarness.overlays.confirm = async () => {
        confirmCalls += 1;
        return true;
    };
    const nonNom = makeEntry({ documentId: null, isNom: false, name: "pic.png", path: "pic.png" });
    const nomDoc = makeEntry({ documentId: "doc-1", isNom: true, name: "note.nom", path: "note.nom" });
    await vaultHarness.ops.deletePermanently([nomDoc, nonNom]);
    assert.equal(confirmCalls, 0, "must reject non-.nom Vault selection before confirmation");
    assert.equal(deletedCalls, 0);

    await vaultHarness.ops.deletePermanently([nomDoc]);
    assert.equal(confirmCalls, 1);
    assert.equal(deletedCalls, 1);

    // 2. emptyTrash & trashEntries gate !canTrash before confirm/IPC, and trashEntries filters trashed entries.
    await vaultHarness.ops.emptyTrash();
    assert.equal(confirmCalls, 1, "emptyTrash must gate !canTrash before confirmation");
    await vaultHarness.ops.trashEntries([nomDoc]);
    assert.equal(vaultHarness.statuses[vaultHarness.statuses.length - 1].tone, "error");

    const sysHarness = createOpsHarness({
        adapter: {
            async compressEntries(entries, archiveName, targetDir, options) {
                compressedCalls.push({
                    archiveName,
                    entries: entries.map((e) => e.path),
                    format: options?.format ?? null,
                    targetDir,
                });
            },
            async emptyTrash() {
                emptiedTrash = true;
            },
            async listOpenWithApps() {
                return [
                    { id: "nvim", isDefault: true, name: "Neovim" },
                    { id: "code", isDefault: false, name: "VS Code" },
                ];
            },
            async openEntry(entry, appId) {
                openCalls.push({ appId, path: entry.path });
            },
            async trashEntries(entries) {
                trashedBatches.push(entries.map((e) => e.path));
            },
        },
        capabilities: makeCapabilities({ canOpenWith: false }),
        globalObject: {},
    });

    const activeFile = makeEntry({ name: "a.txt", path: "/home/stefan/a.txt" });
    const trashedFile = makeEntry({
        name: "old.txt",
        originalPath: "/home/stefan/old.txt",
        path: "/trash/old.txt",
        trashId: "t-1",
    });
    const trashedDir = makeEntry({
        isDir: true,
        name: "old-dir",
        originalPath: "/home/stefan/old-dir",
        path: "/trash/old-dir",
        trashId: "t-2",
    });

    await sysHarness.ops.trashEntries([activeFile, trashedFile]);
    assert.deepEqual(trashedBatches, [["/home/stefan/a.txt"]]);

    sysHarness.overlays.confirm = async () => true;
    await sysHarness.ops.emptyTrash();
    assert.equal(emptiedTrash, true);

    // 3. compressEntries validates via Compress dialog, supports .zip and .tar.gz format selection, and gates canCompress.
    const invalidCompressRun = sysHarness.ops.compressEntries([activeFile, trashedFile]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const invalidNameInput = sysHarness.documentObject.body.querySelector('[data-sf-compress-name="true"]');
    const invalidConfirm = sysHarness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    const invalidCancel = sysHarness.documentObject.body.querySelector('[data-sf-compress-cancel="true"]');
    assert.equal(Boolean(invalidNameInput), true);
    invalidNameInput.value = "../../evil.zip";
    invalidConfirm.click();
    assert.equal(compressedCalls.length, 0, "unsafe archiveName must be rejected inline by Compress dialog");
    assert.equal(sysHarness.overlays.isModalOpen(), true, "dialog stays open after invalid archiveName");
    invalidCancel.click();
    await invalidCompressRun;
    assert.equal(compressedCalls.length, 0);

    const zipCompressRun = sysHarness.ops.compressEntries([activeFile, trashedFile]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const zipNameInput = sysHarness.documentObject.body.querySelector('[data-sf-compress-name="true"]');
    const zipConfirm = sysHarness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    zipNameInput.value = "  bundle.zip  ";
    zipConfirm.click();
    await zipCompressRun;
    assert.deepEqual(compressedCalls, [
        { archiveName: "bundle.zip", entries: ["/home/stefan/a.txt"], format: "zip", targetDir: "/home/stefan" },
    ]);
    assert.equal(sysHarness.state.pane.pendingFocusPath, "/home/stefan/bundle.zip");

    const tarCompressRun = sysHarness.ops.compressEntries([activeFile, trashedFile]);
    const tarNameInput = sysHarness.documentObject.body.querySelector('[data-sf-compress-name="true"]');
    const tarFormatSelect = sysHarness.documentObject.body.querySelector('[data-sf-compress-format="true"]');
    const tarConfirm = sysHarness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    tarFormatSelect.value = "tar.gz";
    tarFormatSelect.dispatchEvent({ type: "change" });
    assert.equal(tarNameInput.value, "a.txt.tar.gz");
    tarConfirm.click();
    await tarCompressRun;
    assert.deepEqual(compressedCalls[1], {
        archiveName: "a.txt.tar.gz",
        entries: ["/home/stefan/a.txt"],
        format: "tar.gz",
        targetDir: "/home/stefan",
    });
    assert.equal(sysHarness.state.pane.pendingFocusPath, "/home/stefan/a.txt.tar.gz");

    sysHarness.state.capabilities.canCompress = false;
    await sysHarness.ops.compressEntries([activeFile]);
    assert.equal(compressedCalls.length, 2);

    // 4. openEntry in System mode gates non-dir on canOpenWith.
    await sysHarness.ops.openEntry(activeFile, null);
    assert.equal(openCalls.length, 0);
    assert.equal(sysHarness.statuses[sysHarness.statuses.length - 1].tone, "error");

    // 5. copyPath without clipboard warns instead of false "Copied path".
    await sysHarness.ops.copyPath(trashedFile);
    assert.equal(sysHarness.statuses[sysHarness.statuses.length - 1].message, "Clipboard is unavailable in this environment.");
    assert.equal(sysHarness.statuses[sysHarness.statuses.length - 1].tone, "warn");

    // copyPath with clipboard prefers originalPath for trashed entries, and prefers shell.copyText when available.
    const clipHarness = createOpsHarness();
    await clipHarness.ops.copyPath(trashedFile);
    assert.deepEqual(clipHarness.clipboardWritten, ["/home/stefan/old.txt"]);

    const shellCopied = [];
    const shellClipHarness = createOpsHarness({
        shell: {
            async copyText(text) {
                shellCopied.push(text);
                return true;
            },
        },
    });
    await shellClipHarness.ops.copyPath(trashedFile);
    assert.deepEqual(shellCopied, ["/home/stefan/old.txt"]);
    assert.deepEqual(shellClipHarness.clipboardWritten, []);

    // 6. previewEntry on trashed folder must NOT re-open preview modal infinitely when CTA is clicked.
    sysHarness.ops.previewEntry(trashedDir);
    const previewModalsBefore = sysHarness.documentObject.body.querySelectorAll(".skit-modal-backdrop").length;
    const ctaBtn = sysHarness.documentObject.body.querySelector("[data-sf-inspector-open]");
    assert.ok(ctaBtn);
    ctaBtn.dispatchEvent({ type: "click" });
    assert.equal(
        sysHarness.documentObject.body.querySelectorAll(".skit-modal-backdrop").length,
        previewModalsBefore,
        "clicking CTA on a trashed folder must not re-open Quick Preview"
    );
    sysHarness.overlays.closeAll();

    // 7. previewEntry loads async openWithApps, updates CTA on select change, and opens with chosen app.
    sysHarness.state.capabilities.canOpenWith = true;
    sysHarness.ops.previewEntry(activeFile);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const selectEl = sysHarness.documentObject.body.querySelector("[data-sf-opens-with]");
    const fileOpenBtn = sysHarness.documentObject.body.querySelector("[data-sf-inspector-open]");
    assert.ok(selectEl && fileOpenBtn);
    selectEl.value = "code";
    selectEl.dispatchEvent({ type: "change" });
    assert.ok(fileOpenBtn.textContent.includes("Open with VS Code"));
    fileOpenBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(openCalls, [{ appId: "code", path: "/home/stefan/a.txt" }]);
});

test("importExternalDrop strips trailing slashes, deduplicates paths, chunks statPath by 16, and aborts cleanly", async () => {
    let activeStat = 0;
    let peakStatConcurrency = 0;
    const copiedBatches = [];
    const harness = createOpsHarness({
        adapter: {
            async copyEntries(entries, targetDir) {
                copiedBatches.push({
                    entries: entries.map((e) => ({ name: e.name, path: e.path })),
                    targetDir,
                });
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}/${e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async statPath() {
                activeStat += 1;
                peakStatConcurrency = Math.max(peakStatConcurrency, activeStat);
                await new Promise((resolve) => setTimeout(resolve, 0));
                activeStat -= 1;
                return null;
            },
        },
    });

    const droppedPaths = [];
    for (let index = 0; index < 20; index += 1) {
        droppedPaths.push(`/tmp/dir-${index}/`);
    }
    // Add duplicate with and without trailing slash.
    droppedPaths.push("/tmp/dir-0", "/tmp/dir-0/");

    await harness.ops.importExternalDrop(droppedPaths);
    assert.equal(peakStatConcurrency <= 16, true, `expected chunk concurrency <= 16, got ${peakStatConcurrency}`);
    assert.equal(copiedBatches.length, 1);
    assert.equal(copiedBatches[0].entries.length, 20, "duplicate drop paths must be deduplicated");
    assert.equal(copiedBatches[0].entries[0].name, "dir-0", "trailing slash must not yield empty fallback basename");

    // Abort mid-chunking prevents executeTransfer from running.
    let transferAfterAbort = false;
    const abortHarness = createOpsHarness({
        adapter: {
            async copyEntries() {
                transferAfterAbort = true;
                return { failed: [], outcomes: [], skipped: [], succeeded: [] };
            },
            async statPath(candidate) {
                if (candidate === "/tmp/item-0") {
                    abortHarness.lifecycleController.abort();
                }
                return null;
            },
        },
    });
    await abortHarness.ops.importExternalDrop(
        Array.from({ length: 20 }, (_, i) => `/tmp/item-${i}`)
    );
    assert.equal(transferAfterAbort, false);
});

test("paste performs a single refreshAllPanes on Cut and preserves clipboard if overwritten mid-transfer", async () => {
    const cutFile = makeEntry({ name: "cut.txt", path: "/src/cut.txt" });
    const newCopyFile = makeEntry({ name: "fresh.txt", path: "/src/fresh.txt" });

    // 1. Normal Cut paste calls refreshAllPanes exactly ONCE and clears cut clipboard.
    const harness = createOpsHarness();
    harness.state.clipboard = { entries: [cutFile], mode: "cut" };
    await harness.ops.paste("/dest");
    assert.equal(harness.getRefreshCount(), 1, "Cut paste must call refreshAllPanes once, not twice");
    assert.equal(harness.state.clipboard.entries.length, 0);
    assert.equal(harness.state.clipboard.mode, "copy");

    // 2. If clipboard changes to "copy" while Cut is awaiting conflict resolution, Cut must NOT wipe the new clipboard!
    const raceHarness = createOpsHarness({
        adapter: {
            async moveEntries(entries, targetDir) {
                raceHarness.state.clipboard = { entries: [newCopyFile], mode: "copy" };
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}/${e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
        },
    });
    raceHarness.state.clipboard = { entries: [cutFile], mode: "cut" };
    await raceHarness.ops.paste("/dest");
    assert.equal(raceHarness.state.clipboard.mode, "copy");
    assert.deepEqual(raceHarness.state.clipboard.entries.map((e) => e.path), [newCopyFile.path]);
});

test("file operations cover error catches, aborts, empty/read-only guards, Windows drops, and search-result duplicate", async () => {
    const doc = makeEntry({ name: "alpha.txt", path: "/home/stefan/alpha.txt" });
    const folder = makeEntry({ isDir: true, name: "docs", path: "/home/stefan/docs" });

    // 1. Read-only / capability-blocked paths in executeTransfer, deletePermanently, importExternalDrop.
    const roHarness = createOpsHarness({
        capabilities: makeCapabilities({
            canCopy: false,
            canDeleteNonNom: false,
            canTrash: false,
            canWrite: false,
        }),
    });
    await roHarness.ops.executeTransfer([], "/dest", "copy");
    await roHarness.ops.executeTransfer([doc], "/dest", "copy");
    assert.equal(roHarness.statuses[roHarness.statuses.length - 1].tone, "error");
    await roHarness.ops.executeTransfer([doc], "/dest", "move");
    assert.equal(roHarness.statuses[roHarness.statuses.length - 1].tone, "error");
    await roHarness.ops.deletePermanently([]);
    await roHarness.ops.deletePermanently([doc]);
    assert.equal(roHarness.statuses[roHarness.statuses.length - 1].tone, "error");
    await roHarness.ops.importExternalDrop([]);
    await roHarness.ops.importExternalDrop(["/tmp/a.txt"]);
    assert.equal(roHarness.statuses[roHarness.statuses.length - 1].tone, "error");
    await roHarness.ops.runUndo();
    await roHarness.ops.runRedo();

    // 2. Self-target-only copy & move report explicit error; error catches refresh panes.
    const failingHarness = createOpsHarness({
        adapter: {
            async compressEntries() {
                throw new Error("zip error");
            },
            async copyEntries() {
                throw new Error("copy boom");
            },
            async createDirectory() {
                throw new Error("mkdir boom");
            },
            async deletePermanently() {
                throw new Error("rm boom");
            },
            async emptyTrash() {
                throw new Error("empty boom");
            },
            async openEntry() {
                throw new Error("launch boom");
            },
            async renameEntry() {
                throw new Error("rename boom");
            },
            async trashEntries() {
                throw new Error("trash boom");
            },
        },
        globalObject: {
            navigator: {
                clipboard: {
                    async writeText() {
                        throw new Error("clipboard denied");
                    },
                },
            },
        },
    });
    await failingHarness.ops.executeTransfer([folder], "/home/stefan/docs/sub", "copy");
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "Cannot copy a folder into itself.");
    await failingHarness.ops.executeTransfer([folder], "/home/stefan/docs/sub", "move");
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "Cannot move a folder into itself.");

    const refreshBeforeTransferErr = failingHarness.getRefreshCount();
    await failingHarness.ops.executeTransfer([doc], "/dest", "copy");
    assert.equal(failingHarness.getRefreshCount(), refreshBeforeTransferErr + 1);

    failingHarness.overlays.confirm = async () => true;
    const refreshBeforeDelErr = failingHarness.getRefreshCount();
    await failingHarness.ops.deletePermanently([doc]);
    assert.equal(failingHarness.getRefreshCount(), refreshBeforeDelErr + 1);

    const refreshBeforeTrashErr = failingHarness.getRefreshCount();
    await failingHarness.ops.trashEntries([doc]);
    assert.equal(failingHarness.getRefreshCount(), refreshBeforeTrashErr + 1);

    await failingHarness.ops.emptyTrash();
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "empty boom");

    const failingCompressRun = failingHarness.ops.compressEntries([doc]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const failingNameInput = failingHarness.documentObject.body.querySelector('[data-sf-compress-name="true"]');
    const failingConfirm = failingHarness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    failingNameInput.value = "bad.zip";
    failingConfirm.click();
    await failingCompressRun;
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "zip error");

    failingHarness.overlays.prompt = async () => "newdir";
    await failingHarness.ops.createFolder();
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "mkdir boom");

    failingHarness.overlays.prompt = async () => "renamed.txt";
    await failingHarness.ops.renameEntry(doc);
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "rename boom");

    await failingHarness.ops.openEntry(doc);
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "launch boom");
    await failingHarness.ops.openEntry(folder);
    assert.equal(failingHarness.navigated.length, 1);

    await failingHarness.ops.copyPath(null);
    await failingHarness.ops.copyPath(doc);
    assert.equal(failingHarness.statuses[failingHarness.statuses.length - 1].message, "clipboard denied");

    // 3. Vault importExternalDrop reports info; Windows external drop deduplicates case-insensitively and strips backslashes.
    const vaultDropHarness = createOpsHarness({ capabilities: makeCapabilities({ mode: "vault" }) });
    await vaultDropHarness.ops.importExternalDrop(["/tmp/a.txt"]);
    assert.equal(vaultDropHarness.statuses[vaultDropHarness.statuses.length - 1].tone, "info");

    const winCopied = [];
    const winHarness = createOpsHarness({
        adapter: {
            async copyEntries(entries, targetDir) {
                winCopied.push({ entries: entries.map((e) => e.name), targetDir });
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}\\${e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
        },
        capabilities: makeCapabilities({ homePath: "C:\\Users\\Stefan", pathSeparator: "\\", platform: "windows" }),
        initialPath: "C:\\Users\\Stefan",
    });
    await winHarness.ops.importExternalDrop(["C:\\Drop\\Folder\\", "c:/drop/folder", "../unsafe"]);
    assert.deepEqual(winCopied, [{ entries: ["Folder"], targetDir: "C:\\Users\\Stefan" }]);

    // 4. renameEntry Undo & Redo + Copy paste preserves clipboard.
    const renameCalls = [];
    const opsHarness = createOpsHarness({
        adapter: {
            async renameEntry(entry, newName) {
                renameCalls.push({ newName, path: entry.path });
                return null;
            },
        },
    });
    opsHarness.overlays.prompt = async () => "beta.txt";
    await opsHarness.ops.renameEntry(doc);
    await opsHarness.ops.runUndo();
    await opsHarness.ops.runRedo();
    assert.deepEqual(renameCalls, [
        { newName: "beta.txt", path: "/home/stefan/alpha.txt" },
        { newName: "alpha.txt", path: "/home/stefan/beta.txt" },
        { newName: "beta.txt", path: "/home/stefan/alpha.txt" },
    ]);

    // Copy paste preserves clipboard entries, while empty clipboard or Recents view is a no-op.
    opsHarness.state.clipboard = { clipboardId: null, entries: [doc], mode: "copy", paths: [] };
    await opsHarness.ops.paste("/dest");
    assert.equal(opsHarness.state.clipboard.entries.length, 1);
    navigateLocation(opsHarness.state.navigation, createExplorerLocation({ kind: "recents", title: "Recents" }));
    const refreshesBeforeRecentsPaste = opsHarness.getRefreshCount();
    await opsHarness.ops.paste();
    assert.equal(opsHarness.getRefreshCount(), refreshesBeforeRecentsPaste);
});

test("fileOps.copyPath handles single entry, multi-entry arrays, Trash originalPath, and empty/null inputs", async () => {
    const harness = createOpsHarness();
    const fileA = makeEntry({ name: "alpha.txt", path: "/home/stefan/alpha.txt" });
    const fileB = makeEntry({ name: "beta.txt", path: "/home/stefan/beta.txt" });
    const trashedWithOrigin = makeEntry({
        name: "gone.txt",
        originalPath: "/home/stefan/docs/gone.txt",
        path: "/trash/gone.txt",
        trashId: "t-1",
    });
    const trashedWithoutOrigin = makeEntry({
        name: "orphan.txt",
        originalPath: null,
        path: "/trash/orphan.txt",
        trashId: "t-2",
    });

    // Empty, null, undefined, and invalid array inputs are no-ops.
    await harness.ops.copyPath(null);
    await harness.ops.copyPath(undefined);
    await harness.ops.copyPath([]);
    await harness.ops.copyPath(/** @type {any} */ ([null, undefined, "invalid", []]));
    assert.equal(harness.clipboardWritten.length, 0);
    assert.equal(harness.statuses.length, 0);

    // Single entry copies path and emits "Copied path: <path>".
    await harness.ops.copyPath(fileA);
    assert.equal(harness.clipboardWritten[0], "/home/stefan/alpha.txt");
    assert.equal(harness.statuses[0].message, "Copied path: /home/stefan/alpha.txt");
    assert.equal(harness.statuses[0].tone, "info");

    // Multi-entry array joins resolved paths with "\n" (resolving Trash entries via originalPath) and emits count toast.
    await harness.ops.copyPath([fileA, fileB, trashedWithOrigin]);
    assert.equal(
        harness.clipboardWritten[1],
        "/home/stefan/alpha.txt\n/home/stefan/beta.txt\n/home/stefan/docs/gone.txt"
    );
    assert.equal(harness.statuses[1].message, "Copied 3 paths.");
    assert.equal(harness.statuses[1].tone, "info");

    // Single Trash entry resolves originalPath when present and falls back to entry.path when absent.
    await harness.ops.copyPath(trashedWithOrigin);
    assert.equal(harness.clipboardWritten[2], "/home/stefan/docs/gone.txt");
    assert.equal(harness.statuses[2].message, "Copied path: /home/stefan/docs/gone.txt");

    await harness.ops.copyPath(trashedWithoutOrigin);
    assert.equal(harness.clipboardWritten[3], "/trash/orphan.txt");
    assert.equal(harness.statuses[3].message, "Copied path: /trash/orphan.txt");
});

test("copyPathText honors custom successMessage across shell.copyText and navigator.clipboard.writeText", async () => {
    const lifecycleController = new AbortController();

    // 1. shell.copyText path with custom successMessage, default fallback, and false return.
    const shellStatuses = [];
    const shellCopies = [];
    let shellCopyReturn = true;
    const shellMock = {
        async copyText(text) {
            shellCopies.push(text);
            return shellCopyReturn;
        },
    };
    await copyPathText({
        globalObject: undefined,
        lifecycleSignal: lifecycleController.signal,
        notifyStatus: (message, tone) => shellStatuses.push({ message, tone }),
        shell: shellMock,
        successMessage: "Copied 3 paths.",
        text: "/a\n/b\n/c",
    });
    assert.deepEqual(shellCopies, ["/a\n/b\n/c"]);
    assert.deepEqual(shellStatuses, [{ message: "Copied 3 paths.", tone: "info" }]);

    await copyPathText({
        globalObject: undefined,
        lifecycleSignal: lifecycleController.signal,
        notifyStatus: (message, tone) => shellStatuses.push({ message, tone }),
        shell: shellMock,
        text: "/solo",
    });
    assert.deepEqual(shellStatuses[1], { message: "Copied path: /solo", tone: "info" });

    shellCopyReturn = false;
    await copyPathText({
        globalObject: undefined,
        lifecycleSignal: lifecycleController.signal,
        notifyStatus: (message, tone) => shellStatuses.push({ message, tone }),
        shell: shellMock,
        successMessage: "Copied 3 paths.",
        text: "/a\n/b\n/c",
    });
    assert.deepEqual(shellStatuses[2], {
        message: "Clipboard is unavailable in this environment.",
        tone: "warn",
    });

    // 2. navigator.clipboard.writeText fallback path with custom successMessage and default fallback.
    const navigatorStatuses = [];
    const navigatorCopies = [];
    const navigatorGlobal = {
        navigator: {
            clipboard: {
                async writeText(text) {
                    navigatorCopies.push(text);
                },
            },
        },
    };
    await copyPathText({
        globalObject: navigatorGlobal,
        lifecycleSignal: lifecycleController.signal,
        notifyStatus: (message, tone) => navigatorStatuses.push({ message, tone }),
        shell: null,
        successMessage: "Copied 2 paths.",
        text: "/x\n/y",
    });
    assert.deepEqual(navigatorCopies, ["/x\n/y"]);
    assert.deepEqual(navigatorStatuses, [{ message: "Copied 2 paths.", tone: "info" }]);

    await copyPathText({
        globalObject: navigatorGlobal,
        lifecycleSignal: lifecycleController.signal,
        notifyStatus: (message, tone) => navigatorStatuses.push({ message, tone }),
        shell: null,
        successMessage: "",
        text: "/only",
    });
    assert.deepEqual(navigatorStatuses[1], { message: "Copied path: /only", tone: "info" });
});

test("copyPath strips control/BiDi chars, deduplicates originalPath, rejects {}, bounds toast; copyPathText honors pre-abort", async () => {
    const harness = createOpsHarness();

    // 1. Malformed {} entry is ignored instead of copying homeLabel.
    await harness.ops.copyPath(/** @type {any} */ ({}));
    await harness.ops.copyPath(/** @type {any} */ ([{}, { path: 123 }]));
    assert.equal(harness.clipboardWritten.length, 0);
    assert.equal(harness.statuses.length, 0);

    // 2. Genuine Vault root folder preserves homeLabel.
    const vaultHarness = createOpsHarness({
        capabilities: makeCapabilities({ homeLabel: "Vault", mode: "vault" }),
    });
    await vaultHarness.ops.copyPath(makeEntry({ isDir: true, name: "Vault", path: "" }));
    assert.deepEqual(vaultHarness.clipboardWritten, ["Vault"]);

    // 3. Strips control/BiDi chars and deduplicates shared originalPath.
    const dirtyTrashedA = makeEntry({
        name: "doc.txt",
        originalPath: "/home/stefan/\u202edoc\u0007.txt\n",
        path: "/trash/1",
        trashId: "t-1",
    });
    const dirtyTrashedB = makeEntry({
        name: "doc.txt",
        originalPath: "/home/stefan/doc.txt",
        path: "/trash/2",
        trashId: "t-2",
    });
    await harness.ops.copyPath([dirtyTrashedA, dirtyTrashedB, /** @type {any} */ ({})]);
    assert.equal(harness.clipboardWritten[0], "/home/stefan/doc.txt");
    assert.equal(harness.statuses[0].message, "Copied path: /home/stefan/doc.txt");

    // 4. Long single path keeps full clipboard text (up to 4096) while bounding toast preview to <= 200 chars.
    const longPath = `/home/stefan/${"a".repeat(300)}.txt`;
    await harness.ops.copyPath(makeEntry({ name: "long.txt", path: longPath }));
    assert.equal(harness.clipboardWritten[1], longPath);
    assert.equal(harness.statuses[1].message.length <= 200, true, "single-path toast must stay <= 200 chars");
    assert.ok(harness.statuses[1].message.startsWith("Copied path: /home/stefan/"));

    // 5. Caps count at 2000 paths and total joined text at 262,144 chars.
    const hugeBatch = Array.from({ length: 2050 }, (_, index) =>
        makeEntry({ name: `f-${index}.txt`, path: `/p/${index}` })
    );
    await harness.ops.copyPath(hugeBatch);
    assert.equal(harness.clipboardWritten[2].split("\n").length, 2000);
    assert.equal(harness.statuses[2].message, "Copied 2000 paths.");

    const longBatch = Array.from({ length: 100 }, (_, index) =>
        makeEntry({ name: `big-${index}.txt`, path: `/long/${index}/${"z".repeat(3000)}` })
    );
    await harness.ops.copyPath(longBatch);
    assert.equal(harness.clipboardWritten[3].length <= 262_144, true, "joined clipboard text must stay <= 262,144 chars");
    assert.equal(harness.clipboardWritten[3].split("\n").length < 100, true);

    // 6. copyPathText returns immediately when pre-aborted (no clipboard write, no status toast) and sanitizes message.
    const abortedController = new AbortController();
    abortedController.abort();
    let abortedShellCalled = false;
    const abortedStatuses = [];
    await copyPathText({
        globalObject: {},
        lifecycleSignal: abortedController.signal,
        notifyStatus: (message, tone) => abortedStatuses.push({ message, tone }),
        shell: {
            async copyText() {
                abortedShellCalled = true;
                return true;
            },
        },
        text: "/never",
    });
    await copyPathText({
        globalObject: {},
        lifecycleSignal: abortedController.signal,
        notifyStatus: (message, tone) => abortedStatuses.push({ message, tone }),
        shell: null,
        text: "/never",
    });
    assert.equal(abortedShellCalled, false);
    assert.equal(abortedStatuses.length, 0);

    const cleanStatuses = [];
    await copyPathText({
        globalObject: undefined,
        lifecycleSignal: new AbortController().signal,
        notifyStatus: (message, tone) => cleanStatuses.push({ message, tone }),
        shell: { async copyText() { return true; } },
        successMessage: `Copied\u202e\u0007 ${"x".repeat(300)}`,
        text: "/ok",
    });
    assert.equal(cleanStatuses[0].message.includes("\u202e"), false);
    assert.equal(cleanStatuses[0].message.includes("\u0007"), false);
    assert.equal(cleanStatuses[0].message.length <= 240, true);
});

test("operations abort cleanly when state.historyEpoch changes across await (mid-modal Vault switch)", async () => {
    const fileA = makeEntry({ name: "a.txt", path: "/home/stefan/a.txt" });
    let renameCalls = 0;
    let createCalls = 0;
    let deleteCalls = 0;
    let compressCalls = 0;
    let onBeforeRefreshCalled = false;

    const harness = createOpsHarness({
        adapter: {
            async compressEntries() {
                compressCalls += 1;
            },
            async createFile() {
                createCalls += 1;
            },
            async deletePermanently() {
                deleteCalls += 1;
            },
            async moveEntries(entries, targetDir) {
                harness.state.historyEpoch += 1;
                const ok = entries.map((entry) => ({
                    destinationPath: `${targetDir}/${entry.name}`,
                    errorCode: null,
                    sourcePath: entry.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async renameEntry() {
                renameCalls += 1;
                harness.state.historyEpoch += 1;
                return null;
            },
        },
    });

    // 1. executeTransfer mid-await epoch change skips undo push, onBeforeRefresh, status, and refresh.
    await harness.ops.executeTransfer([fileA], "/dest", "move", {
        onBeforeRefresh: () => {
            onBeforeRefreshCalled = true;
        },
    });
    assert.equal(harness.state.undoStack.length, 0);
    assert.equal(onBeforeRefreshCalled, false);
    assert.equal(harness.statuses.length, 0);
    assert.equal(harness.getRefreshCount(), 0);

    // 2. renameEntry epoch change during prompt skips adapter.renameEntry; during renameEntry skips undo/focus/refresh.
    harness.overlays.prompt = async () => {
        harness.state.historyEpoch += 1;
        return "renamed.txt";
    };
    assert.equal(await harness.ops.renameEntry(fileA), null);
    assert.equal(renameCalls, 0);

    harness.overlays.prompt = async () => "renamed.txt";
    assert.equal(await harness.ops.renameEntry(fileA), null);
    assert.equal(renameCalls, 1);
    assert.equal(harness.state.undoStack.length, 0);
    assert.equal(harness.state.pane.pendingFocusPath, null);
    assert.equal(harness.getRefreshCount(), 0);

    // 3. createFile epoch change during prompt OR statPath probe skips adapter.createFile.
    harness.overlays.prompt = async () => {
        harness.state.historyEpoch += 1;
        return "fresh.txt";
    };
    await harness.ops.createFile();
    assert.equal(createCalls, 0);

    const statEpochHarness = createOpsHarness({
        adapter: {
            async createFile() {
                createCalls += 1;
            },
            async listDirectory() {
                statEpochHarness.state.historyEpoch += 1;
                return { entries: [], parentPath: null, path: "docs", truncated: false };
            },
            async statPath() {
                statEpochHarness.state.historyEpoch += 1;
                return null;
            },
        },
        capabilities: makeCapabilities({ mode: "vault" }),
        initialPath: "docs",
    });
    statEpochHarness.overlays.prompt = async () => "after-stat.txt";
    await statEpochHarness.ops.createFile();
    assert.equal(createCalls, 0, "epoch change during statPath must abort before createFile");

    // 4. deletePermanently epoch change during confirm skips adapter.deletePermanently.
    harness.overlays.confirm = async () => {
        harness.state.historyEpoch += 1;
        return true;
    };
    await harness.ops.deletePermanently([fileA]);
    assert.equal(deleteCalls, 0);

    // 5. compressEntries epoch change or mid-modal permission revocation skips adapter.compressEntries.
    const epochCompressRun = harness.ops.compressEntries([fileA]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const epochConfirm = harness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    assert.equal(Boolean(epochConfirm), true);
    harness.state.historyEpoch += 1;
    epochConfirm.click();
    await epochCompressRun;
    assert.equal(compressCalls, 0);

    const revokedCompressRun = harness.ops.compressEntries([fileA]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const revokedConfirm = harness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    assert.equal(Boolean(revokedConfirm), true);
    harness.state.capabilities.canCompress = false;
    revokedConfirm.click();
    await revokedCompressRun;
    assert.equal(compressCalls, 0, "revoking canCompress mid-modal must skip adapter.compressEntries");
    harness.state.capabilities.canCompress = true;

    // 6. createMoveUndoAction stops between parentDir groups when shouldContinue returns false.
    const undoMoveBatches = [];
    let allowContinue = true;
    const moveUndoAction = createMoveUndoAction(
        /** @type {any} */ ({
            async moveEntries(entries, targetDir) {
                undoMoveBatches.push({ entries: entries.map((item) => item.path), targetDir });
                allowContinue = false;
                const ok = entries.map((item) => ({
                    destinationPath: `${targetDir}/${item.name}`,
                    errorCode: null,
                    sourcePath: item.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
        }),
        [
            { entry: makeEntry({ name: "a.txt", path: "/s1/a.txt" }), movedPath: "/d/a.txt", parentDir: "/s1" },
            { entry: makeEntry({ name: "b.txt", path: "/s2/b.txt" }), movedPath: "/d/b.txt", parentDir: "/s2" },
        ],
        "/d",
        () => allowContinue
    );
    await moveUndoAction.undo();
    assert.equal(undoMoveBatches.length, 1, "undo must abort before second parentDir batch when shouldContinue is false");

    // 7. Undo catch suppresses stale error toast when historyEpoch changed before rejection.
    const statusCountBeforeUndoError = harness.statuses.length;
    harness.state.undoStack.push({
        label: "failing-stale",
        redo: async () => {},
        undo: async () => {
            harness.state.historyEpoch += 1;
            throw new Error("old vault error");
        },
    });
    await harness.ops.runUndo();
    assert.equal(harness.statuses.length, statusCountBeforeUndoError, "stale epoch undo error must not emit toast");
});

test("Vault createFile rejects hidden .env via statPath probe and avoids search false collision", async () => {
    const createdFiles = [];
    const hiddenEnv = makeEntry({ isHidden: true, name: ".env", path: "docs/.env" });
    const visibleNote = makeEntry({ name: "note.txt", path: "docs/note.txt" });

    const harness = createOpsHarness({
        adapter: {
            async createFile(parent, name) {
                createdFiles.push({ name, parent });
            },
            async statPath(candidatePath) {
                return candidatePath === "docs/.env" ? hiddenEnv : null;
            },
        },
        capabilities: makeCapabilities({ mode: "vault" }),
        initialPath: "docs",
    });

    // 1. Hidden .env is absent from paneState.entries (showHidden: false), yet statPath probe blocks overwrite.
    harness.state.config.showHidden = false;
    harness.state.pane.entries = [visibleNote];
    harness.overlays.prompt = async () => ".env";
    await harness.ops.createFile();
    assert.equal(createdFiles.length, 0, "createFile must not overwrite hidden sibling .env");
    assert.equal(harness.statuses[harness.statuses.length - 1].message, '".env" already exists in this folder.');
    assert.equal(harness.statuses[harness.statuses.length - 1].tone, "error");

    // 2. Active search showing sub/report.txt in root "" must NOT block creating root report.txt.
    navigateLocation(
        harness.state.navigation,
        createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault")
    );
    getExplorerViewState(harness.state.navigation).searchQuery = "report";
    harness.state.pane.entries = [makeEntry({ name: "report.txt", path: "sub/report.txt" })];
    let validateError = "not-called";
    harness.overlays.prompt = async (spec) => {
        validateError = spec.validate("report.txt");
        return "report.txt";
    };
    await harness.ops.createFile();
    assert.equal(validateError, null, "search result in subfolder must not trigger false collision in root");
    assert.deepEqual(createdFiles, [{ name: "report.txt", parent: "" }]);
});

test("state timers clear searchTimerId and trimPaneRuntimeCaches reports accurate cleared status and prunes mismatched apps", () => {
    const state = createInitialExplorerState(STRATOMICON_UI);
    let searchFired = false;
    let fsFired = false;
    const searchTimer = setTimeout(() => {
        searchFired = true;
    }, 60_000);
    searchTimer.unref?.();
    const fsTimer = setTimeout(() => {
        fsFired = true;
    }, 60_000);
    fsTimer.unref?.();
    state.pane.searchTimerId = searchTimer;
    state.pane.fsRefreshTimerId = fsTimer;

    try {
        clearRefreshTimer(state);
        assert.equal(state.pane.searchTimerId === null, true, "clearRefreshTimer must clear searchTimerId");
        assert.equal(state.pane.fsRefreshTimerId === null, true);
        assert.equal(searchFired, false);
        assert.equal(fsFired, false);
    } finally {
        clearTimeout(searchTimer);
        clearTimeout(fsTimer);
    }

    // resetPaneRuntimeState clears both fsRefreshTimerId and searchTimerId.
    const pane = createPaneRuntimeState(STRATOMICON_UI);
    const paneSearchTimer = setTimeout(() => {}, 60_000);
    paneSearchTimer.unref?.();
    const paneFsTimer = setTimeout(() => {}, 60_000);
    paneFsTimer.unref?.();
    pane.searchTimerId = paneSearchTimer;
    pane.fsRefreshTimerId = paneFsTimer;
    try {
        resetPaneRuntimeState(pane, STRATOMICON_UI.selection.clearSelection);
        assert.equal(pane.searchTimerId === null, true, "resetPaneRuntimeState must clear searchTimerId");
        assert.equal(pane.fsRefreshTimerId === null, true, "resetPaneRuntimeState must clear fsRefreshTimerId");
    } finally {
        clearTimeout(paneSearchTimer);
        clearTimeout(paneFsTimer);
    }

    // trimPaneRuntimeCaches returns false when already empty on inactive pane, true when clearing cache.
    assert.equal(trimPaneRuntimeCaches(pane, state.navigation, false), false, "empty inactive pane must return false");

    pane.expandedChildren.set("/dir", [makeEntry({ path: "/dir/a.txt" })]);
    assert.equal(trimPaneRuntimeCaches(pane, state.navigation, false), true, "populated inactive pane must return true");
    assert.equal(pane.expandedChildren.size, 0);
    assert.equal(trimPaneRuntimeCaches(pane, state.navigation, false), false, "second trim on empty inactive pane must return false");

    // Active pane prunes openWithApps* when openWithAppsPath does not match selectedIds, preserves when matching.
    pane.selection.selectedIds.add("/home/stefan/selected.txt");
    pane.openWithApps = [{ id: "nvim", isDefault: true, name: "Neovim" }];
    pane.openWithAppsPath = "/home/stefan/other.txt";
    pane.selectedOpenWithAppId = "nvim";
    assert.equal(trimPaneRuntimeCaches(pane, state.navigation, true), true, "mismatched openWithAppsPath must be pruned");
    assert.equal(pane.openWithApps.length, 0);
    assert.equal(pane.openWithAppsPath, null);
    assert.equal(pane.selectedOpenWithAppId, null);

    pane.openWithApps = [{ id: "nvim", isDefault: true, name: "Neovim" }];
    pane.openWithAppsPath = "/home/stefan/selected.txt";
    assert.equal(trimPaneRuntimeCaches(pane, state.navigation, true), false, "matching single-selection apps cache must remain");
    assert.equal(pane.openWithAppsPath, "/home/stefan/selected.txt");

    // Dead pendingRestoreSplit field is removed from initial explorer state.
    assert.equal(Object.hasOwn(state, "pendingRestoreSplit"), false);
});

test("createPaneLoader keeps pinned places overlapping host places, filters cross-mode pins, folds Windows case, and aligns MAX_TREE_DEPTH", async () => {
    // 1. Places: pinning Documents (overlapping rawPlaces), filtering Vault pins in System mode, Windows case-folding.
    const sysState = createInitialExplorerState(STRATOMICON_UI);
    sysState.capabilities = makeCapabilities({
        homeLabel: "Stefan",
        homePath: "C:\\Users\\Stefan",
        mode: "system",
        pathSeparator: "\\",
        platform: "windows",
    });
    sysState.config.hiddenPlaces = ["c:/users/stefan/music"];
    sysState.config.pinnedPaths = [
        "C:\\Users\\Stefan\\Documents",
        "c:/users/stefan/documents",
        "vault-only-folder",
    ];
    const sysListedDirs = [];
    const sysLoader = createPaneLoader({
        adapter: /** @type {any} */ ({
            async cancelJob() {
                return false;
            },
            async listDirectory(dirPath) {
                sysListedDirs.push(dirPath);
                if (dirPath === "C:\\Users\\Stefan") {
                    return {
                        entries: [makeEntry({ isDir: true, name: "Docs", path: "C:\\Users\\Stefan\\Docs" })],
                        parentPath: "C:\\Users",
                        path: dirPath,
                        truncated: false,
                    };
                }
                return {
                    entries: [makeEntry({ name: "readme.txt", path: `${dirPath}\\readme.txt` })],
                    parentPath: "C:\\Users\\Stefan",
                    path: dirPath,
                    truncated: false,
                };
            },
            async listOpenWithApps() {
                return [];
            },
            async listPlaces() {
                return [
                    { icon: "home", id: "home", kind: "home", label: "Stefan", path: "C:\\Users\\Stefan" },
                    { icon: "documents", id: "docs", kind: "user_dir", label: "Documents", path: "C:\\Users\\Stefan\\Documents" },
                    { icon: "music", id: "music", kind: "user_dir", label: "Music", path: "C:\\Users\\Stefan\\Music" },
                ];
            },
            async unwatchDirectory() {},
            async watchDirectory() {
                return null;
            },
        }),
        getSelected: () => [],
        isActiveOwner: () => true,
        isInitialized: () => true,
        lifecycleSignal: new AbortController().signal,
        logWarning: () => {},
        notifyStatus: () => {},
        renderPaneOnly: () => {},
        resolveViewMode: () => "list",
        state: sysState,
        syncSelectionView: () => {},
    });

    await sysLoader.refreshPlaces();
    assert.equal(
        sysState.places.some((place) => place.id === "music"),
        false,
        "hiddenPlaces must fold Windows drive casing"
    );
    const pinnedPlaces = sysState.places.filter((place) => place.kind === "pinned");
    assert.deepEqual(
        pinnedPlaces.map((place) => place.path),
        ["C:\\Users\\Stefan\\Documents"],
        "pinned Documents must still appear as pinned, deduped case-insensitively, with cross-mode Vault pin filtered out"
    );

    // Vault mode: pinning a top-level Vault folder still emits kind: "pinned" and filters System pins.
    const vaultState = createInitialExplorerState(STRATOMICON_UI);
    vaultState.capabilities = makeCapabilities({ homeLabel: "Vault", homePath: "", mode: "vault" });
    vaultState.config.pinnedPaths = ["docs", "/home/stefan/Documents"];
    const vaultLoader = createPaneLoader({
        adapter: /** @type {any} */ ({
            async cancelJob() { return false; },
            async listDirectory() { return { entries: [], parentPath: null, path: "", truncated: false }; },
            async listOpenWithApps() { return []; },
            async listPlaces() {
                return [
                    { icon: "home", id: "vault-root", kind: "home", label: "Vault", path: "" },
                    { icon: "folder", id: "folder:docs", kind: "user_dir", label: "docs", path: "docs" },
                ];
            },
            async unwatchDirectory() {},
            async watchDirectory() { return null; },
        }),
        getSelected: () => [],
        isActiveOwner: () => true,
        isInitialized: () => true,
        lifecycleSignal: new AbortController().signal,
        logWarning: () => {},
        notifyStatus: () => {},
        renderPaneOnly: () => {},
        resolveViewMode: () => "list",
        state: vaultState,
        syncSelectionView: () => {},
    });
    await vaultLoader.refreshPlaces();
    assert.deepEqual(
        vaultState.places.filter((place) => place.kind === "pinned").map((place) => place.path),
        ["docs"],
        "pinned Vault top-level folder must emit kind: pinned and filter cross-mode System pin"
    );

    // Windows drive case-folding in collectReachableExpandedDirs + isAncestryExpanded.
    navigateLocation(
        sysState.navigation,
        createExplorerLocation({ kind: "directory", path: "C:\\Users\\Stefan", title: "Stefan" }, "Stefan"),
        { replaceHistory: true }
    );
    getExplorerViewState(sysState.navigation).expandedDirs.add("c:/users/stefan/docs");
    await sysLoader.refreshPane();
    assert.ok(
        sysListedDirs.includes("c:/users/stefan/docs"),
        "expanded Windows subtree with differing case must stay reachable"
    );

    // 2. MAX_TREE_DEPTH (8): folder at depth 8 is NOT fetched and NOT marked expanded: true.
    const depthState = createInitialExplorerState(STRATOMICON_UI);
    depthState.capabilities = makeCapabilities({ mode: "vault" });
    const depthListed = [];
    const depthSegments = ["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8"];
    const depthPaths = depthSegments.map((_, index) => depthSegments.slice(0, index + 1).join("/"));
    const depthLoader = createPaneLoader({
        adapter: /** @type {any} */ ({
            async cancelJob() {
                return false;
            },
            async listDirectory(dirPath) {
                depthListed.push(dirPath);
                if (dirPath === "") {
                    return { entries: [makeEntry({ isDir: true, name: "d0", path: "d0" })], parentPath: null, path: "", truncated: false };
                }
                const idx = depthPaths.indexOf(dirPath);
                if (idx >= 0 && idx + 1 < depthPaths.length) {
                    const nextName = depthSegments[idx + 1];
                    return {
                        entries: [makeEntry({ isDir: true, name: nextName, path: depthPaths[idx + 1] })],
                        parentPath: idx === 0 ? "" : depthPaths[idx - 1],
                        path: dirPath,
                        truncated: false,
                    };
                }
                return { entries: [], parentPath: null, path: dirPath, truncated: false };
            },
            async listOpenWithApps() {
                return [];
            },
            async listPlaces() {
                return [];
            },
            async unwatchDirectory() {},
            async watchDirectory() {
                return null;
            },
        }),
        getSelected: () => [],
        isActiveOwner: () => true,
        isInitialized: () => true,
        lifecycleSignal: new AbortController().signal,
        logWarning: () => {},
        notifyStatus: () => {},
        renderPaneOnly: () => {},
        resolveViewMode: () => "list",
        state: depthState,
        syncSelectionView: () => {},
    });
    for (const path of depthPaths) {
        getExplorerViewState(depthState.navigation).expandedDirs.add(path);
    }
    await depthLoader.refreshPane();
    assert.equal(depthListed.includes(depthPaths[7]), true, "depth 7 folder should still expand");
    assert.equal(depthListed.includes(depthPaths[8]), false, "depth 8 folder must NOT fetch children beyond MAX_TREE_DEPTH");
    const depth8Row = depthState.pane.visibleRows.find((row) => row.entry.path === depthPaths[8]);
    assert.ok(depth8Row, "depth 8 row should render");
    assert.equal(depth8Row.depth, 8);
    assert.equal(depth8Row.expanded, false, "depth 8 row must NOT be marked expanded: true");
});

test("deduplicateValidSystemPaths rejects tilde shorthands and Quick Preview preserves Open With choice without duplicate click listeners", async () => {
    // 1. deduplicateValidSystemPaths rejects ~, ~/..., ~\... while keeping strict absolute deduplication.
    assert.deepEqual(
        deduplicateValidSystemPaths([
            "~",
            "~/Documents/a.txt",
            "~\\Documents\\b.txt",
            "C:\\Users\\Stefan\\Doc.txt",
            "c:/users/stefan/doc.txt",
            "/tmp/ok.txt",
        ]),
        ["C:\\Users\\Stefan\\Doc.txt", "/tmp/ok.txt"],
        "deduplicateValidSystemPaths must reject tilde shorthands and fold Windows drive case"
    );

    // 2. Quick Preview modal preserves selectedAppId across async inspectEntryPreview re-render and fires open ONCE.
    const openCalls = [];
    let resolvePreview = null;
    const harness = createOpsHarness({
        adapter: {
            async listOpenWithApps() {
                return [
                    { id: "nvim", isDefault: true, name: "Neovim" },
                    { id: "code", isDefault: false, name: "VS Code" },
                ];
            },
            async openEntry(entry, appId) {
                openCalls.push({ appId, path: entry.path });
            },
        },
        capabilities: makeCapabilities({ canOpenWith: true }),
    });
    harness.state.thumbnailService = /** @type {any} */ ({
        bindInspectorStage() {
            return { dispose() {} };
        },
        hasPreviews: true,
        hasThumbnails: false,
        inspectEntryPreview() {
            return new Promise((resolve) => {
                resolvePreview = resolve;
            });
        },
    });
    const fileEntry = makeEntry({ name: "readme.md", path: "/home/stefan/readme.md" });
    harness.ops.previewEntry(fileEntry);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const selectEl = harness.documentObject.body.querySelector("[data-sf-opens-with]");
    const openBtn = harness.documentObject.body.querySelector("[data-sf-inspector-open]");
    assert.ok(selectEl !== null && openBtn !== null);
    selectEl.value = "code";
    selectEl.dispatchEvent({ type: "change" });
    assert.equal(openBtn.textContent.includes("Open with VS Code"), true);

    // Async Tier B preview resolves -> must preserve selectEl.value === "code" and NOT attach a duplicate click listener.
    resolvePreview({
        animated: false,
        coverRelativePath: null,
        excerptLines: ["Line 1", "Line 2"],
        height: null,
        kind: "text",
        metadata: [{ key: "lines", label: "Lines", value: "2" }],
        thumbnailSupported: false,
        title: "readme.md",
        width: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const selectAfter = harness.documentObject.body.querySelector("[data-sf-opens-with]");
    const openBtnAfter = harness.documentObject.body.querySelector("[data-sf-inspector-open]");
    assert.ok(selectAfter !== null && openBtnAfter !== null);
    assert.equal(selectAfter.value, "code", "async preview re-render must preserve chosen Open With app");
    assert.equal(openBtnAfter.textContent.includes("Open with VS Code"), true);
    openBtnAfter.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(
        openCalls,
        [{ appId: "code", path: "/home/stefan/readme.md" }],
        "re-rendered Quick Preview openButton must invoke onOpenEntry exactly once"
    );

    // 3. Rejected inspectEntryPreview must not trigger an unhandled rejection.
    harness.state.thumbnailService = /** @type {any} */ ({
        bindInspectorStage() {
            return { dispose() {} };
        },
        hasPreviews: true,
        hasThumbnails: false,
        inspectEntryPreview() {
            return Promise.reject(new Error("preview unavailable"));
        },
    });
    harness.ops.previewEntry(fileEntry);
    await new Promise((resolve) => setTimeout(resolve, 0));
    harness.overlays.closeAll();
});

test("createFileOperations renameEntries executes batch rename with Undo/Redo, single-entry delegation, cap, and epoch guard", async () => {
    const renameCalls = [];
    const disk = new Map([
        ["/home/stefan/alpha.txt", makeEntry({ name: "alpha.txt", path: "/home/stefan/alpha.txt" })],
        ["/home/stefan/beta.txt", makeEntry({ name: "beta.txt", path: "/home/stefan/beta.txt" })],
    ]);
    const harness = createOpsHarness({
        adapter: {
            async listDirectory() {
                return { entries: [...disk.values()], parentPath: "/home", path: "/home/stefan", truncated: false };
            },
            async renameEntry(entry, newName) {
                renameCalls.push({ from: entry.path, toName: newName });
                const stored = disk.get(entry.path);
                assert.ok(stored, `expected ${entry.path} on disk`);
                const nextPath = `/home/stefan/${newName}`;
                assert.equal(disk.has(nextPath), false, `unexpected collision at ${nextPath}`);
                disk.delete(entry.path);
                const updated = { ...stored, name: newName, path: nextPath };
                disk.set(nextPath, updated);
                return updated;
            },
        },
        capabilities: { canWrite: true, mode: "system" },
        initialPath: "/home/stefan",
    });

    const entries = [...disk.values()];
    const batchPromise = harness.ops.renameEntries(entries);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const submitBtn = harness.documentObject.body.querySelector("[data-sf-batch-submit]");
    assert.ok(submitBtn !== null, "renameEntries must open batch rename modal");
    assert.equal(submitBtn.disabled, false);
    submitBtn.click();

    const changedCount = await batchPromise;
    assert.equal(changedCount, 2);
    assert.deepEqual([...disk.keys()].sort(), ["/home/stefan/alpha-01.txt", "/home/stefan/beta-02.txt"]);
    assert.equal(harness.state.pane.pendingFocusPath, "/home/stefan/alpha-01.txt");
    assert.equal(harness.statuses.at(-1)?.message, "Renamed 2 items.");
    assert.equal(typeof harness.statuses.at(-1)?.undoHandler, "function");

    // Undo and Redo replay the entire batch atomically.
    await harness.ops.runUndo();
    assert.deepEqual([...disk.keys()].sort(), ["/home/stefan/alpha.txt", "/home/stefan/beta.txt"]);
    await harness.ops.runRedo();
    assert.deepEqual([...disk.keys()].sort(), ["/home/stefan/alpha-01.txt", "/home/stefan/beta-02.txt"]);

    // Exceeding MAX_BATCH_RENAME_ENTRIES fails closed with error status.
    const tooMany = Array.from({ length: 2001 }, (_, idx) =>
        makeEntry({ name: `f${idx}.txt`, path: `/home/stefan/f${idx}.txt` })
    );
    const overLimit = await harness.ops.renameEntries(tooMany);
    assert.equal(overLimit, 0);
    assert.equal(harness.statuses.at(-1)?.tone, "error");
    assert.match(harness.statuses.at(-1)?.message ?? "", /2000/);

    // Vault/history epoch switch while modal is open must discard submit cleanly.
    const callsBeforeEpoch = renameCalls.length;
    const stalePromise = harness.ops.renameEntries([...disk.values()]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    harness.state.historyEpoch += 1;
    const staleSubmit = harness.documentObject.body.querySelector("[data-sf-batch-submit]");
    assert.ok(staleSubmit !== null);
    staleSubmit.click();
    assert.equal(await stalePromise, 0);
    assert.equal(renameCalls.length, callsBeforeEpoch);
    harness.overlays.dispose();
    harness.lifecycleController.abort();
});

test("createFileOperations passes jobId, updates activeOperations, and handles cancellation for copy, move, compress, and deletePermanently", async () => {
    const captured = [];
    const cancelledJobIds = [];
    const gates = new Map();
    const waitGate = (key) =>
        new Promise((resolve, reject) => {
            gates.set(key, { reject, resolve });
        });
    let chromeRenders = 0;

    const harness = createOpsHarness({
        adapter: {
            async cancelJob(jobId) {
                cancelledJobIds.push(jobId);
                const pending = gates.get(jobId);
                if (pending) {
                    gates.delete(jobId);
                    pending.reject(Object.assign(new Error("Job cancelled"), { code: "system_fs_job_cancelled" }));
                }
                return Boolean(pending);
            },
            async compressEntries(entries, archiveName, parentDir, options) {
                captured.push({
                    archiveName,
                    format: options?.format ?? null,
                    jobId: options?.jobId ?? null,
                    op: "compress",
                    parentDir,
                });
                await waitGate(options?.jobId);
            },
            async copyEntries(entries, targetDir, options) {
                captured.push({
                    conflictPolicy: options?.conflictPolicy,
                    jobId: options?.jobId ?? null,
                    op: "copy",
                    targetDir,
                });
                await waitGate(options?.jobId);
                return { failed: [], outcomes: [], skipped: [], succeeded: [] };
            },
            async deletePermanently(entries, options) {
                captured.push({ count: entries.length, jobId: options?.jobId ?? null, op: "delete" });
                await waitGate(options?.jobId);
            },
            async moveEntries(entries, targetDir, options) {
                captured.push({
                    conflictPolicy: options?.conflictPolicy,
                    jobId: options?.jobId ?? null,
                    op: "move",
                    targetDir,
                });
                await waitGate(options?.jobId);
                return { failed: [], outcomes: [], skipped: [], succeeded: [] };
            },
        },
        overlays: {
            async choose() {
                return null;
            },
            closeAll() {},
            closePopover() {},
            async confirm() {
                return true;
            },
            dispose() {},
            isModalOpen: () => false,
            isPopoverOpen: () => false,
            async prompt() {
                return "bundle.zip";
            },
            showCustomModal() {
                return { close() {} };
            },
            showPopover() {
                return { close() {} };
            },
            showShortcutsModal() {
                return { close() {} };
            },
        },
    });
    const jobOverlays = createOverlayService({ documentObject: harness.documentObject, shell: {} });
    jobOverlays.confirm = async () => true;
    // Also verify createFileOperations accepts renderChromeOnly via direct construction.
    const directOps = createFileOperations({
        adapter: harness.adapter,
        documentObject: harness.documentObject,
        globalObject: undefined,
        lifecycleSignal: harness.lifecycleController.signal,
        navigatePane: async () => {},
        notifyStatus: (message, tone = "info", undoHandler = null) => {
            harness.statuses.push({ message, tone, undoHandler });
        },
        overlays: jobOverlays,
        refreshAllPanes: async () => {},
        renderChromeOnly: () => {
            chromeRenders += 1;
        },
        shell: null,
        state: harness.state,
    });

    const alpha = makeEntry({ name: "alpha.bin", path: "/home/stefan/alpha.bin" });

    // 1. Copy cancellation passes jobId, returns cancelled: true, clears activeOperations, and emits info status.
    const copyTask = directOps.executeTransfer([alpha], "/home/stefan/dest", "copy");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(harness.state.activeOperations.length, 1, "active copy must be tracked on state.activeOperations");
    assert.equal(directOps.hasCancelableOperation(), true);
    assert.ok(typeof captured.at(-1)?.jobId === "string" && captured.at(-1).jobId.length > 0);
    assert.equal(directOps.cancelActiveOperation(), true);
    const copyResult = await copyTask;
    assert.equal(copyResult.cancelled, true, "cancelled copy must return cancelled: true");
    assert.equal(harness.state.activeOperations.length, 0, "finished copy must clear activeOperations");
    assert.equal(harness.statuses.at(-1)?.message, "Copy cancelled.");
    assert.equal(harness.statuses.at(-1)?.tone, "info");

    // 2. Move cancellation returns cancelled: true and emits Move cancelled info status without pushing Undo.
    const moveTask = directOps.executeTransfer([alpha], "/home/stefan/dest", "move");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(harness.state.activeOperations.length, 1);
    assert.ok(typeof captured.at(-1)?.jobId === "string" && captured.at(-1).jobId.length > 0);
    assert.equal(directOps.cancelActiveOperation(), true);
    const moveResult = await moveTask;
    assert.equal(moveResult.cancelled, true, "cancelled move must return cancelled: true");
    assert.equal(harness.state.undoStack.length, 0, "cancelled move with zero succeeded items must not push Undo");
    assert.equal(harness.statuses.at(-1)?.message, "Move cancelled.");
    assert.equal(harness.statuses.at(-1)?.tone, "info");

    // 3. Compress cancellation passes format + jobId and emits Compression cancelled info status (not error).
    const compressTask = directOps.compressEntries([alpha]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const jobCompressConfirm = harness.documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    assert.equal(Boolean(jobCompressConfirm), true);
    jobCompressConfirm.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(harness.state.activeOperations.length, 1);
    assert.equal(captured.at(-1)?.op, "compress");
    assert.equal(captured.at(-1)?.format, "zip");
    assert.ok(typeof captured.at(-1)?.jobId === "string" && captured.at(-1).jobId.length > 0);
    assert.equal(directOps.cancelActiveOperation(), true);
    await compressTask;
    assert.equal(harness.state.activeOperations.length, 0);
    assert.equal(harness.statuses.at(-1)?.message, "Compression cancelled.");
    assert.equal(harness.statuses.at(-1)?.tone, "info");

    // 4. Permanent delete cancellation passes jobId and emits Deletion cancelled info status without error.
    const deleteTask = directOps.deletePermanently([alpha]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(harness.state.activeOperations.length, 1);
    assert.equal(captured.at(-1)?.op, "delete");
    assert.ok(typeof captured.at(-1)?.jobId === "string" && captured.at(-1).jobId.length > 0);
    assert.equal(directOps.cancelActiveOperation(), true);
    await deleteTask;
    assert.equal(harness.state.activeOperations.length, 0);
    assert.equal(harness.statuses.at(-1)?.message, "Deletion cancelled.");
    assert.equal(harness.statuses.at(-1)?.tone, "info");
    assert.equal(cancelledJobIds.length, 4, "each cancelled operation must invoke adapter.cancelJob once");
    assert.ok(chromeRenders >= 4, "operation start/cancel/finish must trigger renderChromeOnly");
    jobOverlays.dispose();
});

test("collectOpenSiblingPaths and fileOps.openEntry forward category-matched visible siblings only for File handling opens", async () => {
    const dirEntry = makeEntry({ isDir: true, name: "sub", path: "/home/stefan/Pictures/sub" });
    const nomEntry = makeEntry({ extension: "nom", isNom: true, name: "notes.nom", path: "/home/stefan/Pictures/notes.nom" });
    const pdfEntry = makeEntry({ extension: "pdf", mimeType: "application/pdf", name: "deck.pdf", path: "/home/stefan/Pictures/deck.pdf" });
    const imgNew = makeEntry({ extension: "webp", mimeType: "image/webp", name: "newest.webp", path: "/home/stefan/Pictures/newest.webp" });
    const imgLink = makeEntry({ extension: "png", isSymlink: true, mimeType: "image/png", name: "link.png", path: "/home/stefan/Pictures/link.png" });
    const imgTreeChild = makeEntry({ extension: "jpg", mimeType: "image/jpeg", name: "nested.jpg", path: "/home/stefan/Pictures/sub/nested.jpg" });
    const imgMimeOnly = makeEntry({ extension: "qoi", mimeType: "image/qoi", name: "custom.qoi", path: "/home/stefan/Pictures/custom.qoi" });
    const imgTrash = makeEntry({ extension: "png", mimeType: "image/png", name: "old.png", path: "/trash/old.png", trashId: "t-1" });
    const genericA = makeEntry({ extension: "xyz", mimeType: "", name: "alpha.xyz", path: "/home/stefan/Pictures/alpha.xyz" });
    const genericB = makeEntry({ extension: "abc", mimeType: "", name: "beta.abc", path: "/home/stefan/Pictures/beta.abc" });

    const visibleRows = [
        { depth: 0, entry: dirEntry, expanded: true },
        { depth: 1, entry: imgTreeChild, expanded: false },
        { depth: 0, entry: nomEntry, expanded: false },
        { depth: 0, entry: imgNew, expanded: false },
        { depth: 0, entry: imgLink, expanded: false },
        { depth: 0, entry: pdfEntry, expanded: false },
        { depth: 0, entry: imgMimeOnly, expanded: false },
        { depth: 0, entry: imgTrash, expanded: false },
        { depth: 0, entry: genericA, expanded: false },
        { depth: 0, entry: genericB, expanded: false },
    ];

    // 1. Image open keeps all regular image formats (extension + image/* MIME) in exact visible order,
    // excluding folders, symlinks, trash items, and non-image files.
    assert.deepEqual(collectOpenSiblingPaths(visibleRows, imgNew), [
        "/home/stefan/Pictures/sub/nested.jpg",
        "/home/stefan/Pictures/newest.webp",
        "/home/stefan/Pictures/custom.qoi",
    ]);

    // 2. Single matching PDF returns 1-element sibling array so viewers honor filtered views.
    assert.deepEqual(collectOpenSiblingPaths(visibleRows, pdfEntry), ["/home/stefan/Pictures/deck.pdf"]);

    // 3. Generic extension retains all regular non-dir non-symlink non-trash files for unknown third-party handlers.
    assert.deepEqual(collectOpenSiblingPaths(visibleRows, genericA), [
        "/home/stefan/Pictures/sub/nested.jpg",
        "/home/stefan/Pictures/notes.nom",
        "/home/stefan/Pictures/newest.webp",
        "/home/stefan/Pictures/deck.pdf",
        "/home/stefan/Pictures/custom.qoi",
        "/home/stefan/Pictures/alpha.xyz",
        "/home/stefan/Pictures/beta.abc",
    ]);

    // 4. Missing target entry (stale preview after background refresh) returns null so host falls back cleanly.
    const missingImg = makeEntry({ extension: "png", name: "gone.png", path: "/home/stefan/Pictures/gone.png" });
    assert.equal(collectOpenSiblingPaths(visibleRows, missingImg), null);

    // 5. fileOps.openEntry passes { activeVaultPath, siblings } for default File handling opens and omits options for explicit appId.
    const openCalls = [];
    const harness = createOpsHarness({
        adapter: {
            async openEntry(entry, appId, openOptions) {
                openCalls.push({ appId, openOptions, path: entry.path });
            },
        },
        capabilities: makeCapabilities({ canOpenSystemFile: true, canOpenWith: true }),
    });
    harness.state.activeVaultPath = "/home/stefan/Vault";
    harness.state.pane.visibleRows = visibleRows;

    await harness.ops.openEntry(imgNew, null);
    assert.deepEqual(openCalls[0], {
        appId: null,
        openOptions: {
            activeVaultPath: "/home/stefan/Vault",
            siblings: [
                "/home/stefan/Pictures/sub/nested.jpg",
                "/home/stefan/Pictures/newest.webp",
                "/home/stefan/Pictures/custom.qoi",
            ],
        },
        path: "/home/stefan/Pictures/newest.webp",
    });

    await harness.ops.openEntry(imgNew, "gimp.desktop");
    assert.deepEqual(openCalls[1], {
        appId: "gimp.desktop",
        openOptions: undefined,
        path: "/home/stefan/Pictures/newest.webp",
    });
});

test("createUndoHistoryController guards stackRevision on pushUndoAction and createMoveUndoAction rejects skipped or partial move batches", async (t) => {
    const abort = new AbortController();
    t.after(() => abort.abort());

    // 1. Pushing a new undo action while runUndo is awaiting must skip pushing the undone action onto redoStack.
    const state = createInitialExplorerState(STRATOMICON_UI);
    let resolveSlowUndo = null;
    const history = createUndoHistoryController({
        lifecycleSignal: abort.signal,
        notifyStatus: () => {},
        refreshAllPanes: async () => {},
        state,
    });
    const slowAction = {
        label: "slow move",
        redo: async () => {},
        undo: () =>
            new Promise((resolve) => {
                resolveSlowUndo = resolve;
            }),
    };
    const newerAction = { label: "newer rename", redo: async () => {}, undo: async () => {} };
    history.pushUndoAction(slowAction);
    const undoPromise = history.runUndo();
    history.pushUndoAction(newerAction);
    resolveSlowUndo();
    await undoPromise;
    assert.equal(state.redoStack.length, 0, "intervening pushUndoAction must prevent stale undo from populating redoStack");
    assert.equal(state.undoStack.length, 1);

    // 2. createMoveUndoAction rejects skipped items and partial succeeded counts.
    const recA = { entry: makeEntry({ name: "a.txt", path: "/s/a.txt" }), movedPath: "/d/a.txt", parentDir: "/s" };
    const recB = { entry: makeEntry({ name: "b.txt", path: "/s/b.txt" }), movedPath: "/d/b.txt", parentDir: "/s" };
    const skippedMoveUndo = createMoveUndoAction(
        /** @type {any} */ ({
            async moveEntries() {
                return {
                    failed: [],
                    outcomes: [],
                    skipped: [{ destinationPath: null, errorCode: null, sourcePath: "/d/b.txt", status: "skipped" }],
                    succeeded: [{ destinationPath: "/s/a.txt", errorCode: null, sourcePath: "/d/a.txt", status: "ok" }],
                };
            },
        }),
        [recA, recB],
        "/d"
    );
    await assert.rejects(() => skippedMoveUndo.undo(), /skipped/i);

    const partialMoveRedo = createMoveUndoAction(
        /** @type {any} */ ({
            async moveEntries() {
                return {
                    failed: [],
                    outcomes: [],
                    skipped: [],
                    succeeded: [{ destinationPath: "/d/a.txt", errorCode: null, sourcePath: "/s/a.txt", status: "ok" }],
                };
            },
        }),
        [recA, recB],
        "/d"
    );
    await assert.rejects(() => partialMoveRedo.redo(), /moved 1 of 2/i);
});

test("deduplicateValidSystemPaths caps at 2000, importExternalDrop warns on truncation, usesStratomiconFileHandling respects canOpenSystemFile: false, and legacy paste syncs view", async (t) => {
    // 1. deduplicateValidSystemPaths bounds output to 2000 by default.
    const rawMany = Array.from({ length: 2050 }, (_, idx) => `/tmp/drop-${idx}.txt`);
    assert.equal(deduplicateValidSystemPaths(rawMany).length, 2000, "deduplicateValidSystemPaths must default cap at 2000");

    // 2. importExternalDrop warns when unique dropped paths exceed 2000 and copies only first 2000.
    let importedCount = 0;
    const dropHarness = createOpsHarness({
        adapter: {
            async copyEntries(entries, targetDir) {
                importedCount = entries.length;
                const ok = entries.map((e) => ({
                    destinationPath: `${targetDir}/${e.name}`,
                    errorCode: null,
                    sourcePath: e.path,
                    status: "ok",
                }));
                return { failed: [], outcomes: ok, skipped: [], succeeded: ok };
            },
            async statPath() {
                return null;
            },
        },
    });
    t.after(() => dropHarness.lifecycleController.abort());
    await dropHarness.ops.importExternalDrop(rawMany);
    assert.equal(importedCount, 2000, "importExternalDrop must bound transfer to 2000 unique paths");
    assert.equal(
        dropHarness.statuses.some((item) => item.tone === "warn" && item.message.includes("2000")),
        true,
        "importExternalDrop must emit a warning when dropped paths are truncated"
    );

    // 3. usesStratomiconFileHandling respects explicit canOpenSystemFile: false (Wave 1A).
    const sysState = createInitialExplorerState(STRATOMICON_UI);
    sysState.capabilities = makeCapabilities({
        canOpenSystemFile: false,
        canOpenVaultFile: false,
        mode: "system",
    });
    sysState.activeVaultPath = "/home/stefan/Vault";
    const outsideEntry = makeEntry({ name: "photo.png", path: "/tmp/photo.png" });
    const shellWithOpenSystemFile = { openSystemFile: async () => {}, openVaultFile: async () => {} };
    assert.equal(
        usesStratomiconFileHandling(outsideEntry, sysState, shellWithOpenSystemFile),
        false,
        "explicit canOpenSystemFile: false must disable File handling even when shell.openSystemFile exists"
    );
    sysState.capabilities.canOpenSystemFile = true;
    assert.equal(usesStratomiconFileHandling(outsideEntry, sysState, shellWithOpenSystemFile), true);

    // 4. fileOps.paste respects lifecycleSignal.aborted and invokes syncSelectionView on legacy cut completion.
    const cutFile = makeEntry({ name: "cut.txt", path: "/src/cut.txt" });
    let syncSelectionCalls = 0;
    const pasteAbort = new AbortController();
    t.after(() => pasteAbort.abort());
    const pasteState = createInitialExplorerState(STRATOMICON_UI);
    pasteState.capabilities = makeCapabilities();
    pasteState.clipboard = { clipboardId: null, entries: [cutFile], mode: "cut", paths: [cutFile.path] };
    const pasteOps = createFileOperations({
        adapter: dropHarness.adapter,
        documentObject: dropHarness.documentObject,
        globalObject: undefined,
        lifecycleSignal: pasteAbort.signal,
        navigatePane: async () => {},
        notifyStatus: () => {},
        overlays: dropHarness.overlays,
        refreshAllPanes: async () => {},
        shell: null,
        state: pasteState,
        syncSelectionView: () => {
            syncSelectionCalls += 1;
        },
    });
    await pasteOps.paste("/dest");
    assert.equal(pasteState.clipboard.mode, "copy");
    assert.equal(syncSelectionCalls, 1, "legacy fileOps.paste cut cleanup must invoke syncSelectionView()");
});

test("file_browser_links deduplicates spawn echoes during initial listing (pendingFocusPath) and hidden-file reveals", async (t) => {
    const abort = new AbortController();
    t.after(() => abort.abort());

    // 1. Spawn echo arriving after applyInitialLocalPathTarget while pendingFocusPath is still pending (before listDirectory finishes).
    const state = createInitialExplorerState(STRATOMICON_UI, "win-link");
    state.initialized = true;
    state.capabilities = makeCapabilities({ mode: "system" });
    const linkState = createOpenLinkCoordinationState();
    const statuses = [];
    let statCalls = 0;
    let navigateCalls = 0;
    const adapter = /** @type {any} */ ({
        async statPath(candidatePath) {
            statCalls += 1;
            if (candidatePath === "/home/stefan/docs/readme.md") {
                return makeEntry({ isHidden: false, name: "readme.md", path: candidatePath });
            }
            if (candidatePath === "/home/stefan/docs/.env") {
                return makeEntry({ isHidden: true, name: ".env", path: candidatePath });
            }
            return null;
        },
    });
    const runtime = {
        lifecycleSignal: abort.signal,
        linkState,
        notifyStatus: (message, tone) => statuses.push({ message, tone }),
        state,
    };

    recordPendingLaunchLinkEcho(linkState, { kind: "local_path", target: "/home/stefan/docs/readme.md" });
    const applied = await applyInitialLocalPathTarget(runtime, adapter, "/home/stefan/docs/readme.md");
    assert.equal(applied.applied, true);
    assert.equal(state.pane.pendingFocusPath, "/home/stefan/docs/readme.md");
    assert.equal(state.pane.selection.cursorId, null);

    await runOpenLocalPathLink(
        runtime,
        adapter,
        { kind: "local_path", target: "/home/stefan/docs/readme.md", windowId: "win-link" },
        async () => {
            navigateCalls += 1;
            return "ok";
        }
    );
    assert.equal(statCalls, 1, "spawn echo while pendingFocusPath matches must NOT re-stat");
    assert.equal(navigateCalls, 0, "spawn echo while pendingFocusPath matches must NOT re-navigate");

    // 2. Hidden file reveal while showHidden is false: pendingFocusPath cleared by refresh and cursorId stays null.
    state.config.showHidden = false;
    state.pane.pendingFocusPath = null;
    state.pane.selection.cursorId = null;
    recordPendingLaunchLinkEcho(linkState, { kind: "local_path", target: "/home/stefan/docs/.env" });
    const hiddenApplied = await applyInitialLocalPathTarget(runtime, adapter, "/home/stefan/docs/.env");
    assert.equal(hiddenApplied.applied, true);
    // Simulate refreshAllPanes consuming pendingFocusPath when .env is filtered out (cursorId remains null).
    state.pane.pendingFocusPath = null;
    state.pane.selection.cursorId = null;
    const statsBeforeHiddenEcho = statCalls;
    await runOpenLocalPathLink(
        runtime,
        adapter,
        { kind: "local_path", target: "/home/stefan/docs/.env", windowId: "win-link" },
        async () => {
            navigateCalls += 1;
            return "ok";
        }
    );
    assert.equal(statCalls, statsBeforeHiddenEcho, "hidden-file spawn echo must be deduplicated when showHidden is false");
    assert.equal(navigateCalls, 0);
    assert.equal(statuses.length, 0);
});

test("createPaneLoader caches raw host places for 0-RPC pin/hide edits, skips places on subfolder mutations, uses canonical preview keys, and supports targeted expandSubtree/collapseSubtree", async (t) => {
    const abort = new AbortController();
    t.after(() => abort.abort());

    const state = createInitialExplorerState(STRATOMICON_UI);
    state.capabilities = makeCapabilities({ homeLabel: "Vault", homePath: "", mode: "vault" });
    navigateLocation(state.navigation, createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault"), {
        replaceHistory: true,
    });

    let listPlacesCalls = 0;
    const listedDirs = [];
    let previewCalls = 0;
    let renderPaneCalls = 0;
    const dirEntries = new Map([
        [
            "",
            [
                makeEntry({ isDir: true, name: "a", path: "a" }),
                makeEntry({ isDir: true, name: "b", path: "b" }),
                makeEntry({ isDir: true, name: "c", path: "c" }),
                makeEntry({ isDir: true, name: "d", path: "d" }),
            ],
        ],
        ["a", [makeEntry({ isDir: true, name: "sub", path: "a/sub" }), makeEntry({ name: "a1.txt", path: "a/a1.txt" })]],
        ["a/sub", [makeEntry({ name: "deep.txt", path: "a/sub/deep.txt" })]],
        ["b", [makeEntry({ name: "b1.txt", path: "b/b1.txt" })]],
        ["c", [makeEntry({ name: "c1.txt", path: "c/c1.txt" })]],
        ["d", [makeEntry({ name: "d1.txt", path: "d/d1.txt" })]],
    ]);

    let selectedEntries = [];
    const adapter = /** @type {any} */ ({
        async cancelJob() {
            return false;
        },
        async createFile() {},
        async listDirectory(dirPath) {
            listedDirs.push(dirPath);
            return { entries: dirEntries.get(dirPath) ?? [], parentPath: null, path: dirPath, truncated: false };
        },
        async listOpenWithApps() {
            return [];
        },
        async listPlaces() {
            listPlacesCalls += 1;
            return [
                { icon: "home", id: "vault-root", kind: "home", label: "Vault", path: "" },
                { icon: "folder", id: "folder:a", kind: "user_dir", label: "a", path: "a" },
                { icon: "folder", id: "folder:b", kind: "user_dir", label: "b", path: "b" },
            ];
        },
        async statPath() {
            return null;
        },
        async unwatchDirectory() {},
        async watchDirectory() {
            return null;
        },
    });

    state.thumbnailService = /** @type {any} */ ({
        clearErrorCache() {},
        hasPreviews: true,
        async inspectEntryPreview(entry) {
            previewCalls += 1;
            return {
                animated: false,
                coverRelativePath: null,
                excerptLines: [],
                fileName: entry.name,
                height: null,
                kind: entry.isDir ? "folder" : "text",
                metadata: [],
                mimeType: entry.isDir ? "inode/directory" : "text/plain",
                sizeBytes: entry.sizeBytes,
                thumbnailSupported: false,
                title: entry.name,
                width: null,
            };
        },
    });

    const loader = createPaneLoader({
        adapter,
        getSelected: () => selectedEntries,
        isActiveOwner: () => true,
        isInitialized: () => true,
        lifecycleSignal: abort.signal,
        logWarning: () => {},
        notifyStatus: () => {},
        renderPaneOnly: () => {
            renderPaneCalls += 1;
        },
        resolveViewMode: () => "list",
        state,
        syncSelectionView: () => {},
    });

    // 1. Initial refreshAllPanes populates raw host places cache (1 listPlaces RPC).
    await loader.refreshAllPanes();
    assert.equal(listPlacesCalls, 1);

    // 2. Pin, reorder, hide edits via file_browser_session.js use loader.reprojectPlaces() -> 0 listPlaces RPCs!
    const sessionRuntime = {
        lifecycleSignal: abort.signal,
        loader,
        notifyStatus: () => {},
        persistOption: async () => {},
        renderChromeOnly: () => {},
        state,
        syncSelectionView: () => {},
    };
    await toggleSidebarPin(sessionRuntime, "a");
    await pinSidebarFolders(sessionRuntime, ["b"]);
    await reorderSidebarPinnedPath(sessionRuntime, "b", "a", "before");
    await hideSidebarPlace(sessionRuntime, "b");
    assert.equal(listPlacesCalls, 1, "pin/reorder/hide edits must re-project cached raw places in 0 RPCs");
    assert.deepEqual(
        state.places.filter((place) => place.kind === "pinned").map((place) => place.path),
        ["b", "a"]
    );
    assert.equal(
        state.places.some((place) => place.id === "folder:b"),
        false,
        "hidden place must be filtered by reprojectPlaces"
    );

    // 3. Vault switch (historyEpoch bump) invalidates cached raw places so reprojectPlaces returns false.
    state.historyEpoch += 1;
    assert.equal(loader.reprojectPlaces(), false, "historyEpoch bump must invalidate cached raw host places");
    await loader.refreshPlaces({ useCachedRaw: true });
    assert.equal(listPlacesCalls, 2, "cold/invalidated cache must fetch fresh host places");

    // 4. refreshAllPanes({ includePlaces: false }) skips listPlaces; subfolder mutation in fileOps skips listPlaces, root mutation includes places.
    await loader.refreshAllPanes({ includePlaces: false });
    assert.equal(listPlacesCalls, 2, "includePlaces: false must skip adapter.listPlaces()");

    const opsRefreshOptions = [];
    const docObj = new MockDocument();
    const opsOverlays = createOverlayService({ documentObject: docObj, shell: {} });
    t.after(() => opsOverlays.dispose());
    const ops = createFileOperations({
        adapter,
        documentObject: docObj,
        globalObject: undefined,
        lifecycleSignal: abort.signal,
        navigatePane: async () => {},
        notifyStatus: () => {},
        overlays: opsOverlays,
        refreshAllPanes: async (opts) => {
            opsRefreshOptions.push(opts);
            await loader.refreshAllPanes(opts);
        },
        shell: null,
        state,
    });
    navigateLocation(state.navigation, createExplorerLocation({ kind: "directory", path: "a", title: "a" }, "Vault"), {
        replaceHistory: true,
    });
    opsOverlays.prompt = async () => "new.txt";
    await ops.createFile();
    assert.equal(listPlacesCalls, 2, "subfolder Vault mutation must skip adapter.listPlaces()");
    assert.deepEqual(opsRefreshOptions.at(-1), { includePlaces: false });

    navigateLocation(state.navigation, createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault"), {
        replaceHistory: true,
    });
    opsOverlays.prompt = async () => "root.txt";
    await ops.createFile();
    assert.equal(listPlacesCalls, 3, "Vault root '' mutation must refresh places");

    // 5. refreshInspectorPreview uses canonical buildPreviewCacheKey distinguishing file vs dir with same path/size/mtime.
    selectedEntries = [makeEntry({ isDir: false, modifiedAtMs: 1000, name: "item", path: "item", sizeBytes: 0 })];
    assert.equal(await loader.refreshInspectorPreview(), true);
    assert.equal(previewCalls, 1);
    assert.equal(state.pane.inspectorPreview?.kind, "text");

    selectedEntries = [makeEntry({ isDir: true, modifiedAtMs: 1000, name: "item", path: "item", sizeBytes: 0 })];
    assert.equal(await loader.refreshInspectorPreview(), true, "dir vs file at same path/size/mtime must invalidate preview key");
    assert.equal(previewCalls, 2);
    assert.equal(state.pane.inspectorPreview?.kind, "folder");

    // 6. Targeted expandSubtree loads ONLY dirPath (1 RPC) and collapseSubtree prunes descendants + updates focus in 0 RPCs!
    const viewState = getExplorerViewState(state.navigation);
    viewState.expandedDirs.add("a");
    viewState.expandedDirs.add("a/sub");
    viewState.expandedDirs.add("b");
    viewState.expandedDirs.add("c");
    await loader.refreshPane();
    listedDirs.length = 0;

    const expandOutcome = await loader.expandSubtree("d");
    assert.equal(expandOutcome, "ok");
    assert.deepEqual(listedDirs, ["d"], "expandSubtree must fetch ONLY the newly expanded directory (1 RPC)");
    assert.equal(
        state.pane.visibleRows.some((row) => row.entry.path === "d/d1.txt"),
        true,
        "expandSubtree must display newly loaded child rows"
    );
    assert.equal(
        state.pane.visibleRows.some((row) => row.entry.path === "a/sub/deep.txt"),
        true,
        "expandSubtree must preserve previously expanded subtrees"
    );

    // Select deep child inside a/sub, then collapse "a" -> 0 RPCs, prunes "a" and "a/sub", focuses "a"!
    STRATOMICON_UI.selection.selectSingle(state.pane.selection, "a/sub/deep.txt");
    listedDirs.length = 0;
    const rendersBeforeCollapse = renderPaneCalls;
    const collapsed = loader.collapseSubtree("a");
    assert.equal(collapsed, true);
    assert.equal(listedDirs.length, 0, "collapseSubtree must make 0 RPCs");
    assert.equal(state.pane.expandedChildren.has("a"), false);
    assert.equal(state.pane.expandedChildren.has("a/sub"), false, "collapseSubtree must prune descendant caches");
    assert.equal(viewState.expandedDirs.has("a"), false);
    assert.equal(viewState.expandedDirs.has("a/sub"), false, "collapseSubtree must prune descendant expandedDirs");
    assert.equal(state.pane.selection.cursorId, "a", "collapseSubtree must move focus up to collapsed parent");
    assert.equal(state.pane.visibleRows.some((row) => row.entry.path === "a/sub/deep.txt"), false);
    assert.equal(renderPaneCalls, rendersBeforeCollapse + 1);
});

test("runRefreshPane skips retrying departed folder errored thumbnails on navigation and retries surviving errored slots strictly after render", async (t) => {
    const abort = new AbortController();
    t.after(() => abort.abort());

    const documentObject = new MockDocument();
    /** @type {Array<{ event: string, path?: string }>} */
    const timeline = [];
    /** @type {Set<string>} */
    const failingPaths = new Set(["/home/stefan/folder-a/broken-a.png", "/home/stefan/folder-b/flaky-b.png"]);
    /** @type {Array<string>} */
    const requestedThumbPaths = [];

    const state = createInitialExplorerState(STRATOMICON_UI);
    state.capabilities = makeCapabilities({ mode: "system" });
    navigateLocation(
        state.navigation,
        createExplorerLocation({ kind: "directory", path: "/home/stefan/folder-a", title: "folder-a" }, "~"),
        { replaceHistory: true }
    );

    const thumbnailService = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request(options) {
                    const targetPath = options.target.path;
                    requestedThumbPaths.push(targetPath);
                    timeline.push({ event: "thumb_request", path: targetPath });
                    if (failingPaths.has(targetPath)) {
                        throw Object.assign(new Error("Transient thumbnail failure"), { code: "thumbnail_timeout" });
                    }
                    return {
                        animated: false,
                        cacheHit: false,
                        contentType: "image/png",
                        etag: `"ok-${targetPath}"`,
                        height: 64,
                        providerId: "os:linux:glycin",
                        release() {},
                        sourceHeight: 64,
                        sourceWidth: 64,
                        status: "ready",
                        url: `blob:null/${encodeURIComponent(targetPath)}`,
                        width: 64,
                    };
                },
            }),
        }),
        globalObject: {},
        lifecycleSignal: abort.signal,
    });
    t.after(() => thumbnailService.dispose());
    state.thumbnailService = thumbnailService;

    const paneScope = thumbnailService.createPaneScope({
        documentObject,
        globalObject: {},
    });
    t.after(() => paneScope.dispose());
    paneScope.observeAll();

    /** @type {Map<string, { img: any, placeholder: any, tile: any }>} */
    const mountedSlots = new Map();
    const renderMountedSlotsForVisibleRows = () => {
        timeline.push({ event: "render", path: state.navigation.location.data?.path ?? "" });
        const nextPaths = new Set(state.pane.visibleRows.map((row) => row.entry.path));
        for (const [existingPath, slotNodes] of [...mountedSlots.entries()]) {
            if (!nextPaths.has(existingPath)) {
                paneScope.unregisterSlot(slotNodes.tile);
                mountedSlots.delete(existingPath);
            }
        }
        for (const row of state.pane.visibleRows) {
            if (!mountedSlots.has(row.entry.path)) {
                const tile = documentObject.createElement("div");
                const img = documentObject.createElement("img");
                const placeholder = documentObject.createElement("span");
                tile.append(placeholder, img);
                mountedSlots.set(row.entry.path, { img, placeholder, tile });
                paneScope.registerSlot({
                    entry: row.entry,
                    imageElement: img,
                    mode: "system",
                    placeholderElement: placeholder,
                    size: "md",
                    tileElement: tile,
                });
            }
        }
    };

    const dirEntries = new Map([
        [
            "/home/stefan/folder-a",
            [makeEntry({ extension: "png", mimeType: "image/png", name: "broken-a.png", path: "/home/stefan/folder-a/broken-a.png" })],
        ],
        [
            "/home/stefan/folder-b",
            [makeEntry({ extension: "png", mimeType: "image/png", name: "flaky-b.png", path: "/home/stefan/folder-b/flaky-b.png" })],
        ],
    ]);
    /** @type {(() => void) | null} */
    let releaseBlockedList = null;
    let blockNextList = false;

    const loader = createPaneLoader({
        adapter: /** @type {any} */ ({
            async cancelJob() {
                return false;
            },
            async listDirectory(dirPath) {
                if (blockNextList) {
                    blockNextList = false;
                    await new Promise((resolve) => {
                        releaseBlockedList = resolve;
                    });
                }
                return { entries: dirEntries.get(dirPath) ?? [], parentPath: "/home/stefan", path: dirPath, truncated: false };
            },
            async listOpenWithApps() {
                return [];
            },
            async listPlaces() {
                return [];
            },
            async unwatchDirectory() {},
            async watchDirectory() {
                return null;
            },
        }),
        getSelected: () => [],
        isActiveOwner: () => true,
        isInitialized: () => true,
        lifecycleSignal: abort.signal,
        logWarning: () => {},
        notifyStatus: () => {},
        renderPaneOnly: renderMountedSlotsForVisibleRows,
        resolveViewMode: () => "list",
        state,
        syncSelectionView: () => {},
    });

    // 1. Initial load of Folder A mounts broken-a.png which enters error state.
    await loader.refreshPane();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(mountedSlots.get("/home/stefan/folder-a/broken-a.png")?.tile.getAttribute("data-sf-thumb-state"), "error");
    assert.deepEqual(requestedThumbPaths, ["/home/stefan/folder-a/broken-a.png"]);

    // 2. Navigate from Folder A to Folder B: ZERO retry RPCs must be issued for departed Folder A's broken-a.png!
    requestedThumbPaths.length = 0;
    navigateLocation(
        state.navigation,
        createExplorerLocation({ kind: "directory", path: "/home/stefan/folder-b", title: "folder-b" }, "~")
    );
    await loader.refreshPane();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(
        requestedThumbPaths.includes("/home/stefan/folder-a/broken-a.png"),
        false,
        "navigating from Folder A to Folder B must issue ZERO retry RPCs for departed Folder A errored slots"
    );
    assert.deepEqual(requestedThumbPaths, ["/home/stefan/folder-b/flaky-b.png"]);
    assert.equal(mountedSlots.get("/home/stefan/folder-b/flaky-b.png")?.tile.getAttribute("data-sf-thumb-state"), "error");

    // 3. Same-folder refresh retries surviving errored slot strictly AFTER commitPaneRender (render).
    failingPaths.delete("/home/stefan/folder-b/flaky-b.png");
    requestedThumbPaths.length = 0;
    timeline.length = 0;
    await loader.refreshPane();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(requestedThumbPaths, ["/home/stefan/folder-b/flaky-b.png"]);
    const renderIndex = timeline.findIndex((item) => item.event === "render");
    const retryRequestIndex = timeline.findIndex(
        (item) => item.event === "thumb_request" && item.path === "/home/stefan/folder-b/flaky-b.png"
    );
    assert.equal(renderIndex >= 0 && retryRequestIndex > renderIndex, true, "same-folder retry must run strictly AFTER render");
    assert.equal(mountedSlots.get("/home/stefan/folder-b/flaky-b.png")?.tile.getAttribute("data-sf-thumb-state"), "ready");

    // 4. Superseded refresh before commitPaneRender must not retry errored slots for the aborted refresh.
    failingPaths.add("/home/stefan/folder-b/flaky-b.png");
    const flakySlot = mountedSlots.get("/home/stefan/folder-b/flaky-b.png");
    flakySlot?.tile.setAttribute("data-sf-thumb-state", "error");
    requestedThumbPaths.length = 0;
    blockNextList = true;
    const supersededRefresh = loader.refreshPane();
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Supersede by bumping epoch before blocked listing resolves.
    state.pane.refreshEpoch += 1;
    releaseBlockedList?.();
    assert.equal(await supersededRefresh, "aborted");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(requestedThumbPaths, [], "aborted/superseded refresh must not trigger errored-slot retries");
});
