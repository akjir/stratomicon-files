// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { createFsAdapter } from "../ui/adapters/fs_adapter.js";
import {
    normalizeSystemOpenSiblings,
    projectSystemOpenSiblingsToVault,
    resolveArchiveTargetPath,
} from "../ui/adapters/fs_adapter_system_codec.js";
import { createMockPluginContext } from "./helpers/mock_dom.mjs";

test("fs_adapter in Vault v1 fallback mode projects directories, counts items, and executes vault operations", async () => {
    const harness = createMockPluginContext({
        files: [
            { documentId: "doc-1", fileName: "guide.nom", isNom: true, relativePath: "docs/guide.nom", sizeBytes: 420 },
            { documentId: null, fileName: "shot.png", isNom: false, relativePath: "images/shot.png", sizeBytes: 12400 },
            { documentId: null, fileName: "readme.md", isNom: false, relativePath: "readme.md", sizeBytes: 98 },
            { documentId: null, fileName: "secret.nom", isNom: false, relativePath: ".stratomicon/secret.nom", sizeBytes: 12 },
        ],
        folders: ["docs", "docs/specs", "images"],
    });

    const adapter = createFsAdapter(harness.context);
    const caps = await adapter.getCapabilities();
    assert.equal(caps.mode, "vault");
    assert.equal(caps.canWrite, true);
    assert.equal(caps.canTrash, false);

    const places = await adapter.listPlaces();
    assert.equal(places[0].path, "");
    assert.ok(places.some((place) => place.path === "docs"));
    assert.ok(places.some((place) => place.path === "images"));

    // Root listing returns top-level folders with child counts and root files, excluding .stratomicon.
    const rootListing = await adapter.listDirectory("", { includeHidden: false });
    assert.deepEqual(
        rootListing.entries.map((entry) => entry.name).sort(),
        ["docs", "images", "readme.md"]
    );
    const docsFolder = rootListing.entries.find((entry) => entry.name === "docs");
    assert.equal(docsFolder.isDir, true);
    assert.equal(docsFolder.childCount, 2);

    // Create folder, rename file, move file across directories, and delete .nom document.
    await adapter.createDirectory("docs", "guides");
    assert.deepEqual(harness.createdFolders, ["docs/guides"]);

    await adapter.renameEntry(
        { documentId: null, isDir: false, name: "readme.md", path: "readme.md" },
        "README.md"
    );
    assert.deepEqual(harness.movedFiles[0], { newPath: "README.md", oldPath: "readme.md" });

    await adapter.moveEntries(
        [{ documentId: null, isDir: false, name: "README.md", path: "README.md" }],
        "docs"
    );
    assert.deepEqual(harness.movedFiles[1], { newPath: "docs/README.md", oldPath: "README.md" });

    await adapter.openEntry({ documentId: "doc-1", isDir: false, name: "guide.nom", path: "docs/guide.nom" });
    assert.deepEqual(harness.openedVaultFiles, ["docs/guide.nom"]);
    await adapter.openExternally({ documentId: "doc-1", isDir: false, name: "guide.nom", path: "docs/guide.nom" });
    assert.deepEqual(harness.openedExternally, ["docs/guide.nom"]);
    const recents = await adapter.listRecents();
    assert.equal(recents.length, 1);
    assert.equal(recents[0].path, "docs/guide.nom");

    await adapter.deletePermanently([
        { documentId: "doc-1", isDir: false, name: "guide.nom", path: "docs/guide.nom" },
    ]);
    assert.deepEqual(harness.deletedDocuments, ["doc-1"]);
});

test("fs_adapter auto-upgrades to desktop System-FS mode when context.systemFs is provided", async () => {
    const calls = [];
    const mockSystemFs = {
        async compressEntries(paths, archivePath) {
            calls.push({ archivePath, op: "compress", paths });
        },
        async copyEntries(sourcePaths, targetDir) {
            calls.push({ op: "copy", sourcePaths, targetDir });
        },
        async createDirectory(parentPath, name) {
            calls.push({ name, op: "mkdir", parentPath });
        },
        async deletePermanently(paths) {
            calls.push({ op: "delete", paths });
        },
        async emptyTrash() {
            calls.push({ op: "emptyTrash" });
        },
        getCapabilities() {
            return {
                canChmod: true,
                canCompress: true,
                canOpenTerminal: true,
                canOpenWith: true,
                canRead: true,
                canRecents: true,
                canTrash: true,
                canWatch: true,
                canWrite: true,
                pathSeparator: "/",
                platform: "linux",
            };
        },
        async listDirectory(dirPath) {
            return {
                entries: [
                    {
                        childCount: 16,
                        createdAtMs: 1796550000000,
                        extension: "",
                        isDir: true,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: false,
                        mimeType: "inode/directory",
                        modifiedAtMs: 1796551000000,
                        name: "stratomicon",
                        path: `${dirPath}/stratomicon`,
                        permissionsText: "rwxr-xr-x",
                        sizeBytes: 0,
                        symlinkTarget: null,
                    },
                ],
                parentPath: "/home/stefan",
                path: dirPath,
                truncated: false,
            };
        },
        async listOpenWithApps() {
            return [
                { id: "nvim", isDefault: true, name: "Neovim" },
                { id: "firefox", isDefault: false, name: "Firefox" },
            ];
        },
        async listPlaces() {
            return [
                { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
                { icon: "folder", id: "dev", kind: "user_dir", label: "Development", path: "/home/stefan/Development" },
            ];
        },
        async listRecents() {
            return [];
        },
        async listTrash() {
            return [
                {
                    deletedAtMs: 1796550000000,
                    id: "trash-1",
                    isDir: false,
                    name: "skills.zip",
                    originalPath: "/home/stefan/Downloads/skills.zip",
                    sizeBytes: 35123,
                    trashPath: "/home/stefan/.local/share/Trash/files/skills.zip",
                },
            ];
        },
        async moveEntries(sourcePaths, targetDir) {
            calls.push({ op: "move", sourcePaths, targetDir });
        },
        async openTerminal(dirPath) {
            calls.push({ dirPath, op: "terminal" });
        },
        async openWithApp(entryPath, appId) {
            calls.push({ appId, entryPath, op: "openWith" });
        },
        async renameEntry(entryPath, newName) {
            calls.push({ entryPath, newName, op: "rename" });
        },
        async restoreTrashEntries(ids) {
            calls.push({ ids, op: "restoreTrash" });
        },
        async setExecutable(entryPath, executable) {
            calls.push({ entryPath, executable, op: "chmod" });
        },
        async trashEntries(paths) {
            calls.push({ op: "trash", paths });
        },
    };

    const harness = createMockPluginContext({ systemFs: mockSystemFs });
    const adapter = createFsAdapter(harness.context);

    const caps = await adapter.getCapabilities();
    assert.equal(caps.mode, "system");
    assert.equal(caps.canTrash, true);
    assert.equal(caps.canOpenWith, true);
    assert.equal(caps.canOpenTerminal, true);
    assert.equal(caps.canChmod, true);
    assert.equal(caps.canCompress, true);

    const listing = await adapter.listDirectory("/home/stefan/Development");
    assert.equal(listing.entries.length, 1);
    assert.equal(listing.entries[0].permissionsText, "rwxr-xr-x");

    const trashItems = await adapter.listTrash();
    assert.equal(trashItems.length, 1);
    assert.equal(trashItems[0].name, "skills.zip");

    const apps = await adapter.listOpenWithApps("/home/stefan/Development/README.md");
    assert.equal(apps[0].name, "Neovim");

    await adapter.copyEntries([{ isDir: false, name: "a.txt", path: "/home/stefan/a.txt" }], "/home/stefan/Work");
    await adapter.trashEntries([{ isDir: false, name: "a.txt", path: "/home/stefan/a.txt" }]);
    await adapter.restoreTrashEntries(["trash-1"]);
    await adapter.emptyTrash();
    await adapter.openTerminal("/home/stefan/Development");
    await adapter.setExecutable("/home/stefan/run.sh", true);
    await adapter.compressEntries([{ isDir: false, name: "a.txt", path: "/home/stefan/a.txt" }], "/home/stefan/a.zip");

    assert.deepEqual(
        calls.map((item) => item.op),
        ["copy", "trash", "restoreTrash", "emptyTrash", "terminal", "chmod", "compress"]
    );
});

test("fs_adapter handles System-FS batch outcomes, tar.gz compression, symlinks, jobId search, and Vault 0.3.0 APIs", async () => {
    const captured = [];
    const mockSystemFs = {
        async cancelJob(jobId) {
            captured.push({ jobId, op: "cancel" });
            return true;
        },
        async compressEntries(paths, archivePath, options) {
            captured.push({ archivePath, op: "compress", options, paths });
            return { isDir: false, name: "bundle.tar.gz", path: archivePath, sizeBytes: 120 };
        },
        async copyEntries(sourcePaths, targetDir, options) {
            captured.push({ op: "copy", options, sourcePaths, targetDir });
            return [
                {
                    destinationPath: `${targetDir}/ok.txt`,
                    errorCode: null,
                    sourcePath: sourcePaths[0],
                    status: "ok",
                },
                {
                    destinationPath: null,
                    errorCode: "system_fs_conflict",
                    sourcePath: sourcePaths[1] ?? "/home/stefan/clash.txt",
                    status: "error",
                },
            ];
        },
        getCapabilities() {
            return {
                canChmod: true,
                canCompress: true,
                canOpenTerminal: true,
                canOpenWith: true,
                canRead: true,
                canRecents: true,
                canTrash: true,
                canWatch: true,
                canWrite: true,
                pathSeparator: "/",
                platform: "linux",
            };
        },
        async listDirectory(dirPath) {
            return {
                entries: [
                    {
                        childCount: null,
                        createdAtMs: null,
                        extension: "",
                        isDir: false,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: true,
                        mimeType: "",
                        modifiedAtMs: 1796551000000,
                        name: "latest-link",
                        path: `${dirPath}/latest-link`,
                        permissionsText: "rwxrwxrwx",
                        sizeBytes: 12,
                        symlinkTarget: "/home/stefan/releases/v2",
                    },
                ],
                parentPath: "/",
                path: dirPath,
                truncated: true,
            };
        },
        async listPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
        },
        async moveEntries(sourcePaths, targetDir, options) {
            captured.push({ op: "move", options, sourcePaths, targetDir });
            return [
                {
                    destinationPath: `${targetDir}/moved.txt`,
                    errorCode: null,
                    sourcePath: sourcePaths[0],
                    status: "ok",
                },
            ];
        },
        async searchDirectory(rootPath, options) {
            captured.push({ op: "search", options, rootPath });
            return [];
        },
    };

    const sysHarness = createMockPluginContext({ systemFs: mockSystemFs });
    const sysAdapter = createFsAdapter(sysHarness.context);
    const sysCaps = await sysAdapter.getCapabilities();
    assert.equal(sysCaps.canReveal, false, "system mode must not expose vault-only revealInExplorer");

    const listing = await sysAdapter.listDirectory("/home/stefan");
    assert.equal(listing.truncated, true);
    assert.equal(listing.entries[0].isSymlink, true);
    assert.equal(listing.entries[0].symlinkTarget, "/home/stefan/releases/v2");

    const copyResult = await sysAdapter.copyEntries(
        [
            { isDir: false, name: "ok.txt", path: "/home/stefan/ok.txt" },
            { isDir: false, name: "clash.txt", path: "/home/stefan/clash.txt" },
        ],
        "/home/stefan/Target"
    );
    assert.equal(copyResult.succeeded.length, 1);
    assert.equal(copyResult.failed.length, 1);
    assert.equal(copyResult.failed[0].errorCode, "system_fs_conflict");

    await sysAdapter.compressEntries(
        [{ isDir: false, name: "ok.txt", path: "/home/stefan/ok.txt" }],
        "bundle.tar.gz",
        "/home/stefan"
    );
    const compressCall = captured.find((item) => item.op === "compress");
    assert.equal(compressCall.options.format, "tar.gz");

    await sysAdapter.searchDirectory("/home/stefan", "notes ext:md", { jobId: "search-1" });
    const searchCall = captured.find((item) => item.op === "search");
    assert.equal(searchCall.options.jobId, "search-1");
    assert.equal(await sysAdapter.cancelJob("search-1"), true);

    // Vault v1 0.3.0 entityId and context.files mutation parity.
    const vaultOps = [];
    const vaultHarness = createMockPluginContext({
        files: [
            { entityId: "ent-1", fileName: "note.nom", isNom: true, relativePath: "docs/note.nom", sizeBytes: 120 },
            { entityId: null, fileName: "pic.png", isNom: false, relativePath: "pic.png", sizeBytes: 400 },
        ],
        folders: ["docs", "archive"],
    });
    vaultHarness.context.transport.deleteEntity = async (entityId) => {
        vaultOps.push({ entityId, op: "deleteEntity" });
    };
    vaultHarness.context.files.copyVaultFile = async (source, target) => {
        vaultOps.push({ op: "copyVaultFile", source, target });
    };
    vaultHarness.context.files.deleteVaultFile = async (rel) => {
        vaultOps.push({ op: "deleteVaultFile", rel });
    };
    vaultHarness.context.files.deleteFolder = async (rel, opts) => {
        vaultOps.push({ op: "deleteFolder", opts, rel });
    };
    vaultHarness.context.files.moveFolder = async (oldRel, newRel) => {
        vaultOps.push({ newRel, oldRel, op: "moveFolder" });
    };

    const vaultAdapter = createFsAdapter(vaultHarness.context);
    const docsList = await vaultAdapter.listDirectory("docs");
    assert.equal(docsList.entries[0].documentId, "ent-1");
    await vaultAdapter.deletePermanently([docsList.entries[0]]);
    await vaultAdapter.deletePermanently([{ documentId: null, isDir: false, name: "pic.png", path: "pic.png" }]);
    await vaultAdapter.deletePermanently([{ documentId: null, isDir: true, name: "archive", path: "archive" }]);
    await vaultAdapter.moveEntries([{ documentId: null, isDir: true, name: "docs", path: "docs" }], "archive");
    await vaultAdapter.copyEntries([{ documentId: null, isDir: false, name: "pic.png", path: "pic.png" }], "docs");
    assert.deepEqual(
        vaultOps.map((item) => item.op),
        ["deleteEntity", "deleteVaultFile", "deleteFolder", "moveFolder", "copyVaultFile"]
    );
});

test("fs_adapter Vault mode enforces conflictPolicy (fail, skip, rename, overwrite) and supports statPath", async () => {
    const ops = [];
    const vaultHarness = createMockPluginContext({
        files: [
            { documentId: null, fileName: "plugin.nomp", isNom: false, relativePath: "dist/plugin.nomp", sizeBytes: 100 },
            { documentId: null, fileName: "plugin.nomp", isNom: false, relativePath: "plugins/plugin.nomp", sizeBytes: 50 },
        ],
        folders: ["dist", "plugins"],
    });
    vaultHarness.context.files.copyVaultFile = async (source, target) => {
        ops.push({ op: "copy", source, target });
    };
    vaultHarness.context.files.deleteVaultFile = async (rel) => {
        ops.push({ op: "delete", rel });
    };
    const adapter = createFsAdapter(vaultHarness.context);
    const sourceEntry = { documentId: null, isDir: false, name: "plugin.nomp", path: "dist/plugin.nomp" };

    const statExisting = await adapter.statPath("plugins/plugin.nomp");
    assert.equal(statExisting?.path, "plugins/plugin.nomp");
    assert.equal(await adapter.statPath("plugins/missing.nomp"), null);

    const failResult = await adapter.copyEntries([sourceEntry], "plugins", { conflictPolicy: "fail" });
    assert.equal(failResult.succeeded.length, 0);
    assert.equal(failResult.failed.length, 1);
    assert.equal(failResult.failed[0].errorCode, "system_fs_conflict");

    const skipResult = await adapter.copyEntries([sourceEntry], "plugins", { conflictPolicy: "skip" });
    assert.equal(skipResult.skipped.length, 1);
    assert.equal(ops.length, 0);

    const renameResult = await adapter.copyEntries([sourceEntry], "plugins", { conflictPolicy: "rename" });
    assert.equal(renameResult.succeeded.length, 1);
    assert.equal(renameResult.succeeded[0].destinationPath, "plugins/plugin copy.nomp");

    const overwriteResult = await adapter.copyEntries([sourceEntry], "plugins", { conflictPolicy: "overwrite" });
    assert.equal(overwriteResult.succeeded.length, 1);
    assert.equal(overwriteResult.succeeded[0].destinationPath, "plugins/plugin.nomp");
    assert.deepEqual(
        ops.slice(-2),
        [
            { op: "delete", rel: "plugins/plugin.nomp" },
            { op: "copy", source: "dist/plugin.nomp", target: "plugins/plugin.nomp" },
        ]
    );
});

test("fs_adapter System-FS validates paths everywhere, expands ~, hardens payloads, and fixes duplicate/transfer edge cases", async () => {
    const capturedCalls = [];
    let placesMode = "throw";
    let copyOutcomeMode = "malformed";
    const mockSystemFs = {
        async compressEntries(paths, archivePath, options) {
            capturedCalls.push({ archivePath, op: "compress", options, paths });
        },
        async copyEntries(sourcePaths, targetDir, options) {
            capturedCalls.push({ op: "copy", options, sourcePaths, targetDir });
            if (copyOutcomeMode === "malformed") {
                return { unexpected: true };
            }
            if (copyOutcomeMode === "legacy") {
                return undefined;
            }
            if (copyOutcomeMode === "trailing-slash") {
                return [
                    { destinationPath: `${targetDir}/docs copy/`, errorCode: null, sourcePath: sourcePaths[0], status: "ok" },
                ];
            }
            return [
                { destinationPath: `${targetDir}/ok.txt`, errorCode: null, sourcePath: sourcePaths[0], status: "ok" },
                { destinationPath: null, errorCode: "system_fs_denied", sourcePath: sourcePaths[1], status: "error" },
            ];
        },
        async createDirectory(parentPath, name) {
            capturedCalls.push({ name, op: "mkdir", parentPath });
        },
        async createFile(parentPath, name) {
            capturedCalls.push({ name, op: "mkfile", parentPath });
        },
        async deletePermanently(paths) {
            capturedCalls.push({ op: "delete", paths });
        },
        getCapabilities() {
            return {
                canChmod: true,
                canCompress: true,
                canOpenTerminal: true,
                canOpenWith: true,
                canRead: true,
                canRecents: true,
                canTrash: true,
                canWatch: true,
                canWrite: true,
                pathSeparator: "/",
                platform: "linux",
            };
        },
        async listDirectory(dirPath) {
            capturedCalls.push({ dirPath, op: "list" });
            return {
                entries: [
                    null,
                    "bad-entry",
                    { path: "../escape", name: "evil" },
                    {
                        childCount: -4,
                        createdAtMs: Number.NaN,
                        extension: ".nom",
                        isDir: false,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: true,
                        mimeType: "text/plain\u202E",
                        modifiedAtMs: Number.POSITIVE_INFINITY,
                        name: "",
                        path: `${dirPath}/notes.nom/`,
                        permissionsText: "rw-r--r--\x1b[31m",
                        sizeBytes: -99,
                        symlinkTarget: "/opt/\u202Etarget",
                    },
                    {
                        childCount: null,
                        createdAtMs: null,
                        extension: "txt",
                        isDir: false,
                        isExecutable: false,
                        isHidden: false,
                        isReadonly: false,
                        isSymlink: false,
                        mimeType: "text/plain",
                        modifiedAtMs: 1000,
                        name: "readme.txt",
                        path: `${dirPath}/readme.txt`,
                        permissionsText: null,
                        sizeBytes: 12,
                        symlinkTarget: null,
                    },
                ],
                parentPath: "../bad-parent",
                path: "../bad-listing-path",
                truncated: false,
            };
        },
        async listOpenWithApps(entryPath) {
            capturedCalls.push({ entryPath, op: "openWithApps" });
            return [null, { id: "nvim", isDefault: true, name: "Neo\u202Evim" }];
        },
        async listPlaces() {
            if (placesMode === "throw") {
                throw new Error("places temporarily unavailable");
            }
            return [
                null,
                { icon: "home", id: "bad", kind: "home", label: "Bad", path: "~/unexpanded" },
                { icon: "home", id: "home", kind: "home", label: "Home\u202E", path: "/home/stefan" },
            ];
        },
        async listTrash() {
            return [
                null,
                { id: "", isDir: false, name: "missing-path.txt", originalPath: "", sizeBytes: 10, trashPath: "" },
                {
                    deletedAtMs: Number.NaN,
                    id: "trash-dir-1",
                    isDir: true,
                    name: "old-folder\u202E",
                    originalPath: "/home/stefan/old-folder",
                    sizeBytes: -5,
                    trashPath: "/home/stefan/.local/share/Trash/files/old-folder",
                },
                {
                    deletedAtMs: 2000,
                    id: "trash-nom-1",
                    isDir: false,
                    name: "draft.nom",
                    originalPath: "/home/stefan/draft.nom",
                    sizeBytes: 42,
                    trashPath: "/home/stefan/.local/share/Trash/files/draft.nom",
                },
            ];
        },
        async moveEntries(sourcePaths, targetDir, options) {
            capturedCalls.push({ op: "move", options, sourcePaths, targetDir });
            return [];
        },
        async openTerminal(dirPath) {
            capturedCalls.push({ dirPath, op: "terminal" });
        },
        async openWithApp(entryPath, appId) {
            capturedCalls.push({ appId, entryPath, op: "open" });
        },
        async renameEntry(entryPath, newName) {
            capturedCalls.push({ entryPath, newName, op: "rename" });
            return null;
        },
        async setExecutable(entryPath, executable) {
            capturedCalls.push({ entryPath, executable, op: "chmod" });
        },
        async statPath(entryPath) {
            capturedCalls.push({ entryPath, op: "stat" });
            return { isDir: false, name: "readme.txt", path: entryPath, sizeBytes: 12 };
        },
        async trashEntries(paths) {
            capturedCalls.push({ op: "trash", paths });
        },
        async watchDirectory(dirPath) {
            capturedCalls.push({ dirPath, op: "watch" });
            return "w-1";
        },
    };

    const harness = createMockPluginContext({ systemFs: mockSystemFs });
    const adapter = createFsAdapter(harness.context);

    // getCapabilities tolerates listPlaces() throwing and rejects unexpanded ~ until homePath is known.
    const fallbackCaps = await adapter.getCapabilities();
    assert.equal(fallbackCaps.homePath, "/");
    await assert.rejects(() => adapter.listDirectory("~/Work"), /Invalid system path/);
    await assert.rejects(() => adapter.createDirectory("../bad", "sub"), /Invalid system path/);
    await assert.rejects(() => adapter.createFile("//server/share", "a.txt"), /Invalid system path/);
    await assert.rejects(() => adapter.openTerminal("C:"), /Invalid system path/);
    await assert.rejects(() => adapter.setExecutable("C:\\a\\b.txt:stream", true), /Invalid system path/);
    await assert.rejects(() => adapter.watchDirectory("/home/stefan/.. /etc"), /Invalid system path/);
    await assert.rejects(() => adapter.listOpenWithApps("relative/file.txt"), /Invalid system path/);
    await assert.rejects(() => adapter.openEntry({ isDir: false, name: "x", path: "../x" }), /Invalid system path/);
    await assert.rejects(
        () => adapter.renameEntry({ isDir: false, name: "x", path: "../x" }, "ok.txt"),
        /Invalid system path/
    );
    await assert.rejects(
        () => adapter.deletePermanently([{ isDir: false, name: "x", path: "//?/C:/x" }]),
        /Invalid system path/
    );
    await assert.rejects(
        () => adapter.trashEntries([{ isDir: false, name: "x", path: "C:rel" }]),
        /Invalid system path/
    );
    await assert.rejects(
        () => adapter.compressEntries([{ isDir: false, name: "a.txt", path: "/home/stefan/a.txt" }], "sub/out.zip", "/home/stefan"),
        /valid archive filename/
    );
    await assert.rejects(
        () => adapter.compressEntries([{ isDir: false, name: "a.txt", path: "/home/stefan/a.txt" }], "out.zip", undefined),
        /Invalid system path/
    );
    assert.equal(await adapter.statPath("~/Work"), null);

    // Once listPlaces() provides a valid homePath, ~ expands cleanly and labels are sanitized.
    placesMode = "valid";
    const places = await adapter.listPlaces();
    assert.equal(places.length, 1);
    assert.equal(places[0].label, "Home");
    const loadedCaps = await adapter.getCapabilities();
    assert.equal(loadedCaps.homePath, "/home/stefan");

    const listed = await adapter.listDirectory("~/Work");
    assert.equal(listed.path, "/home/stefan/Work");
    assert.equal(listed.parentPath, "/home/stefan");
    assert.equal(listed.entries.length, 2);
    assert.equal(listed.entries[0].name, "notes.nom");
    assert.equal(listed.entries[0].extension, "nom");
    assert.equal(listed.entries[0].isNom, true);
    assert.equal(listed.entries[0].sizeBytes, 0);
    assert.equal(listed.entries[0].childCount, null);
    assert.equal(listed.entries[0].createdAtMs, null);
    assert.equal(listed.entries[0].modifiedAtMs, null);
    assert.equal(listed.entries[0].permissionsText, "rw-r--r--[31m");
    assert.equal(listed.entries[0].symlinkTarget, "/opt/target");

    // searchDirectory fallback passes rootPath so ancestor segment "stefan" does not match every file.
    const noAncestorHits = await adapter.searchDirectory("/home/stefan", "stefan");
    assert.equal(noAncestorHits.length, 0);
    const readmeHits = await adapter.searchDirectory("/home/stefan", "readme");
    assert.equal(readmeHits.length, 1);

    // listTrash normalizes directories with childCount: null (never 0) and computes isNom.
    const trash = await adapter.listTrash();
    assert.equal(trash.length, 2);
    assert.equal(trash[0].name, "old-folder");
    assert.equal(trash[0].childCount, null);
    assert.equal(trash[0].sizeBytes, 0);
    assert.equal(trash[0].modifiedAtMs, null);
    assert.equal(trash[1].isNom, true);

    // Malformed non-array transfer response reports transfer_failed instead of fake "ok", and options are sanitized.
    const malformedCopy = await adapter.copyEntries(
        [{ isDir: false, name: "a.txt", path: "~/a.txt" }],
        "~/Work",
        { conflictPolicy: "bogus", extraEvil: true, jobId: "job-1" }
    );
    assert.equal(malformedCopy.succeeded.length, 0);
    assert.equal(malformedCopy.failed.length, 1);
    assert.equal(malformedCopy.failed[0].errorCode, "transfer_failed");
    const lastCopy = capturedCalls.findLast((item) => item.op === "copy");
    assert.deepEqual(lastCopy.options, { jobId: "job-1" });
    assert.deepEqual(lastCopy.sourcePaths, ["/home/stefan/a.txt"]);
    assert.equal(lastCopy.targetDir, "/home/stefan/Work");

    // Standalone duplicateEntries is removed in favor of unified Copy + Paste (same-folder rename).
    assert.equal("duplicateEntries" in adapter, false, "System-FS adapter must omit removed duplicateEntries");
});

test("fs_adapter Vault mode prevents overwrite data loss, isolates recents per vault, coalesces snapshots, and hardens normalization", async () => {
    const deletedTargets = [];
    const savedTargets = [];
    let listFilesCalls = 0;
    let listFoldersCalls = 0;
    let activeVaultPath = "/vault-alpha";
    let failExternalOpen = false;

    const harness = createMockPluginContext({
        allowRevealInExplorer: true,
        fileContents: {
            "dest/Note.md": "existing-case-variant",
            "dest/target.bin": "precious-existing-target",
            "src/good.txt": "fresh-text",
        },
        files: [
            {
                createdAtMs: Number.NaN,
                documentId: "doc-fallback",
                entityId: "",
                fileName: "../evil.nom",
                isNom: true,
                modifiedAtMs: Number.POSITIVE_INFINITY,
                relativePath: "docs/guide.nom",
                sizeBytes: -20,
            },
            // Duplicate record of same normalized path must be deduplicated so childCount stays accurate.
            {
                documentId: "doc-fallback",
                fileName: "guide.nom",
                isNom: true,
                relativePath: "docs/guide.nom",
                sizeBytes: 100,
            },
            { documentId: null, fileName: "good.txt", isNom: false, relativePath: "src/good.txt", sizeBytes: 10 },
            { documentId: null, fileName: "binary.bin", isNom: false, relativePath: "src/binary.bin", sizeBytes: 4 },
            { documentId: null, fileName: "nullbase64.txt", isNom: false, relativePath: "src/nullbase64.txt", sizeBytes: 4 },
            { documentId: null, fileName: "Note.md", isNom: false, relativePath: "dest/Note.md", sizeBytes: 21 },
            { documentId: null, fileName: "target.bin", isNom: false, relativePath: "dest/target.bin", sizeBytes: 24 },
        ],
        folders: ["docs", "src", "dest", "dest/existing-dir"],
    });

    let activeVaultEpoch = 1;
    harness.context.shell.getVaultEpoch = () => activeVaultEpoch;
    harness.context.shell.getVaultSnapshot = () => ({
        documents: [],
        files: [],
        folders: [],
        stats: { blockCount: 0, brokenLinkCount: 0, documentCount: 0, linkCount: 0, templateCount: 0 },
        vaultPath: activeVaultPath,
    });

    const origListFiles = harness.context.transport.listVaultFiles;
    const origListFolders = harness.context.transport.listFolders;
    harness.context.transport.listVaultFiles = async () => {
        listFilesCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return origListFiles();
    };
    harness.context.transport.listFolders = async () => {
        listFoldersCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return origListFolders();
    };
    harness.context.transport.readVaultFileBase64 = async (relativePath) => {
        if (relativePath === "src/binary.bin") {
            return {
                bytesBase64: Buffer.from([0x89, 0x50, 0x00, 0x47]).toString("base64"),
                fileName: "binary.bin",
                mimeType: "application/octet-stream",
                relativePath,
                sizeBytes: 4,
            };
        }
        if (relativePath === "src/nullbase64.txt") {
            return {
                bytesBase64: null,
                fileName: "nullbase64.txt",
                mimeType: "text/plain",
                relativePath,
                sizeBytes: 0,
            };
        }
        const text = harness.vaultContents.get(relativePath) ?? "";
        return {
            bytesBase64: Buffer.from(text, "utf8").toString("base64"),
            fileName: relativePath.split("/").pop() ?? "",
            mimeType: "text/plain",
            relativePath,
            sizeBytes: Buffer.byteLength(text, "utf8"),
        };
    };
    const origSave = harness.context.transport.saveRawTextFile;
    harness.context.transport.saveRawTextFile = async (relativePath, content) => {
        savedTargets.push({ content, relativePath });
        return origSave(relativePath, content);
    };
    const origOpen = harness.context.transport.openFileExternally;
    harness.context.transport.openFileExternally = async (relativePath) => {
        if (failExternalOpen) {
            throw new Error("launch failed");
        }
        return origOpen(relativePath);
    };
    harness.context.files.deleteVaultFile = async (relativePath) => {
        deletedTargets.push(relativePath);
        harness.vaultContents.delete(relativePath);
    };
    harness.context.files.deleteFolder = async (relativePath) => {
        deletedTargets.push(relativePath);
    };

    const adapter = createFsAdapter(harness.context);

    // 1. Concurrent snapshot loads coalesce into one RPC pair and deduplicate files.
    const [places, rootList, docsList] = await Promise.all([
        adapter.listPlaces(),
        adapter.listDirectory(""),
        adapter.listDirectory("docs"),
    ]);
    assert.equal(listFilesCalls, 1, "concurrent reads must coalesce listVaultFiles RPC");
    assert.equal(listFoldersCalls, 1, "concurrent reads must coalesce listFolders RPC");
    assert.ok(places.length >= 1);
    const docsFolder = rootList.entries.find((entry) => entry.name === "docs");
    assert.equal(docsFolder.childCount, 1, "duplicate file paths must not inflate childCount");
    assert.equal(docsList.entries.length, 1);
    assert.equal(docsList.entries[0].name, "guide.nom", "unsafe raw.fileName must fall back to basename");
    assert.equal(docsList.entries[0].documentId, "doc-fallback", "empty entityId must fall back to documentId");
    assert.equal(docsList.entries[0].sizeBytes, 0);
    assert.equal(docsList.entries[0].createdAtMs, null);
    assert.equal(docsList.entries[0].modifiedAtMs, null);

    // 2. O(1) statPath supports both exact and case-insensitive match.
    assert.equal((await adapter.statPath("docs/guide.nom"))?.path, "docs/guide.nom");
    assert.equal((await adapter.statPath("docs/GUIDE.NOM"))?.path, "docs/guide.nom");

    // 3. CRITICAL DATA-LOSS PREVENTION: binary overwrite without copyVaultFile MUST NOT delete existing target!
    const binaryOverwrite = await adapter.copyEntries(
        [{ isDir: false, name: "target.bin", path: "src/binary.bin" }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(binaryOverwrite.succeeded.length, 0);
    assert.equal(binaryOverwrite.failed.length, 1);
    assert.deepEqual(deletedTargets, [], "failed binary copy overwrite must never delete existing target");
    assert.equal(harness.vaultContents.get("dest/target.bin"), "precious-existing-target");

    // Null bytesBase64 must throw/fail rather than overwriting target with empty string.
    const nullPayloadCopy = await adapter.copyEntries(
        [{ isDir: false, name: "target.bin", path: "src/nullbase64.txt" }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(nullPayloadCopy.failed.length, 1);
    assert.deepEqual(deletedTargets, []);
    assert.equal(harness.vaultContents.get("dest/target.bin"), "precious-existing-target");

    // Self-copy under overwrite short-circuits cleanly as a no-op.
    const selfCopy = await adapter.copyEntries(
        [{ isDir: false, name: "good.txt", path: "src/good.txt" }],
        "src",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(selfCopy.succeeded.length, 1);
    assert.equal(savedTargets.length, 0, "self-copy under overwrite must short-circuit without rewriting");

    // Linux exact-match overwrite (dest/Note.md vs dest/note.md) must NOT delete case-variant Note.md.
    const linuxCaseVariantCopy = await adapter.copyEntries(
        [{ isDir: false, name: "note.md", path: "src/good.txt" }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(linuxCaseVariantCopy.succeeded.length, 1);
    assert.deepEqual(deletedTargets, [], "Linux Vault overwrite must not delete case-differing sibling");
    assert.equal(harness.vaultContents.get("dest/note.md"), "fresh-text");
    assert.equal(harness.vaultContents.get("dest/Note.md"), "existing-case-variant");

    // Windows case-variant overwrite (dest/Note.md replaced by src/good.txt named note.md) deletes old variant ONLY after decoding text.
    const winDeletedTargets = [];
    const winHarness = createMockPluginContext({
        fileContents: {
            "dest/Note.md": "existing-case-variant",
            "src/good.txt": "fresh-text",
        },
        files: [
            { documentId: null, fileName: "good.txt", isNom: false, relativePath: "src/good.txt", sizeBytes: 10 },
            { documentId: null, fileName: "Note.md", isNom: false, relativePath: "dest/Note.md", sizeBytes: 21 },
        ],
        folders: ["src", "dest"],
        platformCapabilities: { os: "windows", platform: "windows" },
    });
    winHarness.context.transport.readVaultFileBase64 = async (relativePath) => {
        const text = winHarness.vaultContents.get(relativePath) ?? "";
        return {
            bytesBase64: Buffer.from(text, "utf8").toString("base64"),
            fileName: relativePath.split("/").pop() ?? "",
            mimeType: "text/plain",
            relativePath,
            sizeBytes: Buffer.byteLength(text, "utf8"),
        };
    };
    winHarness.context.files.deleteVaultFile = async (relativePath) => {
        winDeletedTargets.push(relativePath);
        winHarness.vaultContents.delete(relativePath);
    };
    const winVaultAdapter = createFsAdapter(winHarness.context);
    const winCaseVariantCopy = await winVaultAdapter.copyEntries(
        [{ isDir: false, name: "note.md", path: "src/good.txt" }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(winCaseVariantCopy.succeeded.length, 1);
    assert.deepEqual(winDeletedTargets, ["dest/Note.md"]);
    assert.equal(winHarness.vaultContents.get("dest/note.md"), "fresh-text");

    // Move overwrite without moveFolder MUST NOT delete existing colliding target!
    deletedTargets.length = 0;
    const unsupportedFolderMove = await adapter.moveEntries(
        [{ isDir: true, name: "existing-dir", path: "src" }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(unsupportedFolderMove.succeeded.length, 0);
    assert.equal(unsupportedFolderMove.failed.length, 1);
    assert.deepEqual(deletedTargets, [], "move without moveFolder must not delete colliding target");

    const selfMoveBatch = await adapter.moveEntries(
        [{ isDir: true, name: "dest", path: "dest" }],
        "dest/existing-dir",
        { conflictPolicy: "fail" }
    );
    assert.equal(selfMoveBatch.failed.length, 1, "self-move inside batch must record structured failure");

    // 4. Batch parity: folder copy failure in mixed batch records failed item and continues copying valid file.
    const mixedCopy = await adapter.copyEntries(
        [
            { isDir: true, name: "docs", path: "docs" },
            { isDir: false, name: "good.txt", path: "src/good.txt" },
        ],
        "dest",
        { conflictPolicy: "fail" }
    );
    assert.equal(mixedCopy.failed.length, 1);
    assert.equal(mixedCopy.succeeded.length, 1);
    assert.equal(mixedCopy.succeeded[0].destinationPath, "dest/good.txt");

    // 5. Path validation across Vault methods & root-relative searchDirectory.
    await assert.rejects(() => adapter.searchDirectory("../escape", "a"), /Invalid vault folder path/);
    await assert.rejects(() => adapter.searchDirectory("/", "a"), /Invalid vault folder path/);
    await assert.rejects(() => adapter.openEntry({ isDir: false, name: "x", path: "../escape" }), /Invalid entry path/);
    await assert.rejects(() => adapter.revealInExplorer({ isDir: false, name: "x", path: ".stratomicon/a" }), /Invalid entry path/);
    await assert.rejects(() => adapter.renameEntry({ isDir: false, name: "x", path: "../escape" }, "ok.txt"), /Invalid entry path/);
    assert.equal("duplicateEntries" in adapter, false, "Vault adapter must omit removed duplicateEntries");

    const docsSearchSelf = await adapter.searchDirectory("docs/", "docs");
    assert.equal(docsSearchSelf.length, 0, "searching ancestor folder name inside rootPath must not match child files");
    const docsSearchGuide = await adapter.searchDirectory("docs/", "guide");
    assert.equal(docsSearchGuide.length, 1);

    // 6. openExternally/openEntry record recent ONLY after success, isolate per vaultPath, and prune on rename/delete/move.
    failExternalOpen = true;
    await assert.rejects(() => adapter.openExternally(docsList.entries[0]), /launch failed/);
    assert.equal((await adapter.listRecents()).length, 0, "failed openExternally must not record recent");

    failExternalOpen = false;
    await adapter.openEntry(docsList.entries[0]);
    assert.equal((await adapter.listRecents()).length, 1);

    activeVaultEpoch = 2;
    activeVaultPath = "/vault-beta";
    assert.equal((await adapter.listRecents()).length, 0, "recents must be isolated by active vaultPath");

    activeVaultEpoch = 3;
    activeVaultPath = "/vault-alpha";
    assert.equal((await adapter.listRecents()).length, 1);
    await adapter.deletePermanently([docsList.entries[0]]);
    assert.equal((await adapter.listRecents()).length, 0, "deleting entry must prune stale path from recents");

    await adapter.openEntry({ isDir: false, name: "good.txt", path: "src/good.txt" });
    assert.equal((await adapter.listRecents()).length, 1);
    await adapter.renameEntry({ isDir: false, name: "good.txt", path: "src/good.txt" }, "good-renamed.txt");
    assert.equal((await adapter.listRecents()).length, 0, "renaming entry must prune stale path from recents");

    // 6b. Vault createFile, revealInExplorer, move conflict policies, and slash-injected entry.name rejection.
    await adapter.createFile("src", "fresh.txt");
    await adapter.revealInExplorer({ isDir: false, name: "fresh.txt", path: "src/fresh.txt" });
    assert.deepEqual(harness.revealedFiles, ["src/fresh.txt"]);
    const slashNameCopy = await adapter.copyEntries(
        [{ isDir: false, name: "sub/evil.txt", path: "src/good.txt" }],
        "dest",
        { conflictPolicy: "fail" }
    );
    assert.equal(slashNameCopy.failed.length, 1);
    assert.equal(slashNameCopy.failed[0].errorCode, "invalid_path");

    const moveConflictBatch = await adapter.moveEntries(
        [
            { isDir: true, name: "src", path: "src" },
            { isDir: false, name: "target.bin", path: "src/binary.bin" },
        ],
        "src",
        { conflictPolicy: "fail" }
    );
    assert.equal(moveConflictBatch.failed.length, 1, "self-move in batch records failed entry");
    assert.equal(moveConflictBatch.failed[0].errorCode, "self_target");
    assert.equal(moveConflictBatch.succeeded.length, 1, "valid sibling move in same batch still succeeds");

    const moveSkip = await adapter.moveEntries(
        [{ isDir: false, name: "target.bin", path: "src/binary.bin" }],
        "dest",
        { conflictPolicy: "skip" }
    );
    assert.equal(moveSkip.skipped.length, 1);
    const moveRename = await adapter.moveEntries(
        [{ isDir: false, name: "target.bin", path: "src/binary.bin" }],
        "dest",
        { conflictPolicy: "rename" }
    );
    assert.equal(moveRename.succeeded.length, 1);
    assert.equal(moveRename.succeeded[0].destinationPath, "dest/target copy.bin");

    await adapter.openEntry({ isDir: false, name: "fresh.txt", path: "src/fresh.txt" });
    await adapter.renameEntry({ isDir: true, name: "src", path: "src" }, "src-renamed");
    assert.equal((await adapter.listRecents()).length, 0, "renaming folder must prune descendant recents");

    // 7. canCopy requires readVaultFileBase64 when copyVaultFile is absent, and truncation surfaces in listDirectory.
    const limitedHarness = createMockPluginContext({
        files: Array.from({ length: 20_001 }, (_, index) => ({
            documentId: null,
            fileName: `f${index}.txt`,
            isNom: false,
            relativePath: `f${index}.txt`,
            sizeBytes: 1,
        })),
        folders: [],
    });
    delete limitedHarness.context.transport.readVaultFileBase64;
    const limitedAdapter = createFsAdapter(limitedHarness.context);
    assert.equal((await limitedAdapter.getCapabilities()).canCopy, false);
    const truncatedListing = await limitedAdapter.listDirectory("");
    assert.equal(truncatedListing.truncated, true);
    assert.equal(truncatedListing.entries.length, 20_000);
});

test("fs_adapter handles async external plugin-bridge/1 RPCs, createRawTextFile, openVaultFile, and gated reveal", async () => {
    const createdRawFiles = [];
    const openedVaultFiles = [];
    const openedExternally = [];
    const context = {
        files: {
            async createRawTextFile(relativePath, content) {
                createdRawFiles.push({ content, relativePath });
                return { relativePath };
            },
            async moveVaultFile() {
                return {};
            },
            async renameFolder() {
                return { folders: [] };
            },
        },
        shell: {
            async getPlatformCapabilities() {
                return {
                    clipboardWriteSupported: true,
                    externalOpenSupported: true,
                    isDesktop: true,
                    isMobile: false,
                    nativeDialogSupported: true,
                    os: "windows",
                };
            },
            getVaultEpoch() {
                return 4;
            },
            async getVaultSnapshot() {
                return { fileCount: 1, vaultName: "Work", vaultPath: "/vaults/work" };
            },
            async openVaultFile(relativePath) {
                openedVaultFiles.push(relativePath);
                return true;
            },
        },
        transport: {
            async call() {
                return null;
            },
            async createFolder() {
                return [];
            },
            kind: "plugin-bridge/1",
            async listFolders() {
                return ["notes"];
            },
            async listVaultFiles() {
                return [
                    {
                        documentId: "doc-1",
                        fileName: "plan.nom",
                        isNom: true,
                        relativePath: "notes/plan.nom",
                        sizeBytes: 64,
                    },
                ];
            },
            async openFileExternally(relativePath) {
                openedExternally.push(relativePath);
                return null;
            },
        },
    };

    const adapter = createFsAdapter(context);
    const caps = await adapter.getCapabilities();
    assert.equal(caps.mode, "vault");
    assert.equal(caps.platform, "windows", "async getPlatformCapabilities os field must be awaited");
    assert.equal(caps.canWatch, true, "plugin-bridge/1 transport supports reactive core:* events");
    assert.equal(caps.canReveal, false, "external sandbox without transport.revealFileInExplorer must set canReveal false");
    assert.equal(caps.canOpenExternally, true);

    await adapter.createFile("notes", "draft.md");
    assert.deepEqual(createdRawFiles, [{ content: "", relativePath: "notes/draft.md" }]);

    const entry = { documentId: "doc-1", isDir: false, name: "plan.nom", path: "notes/plan.nom" };
    await adapter.openEntry(entry);
    assert.deepEqual(openedVaultFiles, ["notes/plan.nom"], "Vault openEntry must prefer shell.openVaultFile");
    assert.deepEqual(openedExternally, []);

    await adapter.openExternally(entry);
    assert.deepEqual(openedExternally, ["notes/plan.nom"], "openExternally must invoke transport.openFileExternally");

    const recents = await adapter.listRecents();
    assert.equal(recents.length, 1);
    assert.equal(recents[0].path, "notes/plan.nom");
});

test("fs_adapter System-FS honors Stratomicon File handling for in-vault files and shell.openSystemFile", async () => {
    const openedVaultFiles = [];
    const openedSystemFiles = [];
    const launchedApps = [];
    let vaultSnapshotCalls = 0;
    let systemFileResult = true;

    const createContext = ({ includeLaunch = true, includeOpenSystemFile = false } = {}) => {
        const systemFs = {
            async getCapabilities() {
                return {
                    canChmod: false,
                    canCompress: false,
                    canOpenTerminal: false,
                    canOpenWith: includeLaunch,
                    canRead: true,
                    canRecents: false,
                    canTrash: false,
                    canWatch: false,
                    canWrite: false,
                    pathSeparator: "/",
                    platform: "linux",
                };
            },
            async listDirectory() {
                return { entries: [], parentPath: "/", path: "/home/stefan", truncated: false };
            },
            async listPlaces() {
                return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
            },
        };
        if (includeLaunch) {
            systemFs.listOpenWithApps = async () => [];
            systemFs.openWithApp = async (entryPath, appId) => {
                launchedApps.push({ appId, entryPath });
            };
        }
        const shell = {
            async getPlatformCapabilities() {
                return { externalOpenSupported: true, os: "linux" };
            },
            async getVaultSnapshot() {
                vaultSnapshotCalls += 1;
                return { fileCount: 2, vaultName: "Vault", vaultPath: "/home/stefan/Vault" };
            },
            async openVaultFile(relativePath, openOptions) {
                openedVaultFiles.push({ openOptions, relativePath });
                return true;
            },
        };
        if (includeOpenSystemFile) {
            shell.openSystemFile = async (absolutePath, openOptions) => {
                openedSystemFiles.push({ absolutePath, openOptions });
                return systemFileResult;
            };
        }
        return { shell, systemFs, transport: { kind: "plugin-bridge/1" } };
    };

    // 1. Legacy host without shell.openSystemFile routes in-vault .webp through shell.openVaultFile when appId is null.
    const adapter = createFsAdapter(createContext());
    const caps = await adapter.getCapabilities();
    assert.equal(caps.canOpenSystemFile, false);
    const inVaultWebp = {
        extension: "webp",
        isDir: false,
        isSymlink: false,
        mimeType: "image/webp",
        name: "hero.webp",
        path: "/home/stefan/Vault/images/hero.webp",
    };
    await adapter.openEntry(inVaultWebp, null);
    assert.deepEqual(openedVaultFiles, [
        { openOptions: { mimeType: "image/webp" }, relativePath: "images/hero.webp" },
    ]);
    assert.deepEqual(launchedApps, []);

    // 2. Explicit appId and openExternally bypass Stratomicon File handling and launch OS app directly.
    await adapter.openEntry(inVaultWebp, "gimp.desktop");
    await adapter.openExternally(inVaultWebp);
    assert.deepEqual(launchedApps, [
        { appId: "gimp.desktop", entryPath: "/home/stefan/Vault/images/hero.webp" },
        { appId: null, entryPath: "/home/stefan/Vault/images/hero.webp" },
    ]);
    assert.equal(openedVaultFiles.length, 1);

    // 3. Symlinks, dotfiles, and .stratomicon entries inside vault do not route to shell.openVaultFile.
    await adapter.openEntry({ ...inVaultWebp, isSymlink: true }, null);
    await adapter.openEntry(
        { extension: "nom", isDir: false, isSymlink: false, mimeType: "", name: "config.nom", path: "/home/stefan/Vault/.stratomicon/config.nom" },
        null
    );
    await adapter.openEntry(
        { extension: "", isDir: false, isSymlink: false, mimeType: "text/plain", name: ".env", path: "/home/stefan/Vault/.env" },
        null
    );
    assert.equal(openedVaultFiles.length, 1);
    assert.equal(launchedApps.length, 5);

    // 4. Host with shell.openSystemFile prefers it directly for both in-vault and out-of-vault files without extra getVaultSnapshot RPC.
    const hostFileHandlingAdapter = createFsAdapter(createContext({ includeOpenSystemFile: true }));
    const hostCaps = await hostFileHandlingAdapter.getCapabilities();
    assert.equal(hostCaps.canOpenSystemFile, true);
    const externalWebp = {
        extension: "webp",
        isDir: false,
        isSymlink: false,
        mimeType: "image/webp",
        name: "photo.webp",
        path: "/home/stefan/Pictures/photo.webp",
    };
    const snapshotsBeforeOpenSystem = vaultSnapshotCalls;
    await hostFileHandlingAdapter.openEntry(inVaultWebp, null);
    await hostFileHandlingAdapter.openEntry(externalWebp, null);
    assert.equal(
        vaultSnapshotCalls,
        snapshotsBeforeOpenSystem,
        "shell.openSystemFile-first path must not await an extra shell.getVaultSnapshot() RPC"
    );
    assert.equal(openedVaultFiles.length, 1, "host with shell.openSystemFile handles vault containment authoritatively");
    assert.deepEqual(openedSystemFiles, [
        { absolutePath: "/home/stefan/Vault/images/hero.webp", openOptions: { mimeType: "image/webp" } },
        { absolutePath: "/home/stefan/Pictures/photo.webp", openOptions: { mimeType: "image/webp" } },
    ]);
    assert.equal(launchedApps.length, 5);

    // 5. Symlinks skip shell.openSystemFile so Stratomicon Core does not emit a SystemFsInvalidPath error toast.
    await hostFileHandlingAdapter.openEntry({ ...externalWebp, isSymlink: true }, null);
    assert.equal(openedSystemFiles.length, 2, "symlinks must bypass shell.openSystemFile");
    assert.equal(launchedApps.length, 6);
    assert.deepEqual(launchedApps[5], { appId: null, entryPath: "/home/stefan/Pictures/photo.webp" });

    // 6. Unhandled openSystemFile (returns false) falls back cleanly to systemFs.openWithApp.
    systemFileResult = false;
    await hostFileHandlingAdapter.openEntry(externalWebp, null);
    assert.equal(openedSystemFiles.length, 3);
    assert.equal(launchedApps.length, 7);
    assert.deepEqual(launchedApps[6], { appId: null, entryPath: "/home/stefan/Pictures/photo.webp" });

    // 7. Read-only System-FS (no os:launch) still opens regular in-vault and out-of-vault files via shell.openSystemFile.
    systemFileResult = true;
    const noLaunchAdapter = createFsAdapter(createContext({ includeLaunch: false, includeOpenSystemFile: true }));
    await noLaunchAdapter.openEntry(inVaultWebp, null);
    await noLaunchAdapter.openEntry(externalWebp, null);
    assert.equal(openedSystemFiles.length, 5);
});

test("fs_adapter System-FS bridges in-vault and vault-to-external transfers through context.files to keep the Vault index synchronized", async () => {
    const systemCalls = [];
    const existingDiskPaths = new Set([
        "/home/stefan/Vault/docs/note.md",
        "/home/stefan/Vault/archive/existing.md",
        "/home/stefan/Vault/notes",
        "/home/stefan/Vault/docs/out.txt",
        "/home/stefan/External/other.txt",
    ]);

    const systemFs = {
        async copyEntries(sourcePaths, targetDir, options) {
            systemCalls.push({ op: "copy", options, sourcePaths, targetDir });
            return sourcePaths.map((sourcePath) => {
                const name = sourcePath.split("/").pop();
                const dest = `${targetDir}/${name}`;
                existingDiskPaths.add(dest);
                return { destinationPath: dest, errorCode: null, sourcePath, status: "ok" };
            });
        },
        async getCapabilities() {
            return {
                canChmod: false,
                canCompress: false,
                canOpenTerminal: false,
                canOpenWith: true,
                canRead: true,
                canRecents: false,
                canTrash: true,
                canWatch: false,
                canWrite: true,
                pathSeparator: "/",
                platform: "linux",
            };
        },
        async listDirectory(dirPath) {
            const entries = [];
            for (const candidate of existingDiskPaths) {
                const slash = candidate.lastIndexOf("/");
                if (candidate.slice(0, slash) === dirPath) {
                    const name = candidate.slice(slash + 1);
                    entries.push({ isDir: !name.includes("."), name, path: candidate, sizeBytes: 10 });
                }
            }
            return { entries, parentPath: "/", path: dirPath, truncated: false };
        },
        async listPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
        },
        async moveEntries(sourcePaths, targetDir, options) {
            systemCalls.push({ op: "move", options, sourcePaths, targetDir });
            return sourcePaths.map((sourcePath) => {
                const name = sourcePath.split("/").pop();
                return { destinationPath: `${targetDir}/${name}`, errorCode: null, sourcePath, status: "ok" };
            });
        },
        async statPath(entryPath) {
            if (!existingDiskPaths.has(entryPath)) {
                return null;
            }
            const name = entryPath.split("/").pop();
            return { isDir: !name.includes("."), name, path: entryPath, sizeBytes: 10 };
        },
    };

    const harness = createMockPluginContext({
        enableVaultFilesV3: true,
        fileContents: {
            "archive/existing.md": "old",
            "docs/note.md": "hello",
            "docs/out.txt": "export",
        },
        files: [
            { documentId: "doc-1", fileName: "note.md", isNom: false, relativePath: "docs/note.md", sizeBytes: 5 },
            { documentId: "doc-2", fileName: "existing.md", isNom: false, relativePath: "archive/existing.md", sizeBytes: 3 },
            { documentId: "doc-3", fileName: "out.txt", isNom: false, relativePath: "docs/out.txt", sizeBytes: 6 },
        ],
        folders: ["archive", "docs", "notes"],
        systemFs,
        vaultPath: "/home/stefan/Vault",
    });

    const adapter = createFsAdapter(harness.context);
    await adapter.getCapabilities();

    // 1. In-vault file move routes through context.files.moveVaultFile (not raw systemFs.moveEntries).
    const moveRes = await adapter.moveEntries(
        [{ isDir: false, isSymlink: false, name: "note.md", path: "/home/stefan/Vault/docs/note.md" }],
        "/home/stefan/Vault/archive"
    );
    assert.equal(moveRes.succeeded.length, 1);
    assert.equal(moveRes.succeeded[0].destinationPath, "/home/stefan/Vault/archive/note.md");
    assert.deepEqual(harness.movedFiles, [{ newPath: "archive/note.md", oldPath: "docs/note.md" }]);
    assert.equal(systemCalls.length, 0, "in-vault file move must not bypass context.files");

    // 2. In-vault conflict policy: fail reports system_fs_conflict, skip skips, rename allocates unique copy name.
    const failConflict = await adapter.copyEntries(
        [{ isDir: false, isSymlink: false, name: "existing.md", path: "/home/stefan/Vault/archive/existing.md" }],
        "/home/stefan/Vault/archive",
        { conflictPolicy: "fail" }
    );
    assert.equal(failConflict.failed.length, 1);
    assert.equal(failConflict.failed[0].errorCode, "system_fs_conflict");

    const skipConflict = await adapter.copyEntries(
        [{ isDir: false, isSymlink: false, name: "existing.md", path: "/home/stefan/Vault/archive/existing.md" }],
        "/home/stefan/Vault/archive",
        { conflictPolicy: "skip" }
    );
    assert.equal(skipConflict.skipped.length, 1);

    const renameConflict = await adapter.copyEntries(
        [{ isDir: false, isSymlink: false, name: "existing.md", path: "/home/stefan/Vault/archive/existing.md" }],
        "/home/stefan/Vault/archive",
        { conflictPolicy: "rename" }
    );
    assert.equal(renameConflict.succeeded.length, 1);
    assert.equal(renameConflict.succeeded[0].destinationPath, "/home/stefan/Vault/archive/existing copy.md");
    assert.deepEqual(harness.copiedVaultFiles, [
        { destinationPath: "archive/existing copy.md", sourcePath: "archive/existing.md" },
    ]);

    // 3. In-vault folder move and recursive folder copy route through context.files.moveFolder and copyFolder.
    const folderCopy = await adapter.copyEntries(
        [{ isDir: true, isSymlink: false, name: "notes", path: "/home/stefan/Vault/notes" }],
        "/home/stefan/Vault/archive"
    );
    assert.equal(folderCopy.succeeded.length, 1);
    assert.equal(folderCopy.succeeded[0].destinationPath, "/home/stefan/Vault/archive/notes");
    assert.deepEqual(harness.copiedFolders, [
        { sourceRelativePath: "notes", targetRelativePath: "archive/notes" },
    ]);
    assert.equal(systemCalls.length, 0, "in-vault folder copy must route through context.files.copyFolder");

    const folderMove = await adapter.moveEntries(
        [{ isDir: true, isSymlink: false, name: "notes", path: "/home/stefan/Vault/notes" }],
        "/home/stefan/Vault/archive"
    );
    assert.equal(folderMove.succeeded.length, 1);
    assert.equal(folderMove.succeeded[0].destinationPath, "/home/stefan/Vault/archive/notes");
    assert.deepEqual(harness.movedFolders, [
        { newRelativePath: "archive/notes", oldRelativePath: "notes" },
    ]);

    // 4. Vault-to-external move copies via systemFs.copyEntries then removes vault record via context.files.deleteVaultFile.
    const vaultOutMove = await adapter.moveEntries(
        [{ isDir: false, isSymlink: false, name: "out.txt", path: "/home/stefan/Vault/docs/out.txt" }],
        "/home/stefan/External"
    );
    assert.equal(vaultOutMove.succeeded.length, 1);
    assert.equal(vaultOutMove.succeeded[0].destinationPath, "/home/stefan/External/out.txt");
    assert.equal(systemCalls.length, 1);
    assert.equal(systemCalls[0].op, "copy");
    assert.deepEqual(harness.deletedVaultFiles, ["docs/out.txt"]);

    // 5. Out-of-vault move stays on raw systemFs.moveEntries without touching context.files.
    const externalMove = await adapter.moveEntries(
        [{ isDir: false, isSymlink: false, name: "other.txt", path: "/home/stefan/External/other.txt" }],
        "/home/stefan/Downloads"
    );
    assert.equal(externalMove.succeeded.length, 1);
    assert.equal(systemCalls.length, 2);
    assert.equal(systemCalls[1].op, "move");
});

test("fs_adapter Vault mode supports recursive folder copy via context.files.copyFolder with conflict policies and self-target guard", async () => {
    const harness = createMockPluginContext({
        enableVaultFilesV3: true,
        fileContents: {
            "docs/guide.nom": "NOM 1.0.0\n",
            "existing/docs/old.txt": "old",
        },
        files: [
            { documentId: "doc-1", fileName: "guide.nom", isNom: true, relativePath: "docs/guide.nom", sizeBytes: 10 },
            { documentId: null, fileName: "old.txt", isNom: false, relativePath: "existing/docs/old.txt", sizeBytes: 3 },
        ],
        folders: ["archive", "docs", "existing", "existing/docs"],
    });
    const adapter = createFsAdapter(harness.context);
    const caps = await adapter.getCapabilities();
    assert.equal(caps.canCopy, true);
    assert.equal(caps.canCopyFolder, true, "Vault capabilities must expose canCopyFolder when files.copyFolder exists");

    // 1. Copy folder into empty destination folder.
    const okCopy = await adapter.copyEntries(
        [{ isDir: true, name: "docs", path: "docs" }],
        "archive",
        { conflictPolicy: "fail" }
    );
    assert.equal(okCopy.succeeded.length, 1);
    assert.equal(okCopy.succeeded[0].destinationPath, "archive/docs");
    assert.deepEqual(harness.copiedFolders[0], {
        sourceRelativePath: "docs",
        targetRelativePath: "archive/docs",
    });

    // 2. Copy folder into same parent with rename allocates unique folder name.
    const renameCopy = await adapter.copyEntries(
        [{ isDir: true, name: "docs", path: "docs" }],
        "",
        { conflictPolicy: "rename" }
    );
    assert.equal(renameCopy.succeeded.length, 1);
    assert.equal(renameCopy.succeeded[0].destinationPath, "docs copy");

    // 3. Copy folder into itself or descendant records self_target failure.
    const selfCopy = await adapter.copyEntries(
        [{ isDir: true, name: "docs", path: "docs" }],
        "docs",
        { conflictPolicy: "rename" }
    );
    assert.equal(selfCopy.failed.length, 1);
    assert.equal(selfCopy.failed[0].errorCode, "self_target");

    // 4. Conflict policies skip and overwrite honor existing folder safely.
    const skipCopy = await adapter.copyEntries(
        [{ isDir: true, name: "docs", path: "docs" }],
        "existing",
        { conflictPolicy: "skip" }
    );
    assert.equal(skipCopy.skipped.length, 1);

    const overwriteCopy = await adapter.copyEntries(
        [{ isDir: true, name: "docs", path: "docs" }],
        "existing",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(overwriteCopy.succeeded.length, 1);
    assert.equal(overwriteCopy.succeeded[0].destinationPath, "existing/docs");
    assert.ok(harness.deletedFolders.includes("existing/docs"));
});

test("fs_adapter_outcome_helpers normalizes conflict error codes and classifies batch outcomes", async () => {
    const outcomeHelpers = await import("../ui/adapters/fs_adapter_outcome_helpers.js");
    assert.equal(outcomeHelpers.normalizeTransferErrorCode("already_exists"), "system_fs_conflict");
    assert.equal(outcomeHelpers.normalizeTransferErrorCode("target_path_exists"), "system_fs_conflict");
    assert.equal(outcomeHelpers.normalizeTransferErrorCode("folder_already_exists"), "system_fs_conflict");
    assert.equal(outcomeHelpers.normalizeTransferErrorCode("system_fs_conflict"), "system_fs_conflict");
    assert.equal(outcomeHelpers.normalizeTransferErrorCode("self_target"), "self_target");
    assert.equal(outcomeHelpers.normalizeTransferErrorCode(""), "operation_failed");
    assert.equal(outcomeHelpers.normalizeTransferErrorCode(null), "operation_failed");

    const coded = outcomeHelpers.createCodedError("Target exists", "target_path_exists");
    assert.equal(coded.code, "target_path_exists");
    assert.equal(outcomeHelpers.extractTransferErrorCode(coded), "system_fs_conflict");
    assert.equal(
        outcomeHelpers.extractTransferErrorCode({ code: "folder_already_exists" }),
        "system_fs_conflict"
    );
    assert.equal(outcomeHelpers.extractTransferErrorCode(new Error("boom")), "operation_failed");

    const outcomes = [];
    const succeeded = [];
    const skipped = [];
    const failed = [];
    outcomeHelpers.appendBatchOutcome(
        { destinationPath: "/a", errorCode: null, sourcePath: "/s1", status: "ok" },
        outcomes,
        succeeded,
        skipped,
        failed
    );
    outcomeHelpers.appendBatchOutcome(
        { destinationPath: null, errorCode: null, sourcePath: "/s2", status: "skipped" },
        outcomes,
        succeeded,
        skipped,
        failed
    );
    outcomeHelpers.appendBatchOutcome(
        { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: "/s3", status: "error" },
        outcomes,
        succeeded,
        skipped,
        failed
    );
    assert.equal(outcomes.length, 3);
    assert.equal(succeeded.length, 1);
    assert.equal(skipped.length, 1);
    assert.equal(failed.length, 1);
});

test("fs_adapter_vault_bridge prevents Windows/trailing-slash self-delete, blocks segment injection, normalizes conflicts, and matches Windows move casing", async () => {
    const deletedFiles = [];
    const deletedFolders = [];
    const movedFiles = [];
    let copyOverride = null;

    const systemFs = {
        async copyEntries(sourcePaths, targetDir) {
            if (typeof copyOverride === "function") {
                return copyOverride(sourcePaths, targetDir);
            }
            return sourcePaths.map((sourcePath) => ({
                destinationPath: `${targetDir}\\out.txt`,
                errorCode: null,
                sourcePath,
                status: "ok",
            }));
        },
        async getCapabilities() {
            return {
                canChmod: false,
                canCompress: false,
                canOpenTerminal: false,
                canOpenWith: true,
                canRead: true,
                canRecents: false,
                canTrash: true,
                canWatch: false,
                canWrite: true,
                pathSeparator: "\\",
                platform: "windows",
            };
        },
        async listDirectory(dirPath) {
            const normalized = dirPath.replace(/\//g, "\\").toLowerCase();
            if (normalized === "c:\\users\\stefan\\vault\\docs") {
                return {
                    entries: [
                        {
                            isDir: false,
                            name: "Note.md",
                            path: "C:\\Users\\Stefan\\Vault\\docs\\Note.md",
                            sizeBytes: 12,
                        },
                    ],
                    parentPath: "C:\\Users\\Stefan\\Vault",
                    path: "C:\\Users\\Stefan\\Vault\\docs",
                    truncated: false,
                };
            }
            if (normalized === "c:\\users\\stefan\\vault") {
                return {
                    entries: [
                        {
                            isDir: true,
                            name: "notes",
                            path: "C:\\Users\\Stefan\\Vault\\notes",
                            sizeBytes: 0,
                        },
                    ],
                    parentPath: "C:\\Users\\Stefan",
                    path: "C:\\Users\\Stefan\\Vault",
                    truncated: false,
                };
            }
            return { entries: [], parentPath: "C:\\Users\\Stefan", path: dirPath, truncated: false };
        },
        async listPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "C:\\Users\\Stefan" }];
        },
        async moveEntries(sourcePaths, targetDir) {
            return sourcePaths.map((sourcePath) => ({
                destinationPath: `${targetDir}\\moved`,
                errorCode: null,
                sourcePath,
                status: "ok",
            }));
        },
    };

    const harness = createMockPluginContext({
        enableVaultFilesV3: true,
        files: [
            { documentId: "doc-1", fileName: "Note.md", isNom: false, relativePath: "docs/Note.md", sizeBytes: 12 },
            { documentId: "doc-2", fileName: "out.txt", isNom: false, relativePath: "docs/out.txt", sizeBytes: 5 },
        ],
        folders: ["docs", "notes", "target"],
        systemFs,
        vaultPath: "C:\\Users\\Stefan\\Vault",
    });
    harness.context.files.deleteVaultFile = async (rel) => {
        deletedFiles.push(rel);
    };
    harness.context.files.deleteFolder = async (rel) => {
        deletedFolders.push(rel);
    };
    harness.context.files.moveVaultFile = async (oldRel, newRel) => {
        if (newRel === "target/clash.md") {
            throw Object.assign(new Error("exists"), { code: "target_path_exists" });
        }
        movedFiles.push({ newRel, oldRel });
    };
    harness.context.files.copyFolder = async (_src, dest) => {
        if (dest === "target/notes") {
            throw Object.assign(new Error("folder exists"), { code: "folder_already_exists" });
        }
    };

    const adapter = createFsAdapter(harness.context);
    await adapter.getCapabilities();

    // 1. Windows case/slash variant self-overwrite on copy & move MUST NOT delete source.
    const winSelfCopy = await adapter.copyEntries(
        [{ isDir: false, isSymlink: false, name: "note.md", path: "c:/Users/Stefan/Vault/docs/note.md" }],
        "C:\\Users\\Stefan\\Vault\\docs",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(winSelfCopy.succeeded.length, 1);
    assert.deepEqual(deletedFiles, [], "Windows case/slash self-copy overwrite must never delete source");

    const winSelfMove = await adapter.moveEntries(
        [{ isDir: false, isSymlink: false, name: "note.md", path: "c:/Users/Stefan/Vault/docs/note.md" }],
        "C:\\Users\\Stefan\\Vault\\docs",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(winSelfMove.succeeded.length, 1);
    assert.deepEqual(deletedFiles, [], "Windows case/slash self-move overwrite must never delete source");
    assert.deepEqual(movedFiles, [], "case-insensitive self-move must short-circuit as no-op");

    // 2. Trailing slash folder self-overwrite MUST NOT delete source folder.
    const trailingSlashSelf = await adapter.moveEntries(
        [{ isDir: true, isSymlink: false, name: "notes", path: "C:\\Users\\Stefan\\Vault\\notes\\" }],
        "C:\\Users\\Stefan\\Vault",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(trailingSlashSelf.succeeded.length, 1);
    assert.deepEqual(deletedFolders, [], "trailing-slash folder self-move must never delete source");

    // 3. Segment injection in entry.name is rejected with invalid_path before touching filesApi.
    const injected = await adapter.moveEntries(
        [
            { isDir: false, isSymlink: false, name: "../escape.md", path: "C:\\Users\\Stefan\\Vault\\docs\\Note.md" },
            { isDir: false, isSymlink: false, name: "sub/evil.md", path: "C:\\Users\\Stefan\\Vault\\docs\\Note.md" },
            { isDir: false, isSymlink: false, name: "CON", path: "C:\\Users\\Stefan\\Vault\\docs\\Note.md" },
        ],
        "C:\\Users\\Stefan\\Vault\\target",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(injected.succeeded.length, 0);
    assert.equal(injected.failed.length, 3);
    assert.equal(injected.failed[0].errorCode, "invalid_path");
    assert.equal(injected.failed[1].errorCode, "invalid_path");
    assert.equal(injected.failed[2].errorCode, "invalid_path");
    assert.deepEqual(movedFiles, []);

    // 4. Host target_path_exists / folder_already_exists errors normalize to system_fs_conflict.
    const fileConflictErr = await adapter.moveEntries(
        [{ isDir: false, isSymlink: false, name: "clash.md", path: "C:\\Users\\Stefan\\Vault\\docs\\Note.md" }],
        "C:\\Users\\Stefan\\Vault\\target"
    );
    assert.equal(fileConflictErr.failed.length, 1);
    assert.equal(fileConflictErr.failed[0].errorCode, "system_fs_conflict");

    const folderConflictErr = await adapter.copyEntries(
        [{ isDir: true, isSymlink: false, name: "notes", path: "C:\\Users\\Stefan\\Vault\\notes" }],
        "C:\\Users\\Stefan\\Vault\\target"
    );
    assert.equal(folderConflictErr.failed.length, 1);
    assert.equal(folderConflictErr.failed[0].errorCode, "system_fs_conflict");

    // 5. Vault-to-external move matches source case-insensitively on Windows and fails on unmatched copy outcome.
    copyOverride = (_sourcePaths, targetDir) => [
        {
            destinationPath: `${targetDir}\\out.txt`,
            errorCode: null,
            sourcePath: "C:/USERS/STEFAN/VAULT/DOCS/OUT.TXT",
            status: "ok",
        },
    ];
    const winExternalMove = await adapter.moveEntries(
        [{ isDir: false, isSymlink: false, name: "out.txt", path: "c:\\Users\\Stefan\\Vault\\docs\\out.txt" }],
        "C:\\Users\\Stefan\\External"
    );
    assert.equal(winExternalMove.succeeded.length, 1);
    assert.deepEqual(deletedFiles, ["docs/out.txt"]);

    copyOverride = (_sourcePaths, targetDir) => [
        {
            destinationPath: `${targetDir}\\ghost.txt`,
            errorCode: null,
            sourcePath: "C:\\Users\\Stefan\\Vault\\docs\\unmatched.txt",
            status: "ok",
        },
    ];
    const unmatchedMove = await adapter.moveEntries(
        [{ isDir: false, isSymlink: false, name: "out.txt", path: "c:\\Users\\Stefan\\Vault\\docs\\out.txt" }],
        "C:\\Users\\Stefan\\External"
    );
    assert.equal(unmatchedMove.succeeded.length, 0);
    assert.equal(unmatchedMove.failed.length, 1);
    assert.equal(unmatchedMove.failed[0].errorCode, "operation_failed");
});

test("fs_adapter_vault_ops prevents createRawTextFile, .nom, and 2 MiB overwrite data loss and enforces case-insensitive self_target", async () => {
    const deletedFiles = [];
    const createdFiles = [];
    const existingSet = new Set(["dest/existing.txt", "dest/existing.nom", "dest/bigtarget.txt"]);
    const exactTwoMiBPayload = Buffer.alloc(2 * 1024 * 1024, 0x61).toString("base64");
    const overTwoMiBPayload = Buffer.alloc(2 * 1024 * 1024 + 1, 0x61).toString("base64");

    const harness = createMockPluginContext({
        fileContents: {
            "dest/bigtarget.txt": "precious-big-target",
            "dest/existing.nom": "NOM 1.0.0\n",
            "dest/existing.txt": "old-text",
            "src/exact.txt": "placeholder",
            "src/fresh.txt": "new-text",
            "src/note.nom": "NOM 1.0.0\n",
            "src/oversized.txt": "placeholder",
        },
        files: [
            { documentId: null, fileName: "existing.txt", isNom: false, relativePath: "dest/existing.txt", sizeBytes: 8 },
            { documentId: "doc-keep", fileName: "existing.nom", isNom: true, relativePath: "dest/existing.nom", sizeBytes: 10 },
            { documentId: null, fileName: "bigtarget.txt", isNom: false, relativePath: "dest/bigtarget.txt", sizeBytes: 19 },
            { documentId: null, fileName: "fresh.txt", isNom: false, relativePath: "src/fresh.txt", sizeBytes: 8 },
            { documentId: "doc-src", fileName: "note.nom", isNom: true, relativePath: "src/note.nom", sizeBytes: 10 },
            { documentId: null, fileName: "exact.txt", isNom: false, relativePath: "src/exact.txt", sizeBytes: 2 * 1024 * 1024 },
            { documentId: null, fileName: "oversized.txt", isNom: false, relativePath: "src/oversized.txt", sizeBytes: 0 },
        ],
        folders: ["Docs", "Docs/Sub", "dest", "src"],
    });

    // No copyVaultFile; uses createRawTextFile (which rejects if target already exists).
    harness.context.files.createRawTextFile = async (relativePath, content) => {
        if (existingSet.has(relativePath)) {
            throw Object.assign(new Error("Target exists"), { code: "target_path_exists" });
        }
        existingSet.add(relativePath);
        createdFiles.push({ length: content.length, relativePath });
    };
    harness.context.files.deleteVaultFile = async (relativePath) => {
        deletedFiles.push(relativePath);
        existingSet.delete(relativePath);
    };
    harness.context.files.moveFolder = async () => {};
    harness.context.transport.readVaultFileBase64 = async (relativePath) => {
        if (relativePath === "src/oversized.txt") {
            return {
                bytesBase64: overTwoMiBPayload,
                fileName: "oversized.txt",
                mimeType: "text/plain",
                relativePath,
                sizeBytes: 0,
            };
        }
        if (relativePath === "src/exact.txt") {
            return {
                bytesBase64: exactTwoMiBPayload,
                fileName: "exact.txt",
                mimeType: "text/plain",
                relativePath,
                sizeBytes: 2 * 1024 * 1024,
            };
        }
        const text = harness.vaultContents.get(relativePath) ?? "";
        return {
            bytesBase64: Buffer.from(text, "utf8").toString("base64"),
            fileName: relativePath.split("/").pop() ?? "",
            mimeType: "text/plain",
            relativePath,
            sizeBytes: Buffer.byteLength(text, "utf8"),
        };
    };

    const adapter = createFsAdapter(harness.context);

    // 1. Overwrite with createRawTextFile + deleteVaultFile deletes existing target first so createRawTextFile succeeds.
    const rawCreateOverwrite = await adapter.copyEntries(
        [{ isDir: false, name: "existing.txt", path: "src/fresh.txt" }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(rawCreateOverwrite.succeeded.length, 1);
    assert.deepEqual(deletedFiles, ["dest/existing.txt"]);
    assert.equal(createdFiles[0].relativePath, "dest/existing.txt");

    // 1b. Overwrite with createRawTextFile + saveRawTextFile (no deleteVaultFile) overwrites in-place via saveRawTextFile.
    const savedInPlace = [];
    const v1Harness = createMockPluginContext({
        fileContents: { "dest/note.md": "old-v1", "src/note.md": "new-v1" },
        files: [
            { documentId: null, fileName: "note.md", isNom: false, relativePath: "src/note.md", sizeBytes: 6 },
            { documentId: null, fileName: "note.md", isNom: false, relativePath: "dest/note.md", sizeBytes: 6 },
        ],
        folders: ["src", "dest"],
    });
    v1Harness.context.files.createRawTextFile = async () => {
        throw Object.assign(new Error("Target exists"), { code: "target_path_exists" });
    };
    const origV1Save = v1Harness.context.transport.saveRawTextFile;
    v1Harness.context.transport.saveRawTextFile = async (relativePath, content) => {
        savedInPlace.push({ content, relativePath });
        return origV1Save(relativePath, content);
    };
    const v1Adapter = createFsAdapter(v1Harness.context);
    const v1Overwrite = await v1Adapter.copyEntries(
        [{ isDir: false, name: "note.md", path: "src/note.md" }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(v1Overwrite.succeeded.length, 1);
    assert.deepEqual(savedInPlace, [{ content: "new-v1", relativePath: "dest/note.md" }]);

    // 2. .nom destination pre-check fails BEFORE deleting existing .nom target.
    deletedFiles.length = 0;
    const nomOverwrite = await adapter.copyEntries(
        [{ documentId: "doc-src", isDir: false, name: "existing.nom", path: "src/note.nom" }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(nomOverwrite.succeeded.length, 0);
    assert.equal(nomOverwrite.failed.length, 1);
    assert.deepEqual(deletedFiles, [], ".nom text-copy fallback must fail before deleting existing target");
    assert.deepEqual(harness.deletedDocuments, [], ".nom text-copy fallback must not delete existing document");

    // 3. > 2 MiB Base64 payload fails BEFORE decoding via atob and BEFORE deleting existing target.
    let atobCalledForOversized = false;
    const originalAtob = globalThis.atob;
    globalThis.atob = (input) => {
        if (input === overTwoMiBPayload) {
            atobCalledForOversized = true;
        }
        return originalAtob(input);
    };
    try {
        const oversizedOverwrite = await adapter.copyEntries(
            [{ isDir: false, name: "bigtarget.txt", path: "src/oversized.txt" }],
            "dest",
            { conflictPolicy: "overwrite" }
        );
        assert.equal(oversizedOverwrite.succeeded.length, 0);
        assert.equal(oversizedOverwrite.failed.length, 1);
        assert.equal(atobCalledForOversized, false, "oversized Base64 payload must be rejected before atob()");
        assert.deepEqual(deletedFiles, [], "oversized text copy must fail before deleting existing target");

        // Exact 2 MiB text file succeeds.
        const exactOverwrite = await adapter.copyEntries(
            [{ isDir: false, name: "bigtarget.txt", path: "src/exact.txt", sizeBytes: 2 * 1024 * 1024 }],
            "dest",
            { conflictPolicy: "overwrite" }
        );
        assert.equal(exactOverwrite.succeeded.length, 1);
        assert.equal(createdFiles.at(-1).length, 2 * 1024 * 1024);
    } finally {
        globalThis.atob = originalAtob;
    }

    // 4. Case-insensitive self_target guard in moveVaultEntryWithPolicy on Windows (and case-preserving move on Linux).
    const winSelfTargetHarness = createMockPluginContext({
        files: [],
        folders: ["Docs", "Docs/Sub", "docs", "docs/sub"],
        platformCapabilities: { os: "windows", platform: "windows" },
    });
    winSelfTargetHarness.context.files.moveFolder = async () => {};
    const winSelfTargetAdapter = createFsAdapter(winSelfTargetHarness.context);
    const selfMoveSameCaseDiff = await winSelfTargetAdapter.moveEntries(
        [{ isDir: true, name: "Docs", path: "Docs" }],
        "docs",
        { conflictPolicy: "fail" }
    );
    assert.equal(selfMoveSameCaseDiff.failed.length, 1);
    assert.equal(selfMoveSameCaseDiff.failed[0].errorCode, "self_target");

    const selfMoveDescendantCaseDiff = await winSelfTargetAdapter.moveEntries(
        [{ isDir: true, name: "Docs", path: "Docs" }],
        "docs/sub",
        { conflictPolicy: "fail" }
    );
    assert.equal(selfMoveDescendantCaseDiff.failed.length, 1);
    assert.equal(selfMoveDescendantCaseDiff.failed[0].errorCode, "self_target");
});

test("fs_adapter System-FS hardens archive targets, rejects tilde entries in codec, and expands tilde before Vault bridge", async () => {
    const systemCalls = [];
    const mockSystemFs = {
        async compressEntries(paths, archivePath, options) {
            systemCalls.push({ archivePath, op: "compress", options, paths });
        },
        async copyEntries(sourcePaths, targetDir, options) {
            systemCalls.push({ op: "copy", options, sourcePaths, targetDir });
            return sourcePaths.map((sourcePath) => ({
                destinationPath: `${targetDir}/${sourcePath.split("/").pop()}`,
                errorCode: null,
                sourcePath,
                status: "ok",
            }));
        },
        async getCapabilities() {
            return {
                canChmod: false,
                canCompress: true,
                canOpenTerminal: false,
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
        async listDirectory(dirPath) {
            return {
                entries: [
                    { isDir: false, name: "tilde-bad.txt", path: "~/tilde-bad.txt", sizeBytes: 1 },
                    { isDir: false, name: "tilde-root", path: "~", sizeBytes: 0 },
                    { isDir: false, name: "tilde-win.txt", path: "~\\tilde-win.txt", sizeBytes: 1 },
                    { isDir: false, name: "safe.txt", path: `${dirPath}/safe.txt`, sizeBytes: 2 },
                ],
                parentPath: "/home/stefan",
                path: dirPath,
                truncated: false,
            };
        },
        async listPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
        },
        async moveEntries(sourcePaths, targetDir, options) {
            systemCalls.push({ op: "move", options, sourcePaths, targetDir });
            return sourcePaths.map((sourcePath) => ({
                destinationPath: `${targetDir}/${sourcePath.split("/").pop()}`,
                errorCode: null,
                sourcePath,
                status: "ok",
            }));
        },
    };

    const harness = createMockPluginContext({
        enableVaultFilesV3: true,
        files: [
            { documentId: "doc-1", fileName: "note.md", isNom: false, relativePath: "docs/note.md", sizeBytes: 5 },
        ],
        folders: ["archive", "docs"],
        systemFs: mockSystemFs,
        vaultPath: "/home/stefan/Vault",
    });

    const adapter = createFsAdapter(harness.context);
    await adapter.getCapabilities();

    // 1. normalizeSystemEntry rejects tilde shorthand paths in directory listings.
    const listed = await adapter.listDirectory("/home/stefan/Work");
    assert.deepEqual(
        listed.entries.map((entry) => entry.name),
        ["safe.txt"]
    );

    // 2. resolveArchiveTargetPath never allows absolute archiveName to override explicit parentDir.
    const sample = [{ isDir: false, name: "safe.txt", path: "/home/stefan/Work/safe.txt" }];
    await assert.rejects(
        () => adapter.compressEntries(sample, "/etc/evil.zip", "/home/stefan/Work"),
        /valid archive filename/
    );
    await assert.rejects(
        () => adapter.compressEntries(sample, "~/evil.zip", "/home/stefan/Work"),
        /valid archive filename/
    );
    await assert.rejects(
        () => adapter.compressEntries(sample, "C:\\evil.zip", "/home/stefan/Work"),
        /valid archive filename/
    );

    // Omitted parentDir permits validated absolute paths only if non-root, no trailing separator, safe basename.
    await assert.rejects(() => adapter.compressEntries(sample, "/", undefined), /valid archive filename/);
    await assert.rejects(() => adapter.compressEntries(sample, "C:\\", undefined), /valid archive filename/);
    await assert.rejects(
        () => adapter.compressEntries(sample, "/home/stefan/Work/out.zip/", undefined),
        /valid archive filename/
    );
    await assert.rejects(
        () => adapter.compressEntries(sample, "/home/stefan/Work/CON", undefined),
        /valid archive filename/
    );
    await adapter.compressEntries(sample, "~/Work/ok.zip", undefined);
    assert.equal(systemCalls[0].archivePath, "/home/stefan/Work/ok.zip");
    assert.equal(systemCalls[0].options.format, "zip");

    // Explicit format normalization: accepts zip, tar.gz, tgz; whitespace falls back to target suffix; rejects unknown formats.
    await adapter.compressEntries(sample, "bundle.tar.gz", "/home/stefan/Work", { format: "tar.gz" });
    assert.equal(systemCalls[1].archivePath, "/home/stefan/Work/bundle.tar.gz");
    assert.equal(systemCalls[1].options.format, "tar.gz");

    await adapter.compressEntries(sample, "bundle.tgz", "/home/stefan/Work", { format: "TGZ" });
    assert.equal(systemCalls[2].options.format, "tar.gz");

    await adapter.compressEntries(sample, "fallback.tar.gz", "/home/stefan/Work", { format: "   " });
    assert.equal(systemCalls[3].options.format, "tar.gz");

    await assert.rejects(
        () => adapter.compressEntries(sample, "bad.rar", "/home/stefan/Work", { format: "rar" }),
        /Unsupported archive format/
    );
    await assert.rejects(
        () => adapter.compressEntries(sample, "bad.zip", "/home/stefan/Work", { format: "z\u0000ip" }),
        /Unsupported archive format/
    );
    await assert.rejects(
        () => adapter.compressEntries(sample, "bad.zip", "/home/stefan/Work", { format: "\u0000" }),
        /Unsupported archive format/
    );
    await assert.rejects(
        () => adapter.compressEntries(sample, "bad.tar.gz", "/home/stefan/Work", { format: "tar.gz\u202E" }),
        /Unsupported archive format/
    );

    // 3. Tilde-prefixed vault entries expand before Vault bridge, and non-vault siblings pass expanded paths to systemFs.
    const tildeCopy = await adapter.copyEntries(
        [
            { isDir: false, isSymlink: false, name: "note.md", path: "~/Vault/docs/note.md" },
            { isDir: false, isSymlink: false, name: "ext.txt", path: "~/External/ext.txt" },
        ],
        "~/Vault/archive"
    );
    assert.equal(tildeCopy.succeeded.length, 2);
    assert.deepEqual(harness.copiedVaultFiles, [
        { destinationPath: "archive/note.md", sourcePath: "docs/note.md" },
    ]);
    const copyCall = systemCalls.find((call) => call.op === "copy");
    assert.deepEqual(copyCall.sourcePaths, ["/home/stefan/External/ext.txt"]);

    const tildeMove = await adapter.moveEntries(
        [{ isDir: false, isSymlink: false, name: "note.md", path: "~/Vault/docs/note.md" }],
        "~/Vault/archive"
    );
    assert.equal(tildeMove.succeeded.length, 1);
    assert.deepEqual(harness.movedFiles, [{ newPath: "archive/note.md", oldPath: "docs/note.md" }]);
});

test("fs_adapter_vault tracks vault epoch across recents and in-flight projections, awaits pruneRecentPath, and checks openEntry return value", async () => {
    let vaultEpoch = 1;
    let snapshotResult = { files: [], folders: [], vaultPath: "/vault-one" };
    let rejectSnapshot = false;
    let openVaultReturn = false;
    let listCallCount = 0;
    /** @type {Array<(files: Array<unknown>) => void>} */
    const listResolvers = [];

    const context = {
        files: {
            async deleteVaultFile() {},
            async moveVaultFile() {
                return {};
            },
            async renameFolder() {
                return { folders: [] };
            },
        },
        shell: {
            async getPlatformCapabilities() {
                return { externalOpenSupported: true, os: "linux" };
            },
            getVaultEpoch() {
                return vaultEpoch;
            },
            async getVaultSnapshot() {
                if (rejectSnapshot) {
                    throw new Error("snapshot unavailable");
                }
                return snapshotResult;
            },
            async openVaultFile() {
                return openVaultReturn;
            },
        },
        transport: {
            async call() {
                return null;
            },
            kind: "plugin-bridge/1",
            async listFolders() {
                return [];
            },
            listVaultFiles() {
                listCallCount += 1;
                return new Promise((resolve) => {
                    listResolvers.push(resolve);
                });
            },
        },
    };

    const adapter = createFsAdapter(context);
    const entry = { documentId: null, isDir: false, name: "a.md", path: "a.md" };

    // 1. openEntry must not record recent when shell.openVaultFile returns false.
    openVaultReturn = false;
    await adapter.openEntry(entry);
    assert.equal((await adapter.listRecents()).length, 0, "openVaultFile returning false must not record recent");

    openVaultReturn = true;
    await adapter.openEntry(entry);
    assert.equal((await adapter.listRecents()).length, 1);

    // 2. pruneRecentPath awaits async getVaultSnapshot and removes the pruned entry.
    await adapter.deletePermanently([entry]);
    assert.equal((await adapter.listRecents()).length, 0);

    // 3. Re-record in vault 1, then close vault (snapshot null / empty vaultPath or epoch change): recents must NOT leak.
    await adapter.openEntry(entry);
    assert.equal((await adapter.listRecents()).length, 1);

    vaultEpoch = 2;
    snapshotResult = null;
    assert.equal((await adapter.listRecents()).length, 0, "closed vault (null snapshot) must not leak previous vault recents");

    // Epoch advance + transient snapshot rejection must not fall back to stale vault 1 path.
    vaultEpoch = 3;
    rejectSnapshot = true;
    assert.equal((await adapter.listRecents()).length, 0, "epoch advance with snapshot error must invalidate stale vault path");

    // Restore epoch 1 vault to confirm recents are still intact for vault 1 when reopened.
    rejectSnapshot = false;
    vaultEpoch = 4;
    snapshotResult = { files: [], folders: [], vaultPath: "/vault-one" };
    assert.equal((await adapter.listRecents()).length, 1);

    // 4. Mid-flight epoch advance in loadVaultProjection replaces stale in-flight snapshot promise.
    vaultEpoch = 10;
    const firstListPromise = adapter.listDirectory("");
    assert.equal(listCallCount, 1);

    vaultEpoch = 11;
    const secondListPromise = adapter.listDirectory("");
    assert.equal(listCallCount, 2, "epoch change mid-flight must bypass stale pending snapshot promise");

    // Resolve the second (newer) call first, then the first (older) call, ensuring no clobbering.
    listResolvers[1]([
        { documentId: null, fileName: "new-vault.md", isNom: false, relativePath: "new-vault.md", sizeBytes: 5 },
    ]);
    const secondListing = await secondListPromise;
    assert.deepEqual(
        secondListing.entries.map((item) => item.name),
        ["new-vault.md"]
    );

    listResolvers[0]([
        { documentId: null, fileName: "old-vault.md", isNom: false, relativePath: "old-vault.md", sizeBytes: 5 },
    ]);
    const firstListing = await firstListPromise;
    assert.deepEqual(
        firstListing.entries.map((item) => item.name),
        ["old-vault.md"]
    );
});

test("Step 5 hardening: resolveArchiveTargetPath rejects ~/ home target, vault bridge guards self-copy without sibling index, and overwrite prunes deleted target cache", async () => {
    // 1. Archive target rejects "~/", "~\\", "~//", and "~/ " instead of targeting home directory itself.
    for (const badTilde of ["~/", "~\\", "~//", "~/ "]) {
        assert.throws(
            () => resolveArchiveTargetPath(badTilde, undefined, "/home/stefan", "/"),
            /valid archive filename/,
            `must reject ${JSON.stringify(badTilde)}`
        );
    }

    // 2. Vault bridge copy overwrite onto itself returns ok without invoking copyVaultFile even when listDirectory fails.
    const bridgeCopyCalls = [];
    const bridgeDeleteCalls = [];
    const bridgeHarness = createMockPluginContext({
        vaultPath: "/home/stefan/Vault",
    });
    bridgeHarness.context.files.copyVaultFile = async (src, dst) => {
        bridgeCopyCalls.push({ dst, src });
        if (src === "docs/fail.md") {
            throw new Error("simulated copy failure");
        }
    };
    bridgeHarness.context.files.deleteVaultFile = async (rel) => {
        bridgeDeleteCalls.push(rel);
        if (bridgeDeleteCalls.filter((item) => item === rel).length > 1) {
            throw Object.assign(new Error("already deleted"), { code: "not_found" });
        }
    };
    let listShouldFail = true;
    const bridgeAdapter = createFsAdapter({
        ...bridgeHarness.context,
        systemFs: {
            async copyEntries() {
                return [];
            },
            async getCapabilities() {
                return {
                    canChmod: false,
                    canCompress: false,
                    canOpenTerminal: false,
                    canOpenWith: false,
                    canRead: true,
                    canRecents: false,
                    canTrash: false,
                    canWatch: false,
                    canWrite: true,
                    pathSeparator: "/",
                    platform: "linux",
                };
            },
            async listDirectory() {
                if (listShouldFail) {
                    throw new Error("list unavailable");
                }
                return {
                    entries: [
                        {
                            childCount: null,
                            createdAtMs: null,
                            extension: ".md",
                            isDir: false,
                            isExecutable: false,
                            isHidden: false,
                            isReadonly: false,
                            isSymlink: false,
                            mimeType: "text/markdown",
                            modifiedAtMs: null,
                            name: "target.md",
                            path: "/home/stefan/Vault/dest/target.md",
                            permissionsText: null,
                            sizeBytes: 4,
                            symlinkTarget: null,
                        },
                    ],
                    parentPath: "/home/stefan/Vault",
                    path: "/home/stefan/Vault/dest",
                    truncated: false,
                };
            },
        },
    });
    const selfCopyResult = await bridgeAdapter.copyEntries(
        [{ isDir: false, name: "note.md", path: "/home/stefan/Vault/docs/note.md" }],
        "/home/stefan/Vault/docs",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(selfCopyResult.succeeded.length, 1);
    assert.equal(bridgeCopyCalls.length, 0, "self-copy overwrite must not invoke copyVaultFile when sibling index is empty");

    // 3. Vault bridge overwrite removes deleted target from sibling index immediately so a second batch entry does not re-delete it.
    listShouldFail = false;
    const batchOverwrite = await bridgeAdapter.copyEntries(
        [
            { isDir: false, name: "target.md", path: "/home/stefan/Vault/docs/fail.md" },
            { isDir: false, name: "target.md", path: "/home/stefan/Vault/docs/ok.md" },
        ],
        "/home/stefan/Vault/dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(batchOverwrite.failed.length, 1);
    assert.equal(batchOverwrite.succeeded.length, 1, "second entry must succeed without deleting already-deleted target");
    assert.deepEqual(bridgeDeleteCalls, ["dest/target.md"]);

    // 4. Vault fallback ops overwrite also removes deleted target from targetByLowerName/targetSiblings immediately.
    const opsDeletes = [];
    const opsHarness = createMockPluginContext({
        files: [
            { documentId: null, fileName: "fail.md", isNom: false, relativePath: "src/fail.md", sizeBytes: 4 },
            { documentId: null, fileName: "ok.md", isNom: false, relativePath: "src/ok.md", sizeBytes: 4 },
            { documentId: null, fileName: "target.md", isNom: false, relativePath: "dest/target.md", sizeBytes: 4 },
        ],
        folders: ["src", "dest"],
    });
    opsHarness.context.files.copyVaultFile = async (src) => {
        if (src === "src/fail.md") {
            throw new Error("simulated vault copy failure");
        }
    };
    opsHarness.context.files.deleteVaultFile = async (rel) => {
        opsDeletes.push(rel);
        if (opsDeletes.filter((item) => item === rel).length > 1) {
            throw Object.assign(new Error("already deleted"), { code: "not_found" });
        }
    };
    const opsAdapter = createFsAdapter(opsHarness.context);
    const opsBatch = await opsAdapter.copyEntries(
        [
            { isDir: false, name: "target.md", path: "src/fail.md" },
            { isDir: false, name: "target.md", path: "src/ok.md" },
        ],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(opsBatch.failed.length, 1);
    assert.equal(opsBatch.succeeded.length, 1, "vault ops second entry must succeed without re-deleting target");
    assert.deepEqual(opsDeletes, ["dest/target.md"]);
});

test("fs_adapter supports cooperative jobId cancellation in Vault fallback and Desktop Vault-bridge transfers", async () => {
    // 1. Vault fallback copyEntries and deletePermanently stop cleanly when cancelJob(jobId) is called mid-batch.
    const copiedFiles = [];
    const deletedFiles = [];
    let releaseFirstCopy = null;
    let releaseFirstDelete = null;
    const vaultHarness = createMockPluginContext({
        files: [
            { documentId: null, fileName: "a.txt", isNom: false, relativePath: "src/a.txt", sizeBytes: 10 },
            { documentId: null, fileName: "b.txt", isNom: false, relativePath: "src/b.txt", sizeBytes: 10 },
        ],
        folders: ["src", "dest"],
    });
    vaultHarness.context.files.copyVaultFile = async (source, target) => {
        copiedFiles.push({ source, target });
        if (source === "src/a.txt") {
            await new Promise((resolve) => {
                releaseFirstCopy = resolve;
            });
        }
    };
    vaultHarness.context.files.deleteVaultFile = async (rel) => {
        deletedFiles.push(rel);
        if (rel === "src/a.txt") {
            await new Promise((resolve) => {
                releaseFirstDelete = resolve;
            });
        }
    };
    const vaultAdapter = createFsAdapter(vaultHarness.context);
    assert.equal(await vaultAdapter.cancelJob("nonexistent-job"), false, "inactive vault jobId must return false");

    const vaultEntries = [
        { isDir: false, name: "a.txt", path: "src/a.txt" },
        { isDir: false, name: "b.txt", path: "src/b.txt" },
    ];
    const copyPromise = vaultAdapter.copyEntries(vaultEntries, "dest", {
        conflictPolicy: "fail",
        jobId: "vault-copy-1",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(await vaultAdapter.cancelJob("vault-copy-1"), true, "active vault copy jobId must return true");
    releaseFirstCopy();
    await assert.rejects(
        () => copyPromise,
        (err) => err?.code === "system_fs_job_cancelled",
        "cancelled vault copy must reject with system_fs_job_cancelled before starting remaining files"
    );
    assert.equal(copiedFiles.length, 1, "vault copy must not copy second file after cancelJob");
    assert.equal(await vaultAdapter.cancelJob("vault-copy-1"), false, "finished vault jobId must be unregistered");

    const deletePromise = vaultAdapter.deletePermanently(vaultEntries, { jobId: "vault-del-1" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(await vaultAdapter.cancelJob("vault-del-1"), true, "active vault delete jobId must return true");
    releaseFirstDelete();
    await assert.rejects(
        () => deletePromise,
        (err) => err?.code === "system_fs_job_cancelled",
        "cancelled vault delete must reject with system_fs_job_cancelled before deleting second file"
    );
    assert.equal(deletedFiles.length, 1, "vault delete must stop before second entry after cancelJob");

    // 2. Desktop System-FS Vault-bridge transfer cancels cooperatively via adapter.cancelJob(jobId).
    const bridgeMoved = [];
    const hostCancelIds = [];
    let releaseFirstBridgeMove = null;
    const bridgeHarness = createMockPluginContext({
        files: [
            { documentId: null, fileName: "one.md", isNom: false, relativePath: "src/one.md", sizeBytes: 5 },
            { documentId: null, fileName: "two.md", isNom: false, relativePath: "src/two.md", sizeBytes: 5 },
        ],
        folders: ["src", "dest"],
        vaultPath: "/home/stefan/Vault",
        systemFs: {
            async cancelJob(jobId) {
                hostCancelIds.push(jobId);
                return false;
            },
            getCapabilities() {
                return {
                    canChmod: false,
                    canCompress: true,
                    canOpenTerminal: false,
                    canOpenWith: false,
                    canRead: true,
                    canRecents: false,
                    canTrash: true,
                    canWatch: false,
                    canWrite: true,
                    pathSeparator: "/",
                    platform: "linux",
                };
            },
            async listDirectory(dirPath) {
                return { entries: [], parentPath: "/home/stefan/Vault", path: dirPath, truncated: false };
            },
            async listPlaces() {
                return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
            },
            async moveEntries() {
                return [];
            },
        },
    });
    bridgeHarness.context.files.moveVaultFile = async (oldRel, newRel) => {
        bridgeMoved.push({ newRel, oldRel });
        if (oldRel === "src/one.md") {
            await new Promise((resolve) => {
                releaseFirstBridgeMove = resolve;
            });
        }
    };
    const bridgeAdapter = createFsAdapter(bridgeHarness.context);
    const bridgeMovePromise = bridgeAdapter.moveEntries(
        [
            { isDir: false, name: "one.md", path: "/home/stefan/Vault/src/one.md" },
            { isDir: false, name: "two.md", path: "/home/stefan/Vault/src/two.md" },
        ],
        "/home/stefan/Vault/dest",
        { conflictPolicy: "fail", jobId: "bridge-move-1" }
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(await bridgeAdapter.cancelJob("bridge-move-1"), true, "cancelJob must match active bridged job");
    assert.deepEqual(hostCancelIds, ["bridge-move-1"], "cancelJob must also forward to host systemFs.cancelJob");
    releaseFirstBridgeMove();
    const partialBridgeResult = await bridgeMovePromise;
    assert.equal(
        partialBridgeResult.succeeded.length,
        1,
        "mid-loop cancellation must preserve already-moved records instead of discarding them"
    );
    assert.equal(partialBridgeResult.succeeded[0].sourcePath, "/home/stefan/Vault/src/one.md");
    assert.equal(partialBridgeResult.failed.length, 1);
    assert.equal(partialBridgeResult.failed[0].sourcePath, "/home/stefan/Vault/src/two.md");
    assert.equal(partialBridgeResult.failed[0].errorCode, "system_fs_job_cancelled");
    assert.equal(bridgeMoved.length, 1, "bridged move must stop after cancelled first item");
});

test("fs_adapter forwards validated, bounded siblings on shell.openVaultFile and shell.openSystemFile", async () => {
    // 1. Vault fallback adapter validates, deduplicates, and bounds siblings around entry.path.
    const vaultOpenCalls = [];
    const vaultHarness = createMockPluginContext({
        files: [
            { documentId: null, fileName: "z.png", isNom: false, mimeType: "image/png", relativePath: "photos/z.png", sizeBytes: 120 },
            { documentId: null, fileName: "a.webp", isNom: false, mimeType: "image/webp", relativePath: "photos/a.webp", sizeBytes: 80 },
            { documentId: null, fileName: "m.jpg", isNom: false, mimeType: "image/jpeg", relativePath: "archive/m.jpg", sizeBytes: 240 },
        ],
        folders: ["photos", "archive"],
    });
    vaultHarness.context.shell.openVaultFile = async (relativePath, openOptions) => {
        vaultOpenCalls.push({ openOptions, relativePath });
        return true;
    };
    const vaultAdapter = createFsAdapter(vaultHarness.context);
    await vaultAdapter.openEntry(
        { documentId: null, isDir: false, mimeType: "image/png", name: "z.png", path: "photos/z.png" },
        null,
        {
            siblings: [
                "archive/m.jpg",
                "../escape.png",
                ".stratomicon/secret.png",
                "/abs/bad.png",
                "photos/z.png",
                "photos/z.png",
                "photos/a.webp",
                "bad\\slash.png",
            ],
        }
    );
    assert.deepEqual(vaultOpenCalls, [
        {
            openOptions: {
                mimeType: "image/png",
                siblings: ["archive/m.jpg", "photos/z.png", "photos/a.webp"],
            },
            relativePath: "photos/z.png",
        },
    ]);

    // Vault adapter omits siblings when opened entry.path is missing from options.siblings.
    await vaultAdapter.openEntry(
        { documentId: null, isDir: false, mimeType: "", name: "z.png", path: "photos/z.png" },
        null,
        { siblings: ["archive/m.jpg", "photos/a.webp"] }
    );
    assert.deepEqual(vaultOpenCalls[1], {
        openOptions: undefined,
        relativePath: "photos/z.png",
    });

    // Vault adapter centers large sibling lists (> 4096 entries) around the opened entry within RPC bounds.
    const hugeVaultSiblings = Array.from({ length: 5000 }, (_, index) => `gallery/img-${index}.png`);
    await vaultAdapter.openEntry(
        { documentId: null, isDir: false, mimeType: "image/png", name: "img-4500.png", path: "gallery/img-4500.png" },
        null,
        { siblings: hugeVaultSiblings }
    );
    const boundedVaultSiblings = vaultOpenCalls[2].openOptions?.siblings;
    assert.ok(Array.isArray(boundedVaultSiblings), "bounded vault siblings must be an array");
    assert.equal(boundedVaultSiblings.length, 4096, "siblings list must be capped at 4096 items");
    assert.ok(boundedVaultSiblings.includes("gallery/img-4500.png"), "centered window must include opened entry");
    assert.equal(boundedVaultSiblings[0], "gallery/img-904.png", "centered window near end must preserve trailing neighbors");
    assert.equal(boundedVaultSiblings[boundedVaultSiblings.length - 1], "gallery/img-4999.png");

    // 2. Desktop System-FS adapter forwards validated absolute siblings on shell.openSystemFile,
    // projects in-vault opens to vault-relative siblings without extra getVaultSnapshot RPCs,
    // and excludes in-vault entries from out-of-vault opens.
    const openedSystemFiles = [];
    const openedLegacyVaultFiles = [];
    const launchedApps = [];
    let snapshotCalls = 0;

    const createDesktopContext = ({ includeOpenSystemFile = true, separator = "/" } = {}) => {
        const homePath = separator === "\\" ? "C:\\Users\\Stefan" : "/home/stefan";
        const vaultPath = separator === "\\" ? "C:\\Users\\Stefan\\Vault" : "/home/stefan/Vault";
        const systemFs = {
            async getCapabilities() {
                return {
                    canChmod: false,
                    canCompress: false,
                    canOpenTerminal: false,
                    canOpenWith: true,
                    canRead: true,
                    canRecents: true,
                    canTrash: false,
                    canWatch: false,
                    canWrite: false,
                    pathSeparator: separator,
                    platform: separator === "\\" ? "windows" : "linux",
                };
            },
            async listDirectory() {
                return { entries: [], parentPath: null, path: homePath, truncated: false };
            },
            async listPlaces() {
                return [{ icon: "home", id: "home", kind: "home", label: "Home", path: homePath }];
            },
            async openWithApp(entryPath, appId) {
                launchedApps.push({ appId, entryPath });
            },
        };
        const shell = {
            async getPlatformCapabilities() {
                return { externalOpenSupported: true, os: separator === "\\" ? "windows" : "linux" };
            },
            async getVaultSnapshot() {
                snapshotCalls += 1;
                return { fileCount: 2, vaultName: "Vault", vaultPath };
            },
            async openVaultFile(relativePath, openOptions) {
                openedLegacyVaultFiles.push({ openOptions, relativePath });
                return true;
            },
        };
        if (includeOpenSystemFile) {
            shell.openSystemFile = async (absolutePath, openOptions) => {
                openedSystemFiles.push({ absolutePath, openOptions });
                return true;
            };
        }
        return { shell, systemFs, transport: { kind: "plugin-bridge/1" }, vaultPath };
    };

    const sysCtx = createDesktopContext({ includeOpenSystemFile: true });
    const sysAdapter = createFsAdapter(sysCtx);
    await sysAdapter.getCapabilities();
    const snapshotsBefore = snapshotCalls;

    // 2a. Out-of-vault open expands ~, strips unsafe/in-vault entries, deduplicates, and preserves order.
    await sysAdapter.openEntry(
        { isDir: false, isSymlink: false, mimeType: "image/webp", name: "second.webp", path: "/home/stefan/Pictures/second.webp" },
        null,
        {
            activeVaultPath: "/home/stefan/Vault",
            siblings: [
                "~/Pictures/first.png",
                "/home/stefan/Vault/photos/inside.png",
                "/home/stefan/Pictures/../escape.png",
                "/home/stefan/Pictures/second.webp",
                "/home/stefan/Pictures/second.webp",
                "/home/stefan/Downloads/third.jpg",
            ],
        }
    );
    assert.equal(snapshotCalls, snapshotsBefore, "openSystemFile path must not call getVaultSnapshot");
    assert.deepEqual(openedSystemFiles[0], {
        absolutePath: "/home/stefan/Pictures/second.webp",
        openOptions: {
            mimeType: "image/webp",
            siblings: [
                "/home/stefan/Pictures/first.png",
                "/home/stefan/Pictures/second.webp",
                "/home/stefan/Downloads/third.jpg",
            ],
        },
    });

    // 2b. In-vault System-FS open with activeVaultPath projects siblings to vault-relative paths
    // (dropping out-of-vault, dotfile, and .stratomicon entries) without calling getVaultSnapshot.
    await sysAdapter.openEntry(
        { isDir: false, isSymlink: false, mimeType: "image/png", name: "b.png", path: "/home/stefan/Vault/photos/b.png" },
        null,
        {
            activeVaultPath: "/home/stefan/Vault",
            siblings: [
                "/home/stefan/Pictures/outside.png",
                "/home/stefan/Vault/photos/z.jpg",
                "/home/stefan/Vault/.hidden/secret.png",
                "/home/stefan/Vault/.stratomicon/cover.png",
                "/home/stefan/Vault/photos/b.png",
                "/home/stefan/Vault/photos/a.webp",
            ],
        }
    );
    assert.equal(snapshotCalls, snapshotsBefore, "in-vault openSystemFile must use synchronous activeVaultPath");
    assert.deepEqual(openedSystemFiles[1], {
        absolutePath: "/home/stefan/Vault/photos/b.png",
        openOptions: {
            mimeType: "image/png",
            siblings: ["photos/z.jpg", "photos/b.png", "photos/a.webp"],
        },
    });

    // 2c. Explicit appId, openExternally, and symlinks skip File handling and siblings.
    await sysAdapter.openEntry(
        { isDir: false, isSymlink: false, mimeType: "image/png", name: "b.png", path: "/home/stefan/Vault/photos/b.png" },
        "gimp.desktop",
        { activeVaultPath: "/home/stefan/Vault", siblings: ["/home/stefan/Vault/photos/b.png"] }
    );
    await sysAdapter.openEntry(
        { isDir: false, isSymlink: true, mimeType: "image/png", name: "link.png", path: "/home/stefan/Pictures/link.png" },
        null,
        { activeVaultPath: "/home/stefan/Vault", siblings: ["/home/stefan/Pictures/link.png"] }
    );
    assert.equal(openedSystemFiles.length, 2);
    assert.equal(launchedApps.length, 2);

    // 2d. UTF-8 byte budget caps long system paths strictly within 524,288 bytes while keeping opened path.
    const longDir = `/home/stefan/${"a".repeat(200)}/${"b".repeat(200)}`;
    const longSiblings = Array.from({ length: 1800 }, (_, index) => `${longDir}/photo-${index}.png`);
    const targetLongPath = `${longDir}/photo-900.png`;
    await sysAdapter.openEntry(
        { isDir: false, isSymlink: false, mimeType: "image/png", name: "photo-900.png", path: targetLongPath },
        null,
        { siblings: longSiblings }
    );
    const boundedLongSiblings = openedSystemFiles[2].openOptions?.siblings;
    assert.ok(Array.isArray(boundedLongSiblings));
    assert.ok(boundedLongSiblings.length < longSiblings.length, "byte-bounded list must trim oversized sibling arrays");
    assert.ok(boundedLongSiblings.includes(targetLongPath), "byte-bounded window must keep opened entry");
    const totalUtf8Bytes = boundedLongSiblings.reduce((sum, item) => sum + Buffer.byteLength(item, "utf8") + 2, 0);
    assert.ok(totalUtf8Bytes <= 524_288, `siblings UTF-8 payload (${totalUtf8Bytes}) must stay <= 524,288 bytes`);

    // 2e. Windows case-insensitive paths deduplicate and match target cleanly.
    const winCtx = createDesktopContext({ includeOpenSystemFile: true, separator: "\\" });
    const winAdapter = createFsAdapter(winCtx);
    await winAdapter.getCapabilities();
    await winAdapter.openEntry(
        { isDir: false, isSymlink: false, mimeType: "image/jpeg", name: "Pic.JPG", path: "C:\\Users\\Stefan\\Pictures\\Pic.JPG" },
        null,
        {
            activeVaultPath: "C:\\Users\\Stefan\\Vault",
            siblings: [
                "c:\\users\\stefan\\vault\\inside.jpg",
                "C:\\Users\\Stefan\\Pictures\\First.png",
                "C:\\Users\\Stefan\\Pictures\\Pic.JPG",
                "c:/users/stefan/pictures/pic.jpg",
            ],
        }
    );
    assert.deepEqual(openedSystemFiles[3], {
        absolutePath: "C:\\Users\\Stefan\\Pictures\\Pic.JPG",
        openOptions: {
            mimeType: "image/jpeg",
            siblings: [
                "C:\\Users\\Stefan\\Pictures\\First.png",
                "C:\\Users\\Stefan\\Pictures\\Pic.JPG",
            ],
        },
    });

    // 2f. Legacy host without shell.openSystemFile projects siblings to vault-relative paths via getVaultSnapshot().
    const legacyCtx = createDesktopContext({ includeOpenSystemFile: false });
    const legacyAdapter = createFsAdapter(legacyCtx);
    await legacyAdapter.getCapabilities();
    await legacyAdapter.openEntry(
        { isDir: false, isSymlink: false, mimeType: "image/webp", name: "hero.webp", path: "/home/stefan/Vault/images/hero.webp" },
        null,
        {
            siblings: [
                "/home/stefan/Pictures/ext.webp",
                "/home/stefan/Vault/images/beta.png",
                "/home/stefan/Vault/images/hero.webp",
                "/home/stefan/Vault/.hidden/skip.png",
            ],
        }
    );
    assert.deepEqual(openedLegacyVaultFiles, [
        {
            openOptions: {
                mimeType: "image/webp",
                siblings: ["images/beta.png", "images/hero.webp"],
            },
            relativePath: "images/hero.webp",
        },
    ]);

    // 2g. Codec helpers handle null options, Windows in-vault case deduplication, control-char MIME sanitization,
    // and raw sibling scan caps (> 20,000 entries).
    assert.deepEqual(
        normalizeSystemOpenSiblings(["/tmp/a.png", "/tmp/b.png"], "/tmp/b.png", null),
        ["/tmp/a.png", "/tmp/b.png"]
    );
    assert.deepEqual(
        projectSystemOpenSiblingsToVault(
            [
                "C:\\Users\\Stefan\\Vault\\Photos\\Alpha.PNG",
                "c:/users/stefan/vault/photos/alpha.png",
                "C:\\Users\\Stefan\\Vault\\Photos\\Beta.PNG",
            ],
            "Photos/Alpha.PNG",
            "C:\\Users\\Stefan\\Vault",
            "C:\\Users\\Stefan",
            "\\"
        ),
        ["Photos/Alpha.PNG", "Photos/Beta.PNG"]
    );
    const oversizedRawSiblings = Array.from({ length: 20_050 }, (_, index) => `/tmp/img-${index}.png`);
    assert.equal(
        normalizeSystemOpenSiblings(oversizedRawSiblings, "/tmp/img-20040.png", null),
        null,
        "entries past MAX_RAW_OPEN_SIBLINGS scan cap must not cause unbounded iteration"
    );
    await vaultAdapter.openEntry(
        { documentId: null, isDir: false, mimeType: "image/\x00webp\u202E", name: "z.png", path: "photos/z.png" },
        null,
        { siblings: ["photos/z.png"] }
    );
    assert.deepEqual(vaultOpenCalls[vaultOpenCalls.length - 1], {
        openOptions: { mimeType: "image/webp", siblings: ["photos/z.png"] },
        relativePath: "photos/z.png",
    });
});

test("Vault adapter displays XMP sidecar files (isSidecar: true) normally when includeHidden is false", async () => {
    const adapter = createFsAdapter({
        shell: {
            async getPlatformCapabilities() {
                return { externalOpenSupported: false, os: "linux" };
            },
            async getVaultSnapshot() {
                return { fileCount: 3, vaultName: "Vault", vaultPath: "/tmp/vault" };
            },
        },
        transport: {
            async listFolders() {
                return ["photos"];
            },
            async listVaultFiles() {
                return [
                    { fileName: "sunset.jpg", isHidden: false, isNom: false, isSidecar: false, relativePath: "photos/sunset.jpg", sizeBytes: 4096 },
                    { fileName: "sunset.jpg.xmp", isHidden: false, isNom: false, isSidecar: true, relativePath: "photos/sunset.jpg.xmp", sizeBytes: 512 },
                    { fileName: ".hidden.xmp", isHidden: true, isNom: false, isSidecar: true, relativePath: "photos/.hidden.xmp", sizeBytes: 128 },
                ];
            },
        },
    });
    const listing = await adapter.listDirectory("photos", { includeHidden: false });
    assert.deepEqual(
        listing.entries.map((entry) => ({ isHidden: entry.isHidden, name: entry.name })),
        [
            { isHidden: false, name: "sunset.jpg" },
            { isHidden: false, name: "sunset.jpg.xmp" },
        ],
        "non-dot XMP sidecars marked isSidecar: true must remain visible normally in Files"
    );
});

test("Wave 1B bridge hardening: POSIX case-sensitivity, pre-delete bounds & oversized fallback, truncated statPath probing, fail-closed errors, and partial cancellation", async () => {
    // 1. Linux/POSIX vault bridge does not treat Docs/note.md -> docs/ as a no-op and does not delete readme.md when overwriting Readme.md.
    const movedFiles = [];
    const deletedFiles = [];
    const copiedViaSystem = [];
    const systemCopyOptions = [];
    const systemMoveOptions = [];
    const diskMap = new Map([
        ["/home/stefan/Vault/Docs/note.md", { isDir: false, isSymlink: false, name: "note.md", path: "/home/stefan/Vault/Docs/note.md", sizeBytes: 12 }],
        ["/home/stefan/Vault/Docs/Readme.md", { isDir: false, isSymlink: false, name: "Readme.md", path: "/home/stefan/Vault/Docs/Readme.md", sizeBytes: 18 }],
        ["/home/stefan/Vault/docs/readme.md", { isDir: false, isSymlink: false, name: "readme.md", path: "/home/stefan/Vault/docs/readme.md", sizeBytes: 20 }],
        ["/home/stefan/Vault/docs/huge.bin", { isDir: false, isSymlink: false, name: "huge.bin", path: "/home/stefan/Vault/docs/huge.bin", sizeBytes: 40 * 1024 * 1024 }],
        ["/home/stefan/Vault/dest/huge.bin", { isDir: false, isSymlink: false, name: "huge.bin", path: "/home/stefan/Vault/dest/huge.bin", sizeBytes: 10 }],
        ["/home/stefan/Vault/dest/keep.txt", { isDir: false, isSymlink: false, name: "keep.txt", path: "/home/stefan/Vault/dest/keep.txt", sizeBytes: 10 }],
        ["/home/stefan/Vault/trunc/a.txt", { isDir: false, isSymlink: false, name: "a.txt", path: "/home/stefan/Vault/trunc/a.txt", sizeBytes: 4 }],
        ["/home/stefan/Vault/trunc/a copy.txt", { isDir: false, isSymlink: false, name: "a copy.txt", path: "/home/stefan/Vault/trunc/a copy.txt", sizeBytes: 4 }],
    ]);
    let listDirMode = "normal";

    const systemFs = {
        async copyEntries(sourcePaths, targetDir, options) {
            copiedViaSystem.push({ sourcePaths, targetDir });
            systemCopyOptions.push(options);
            return sourcePaths.map((sourcePath) => ({
                destinationPath: `${targetDir}/${sourcePath.split("/").pop()}`,
                errorCode: null,
                sourcePath,
                status: "ok",
            }));
        },
        async getCapabilities() {
            return {
                canChmod: false,
                canCompress: false,
                canOpenTerminal: false,
                canOpenWith: false,
                canRead: true,
                canRecents: false,
                canTrash: false,
                canWatch: false,
                canWrite: true,
                pathSeparator: "/",
                platform: "linux",
            };
        },
        async listDirectory(dirPath) {
            if (listDirMode === "permission_denied") {
                throw Object.assign(new Error("Access denied"), { code: "permission_denied" });
            }
            if (listDirMode === "plugin_disabled") {
                throw Object.assign(new Error("Plugin disabled"), { code: "plugin_disabled" });
            }
            if (listDirMode === "truncated") {
                return { entries: [], parentPath: "/home/stefan/Vault", path: dirPath, truncated: true };
            }
            const entries = [];
            for (const [entryPath, info] of diskMap) {
                const slash = entryPath.lastIndexOf("/");
                if (entryPath.slice(0, slash) === dirPath) {
                    entries.push(info);
                }
            }
            return { entries, parentPath: "/home/stefan/Vault", path: dirPath, truncated: false };
        },
        async listPlaces() {
            return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
        },
        async moveEntries(sourcePaths, targetDir, options) {
            systemMoveOptions.push(options);
            return sourcePaths.map((sourcePath) => ({
                destinationPath: `${targetDir}/${sourcePath.split("/").pop()}`,
                errorCode: null,
                sourcePath,
                status: "ok",
            }));
        },
        async statPath(entryPath) {
            return diskMap.get(entryPath) ?? null;
        },
    };

    const harness = createMockPluginContext({
        enableVaultFilesV3: true,
        systemFs,
        vaultPath: "/home/stefan/Vault",
    });
    harness.context.files.moveVaultFile = async (oldRel, newRel) => {
        movedFiles.push({ newRel, oldRel });
    };
    harness.context.files.deleteVaultFile = async (rel) => {
        deletedFiles.push(rel);
    };
    harness.context.files.copyVaultFile = async () => {};

    const adapter = createFsAdapter(harness.context);
    await adapter.getCapabilities();

    // 1a. Linux Docs/note.md -> docs/ executes move instead of no-op isSameRel.
    const posixMove = await adapter.moveEntries(
        [{ isDir: false, isSymlink: false, name: "note.md", path: "/home/stefan/Vault/Docs/note.md" }],
        "/home/stefan/Vault/docs"
    );
    assert.equal(posixMove.succeeded.length, 1);
    assert.deepEqual(movedFiles, [{ newRel: "docs/note.md", oldRel: "Docs/note.md" }]);

    // 1b. Linux overwriting Readme.md when only readme.md exists does NOT delete readme.md.
    const posixCaseOverwrite = await adapter.copyEntries(
        [{ isDir: false, isSymlink: false, name: "Readme.md", path: "/home/stefan/Vault/Docs/Readme.md" }],
        "/home/stefan/Vault/docs",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(posixCaseOverwrite.succeeded.length, 1);
    assert.deepEqual(deletedFiles, [], "Linux overwrite of Readme.md must not delete readme.md");

    // 2. Oversized (> 32 MiB) non-.nom file falls back cleanly to systemFs.copyEntries BEFORE deleting target (even with stale sizeBytes: 0).
    const oversizedCopy = await adapter.copyEntries(
        [{ isDir: false, isSymlink: false, name: "huge.bin", path: "/home/stefan/Vault/docs/huge.bin", sizeBytes: 0 }],
        "/home/stefan/Vault/dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(oversizedCopy.succeeded.length, 1);
    assert.deepEqual(deletedFiles, [], "oversized non-.nom copy must not delete target before falling back");
    assert.equal(copiedViaSystem.length, 1, "oversized non-.nom copy must fall back to systemFs.copyEntries");

    // 2b. Missing source on overwrite must fail BEFORE deleting existing destination.
    const missingSrcOverwrite = await adapter.copyEntries(
        [{ isDir: false, isSymlink: false, name: "keep.txt", path: "/home/stefan/Vault/docs/missing.txt", sizeBytes: 5 }],
        "/home/stefan/Vault/dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(missingSrcOverwrite.failed.length, 1);
    assert.equal(missingSrcOverwrite.failed[0].errorCode, "not_found");
    assert.deepEqual(deletedFiles, [], "missing source on overwrite must not delete existing destination");

    // 2c. Overlong destRel (> 256 bytes) fails isSafeVaultRelativePath BEFORE calling deleteVaultDestination.
    const longDir = `/home/stefan/Vault/${"d".repeat(120)}/${"e".repeat(120)}`;
    const longExistingPath = `${longDir}/short.txt`;
    diskMap.set(longExistingPath, { isDir: false, isSymlink: false, name: "short.txt", path: longExistingPath, sizeBytes: 4 });
    const longDestOverwrite = await adapter.copyEntries(
        [{ isDir: false, isSymlink: false, name: "a".repeat(25) + ".txt", path: "/home/stefan/Vault/Docs/note.md", sizeBytes: 12 }],
        longDir,
        { conflictPolicy: "overwrite" }
    );
    assert.equal(longDestOverwrite.failed.length, 1);
    assert.equal(longDestOverwrite.failed[0].errorCode, "invalid_path");
    assert.deepEqual(deletedFiles, [], "overlong destRel must fail before deleting existing destination");

    // 3. loadTargetSiblingIndex rethrows permission_denied and plugin_disabled fail-closed.
    listDirMode = "permission_denied";
    await assert.rejects(
        () => adapter.copyEntries(
            [{ isDir: false, isSymlink: false, name: "note.md", path: "/home/stefan/Vault/Docs/note.md" }],
            "/home/stefan/Vault/dest"
        ),
        (err) => err?.code === "permission_denied"
    );
    listDirMode = "plugin_disabled";
    await assert.rejects(
        () => adapter.copyEntries(
            [{ isDir: false, isSymlink: false, name: "note.md", path: "/home/stefan/Vault/Docs/note.md" }],
            "/home/stefan/Vault/dest"
        ),
        (err) => err?.code === "plugin_disabled"
    );

    // 4. Truncated listDirectory probes target collisions via statPath and retries buildUniqueCopyName for rename.
    listDirMode = "truncated";
    const truncatedFail = await adapter.copyEntries(
        [{ isDir: false, isSymlink: false, name: "a.txt", path: "/home/stefan/Vault/Docs/note.md" }],
        "/home/stefan/Vault/trunc",
        { conflictPolicy: "fail" }
    );
    assert.equal(truncatedFail.failed.length, 1);
    assert.equal(truncatedFail.failed[0].errorCode, "system_fs_conflict");

    const truncatedRename = await adapter.copyEntries(
        [{ isDir: false, isSymlink: false, name: "a.txt", path: "/home/stefan/Vault/Docs/note.md" }],
        "/home/stefan/Vault/trunc",
        { conflictPolicy: "rename" }
    );
    assert.equal(truncatedRename.succeeded.length, 1);
    assert.equal(
        truncatedRename.succeeded[0].destinationPath,
        "/home/stefan/Vault/trunc/a copy 2.txt",
        "truncated sibling listing must probe via statPath and skip colliding 'a copy.txt'"
    );
    listDirMode = "normal";

    // 5. Vault-to-external move with mixed vault + external sources does NOT reuse completed jobId on secondary moveEntries RPC.
    systemCopyOptions.length = 0;
    systemMoveOptions.length = 0;
    const mixedExternalMove = await adapter.moveEntries(
        [
            { isDir: false, isSymlink: false, name: "note.md", path: "/home/stefan/Vault/Docs/note.md" },
            { isDir: false, isSymlink: false, name: "ext.txt", path: "/home/stefan/External/ext.txt" },
        ],
        "/home/stefan/Downloads",
        { conflictPolicy: "rename", jobId: "move-job-99" }
    );
    assert.equal(mixedExternalMove.succeeded.length, 2);
    assert.equal(systemCopyOptions[0]?.jobId, "move-job-99", "primary copyEntries RPC receives original jobId");
    assert.equal(
        "jobId" in (systemMoveOptions[0] ?? {}),
        false,
        "secondary sequential moveEntries RPC must not reuse completed host jobId"
    );
    assert.equal(systemMoveOptions[0]?.conflictPolicy, "rename");

    // 6. Mid-loop post-copy cancellation in runVaultToExternalMove preserves already-moved outcomes and emits cancelled for remaining.
    let releaseFirstExtDelete = null;
    const partialExtHarness = createMockPluginContext({
        enableVaultFilesV3: true,
        systemFs: {
            async cancelJob() {
                return false;
            },
            async copyEntries(sourcePaths, targetDir) {
                return sourcePaths.map((sourcePath) => ({
                    destinationPath: `${targetDir}/${sourcePath.split("/").pop()}`,
                    errorCode: null,
                    sourcePath,
                    status: "ok",
                }));
            },
            async getCapabilities() {
                return { canRead: true, canWrite: true, pathSeparator: "/", platform: "linux" };
            },
            async listDirectory(dirPath) {
                return { entries: [], parentPath: "/", path: dirPath, truncated: false };
            },
            async listPlaces() {
                return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
            },
            async moveEntries() {
                return [];
            },
        },
        vaultPath: "/home/stefan/Vault",
    });
    partialExtHarness.context.files.deleteVaultFile = async (rel) => {
        if (rel === "docs/a.md") {
            await new Promise((resolve) => {
                releaseFirstExtDelete = resolve;
            });
        }
    };
    const partialExtAdapter = createFsAdapter(partialExtHarness.context);
    const extMovePromise = partialExtAdapter.moveEntries(
        [
            { isDir: false, isSymlink: false, name: "a.md", path: "/home/stefan/Vault/docs/a.md" },
            { isDir: false, isSymlink: false, name: "b.md", path: "/home/stefan/Vault/docs/b.md" },
            { isDir: false, isSymlink: false, name: "c.txt", path: "/home/stefan/External/c.txt" },
        ],
        "/home/stefan/Downloads",
        { jobId: "ext-move-cancel-1" }
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    await partialExtAdapter.cancelJob("ext-move-cancel-1");
    releaseFirstExtDelete();
    const extPartialResult = await extMovePromise;
    assert.equal(extPartialResult.succeeded.length, 1, "already-deleted first moved item must be preserved in succeeded");
    assert.equal(extPartialResult.succeeded[0].sourcePath, "/home/stefan/Vault/docs/a.md");
    assert.equal(extPartialResult.failed.length, 2, "remaining vault + external items must report cancelled outcomes");
    assert.equal(extPartialResult.failed[0].errorCode, "system_fs_job_cancelled");
    assert.equal(extPartialResult.failed[1].errorCode, "system_fs_job_cancelled");

    // 7. Missing fallbackFn in runInVaultTargetTransfer emits capability_unavailable instead of silently dropping entries.
    const { tryRunSystemVaultBridgedTransfer } = await import("../ui/adapters/fs_adapter_vault_bridge.js");
    const missingFallbackInVault = await tryRunSystemVaultBridgedTransfer({
        entries: [
            { isDir: false, isSymlink: false, name: "note.md", path: "/home/stefan/Vault/Docs/note.md" },
            { isDir: false, isSymlink: false, name: "ext.txt", path: "/home/stefan/External/ext.txt" },
        ],
        filesApi: harness.context.files,
        mode: "copy",
        options: {},
        separator: "/",
        shell: harness.context.shell,
        systemFs: {
            async listDirectory(dirPath) {
                return { entries: [], parentPath: "/", path: dirPath, truncated: false };
            },
        },
        targetDir: "/home/stefan/Vault/dest",
    });
    assert.equal(missingFallbackInVault?.succeeded.length, 1);
    assert.equal(missingFallbackInVault?.failed.length, 1);
    assert.equal(missingFallbackInVault?.failed[0].errorCode, "capability_unavailable");
    assert.equal(missingFallbackInVault?.failed[0].sourcePath, "/home/stefan/External/ext.txt");

    // 7b. Missing systemFs.moveEntries for otherSources in runVaultToExternalMove emits capability_unavailable.
    const missingMoveOther = await tryRunSystemVaultBridgedTransfer({
        entries: [
            { isDir: false, isSymlink: false, name: "note.md", path: "/home/stefan/Vault/Docs/note.md" },
            { isDir: false, isSymlink: false, name: "ext.txt", path: "/home/stefan/External/ext.txt" },
        ],
        filesApi: harness.context.files,
        mode: "move",
        options: {},
        separator: "/",
        shell: harness.context.shell,
        systemFs: {
            async copyEntries(sourcePaths, targetDir) {
                return sourcePaths.map((sourcePath) => ({
                    destinationPath: `${targetDir}/${sourcePath.split("/").pop()}`,
                    errorCode: null,
                    sourcePath,
                    status: "ok",
                }));
            },
        },
        targetDir: "/home/stefan/Downloads",
    });
    assert.equal(missingMoveOther?.succeeded.length, 1);
    assert.equal(missingMoveOther?.failed.length, 1);
    assert.equal(missingMoveOther?.failed[0].errorCode, "capability_unavailable");
    assert.equal(missingMoveOther?.failed[0].sourcePath, "/home/stefan/External/ext.txt");
});

test("Wave 1B capabilities, loadRawVaultSnapshot fail-closed, and warm places cache", async () => {
    const { buildSystemCapabilities, resolvePlaceIconName } = await import("../ui/adapters/fs_adapter_capabilities.js");
    const { loadRawVaultSnapshot } = await import("../ui/adapters/fs_adapter_vault_projection.js");

    // 1. resolvePlaceIconName lives in fs_adapter_capabilities.js.
    assert.equal(resolvePlaceIconName("Downloads"), "download");
    assert.equal(resolvePlaceIconName("Projects"), "folder");

    // 2. buildSystemCapabilities fails closed on canOpenSystemFile when rawCapabilities is null or canRead !== true,
    // falls back separator from platform when pathSeparator is omitted, and runs probes concurrently.
    let capsStarted = false;
    let placesStarted = false;
    let platformStarted = false;
    let sawConcurrentStart = false;
    let releaseProbes = null;
    const gate = new Promise((resolve) => {
        releaseProbes = resolve;
    });
    const concurrentPromise = buildSystemCapabilities(
        {
            async getCapabilities() {
                capsStarted = true;
                if (capsStarted && placesStarted && platformStarted) {
                    sawConcurrentStart = true;
                }
                await gate;
                return { canRead: true, canWrite: true, platform: "windows" };
            },
            async listPlaces() {
                placesStarted = true;
                if (capsStarted && placesStarted && platformStarted) {
                    sawConcurrentStart = true;
                }
                await gate;
                return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "C:\\Users\\Stefan" }];
            },
        },
        {
            async getPlatformCapabilities() {
                platformStarted = true;
                if (capsStarted && placesStarted && platformStarted) {
                    sawConcurrentStart = true;
                }
                await gate;
                return { os: "windows" };
            },
            async openSystemFile() {
                return true;
            },
        },
        ""
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseProbes();
    const resolvedWin = await concurrentPromise;
    assert.equal(sawConcurrentStart, true, "buildSystemCapabilities must launch all three probes concurrently");
    assert.equal(resolvedWin.separator, "\\", "Windows platform without pathSeparator must default to backslash");
    assert.equal(resolvedWin.capabilities.pathSeparator, "\\");
    assert.equal(resolvedWin.capabilities.canOpenSystemFile, true);
    assert.equal(resolvedWin.places?.length, 1);

    // Fail closed when getCapabilities() throws permission_denied or omits canRead.
    const deniedCaps = await buildSystemCapabilities(
        {
            async getCapabilities() {
                throw Object.assign(new Error("denied"), { code: "permission_denied" });
            },
            async listPlaces() {
                return [];
            },
        },
        {
            async getPlatformCapabilities() {
                return { os: "linux" };
            },
            async openSystemFile() {
                return true;
            },
        },
        ""
    );
    assert.equal(
        deniedCaps.capabilities.canOpenSystemFile,
        false,
        "canOpenSystemFile must fail closed when getCapabilities() fails"
    );

    const noReadCaps = await buildSystemCapabilities(
        {
            async getCapabilities() {
                return { canWrite: false, platform: "linux" };
            },
            async listPlaces() {
                return [];
            },
        },
        {
            async getPlatformCapabilities() {
                return { os: "linux" };
            },
            async openSystemFile() {
                return true;
            },
        },
        ""
    );
    assert.equal(
        noReadCaps.capabilities.canOpenSystemFile,
        false,
        "canOpenSystemFile must require rawCapabilities.canRead === true"
    );

    // 3. One-shot warm places cache in createSystemFsAdapter avoids duplicate mount scan on startup, then fetches fresh.
    let hostListPlacesCalls = 0;
    const warmAdapter = createFsAdapter({
        shell: {
            async getPlatformCapabilities() {
                return { os: "linux" };
            },
        },
        systemFs: {
            async getCapabilities() {
                return { canRead: true, pathSeparator: "/", platform: "linux" };
            },
            async listDirectory(dirPath) {
                return { entries: [], parentPath: "/", path: dirPath, truncated: false };
            },
            async listPlaces() {
                hostListPlacesCalls += 1;
                return [
                    { icon: "home", id: "home", kind: "home", label: `Home-${hostListPlacesCalls}`, path: "/home/stefan" },
                ];
            },
        },
    });
    await warmAdapter.getCapabilities();
    assert.equal(hostListPlacesCalls, 1);
    const startupPlaces = await warmAdapter.listPlaces();
    assert.equal(hostListPlacesCalls, 1, "first listPlaces() after getCapabilities() must consume warm places cache");
    assert.equal(startupPlaces[0].label, "Home-1");
    const freshPlaces = await warmAdapter.listPlaces();
    assert.equal(hostListPlacesCalls, 2, "subsequent listPlaces() must query fresh host places");
    assert.equal(freshPlaces[0].label, "Home-2");

    // 4. loadRawVaultSnapshot rethrows permission_denied/plugin_disabled fail-closed and rejects metadata-only snapshot fallback.
    await assert.rejects(
        () => loadRawVaultSnapshot(
            {
                async listFolders() {
                    return [];
                },
                async listVaultFiles() {
                    throw Object.assign(new Error("Permission denied"), { code: "permission_denied" });
                },
            },
            {
                async getVaultSnapshot() {
                    return { files: [{ fileName: "leak.nom", relativePath: "leak.nom" }], folders: [] };
                },
            }
        ),
        (err) => err?.code === "permission_denied"
    );
    await assert.rejects(
        () => loadRawVaultSnapshot(
            {
                async listFolders() {
                    return [];
                },
                async listVaultFiles() {
                    throw Object.assign(new Error("Plugin disabled"), { code: "plugin_disabled" });
                },
            },
            {
                async getVaultSnapshot() {
                    return { files: [], folders: [] };
                },
            }
        ),
        (err) => err?.code === "plugin_disabled"
    );
    // Transient error with metadata-only 0.5.0 snapshot (no files/folders arrays) must rethrow instead of returning empty vault.
    await assert.rejects(
        () => loadRawVaultSnapshot(
            {
                async listFolders() {
                    return [];
                },
                async listVaultFiles() {
                    throw new Error("transient RPC timeout");
                },
            },
            {
                async getVaultSnapshot() {
                    return { fileCount: 42, vaultName: "Work", vaultPath: "/vault/work" };
                },
            }
        ),
        /transient RPC timeout/
    );
    // Transient error WITH files/folders arrays in snapshot falls back cleanly.
    const fallbackSnap = await loadRawVaultSnapshot(
        {
            async listFolders() {
                return [];
            },
            async listVaultFiles() {
                throw new Error("transient");
            },
        },
        {
            async getVaultSnapshot() {
                return { files: [{ fileName: "ok.nom", relativePath: "ok.nom" }], folders: ["docs"] };
            },
        }
    );
    assert.equal(fallbackSnap.files.length, 1);
    assert.deepEqual(fallbackSnap.folders, ["docs"]);
});

test("Wave 1B vault_ops hardening: isSafeSingleSegment, Linux case-sensitivity, and pre-delete source validation", async () => {
    const deletedPaths = [];
    const movedFiles = [];
    const harness = createMockPluginContext({
        enableVaultFilesV3: true,
        files: [
            { documentId: null, fileName: "note.md", isNom: false, relativePath: "Docs/note.md", sizeBytes: 10 },
            { documentId: null, fileName: "huge.bin", isNom: false, relativePath: "src/huge.bin", sizeBytes: 40 * 1024 * 1024 },
            { documentId: null, fileName: "keep.bin", isNom: false, relativePath: "dest/keep.bin", sizeBytes: 12 },
            { documentId: null, fileName: "heavy.dat", isNom: false, relativePath: "bigdir/heavy.dat", sizeBytes: 300 * 1024 * 1024 },
        ],
        folders: ["Docs", "docs", "src", "dest", "bigdir", "dest/bigdir", "dest/missingdir"],
    });
    harness.context.files.deleteVaultFile = async (rel) => {
        deletedPaths.push(rel);
    };
    harness.context.files.deleteFolder = async (rel) => {
        deletedPaths.push(rel);
    };
    harness.context.files.moveVaultFile = async (oldRel, newRel) => {
        movedFiles.push({ newRel, oldRel });
    };
    const adapter = createFsAdapter(harness.context);

    // 1. Illegal Windows segment chars and reserved names rejected with invalid_path in copy, move, and delete.
    for (const badName of ["a<b.txt", "a>b.txt", "a|b.txt", "a?b.txt", "a*b.txt", 'a"b.txt', "CON", ".."]) {
        const res = await adapter.copyEntries(
            [{ isDir: false, name: badName, path: "Docs/note.md" }],
            "dest"
        );
        assert.equal(res.failed.length, 1, `copyEntries must reject bad segment ${badName}`);
        assert.equal(res.failed[0].errorCode, "invalid_path");

        await assert.rejects(
            () => adapter.deletePermanently([{ isDir: false, name: badName, path: "Docs/note.md" }]),
            (err) => err?.code === "invalid_path",
            `deletePermanently must reject bad segment ${badName}`
        );
    }

    // 2. Linux Vault move Docs/note.md -> docs/ executes cleanly instead of being treated as same-path no-op.
    const linuxMove = await adapter.moveEntries(
        [{ isDir: false, name: "note.md", path: "Docs/note.md" }],
        "docs"
    );
    assert.equal(linuxMove.succeeded.length, 1);
    assert.deepEqual(movedFiles, [{ newRel: "docs/note.md", oldRel: "Docs/note.md" }]);

    // 3. Pre-validate source existence, > 32 MiB native file copy, symlink, and > 256 MiB folder copy BEFORE deleting existing target.
    const missingCopy = await adapter.copyEntries(
        [{ isDir: false, name: "keep.bin", path: "src/does-not-exist.bin", sizeBytes: 5 }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(missingCopy.failed.length, 1);
    assert.equal(missingCopy.failed[0].errorCode, "not_found");
    assert.deepEqual(deletedPaths, [], "missing file source must not delete existing destination");

    const hugeFileCopy = await adapter.copyEntries(
        [{ isDir: false, name: "keep.bin", path: "src/huge.bin", sizeBytes: 40 * 1024 * 1024 }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(hugeFileCopy.failed.length, 1);
    assert.equal(hugeFileCopy.failed[0].errorCode, "file_too_large");
    assert.deepEqual(deletedPaths, [], "oversized file source must not delete existing destination");

    const symlinkFileCopy = await adapter.copyEntries(
        [{ isDir: false, isSymlink: true, name: "keep.bin", path: "Docs/note.md", sizeBytes: 10 }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(symlinkFileCopy.failed.length, 1);
    assert.equal(symlinkFileCopy.failed[0].errorCode, "invalid_path");
    assert.deepEqual(deletedPaths, [], "symlink source must not delete existing destination");

    const hugeFolderCopy = await adapter.copyEntries(
        [{ isDir: true, name: "bigdir", path: "bigdir" }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(hugeFolderCopy.failed.length, 1);
    assert.equal(hugeFolderCopy.failed[0].errorCode, "file_too_large");
    assert.deepEqual(deletedPaths, [], "oversized folder (> 256 MiB) must not delete existing destination");

    const missingFolderCopy = await adapter.copyEntries(
        [{ isDir: true, name: "missingdir", path: "no-such-folder" }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(missingFolderCopy.failed.length, 1);
    assert.equal(missingFolderCopy.failed[0].errorCode, "not_found");
    assert.deepEqual(deletedPaths, [], "missing source folder must not delete existing destination");
});

test("Wave 1B fs_adapter & system_codec hardening: File handling snapshot fallback, terminal legacy openVaultFile, trash validation, codec sanitization, and fast child path", async () => {
    const {
        normalizeOpenWithApps,
        normalizeSystemEntries,
        normalizeTransferOutcomes,
        normalizeTrashEntries,
    } = await import("../ui/adapters/fs_adapter_system_codec.js");
    const outcomeHelpers = await import("../ui/adapters/fs_adapter_outcome_helpers.js");

    // 1. Outcome helpers centralize JOB_CANCELLED_ERROR_CODE, sanitizeJobId, and normalizeConflictPolicy.
    assert.equal(outcomeHelpers.JOB_CANCELLED_ERROR_CODE, "system_fs_job_cancelled");
    assert.equal(outcomeHelpers.sanitizeJobId("  job\u202E-1\x00 "), "job-1");
    assert.equal(outcomeHelpers.sanitizeJobId(""), "");
    assert.equal(outcomeHelpers.normalizeConflictPolicy("rename"), "rename");
    assert.equal(outcomeHelpers.normalizeConflictPolicy("bogus"), "fail");
    assert.equal(outcomeHelpers.normalizeConflictPolicy("bogus", null), null);

    // 2. openSystemFile with omitted activeVaultPath + non-empty siblings falls back to shell.getVaultSnapshot().
    const openedSystem = [];
    const launchedApps = [];
    let snapshotCalls = 0;
    const sysOpenAdapter = createFsAdapter({
        shell: {
            async getPlatformCapabilities() {
                return { os: "linux" };
            },
            async getVaultSnapshot() {
                snapshotCalls += 1;
                return { vaultPath: "/home/stefan/Vault" };
            },
            async openSystemFile(absolutePath, openOptions) {
                openedSystem.push({ absolutePath, openOptions });
                return true;
            },
        },
        systemFs: {
            async getCapabilities() {
                return { canOpenWith: true, canRead: true, pathSeparator: "/", platform: "linux" };
            },
            async listDirectory(dirPath) {
                return { entries: [], parentPath: "/", path: dirPath, truncated: false };
            },
            async listPlaces() {
                return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
            },
            async openWithApp(entryPath, appId) {
                launchedApps.push({ appId, entryPath });
            },
            async restoreTrashEntries() {},
        },
    });
    await sysOpenAdapter.getCapabilities();
    await sysOpenAdapter.openEntry(
        { isDir: false, isSymlink: false, mimeType: "image/png", name: "a.png", path: "/home/stefan/Vault/photos/a.png" },
        null,
        { siblings: ["/home/stefan/Vault/photos/a.png", "/home/stefan/Vault/photos/b.png", "/home/stefan/Outside/x.png"] }
    );
    assert.equal(snapshotCalls, 1, "missing activeVaultPath with non-empty siblings must resolve via getVaultSnapshot");
    assert.deepEqual(openedSystem[0].openOptions?.siblings, ["photos/a.png", "photos/b.png"]);

    // 3. Legacy shell.openVaultFile returning false for matched in-vault .nom or aborted open is terminal (no openWithApp fallback).
    const legacyLaunched = [];
    const legacyOpenAdapter = createFsAdapter({
        shell: {
            async getPlatformCapabilities() {
                return { os: "linux" };
            },
            async getVaultSnapshot() {
                return { vaultPath: "/home/stefan/Vault" };
            },
            async openVaultFile() {
                return false;
            },
        },
        systemFs: {
            async getCapabilities() {
                return { canOpenWith: true, canRead: true, pathSeparator: "/", platform: "linux" };
            },
            async listDirectory(dirPath) {
                return { entries: [], parentPath: "/", path: dirPath, truncated: false };
            },
            async listPlaces() {
                return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
            },
            async openWithApp(entryPath, appId) {
                legacyLaunched.push({ appId, entryPath });
            },
        },
    });
    await legacyOpenAdapter.getCapabilities();
    await legacyOpenAdapter.openEntry(
        { extension: "nom", isDir: false, isNom: true, isSymlink: false, mimeType: "", name: "note.nom", path: "/home/stefan/Vault/note.nom" },
        null
    );
    assert.deepEqual(legacyLaunched, [], "legacy openVaultFile returning false must not launch raw .nom externally");

    // 4. restoreTrashEntries validates element types, non-empty strings, control/BiDi chars, and bounded count.
    await assert.rejects(() => sysOpenAdapter.restoreTrashEntries([""]), (err) => err?.code === "invalid_path");
    await assert.rejects(() => sysOpenAdapter.restoreTrashEntries(["   "]), (err) => err?.code === "invalid_path");
    await assert.rejects(() => sysOpenAdapter.restoreTrashEntries(["bad\x00id"]), (err) => err?.code === "invalid_path");
    await assert.rejects(() => sysOpenAdapter.restoreTrashEntries(["bad\u202Eid"]), (err) => err?.code === "invalid_path");
    await assert.rejects(() => sysOpenAdapter.restoreTrashEntries([/** @type {any} */ (42)]), (err) => err?.code === "invalid_path");
    const overBoundIds = Array.from({ length: 2001 }, (_, idx) => `trash-${idx}`);
    await assert.rejects(() => sysOpenAdapter.restoreTrashEntries(overBoundIds), (err) => err?.code === "invalid_path");

    // 5. Canonical coded errors on capability_unavailable and invalid_path in both adapters.
    await assert.rejects(
        () => sysOpenAdapter.createDirectory("/home/stefan", "../bad"),
        (err) => err?.code === "invalid_path"
    );
    await assert.rejects(
        () => sysOpenAdapter.emptyTrash(),
        (err) => err?.code === "capability_unavailable"
    );
    const minimalVaultAdapter = createFsAdapter({
        shell: { async getPlatformCapabilities() { return { os: "linux" }; } },
        transport: { async listFolders() { return []; }, async listVaultFiles() { return []; } },
    });
    await assert.rejects(
        () => minimalVaultAdapter.listDirectory("../escape"),
        (err) => err?.code === "invalid_path"
    );
    await assert.rejects(
        () => minimalVaultAdapter.emptyTrash(),
        (err) => err?.code === "capability_unavailable"
    );

    // 6. normalizeOpenWithApps and normalizeTrashEntries strip control/BiDi on id/trashId/fallbackName and reject empty IDs.
    const cleanApps = normalizeOpenWithApps([
        { id: "\u202E\x00  ", isDefault: false, name: "Ghost" },
        { id: "code\u202E.desktop", isDefault: true, name: "VS\x07Code" },
    ]);
    assert.deepEqual(cleanApps, [{ id: "code.desktop", isDefault: true, name: "VSCode" }]);

    const cleanTrash = normalizeTrashEntries([
        { id: "\x00\u202E", isDir: false, name: "ghost.txt", trashPath: "/trash/ghost.txt" },
        { id: "", isDir: false, name: "bad.txt", trashPath: "\x00\u202E" },
        { id: "tid\u202E-1", isDir: false, name: "\x00\u202E", trashPath: "/trash/dir/\u202Efile\x07.txt" },
    ]);
    assert.equal(cleanTrash.length, 1);
    assert.equal(cleanTrash[0].trashId, "tid-1");
    assert.equal(cleanTrash[0].name, "file.txt");

    // 7. normalizeTransferOutcomes validates destinationPath and falls back to extractBasename(entry.path) on synthesized outcomes.
    const hardenedOutcomes = normalizeTransferOutcomes(
        [
            { destinationPath: "/home/stefan/Work/ok.txt", errorCode: null, sourcePath: "/a/ok.txt", status: "ok" },
            { destinationPath: "../escape.txt", errorCode: null, sourcePath: "/a/bad1.txt", status: "ok" },
            { destinationPath: "~/tilde.txt", errorCode: null, sourcePath: "/a/bad2.txt", status: "ok" },
        ],
        [],
        "/home/stefan/Work",
        "/"
    );
    assert.equal(hardenedOutcomes.outcomes[0].destinationPath, "/home/stefan/Work/ok.txt");
    assert.equal(hardenedOutcomes.outcomes[1].destinationPath, null, "unsafe destinationPath must coerce to null");
    assert.equal(hardenedOutcomes.outcomes[2].destinationPath, null, "tilde destinationPath must coerce to null");

    const synthOutcomes = normalizeTransferOutcomes(
        undefined,
        [{ isDir: false, name: "../evil", path: "/home/stefan/src/safe.txt" }],
        "/home/stefan/Work",
        "/"
    );
    assert.equal(
        synthOutcomes.outcomes[0].destinationPath,
        "/home/stefan/Work/safe.txt",
        "synthesized outcome must fall back to extractBasename(entry.path) when entry.name is unsafe"
    );

    // 8. normalizeSystemEntries direct-child fast path enforces exact isSafeSystemPath parity & skips dir extension parsing.
    const fastEntries = normalizeSystemEntries(
        [
            { extension: ".ignored", isDir: true, name: "sub", path: "/home/stefan/sub" },
            { extension: "", isDir: false, name: "", path: "/home/stefan/lazy.md" },
            { extension: "txt", isDir: false, name: "good.txt", path: "/home/stefan/good.txt" },
            { extension: "txt", isDir: false, name: "trailing", path: "/home/stefan/trailing.txt/" },
            { extension: "txt", isDir: false, name: "bad-dot", path: "/home/stefan/.." },
            { extension: "txt", isDir: false, name: "bad-ctrl", path: "/home/stefan/a\x00b.txt" },
            { extension: "txt", isDir: false, name: "bad-bidi", path: "/home/stefan/a\u202Eb.txt" },
            { extension: "txt", isDir: false, name: "bad-surr", path: "/home/stefan/a\ud800b.txt" },
            { extension: "txt", isDir: false, name: "bad-space", path: "/home/stefan/a.txt " },
            { extension: "txt", isDir: false, name: "bad-long", path: `/home/stefan/${"x".repeat(4100)}` },
        ],
        { parentPath: "/home/stefan", separator: "/" }
    );
    assert.deepEqual(
        fastEntries.map((item) => ({ extension: item.extension, isDir: item.isDir, name: item.name })),
        [
            { extension: "", isDir: true, name: "sub" },
            { extension: "md", isDir: false, name: "lazy.md" },
            { extension: "txt", isDir: false, name: "good.txt" },
            { extension: "txt", isDir: false, name: "trailing" },
        ]
    );

    const winFastEntries = normalizeSystemEntries(
        [
            { extension: "txt", isDir: false, name: "ok.txt", path: "C:\\Work\\ok.txt" },
            { extension: "txt", isDir: false, name: "ads", path: "C:\\Work\\ok.txt:stream" },
        ],
        { parentPath: "C:\\Work", separator: "\\" }
    );
    assert.deepEqual(winFastEntries.map((item) => item.name), ["ok.txt"]);
});

test("Wave 1B Vault projection performance & caching: coalesced projections, short TTL cache + mutation/epoch/abort invalidation, lazy maps, direct listPlaces, and statPath('')", async () => {
    let listFilesCalls = 0;
    let listFoldersCalls = 0;
    let snapshotCalls = 0;
    let vaultEpoch = 1;
    const filesBacking = [
        { documentId: "d1", fileName: "a.nom", isNom: true, relativePath: "docs/a.nom", sizeBytes: 10 },
        { documentId: null, fileName: "b.md", isNom: false, relativePath: "docs/sub/b.md", sizeBytes: 20 },
        { documentId: null, fileName: "c.txt", isNom: false, relativePath: "notes/c.txt", sizeBytes: 30 },
        { documentId: null, fileName: "root.txt", isNom: false, relativePath: "root.txt", sizeBytes: 5 },
        { documentId: null, fileName: ".secret", isNom: false, relativePath: "docs/.secret", sizeBytes: 1 },
    ];
    const foldersBacking = ["docs", "docs/sub", "notes"];
    const abortController = new AbortController();

    const adapter = createFsAdapter({
        files: {
            async copyVaultFile() {},
            async createRawTextFile(rel) {
                filesBacking.push({ documentId: null, fileName: rel.split("/").pop(), isNom: false, relativePath: rel, sizeBytes: 0 });
            },
            async deleteVaultFile() {},
            async moveVaultFile() {},
            async renameFolder() {},
        },
        shell: {
            async getPlatformCapabilities() {
                return { os: "linux" };
            },
            getVaultEpoch() {
                return vaultEpoch;
            },
            async getVaultSnapshot() {
                snapshotCalls += 1;
                return { fileCount: filesBacking.length, vaultName: "Vault", vaultPath: "/vault/perf" };
            },
            async openVaultFile() {
                return true;
            },
        },
        signal: abortController.signal,
        transport: {
            async createFolder(rel) {
                foldersBacking.push(rel);
            },
            async listFolders() {
                listFoldersCalls += 1;
                return [...foldersBacking];
            },
            async listVaultFiles() {
                listFilesCalls += 1;
                return [...filesBacking];
            },
        },
    });

    // 1. statPath("") returns synthetic root directory ExplorerEntry.
    const rootStat = await adapter.statPath("");
    assert.equal(rootStat?.isDir, true);
    assert.equal(rootStat?.path, "");
    assert.equal(rootStat?.name, "Vault");
    assert.equal(rootStat?.childCount, 3, "root childCount counts docs, notes, root.txt");
    assert.equal(listFilesCalls, 1);

    // 2. Sequential chunked statPath calls hit short epoch/mutation-keyed projection cache (0 extra RPCs).
    const stat1 = await adapter.statPath("docs/a.nom");
    const stat2 = await adapter.statPath("docs/sub/b.md");
    const stat3 = await adapter.statPath("notes/c.txt");
    assert.equal(stat1?.path, "docs/a.nom");
    assert.equal(stat2?.path, "docs/sub/b.md");
    assert.equal(stat3?.path, "notes/c.txt");
    assert.equal(listFilesCalls, 1, "chunked statPath calls must reuse cached VaultProjection");

    // 3. Sequential subtree loads (includeHidden: false) coalesce & reuse cached projection once.
    const [rootDir, docsDir] = await Promise.all([
        adapter.listDirectory("", { includeHidden: false }),
        adapter.listDirectory("docs", { includeHidden: false }),
    ]);
    const subDir = await adapter.listDirectory("docs/sub", { includeHidden: false });
    assert.equal(rootDir.entries.length, 3);
    assert.equal(docsDir.entries.length, 2);
    assert.equal(subDir.entries.length, 1);
    assert.equal(listFilesCalls, 2, "concurrent + sequential subtree loads with same includeHidden must fetch once");

    // 4. Vault mutation (createFile) invalidates projection cache immediately.
    await adapter.createFile("notes", "fresh.txt");
    const notesAfterCreate = await adapter.listDirectory("notes", { includeHidden: false });
    assert.equal(listFilesCalls, 3, "createFile must invalidate cached VaultProjection");
    assert.ok(notesAfterCreate.entries.some((entry) => entry.name === "fresh.txt"));

    // 5. Epoch bump invalidates projection cache immediately.
    vaultEpoch = 2;
    await adapter.listDirectory("notes", { includeHidden: false });
    assert.equal(listFilesCalls, 4, "vaultEpoch bump must invalidate cached VaultProjection");

    // 6. signal abort clears projection cache.
    abortController.abort();
    await adapter.listDirectory("notes", { includeHidden: false });
    assert.equal(listFilesCalls, 5, "signal abort must clear cached VaultProjection");

    // 7. pruneRecentPath short-circuits when recents map is empty (0 getVaultSnapshot RPCs),
    // and resolveActiveVaultKeyAsync caches per vaultEpoch + resolves once per batch.
    assert.equal(snapshotCalls, 0, "empty recents map must not invoke getVaultSnapshot on mutations");
    await adapter.deletePermanently([
        { documentId: null, isDir: false, name: "c.txt", path: "notes/c.txt" },
        { documentId: null, isDir: false, name: "root.txt", path: "root.txt" },
    ]);
    assert.equal(snapshotCalls, 0, "deletePermanently with empty recents must skip getVaultSnapshot");

    await adapter.openEntry({ documentId: "d1", isDir: false, name: "a.nom", path: "docs/a.nom" });
    assert.equal(snapshotCalls, 1);
    await adapter.openEntry({ documentId: null, isDir: false, name: "b.md", path: "docs/sub/b.md" });
    assert.equal(snapshotCalls, 1, "same vaultEpoch must reuse cached vaultPath without extra getVaultSnapshot RPC");
    await adapter.listRecents();
    assert.equal(snapshotCalls, 1);

    // 8. Lazy projection maps: buildVaultDirectoryProjection defines lazy getters on entryByPath/entryByLowerPath/allEntries.
    const { buildVaultDirectoryProjection } = await import("../ui/adapters/fs_adapter_vault_projection.js");
    const proj = buildVaultDirectoryProjection(filesBacking, foldersBacking, false);
    assert.equal(typeof Object.getOwnPropertyDescriptor(proj, "entryByPath")?.get, "function", "entryByPath must be lazy");
    assert.equal(typeof Object.getOwnPropertyDescriptor(proj, "entryByLowerPath")?.get, "function", "entryByLowerPath must be lazy");
    assert.equal(typeof Object.getOwnPropertyDescriptor(proj, "allEntries")?.get, "function", "allEntries must be lazy");
    assert.equal(proj.entryByPath.get("docs/a.nom")?.name, "a.nom");
    assert.equal(proj.entryByLowerPath.get("docs/a.nom")?.name, "a.nom");
    assert.ok(proj.allEntries.length >= 6);
    assert.equal(listFoldersCalls >= 5, true);
});

test("Pass 2 hardening: Vault adapter invalidateCache() clears 35ms cache across shared shell and truncated self-copy honors fail/skip/rename", async (t) => {
    // 1. Vault adapter invalidateCache() clears cachedProjections (< 35ms TTL) and bumps shared shell mutation version.
    t.mock.timers.enable({ apis: ["Date"] });
    let listFilesCalls = 0;
    const filesBacking = [
        { documentId: "d1", fileName: "one.md", isNom: false, relativePath: "docs/one.md", sizeBytes: 10 },
    ];
    const foldersBacking = ["docs"];
    const sharedShell = {
        async getPlatformCapabilities() {
            return { os: "linux" };
        },
        getVaultEpoch() {
            return 1;
        },
        async getVaultSnapshot() {
            return { fileCount: filesBacking.length, vaultName: "Vault", vaultPath: "/vault/live" };
        },
    };
    const sharedTransport = {
        async listFolders() {
            return [...foldersBacking];
        },
        async listVaultFiles() {
            listFilesCalls += 1;
            return [...filesBacking];
        },
    };
    const adapterA = createFsAdapter({ shell: sharedShell, transport: sharedTransport });
    const adapterB = createFsAdapter({ shell: sharedShell, transport: sharedTransport });

    assert.equal(typeof adapterA.invalidateCache, "function", "Vault fallback adapter must expose invalidateCache()");
    const initialA = await adapterA.listDirectory("docs", { includeHidden: false });
    const initialB = await adapterB.listDirectory("docs", { includeHidden: false });
    assert.deepEqual(initialA.entries.map((entry) => entry.name), ["one.md"]);
    assert.deepEqual(initialB.entries.map((entry) => entry.name), ["one.md"]);
    assert.equal(listFilesCalls, 2);

    // Mutate backing store externally within 10ms (< 35ms TTL) and invalidate via adapterA.
    t.mock.timers.tick(10);
    filesBacking.push({
        documentId: "d2",
        fileName: "two.md",
        isNom: false,
        relativePath: "docs/two.md",
        sizeBytes: 20,
    });
    foldersBacking.push("Projects");
    adapterA.invalidateCache();

    const freshA = await adapterA.listDirectory("docs", { includeHidden: false });
    const freshB = await adapterB.listDirectory("docs", { includeHidden: false });
    const freshPlacesB = await adapterB.listPlaces();
    assert.deepEqual(
        freshA.entries.map((entry) => entry.name),
        ["one.md", "two.md"],
        "listDirectory called < 35ms after invalidateCache() must return fresh entries"
    );
    assert.deepEqual(
        freshB.entries.map((entry) => entry.name),
        ["one.md", "two.md"],
        "sibling Vault adapter sharing shell must also observe shell mutation version bump < 35ms"
    );
    assert.equal(
        freshPlacesB.some((place) => place.path === "Projects"),
        true,
        "listPlaces called < 35ms after invalidateCache() must return newly added top-level folder"
    );
    assert.equal(listFilesCalls, 4);

    // 2. Copying an omitted in-vault entry into its own truncated directory probes statPath and honors fail/skip/rename.
    const vaultCopyCalls = [];
    const diskMap = new Map([
        [
            "/home/stefan/Vault/trunc/a.txt",
            { isDir: false, isSymlink: false, name: "a.txt", path: "/home/stefan/Vault/trunc/a.txt", sizeBytes: 4 },
        ],
        [
            "/home/stefan/Vault/trunc/a copy.txt",
            { isDir: false, isSymlink: false, name: "a copy.txt", path: "/home/stefan/Vault/trunc/a copy.txt", sizeBytes: 4 },
        ],
    ]);
    const bridgeHarness = createMockPluginContext({
        enableVaultFilesV3: true,
        systemFs: {
            async copyEntries() {
                return [];
            },
            async getCapabilities() {
                return {
                    canChmod: false,
                    canCompress: false,
                    canOpenTerminal: false,
                    canOpenWith: false,
                    canRead: true,
                    canRecents: false,
                    canTrash: false,
                    canWatch: false,
                    canWrite: true,
                    pathSeparator: "/",
                    platform: "linux",
                };
            },
            async listDirectory(dirPath) {
                return { entries: [], parentPath: "/home/stefan/Vault", path: dirPath, truncated: true };
            },
            async listPlaces() {
                return [{ icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" }];
            },
            async statPath(entryPath) {
                return diskMap.get(entryPath) ?? null;
            },
        },
        vaultPath: "/home/stefan/Vault",
    });
    bridgeHarness.context.files.copyVaultFile = async (src, dst) => {
        vaultCopyCalls.push({ dst, src });
    };
    const bridgeAdapter = createFsAdapter(bridgeHarness.context);
    await bridgeAdapter.getCapabilities();

    const selfEntry = {
        isDir: false,
        isSymlink: false,
        name: "a.txt",
        path: "/home/stefan/Vault/trunc/a.txt",
        sizeBytes: 4,
    };

    const selfFail = await bridgeAdapter.copyEntries([selfEntry], "/home/stefan/Vault/trunc", {
        conflictPolicy: "fail",
    });
    assert.equal(selfFail.failed.length, 1, "truncated same-dir copy with fail must fail with conflict");
    assert.equal(selfFail.failed[0].errorCode, "system_fs_conflict");
    assert.equal(vaultCopyCalls.length, 0, "truncated same-dir copy with fail must not invoke copyVaultFile onto itself");

    const selfSkip = await bridgeAdapter.copyEntries([selfEntry], "/home/stefan/Vault/trunc", {
        conflictPolicy: "skip",
    });
    assert.equal(selfSkip.skipped.length, 1, "truncated same-dir copy with skip must skip entry");
    assert.equal(selfSkip.succeeded.length, 0);
    assert.equal(vaultCopyCalls.length, 0, "truncated same-dir copy with skip must not invoke copyVaultFile onto itself");

    const selfRename = await bridgeAdapter.copyEntries([selfEntry], "/home/stefan/Vault/trunc", {
        conflictPolicy: "rename",
    });
    assert.equal(selfRename.succeeded.length, 1, "truncated same-dir copy with rename must succeed with unique name");
    assert.equal(selfRename.succeeded[0].destinationPath, "/home/stefan/Vault/trunc/a copy 2.txt");
    assert.deepEqual(
        vaultCopyCalls,
        [{ dst: "trunc/a copy 2.txt", src: "trunc/a.txt" }],
        "truncated same-dir copy with rename must duplicate to unique sibling name instead of self"
    );
});
