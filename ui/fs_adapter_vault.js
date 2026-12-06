// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Stratomicon Vault v1 fallback filesystem adapter projecting flat vault listings into
 * navigable directories, child counts, recents, and v1-compatible file/folder mutations.
 */

import {
    buildUniqueCopyName,
    extractLowercaseExtension,
    getParentPath,
    isSafeSingleSegment,
    isSafeVaultRelativePath,
    joinDirectoryPath,
    matchesSearchFilter,
    parseSearchQuery,
} from "./file_browser_model.js";

const MAX_RECENTS = 40;
const MAX_VAULT_ENTRIES = 20_000;
const SPECIAL_PLACE_ICONS = Object.freeze({
    documents: "documents",
    downloads: "download",
    music: "music",
    pictures: "image",
    videos: "video",
});

/**
 * Creates the Vault v1 fallback adapter backed strictly by `context.transport` and `context.files`.
 * @param {ShellPluginContext} context Host plugin context.
 * @returns {import("./fs_adapter.js").ExplorerFsAdapter}
 */
export function createVaultFallbackAdapter(context) {
    const { files, shell, transport } = context;
    /** @type {Array<import("./fs_adapter.js").ExplorerEntry>} */
    const recentEntries = [];

    const recordRecent = (entry) => {
        const filtered = recentEntries.filter((item) => item.path !== entry.path);
        filtered.unshift({ ...entry, modifiedAtMs: entry.modifiedAtMs ?? Date.now() });
        recentEntries.length = 0;
        recentEntries.push(...filtered.slice(0, MAX_RECENTS));
    };

    const loadVaultProjection = async (includeHidden) => {
        const snapshot = await loadRawVaultSnapshot(transport, shell);
        return buildVaultDirectoryProjection(snapshot.files, snapshot.folders, includeHidden);
    };

    /** @returns {Promise<import("./fs_adapter.js").ExplorerCapabilities>} */
    const getCapabilities = async () => {
        const platformCaps = shell.getPlatformCapabilities?.();
        return {
            canChmod: false,
            canCompress: false,
            canCopy:
                typeof files?.copyVaultFile === "function" ||
                typeof transport?.saveRawTextFile === "function",
            canDeleteNonNom: typeof files?.deleteVaultFile === "function",
            canMoveFolder: typeof files?.moveFolder === "function",
            canOpenTerminal: false,
            canOpenWith: false,
            canRecents: true,
            canReveal: Boolean(platformCaps?.revealInExplorerSupported),
            canTrash: false,
            canWatch: Boolean(transport?.hasEventStream),
            canWrite: Boolean(
                typeof transport?.createFolder === "function" ||
                    typeof files?.moveVaultFile === "function"
            ),
            homeLabel: "Vault",
            homePath: "",
            mode: "vault",
            pathSeparator: "/",
            platform: platformCaps?.platform ?? "linux",
        };
    };

    return {
        async cancelJob() {
            return false;
        },
        async compressEntries() {
            throw new Error("Compress requires Stratomicon desktop system_fs:write host support.");
        },
        async copyEntries(entries, targetDir, options = {}) {
            if (targetDir !== "" && !isSafeVaultRelativePath(targetDir)) {
                throw new Error("Invalid target folder path.");
            }
            const conflictPolicy = normalizeVaultConflictPolicy(options?.conflictPolicy);
            const projection = await loadVaultProjection(true);
            const targetSiblings = collectChildNames(projection, targetDir);
            const targetByLowerName = buildChildLookupByLowerName(projection, targetDir);
            /** @type {Array<SystemFsBatchOutcome>} */
            const outcomes = [];
            /** @type {Array<SystemFsBatchOutcome>} */
            const succeeded = [];
            /** @type {Array<SystemFsBatchOutcome>} */
            const skipped = [];
            /** @type {Array<SystemFsBatchOutcome>} */
            const failed = [];
            for (const entry of entries) {
                if (entry.isDir) {
                    throw new Error("Copying folders requires Stratomicon system_fs:write support.");
                }
                const outcome = await copyVaultEntryWithPolicy({
                    conflictPolicy,
                    entry,
                    filesApi: files,
                    targetByLowerName,
                    targetDir,
                    targetSiblings,
                    transport,
                });
                outcomes.push(outcome);
                classifyBatchOutcome(outcome, succeeded, skipped, failed);
            }
            return { failed, outcomes, skipped, succeeded };
        },
        async createDirectory(parentPath, name) {
            if (!isSafeSingleSegment(name)) {
                throw new Error("Enter a valid folder name without slashes or traversal.");
            }
            const targetPath = joinDirectoryPath(parentPath, name, "vault");
            if (!isSafeVaultRelativePath(targetPath)) {
                throw new Error("Target folder path is invalid.");
            }
            if (typeof transport?.createFolder !== "function") {
                throw new Error("Folder creation is unavailable in this host.");
            }
            await transport.createFolder(targetPath);
        },
        async createFile(parentPath, name) {
            if (!isSafeSingleSegment(name)) {
                throw new Error("Enter a valid file name without slashes or traversal.");
            }
            const targetPath = joinDirectoryPath(parentPath, name, "vault");
            if (!isSafeVaultRelativePath(targetPath)) {
                throw new Error("Target file path is invalid.");
            }
            if (typeof transport?.saveRawTextFile !== "function") {
                throw new Error("File creation is unavailable in this host.");
            }
            await transport.saveRawTextFile(targetPath, "");
        },
        async deletePermanently(entries) {
            for (const entry of entries) {
                await deleteSingleVaultEntry(entry, files, transport);
            }
        },
        async duplicateEntries(entries, parentPath, siblingNames) {
            const createdNames = [];
            const occupied = new Set(Array.from(siblingNames, (name) => name.toLowerCase()));
            for (const entry of entries) {
                if (entry.isDir) {
                    throw new Error("Duplicating folders requires Stratomicon system_fs:write support.");
                }
                const nextName = buildUniqueCopyName(entry.name, occupied);
                occupied.add(nextName.toLowerCase());
                await copySingleVaultFile(
                    entry.path,
                    joinDirectoryPath(parentPath, nextName, "vault"),
                    files,
                    transport
                );
                createdNames.push(nextName);
            }
            return createdNames;
        },
        async emptyTrash() {
            throw new Error("OS Trash requires Stratomicon system_fs:trash host support.");
        },
        getCapabilities,
        async listDirectory(dirPath, options = {}) {
            if (dirPath !== "" && !isSafeVaultRelativePath(dirPath)) {
                throw new Error("Invalid vault folder path.");
            }
            const projection = await loadVaultProjection(Boolean(options.includeHidden));
            return {
                entries: projection.childrenByDir.get(dirPath) ?? [],
                parentPath: getParentPath(dirPath, "vault"),
                path: dirPath,
                truncated: false,
            };
        },
        async listOpenWithApps() {
            return [];
        },
        async listPlaces() {
            const projection = await loadVaultProjection(false);
            const places = [{ icon: "home", id: "vault-root", kind: "home", label: "Vault", path: "" }];
            for (const entry of projection.childrenByDir.get("") ?? []) {
                if (entry.isDir) {
                    places.push({
                        icon: resolvePlaceIconName(entry.name),
                        id: `folder:${entry.path}`,
                        kind: "user_dir",
                        label: entry.name,
                        path: entry.path,
                    });
                }
            }
            return places;
        },
        async listRecents() {
            return [...recentEntries];
        },
        async listTrash() {
            return [];
        },
        async moveEntries(entries, targetDir, options = {}) {
            if (targetDir !== "" && !isSafeVaultRelativePath(targetDir)) {
                throw new Error("Invalid target folder path.");
            }
            const conflictPolicy = normalizeVaultConflictPolicy(options?.conflictPolicy);
            const projection = await loadVaultProjection(true);
            const targetSiblings = collectChildNames(projection, targetDir);
            const targetByLowerName = buildChildLookupByLowerName(projection, targetDir);
            /** @type {Array<SystemFsBatchOutcome>} */
            const outcomes = [];
            /** @type {Array<SystemFsBatchOutcome>} */
            const succeeded = [];
            /** @type {Array<SystemFsBatchOutcome>} */
            const skipped = [];
            /** @type {Array<SystemFsBatchOutcome>} */
            const failed = [];
            for (const entry of entries) {
                const outcome = await moveVaultEntryWithPolicy({
                    conflictPolicy,
                    entry,
                    filesApi: files,
                    targetByLowerName,
                    targetDir,
                    targetSiblings,
                    transport,
                });
                outcomes.push(outcome);
                classifyBatchOutcome(outcome, succeeded, skipped, failed);
            }
            return { failed, outcomes, skipped, succeeded };
        },
        async openEntry(entry) {
            recordRecent(entry);
            if (typeof transport?.openFileExternally === "function") {
                await transport.openFileExternally(entry.path);
                return;
            }
            throw new Error("Opening files externally is unavailable in this host.");
        },
        async openTerminal() {
            throw new Error("Open Terminal Here requires Stratomicon os:launch host support.");
        },
        async renameEntry(entry, newName) {
            if (!isSafeSingleSegment(newName)) {
                throw new Error("Enter a valid replacement name without slashes or traversal.");
            }
            if (entry.isDir) {
                if (typeof files?.renameFolder !== "function") {
                    throw new Error("Folder renaming is unavailable in this host.");
                }
                await files.renameFolder(entry.path, newName);
                return null;
            }
            if (typeof files?.moveVaultFile !== "function") {
                throw new Error("File renaming is unavailable in this host.");
            }
            const parent = getParentPath(entry.path, "vault") ?? "";
            const nextPath = joinDirectoryPath(parent, newName, "vault");
            if (nextPath !== entry.path) {
                await files.moveVaultFile(entry.path, nextPath);
            }
            return null;
        },
        async restoreTrashEntries() {
            throw new Error("Restoring from Trash requires Stratomicon system_fs:trash host support.");
        },
        async revealInExplorer(entry) {
            if (typeof transport?.revealFileInExplorer === "function") {
                await transport.revealFileInExplorer(entry.path);
            }
        },
        async searchDirectory(rootPath, rawQuery, options = {}) {
            const parsed = parseSearchQuery(rawQuery);
            const projection = await loadVaultProjection(Boolean(options.includeHidden));
            const prefix = rootPath.length > 0 ? `${rootPath}/` : "";
            return projection.allEntries.filter(
                (entry) => (!prefix || entry.path.startsWith(prefix)) && matchesSearchFilter(entry, parsed)
            );
        },
        async setExecutable() {
            throw new Error("Make Executable requires Stratomicon desktop system_fs:write support.");
        },
        async statPath(entryPath) {
            if (!isSafeVaultRelativePath(entryPath)) {
                return null;
            }
            const projection = await loadVaultProjection(true);
            return projection.allEntries.find((item) => item.path === entryPath) ?? null;
        },
        async trashEntries(entries) {
            throw new Error(
                `Moving ${entries.length} item(s) to OS Trash requires Stratomicon system_fs:trash support. Use Shift+Delete for .nom documents.`
            );
        },
        async unwatchDirectory() {},
        async watchDirectory() {
            return null;
        },
    };
}

/**
 * Maps standard folder names (`Documents`, `Downloads`, `Music`, `Pictures`, `Videos`) to icon tokens.
 * @param {string} label Place display name.
 * @returns {string}
 */
export function resolvePlaceIconName(label) {
    const key = String(label ?? "").trim().toLowerCase();
    return Object.hasOwn(SPECIAL_PLACE_ICONS, key) ? SPECIAL_PLACE_ICONS[key] : "folder";
}

/**
 * Adds a vault folder and all its ancestor paths into `targetSet`.
 * @param {string} folderPath Normalized vault folder path.
 * @param {Set<string>} targetSet Destination folder set.
 */
function addVaultAncestorFolders(folderPath, targetSet) {
    let current = folderPath;
    while (current.length > 0) {
        targetSet.add(current);
        const slashIndex = current.lastIndexOf("/");
        current = slashIndex >= 0 ? current.slice(0, slashIndex) : "";
    }
}

/**
 * Projects flat vault file and folder lists into per-directory child maps with folder item counts.
 * @param {Array<VaultFileEntry>} rawFiles Flat vault file list.
 * @param {Array<string>} rawFolders Flat vault folder list.
 * @param {boolean} includeHidden Whether dot-prefixed entries are retained.
 * @returns {{ allEntries: Array<import("./fs_adapter.js").ExplorerEntry>, childrenByDir: Map<string, Array<import("./fs_adapter.js").ExplorerEntry>> }}
 */
function buildVaultDirectoryProjection(rawFiles, rawFolders, includeHidden) {
    const folderSet = new Set();
    const fileEntries = [];
    const cappedFiles = Math.min(rawFiles.length, MAX_VAULT_ENTRIES);

    for (let index = 0; index < cappedFiles; index += 1) {
        const entry = normalizeVaultFile(rawFiles[index], includeHidden);
        if (entry !== null) {
            fileEntries.push(entry);
            addVaultAncestorFolders(getParentPath(entry.path, "vault") ?? "", folderSet);
        }
    }

    const cappedFolders = Math.min(rawFolders.length, MAX_VAULT_ENTRIES);
    for (let index = 0; index < cappedFolders; index += 1) {
        const folderPath = rawFolders[index];
        if (isSafeVaultRelativePath(folderPath) && (includeHidden || !isHiddenVaultPath(folderPath))) {
            addVaultAncestorFolders(folderPath, folderSet);
        }
    }

    const childrenByDir = new Map();
    const registerChild = (parentPath, child) => {
        let bucket = childrenByDir.get(parentPath);
        if (!bucket) {
            bucket = [];
            childrenByDir.set(parentPath, bucket);
        }
        bucket.push(child);
    };

    const folderEntries = [];
    for (const folderPath of folderSet) {
        const slashIndex = folderPath.lastIndexOf("/");
        const name = slashIndex >= 0 ? folderPath.slice(slashIndex + 1) : folderPath;
        const parent = slashIndex >= 0 ? folderPath.slice(0, slashIndex) : "";
        const folderEntry = {
            childCount: 0,
            createdAtMs: null,
            documentId: null,
            extension: "",
            isDir: true,
            isExecutable: false,
            isHidden: name.startsWith("."),
            isNom: false,
            isReadonly: false,
            isSymlink: false,
            mimeType: "inode/directory",
            modifiedAtMs: null,
            name,
            originalPath: null,
            path: folderPath,
            permissionsText: null,
            sizeBytes: 0,
            symlinkTarget: null,
            trashId: null,
        };
        folderEntries.push(folderEntry);
        registerChild(parent, folderEntry);
    }

    for (const fileEntry of fileEntries) {
        registerChild(getParentPath(fileEntry.path, "vault") ?? "", fileEntry);
    }
    for (const folderEntry of folderEntries) {
        folderEntry.childCount = (childrenByDir.get(folderEntry.path) ?? []).length;
    }

    return { allEntries: [...folderEntries, ...fileEntries], childrenByDir };
}

/**
 * Builds a lowercase-name map of direct children in `dirPath`.
 * @param {{ childrenByDir: Map<string, Array<import("./fs_adapter.js").ExplorerEntry>> }} projection Vault projection.
 * @param {string} dirPath Directory path.
 * @returns {Map<string, import("./fs_adapter.js").ExplorerEntry>}
 */
function buildChildLookupByLowerName(projection, dirPath) {
    const byName = new Map();
    for (const entry of projection.childrenByDir.get(dirPath) ?? []) {
        byName.set(entry.name.toLowerCase(), entry);
    }
    return byName;
}

/**
 * Appends a normalized batch outcome into its matching bucket array.
 * @param {SystemFsBatchOutcome} outcome Batch outcome item.
 * @param {Array<SystemFsBatchOutcome>} succeeded Succeeded bucket.
 * @param {Array<SystemFsBatchOutcome>} skipped Skipped bucket.
 * @param {Array<SystemFsBatchOutcome>} failed Failed bucket.
 */
function classifyBatchOutcome(outcome, succeeded, skipped, failed) {
    if (outcome.status === "ok") {
        succeeded.push(outcome);
    } else if (outcome.status === "skipped") {
        skipped.push(outcome);
    } else {
        failed.push(outcome);
    }
}

/**
 * Collects lowercased sibling names inside `dirPath`.
 * @param {{ childrenByDir: Map<string, Array<import("./fs_adapter.js").ExplorerEntry>> }} projection Vault projection.
 * @param {string} dirPath Directory path.
 * @returns {Set<string>}
 */
function collectChildNames(projection, dirPath) {
    const names = new Set();
    for (const entry of projection.childrenByDir.get(dirPath) ?? []) {
        names.add(entry.name.toLowerCase());
    }
    return names;
}

/**
 * Copies one vault file into `targetDir` while honoring `conflictPolicy`.
 * @param {{
 *   conflictPolicy: "fail" | "overwrite" | "rename" | "skip",
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   filesApi: Readonly<PluginFilesApi> | undefined,
 *   targetByLowerName: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   targetDir: string,
 *   targetSiblings: Set<string>,
 *   transport: Readonly<ScopedPluginTransport>,
 * }} options Copy operation arguments.
 * @returns {Promise<SystemFsBatchOutcome>}
 */
async function copyVaultEntryWithPolicy(options) {
    const { conflictPolicy, entry, filesApi, targetByLowerName, targetDir, targetSiblings, transport } = options;
    const lowerName = entry.name.toLowerCase();
    const existing = targetByLowerName.get(lowerName) ?? null;
    let targetName = entry.name;

    if (existing !== null) {
        if (conflictPolicy === "fail") {
            return { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entry.path, status: "error" };
        }
        if (conflictPolicy === "skip") {
            return { destinationPath: null, errorCode: null, sourcePath: entry.path, status: "skipped" };
        }
        if (conflictPolicy === "rename") {
            targetName = buildUniqueCopyName(entry.name, targetSiblings);
        } else if (conflictPolicy === "overwrite" && existing.path !== entry.path) {
            const usesRawSaveOnly =
                !existing.isDir &&
                typeof filesApi?.copyVaultFile !== "function" &&
                typeof transport?.saveRawTextFile === "function";
            if (!usesRawSaveOnly) {
                await deleteSingleVaultEntry(existing, filesApi, transport);
            }
        }
    }

    const destinationPath = joinDirectoryPath(targetDir, targetName, "vault");
    await copySingleVaultFile(entry.path, destinationPath, filesApi, transport);
    targetSiblings.add(targetName.toLowerCase());
    targetByLowerName.set(targetName.toLowerCase(), { ...entry, name: targetName, path: destinationPath });
    return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
}

/**
 * Copies a single file inside Vault v1 fallback using host `copyVaultFile` or text read/write.
 * @param {string} sourcePath Source vault-relative path.
 * @param {string} targetPath Destination vault-relative path.
 * @param {Readonly<PluginFilesApi> | undefined} filesApi Plugin files API.
 * @param {Readonly<ScopedPluginTransport>} transport Scoped host transport.
 */
async function copySingleVaultFile(sourcePath, targetPath, filesApi, transport) {
    if (typeof filesApi?.copyVaultFile === "function") {
        await filesApi.copyVaultFile(sourcePath, targetPath);
        return;
    }
    if (
        typeof transport?.readVaultFileBase64 === "function" &&
        typeof transport?.saveRawTextFile === "function"
    ) {
        const binary = await transport.readVaultFileBase64(sourcePath);
        const decoded = decodeBase64ToUtf8IfText(binary?.bytesBase64 ?? "");
        if (decoded === null) {
            throw new Error("Copying binary files requires Stratomicon copyVaultFile or system_fs:write support.");
        }
        await transport.saveRawTextFile(targetPath, decoded);
        return;
    }
    throw new Error("Copying files requires Stratomicon system_fs:write host support.");
}

/**
 * Decodes a Base64 string to UTF-8 text when valid and NUL-free, or returns `null` for binary data.
 * @param {string} base64Text Base64 payload.
 * @returns {string | null}
 */
function decodeBase64ToUtf8IfText(base64Text) {
    try {
        const binaryString = globalThis.atob(base64Text);
        const bytes = new Uint8Array(binaryString.length);
        for (let index = 0; index < binaryString.length; index += 1) {
            const code = binaryString.charCodeAt(index);
            if (code === 0) {
                return null;
            }
            bytes[index] = code;
        }
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        return null;
    }
}

/**
 * Deletes one entry inside Vault v1 fallback mode, gating non-`.nom` files honestly.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Entry to delete.
 * @param {Readonly<PluginFilesApi> | undefined} filesApi Plugin files API.
 * @param {Readonly<ScopedPluginTransport>} transport Scoped host transport.
 */
async function deleteSingleVaultEntry(entry, filesApi, transport) {
    if (entry.isDir) {
        if (typeof filesApi?.deleteFolder === "function") {
            await filesApi.deleteFolder(entry.path, { recursive: true });
            return;
        }
        throw new Error("Deleting folders requires Stratomicon deleteFolder or system_fs:write support.");
    }
    if (entry.documentId && typeof transport?.deleteEntity === "function") {
        await transport.deleteEntity(entry.documentId);
        return;
    }
    if (entry.documentId && typeof transport?.deleteDocument === "function") {
        await transport.deleteDocument(entry.documentId);
        return;
    }
    if (typeof filesApi?.deleteVaultFile === "function") {
        await filesApi.deleteVaultFile(entry.path);
        return;
    }
    throw new Error("Deleting non-.nom files requires Stratomicon deleteVaultFile or system_fs:write support.");
}

/**
 * Returns true when any segment of a vault-relative path starts with `.`.
 * @param {string} relativePath Vault-relative path.
 * @returns {boolean}
 */
function isHiddenVaultPath(relativePath) {
    return relativePath.split("/").some((segment) => segment.startsWith("."));
}

/**
 * Loads raw vault files and folders via transport with snapshot fallback.
 * @param {Readonly<ScopedPluginTransport>} transport Scoped host transport.
 * @param {ShellPluginApi} shell Host Shell API.
 * @returns {Promise<{ files: Array<VaultFileEntry>, folders: Array<string> }>}
 */
async function loadRawVaultSnapshot(transport, shell) {
    try {
        const hasFiles = typeof transport?.listVaultFiles === "function";
        const hasFolders = typeof transport?.listFolders === "function";
        if (hasFiles || hasFolders) {
            const [filesList, foldersList] = await Promise.all([
                hasFiles ? transport.listVaultFiles() : Promise.resolve([]),
                hasFolders ? transport.listFolders() : Promise.resolve([]),
            ]);
            return {
                files: Array.isArray(filesList) ? filesList : [],
                folders: Array.isArray(foldersList) ? foldersList : [],
            };
        }
    } catch {
        // Fall through to cached vault snapshot if transport listing transiently fails.
    }
    const snapshot = shell.getVaultSnapshot?.();
    return {
        files: Array.isArray(snapshot?.files) ? snapshot.files : [],
        folders: Array.isArray(snapshot?.folders) ? snapshot.folders : [],
    };
}

/**
 * Moves one vault file or folder into `targetDir` while honoring `conflictPolicy`.
 * @param {{
 *   conflictPolicy: "fail" | "overwrite" | "rename" | "skip",
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   filesApi: Readonly<PluginFilesApi> | undefined,
 *   targetByLowerName: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   targetDir: string,
 *   targetSiblings: Set<string>,
 *   transport: Readonly<ScopedPluginTransport>,
 * }} options Move operation arguments.
 * @returns {Promise<SystemFsBatchOutcome>}
 */
async function moveVaultEntryWithPolicy(options) {
    const { conflictPolicy, entry, filesApi, targetByLowerName, targetDir, targetSiblings, transport } = options;
    const directPath = joinDirectoryPath(targetDir, entry.name, "vault");
    if (directPath === entry.path) {
        return { destinationPath: directPath, errorCode: null, sourcePath: entry.path, status: "ok" };
    }
    if (entry.isDir && (targetDir === entry.path || targetDir.startsWith(`${entry.path}/`))) {
        throw new Error("Cannot move a folder into itself.");
    }

    const existing = targetByLowerName.get(entry.name.toLowerCase()) ?? null;
    let targetName = entry.name;
    if (existing !== null && existing.path !== entry.path) {
        if (conflictPolicy === "fail") {
            return { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entry.path, status: "error" };
        }
        if (conflictPolicy === "skip") {
            return { destinationPath: null, errorCode: null, sourcePath: entry.path, status: "skipped" };
        }
        if (conflictPolicy === "rename") {
            targetName = buildUniqueCopyName(entry.name, targetSiblings);
        } else if (conflictPolicy === "overwrite") {
            await deleteSingleVaultEntry(existing, filesApi, transport);
        }
    }

    const destinationPath = await moveSingleVaultEntry(entry, targetDir, targetName, filesApi);
    targetSiblings.add(targetName.toLowerCase());
    targetByLowerName.set(targetName.toLowerCase(), { ...entry, name: targetName, path: destinationPath });
    return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
}

/**
 * Moves one vault file or folder into `targetDir` with explicit `targetName`.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Entry to move.
 * @param {string} targetDir Target vault-relative folder (`""` for root).
 * @param {string} targetName Destination entry name.
 * @param {Readonly<PluginFilesApi> | undefined} filesApi Plugin files API.
 * @returns {Promise<string>}
 */
async function moveSingleVaultEntry(entry, targetDir, targetName, filesApi) {
    const targetPath = joinDirectoryPath(targetDir, targetName, "vault");
    if (targetPath === entry.path) {
        return targetPath;
    }
    if (entry.isDir) {
        if (typeof filesApi?.moveFolder === "function") {
            await filesApi.moveFolder(entry.path, targetPath);
            return targetPath;
        }
        throw new Error("Moving folders requires Stratomicon moveFolder or system_fs:write support.");
    }
    if (typeof filesApi?.moveVaultFile !== "function") {
        throw new Error("Moving files is unavailable in this host.");
    }
    await filesApi.moveVaultFile(entry.path, targetPath);
    return targetPath;
}

/**
 * Normalizes an optional conflict policy token into one of `"fail"`, `"overwrite"`, `"rename"`, or `"skip"`.
 * @param {unknown} rawPolicy Raw conflict policy token.
 * @returns {"fail" | "overwrite" | "rename" | "skip"}
 */
function normalizeVaultConflictPolicy(rawPolicy) {
    if (rawPolicy === "overwrite" || rawPolicy === "rename" || rawPolicy === "skip") {
        return rawPolicy;
    }
    return "fail";
}

/**
 * Normalizes one raw `VaultFileEntry` into an `ExplorerEntry` or `null`.
 * @param {VaultFileEntry | null | undefined} raw Raw vault file entry.
 * @param {boolean} includeHidden Whether dot-prefixed entries are retained.
 * @returns {import("./fs_adapter.js").ExplorerEntry | null}
 */
function normalizeVaultFile(raw, includeHidden) {
    if (!raw || typeof raw !== "object" || !isSafeVaultRelativePath(raw.relativePath)) {
        return null;
    }
    const hidden = Boolean(raw.isHidden || isHiddenVaultPath(raw.relativePath));
    if (!includeHidden && hidden) {
        return null;
    }
    const slashIndex = raw.relativePath.lastIndexOf("/");
    const name = raw.fileName || (slashIndex >= 0 ? raw.relativePath.slice(slashIndex + 1) : raw.relativePath);
    const extension = extractLowercaseExtension(name);
    const entityId =
        typeof raw.entityId === "string"
            ? raw.entityId
            : typeof raw.documentId === "string"
              ? raw.documentId
              : null;
    return {
        childCount: null,
        createdAtMs: typeof raw.createdAtMs === "number" ? raw.createdAtMs : null,
        documentId: entityId,
        extension,
        isDir: false,
        isExecutable: false,
        isHidden: hidden,
        isNom: Boolean(raw.isNom || extension === "nom"),
        isReadonly: false,
        isSymlink: false,
        mimeType: typeof raw.mimeType === "string" ? raw.mimeType : "",
        modifiedAtMs: typeof raw.modifiedAtMs === "number" ? raw.modifiedAtMs : null,
        name,
        originalPath: null,
        path: raw.relativePath,
        permissionsText: null,
        sizeBytes: typeof raw.sizeBytes === "number" && Number.isFinite(raw.sizeBytes) ? raw.sizeBytes : 0,
        symlinkTarget: null,
        trashId: null,
    };
}
