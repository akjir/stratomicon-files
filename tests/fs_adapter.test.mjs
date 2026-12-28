// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { createMockPluginContext } from "./helpers/mock_dom.mjs";
import { createFsAdapter } from "../ui/fs_adapter.js";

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

    // Case-variant overwrite (dest/Note.md replaced by src/good.txt named note.md) deletes old variant ONLY after decoding text.
    const caseVariantCopy = await adapter.copyEntries(
        [{ isDir: false, name: "note.md", path: "src/good.txt" }],
        "dest",
        { conflictPolicy: "overwrite" }
    );
    assert.equal(caseVariantCopy.succeeded.length, 1);
    assert.deepEqual(deletedTargets, ["dest/Note.md"]);
    assert.equal(harness.vaultContents.get("dest/note.md"), "fresh-text");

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

    activeVaultPath = "/vault-beta";
    assert.equal((await adapter.listRecents()).length, 0, "recents must be isolated by active vaultPath");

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

    // 2. In-vault conflict policy: fail reports already_exists, skip skips, rename allocates unique copy name.
    const failConflict = await adapter.copyEntries(
        [{ isDir: false, isSymlink: false, name: "existing.md", path: "/home/stefan/Vault/archive/existing.md" }],
        "/home/stefan/Vault/archive",
        { conflictPolicy: "fail" }
    );
    assert.equal(failConflict.failed.length, 1);
    assert.equal(failConflict.failed[0].errorCode, "already_exists");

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
