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
