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
const MAX_TRACKED_VAULTS = 16;
const MAX_VAULT_ENTRIES = 20_000;
const SPECIAL_PLACE_ICONS = Object.freeze({
    documents: "documents",
    downloads: "download",
    music: "music",
    pictures: "image",
    videos: "video",
});
const TRAILING_SLASHES_PATTERN = /\/+$/;
const UTF8_DECODER_FATAL = new TextDecoder("utf-8", { fatal: true });

/**
 * Creates the Vault v1 fallback adapter backed strictly by `context.transport` and `context.files`.
 * @param {ShellPluginContext} context Host plugin context.
 * @returns {import("./fs_adapter.js").ExplorerFsAdapter}
 */
export function createVaultFallbackAdapter(context) {
    const { files, shell, transport } = context;
    /** @type {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>} */
    const recentEntriesByVault = new Map();
    /** @type {Promise<{ files: Array<VaultFileEntry>, folders: Array<string> }> | null} */
    let pendingSnapshotPromise = null;

    const resolveActiveVaultKey = () => {
        const vaultPath = shell.getVaultSnapshot?.()?.vaultPath;
        return typeof vaultPath === "string" ? vaultPath : "";
    };

    const recordRecent = (entry) => {
        const vaultKey = resolveActiveVaultKey();
        const current = recentEntriesByVault.get(vaultKey) ?? [];
        const filtered = current.filter((item) => item.path !== entry.path);
        filtered.unshift({ ...entry, modifiedAtMs: entry.modifiedAtMs ?? Date.now() });
        if (filtered.length > MAX_RECENTS) {
            filtered.length = MAX_RECENTS;
        }
        recentEntriesByVault.delete(vaultKey);
        recentEntriesByVault.set(vaultKey, filtered);
        if (recentEntriesByVault.size > MAX_TRACKED_VAULTS) {
            const oldestKey = recentEntriesByVault.keys().next().value;
            if (typeof oldestKey === "string") {
                recentEntriesByVault.delete(oldestKey);
            }
        }
    };

    const pruneRecentPath = (targetPath, isDir = false) => {
        const vaultKey = resolveActiveVaultKey();
        const current = recentEntriesByVault.get(vaultKey);
        if (!current || current.length === 0) {
            return;
        }
        const prefix = `${targetPath}/`;
        const retained = current.filter((item) => {
            if (item.path === targetPath) {
                return false;
            }
            return !(isDir && item.path.startsWith(prefix));
        });
        recentEntriesByVault.set(vaultKey, retained);
    };

    const loadSnapshotCoalesced = () => {
        if (pendingSnapshotPromise !== null) {
            return pendingSnapshotPromise;
        }
        pendingSnapshotPromise = loadRawVaultSnapshot(transport, shell).finally(() => {
            pendingSnapshotPromise = null;
        });
        return pendingSnapshotPromise;
    };

    const loadVaultProjection = async (includeHidden) => {
        const snapshot = await loadSnapshotCoalesced();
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
                (typeof transport?.readVaultFileBase64 === "function" &&
                    typeof transport?.saveRawTextFile === "function"),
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
                try {
                    const outcome = await copyVaultEntryWithPolicy({
                        conflictPolicy,
                        entry,
                        filesApi: files,
                        pruneRecentPath,
                        targetByLowerName,
                        targetDir,
                        targetSiblings,
                        transport,
                    });
                    outcomes.push(outcome);
                    classifyBatchOutcome(outcome, succeeded, skipped, failed);
                } catch (error) {
                    const failedOutcome = buildVaultErrorOutcome(entry?.path, error);
                    outcomes.push(failedOutcome);
                    failed.push(failedOutcome);
                }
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
                pruneRecentPath(entry.path, Boolean(entry.isDir));
            }
        },
        async duplicateEntries(entries, parentPath, siblingNames) {
            if (parentPath !== "" && !isSafeVaultRelativePath(parentPath)) {
                throw new Error("Invalid target folder path.");
            }
            const createdNames = [];
            const occupied = new Set(Array.from(siblingNames, (name) => String(name).toLowerCase()));
            for (const entry of entries) {
                if (
                    !isSafeVaultRelativePath(entry?.path) ||
                    typeof entry?.name !== "string" ||
                    entry.name.length === 0 ||
                    entry.name.includes("/")
                ) {
                    throw new Error("Invalid entry path.");
                }
                if (entry.isDir) {
                    throw new Error("Duplicating folders requires Stratomicon system_fs:write support.");
                }
                const nextName = buildUniqueCopyName(entry.name, occupied, { alreadyLowercaseSet: true });
                const targetPath = joinDirectoryPath(parentPath, nextName, "vault");
                if (!isSafeVaultRelativePath(targetPath)) {
                    throw new Error("Target file path is invalid.");
                }
                await copySingleVaultFile(entry.path, targetPath, files, transport);
                occupied.add(nextName.toLowerCase());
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
            const projection = await loadVaultProjection(Boolean(options?.includeHidden));
            return {
                entries: projection.childrenByDir.get(dirPath) ?? [],
                parentPath: getParentPath(dirPath, "vault"),
                path: dirPath,
                truncated: projection.truncated,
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
            const active = recentEntriesByVault.get(resolveActiveVaultKey());
            return active ? [...active] : [];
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
                try {
                    const outcome = await moveVaultEntryWithPolicy({
                        conflictPolicy,
                        entry,
                        filesApi: files,
                        pruneRecentPath,
                        targetByLowerName,
                        targetDir,
                        targetSiblings,
                        transport,
                    });
                    outcomes.push(outcome);
                    classifyBatchOutcome(outcome, succeeded, skipped, failed);
                } catch (error) {
                    const failedOutcome = buildVaultErrorOutcome(entry?.path, error);
                    outcomes.push(failedOutcome);
                    failed.push(failedOutcome);
                }
            }
            return { failed, outcomes, skipped, succeeded };
        },
        async openEntry(entry) {
            if (!isSafeVaultRelativePath(entry?.path)) {
                throw new Error("Invalid entry path.");
            }
            if (typeof transport?.openFileExternally !== "function") {
                throw new Error("Opening files externally is unavailable in this host.");
            }
            await transport.openFileExternally(entry.path);
            recordRecent(entry);
        },
        async openTerminal() {
            throw new Error("Open Terminal Here requires Stratomicon os:launch host support.");
        },
        async renameEntry(entry, newName) {
            if (!isSafeSingleSegment(newName)) {
                throw new Error("Enter a valid replacement name without slashes or traversal.");
            }
            if (!isSafeVaultRelativePath(entry?.path)) {
                throw new Error("Invalid entry path.");
            }
            const parent = getParentPath(entry.path, "vault") ?? "";
            const nextPath = joinDirectoryPath(parent, newName, "vault");
            if (!isSafeVaultRelativePath(nextPath)) {
                throw new Error("Target path is invalid.");
            }
            if (entry.isDir) {
                if (typeof files?.renameFolder !== "function") {
                    throw new Error("Folder renaming is unavailable in this host.");
                }
                await files.renameFolder(entry.path, newName);
                pruneRecentPath(entry.path, true);
                return null;
            }
            if (typeof files?.moveVaultFile !== "function") {
                throw new Error("File renaming is unavailable in this host.");
            }
            if (nextPath !== entry.path) {
                await files.moveVaultFile(entry.path, nextPath);
                pruneRecentPath(entry.path, false);
            }
            return null;
        },
        async restoreTrashEntries() {
            throw new Error("Restoring from Trash requires Stratomicon system_fs:trash host support.");
        },
        async revealInExplorer(entry) {
            if (!isSafeVaultRelativePath(entry?.path)) {
                throw new Error("Invalid entry path.");
            }
            if (typeof transport?.revealFileInExplorer === "function") {
                await transport.revealFileInExplorer(entry.path);
            }
        },
        async searchDirectory(rootPath, rawQuery, options = {}) {
            if (typeof rootPath !== "string") {
                throw new Error("Invalid vault folder path.");
            }
            const normalizedRoot = rootPath.replace(TRAILING_SLASHES_PATTERN, "");
            if (rootPath.length > 0 && !isSafeVaultRelativePath(normalizedRoot)) {
                throw new Error("Invalid vault folder path.");
            }
            const parsed = parseSearchQuery(rawQuery);
            const projection = await loadVaultProjection(Boolean(options?.includeHidden));
            const prefix = normalizedRoot.length > 0 ? `${normalizedRoot}/` : "";
            return projection.allEntries.filter(
                (entry) =>
                    (!prefix || entry.path.startsWith(prefix)) &&
                    matchesSearchFilter(entry, parsed, normalizedRoot)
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
            return (
                projection.entryByPath.get(entryPath) ??
                projection.entryByLowerPath.get(entryPath.toLowerCase()) ??
                null
            );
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
 * Adds a vault folder and all its missing ancestor paths into `targetSet`, short-circuiting on already-seen ancestors.
 * @param {string} folderPath Normalized vault folder path.
 * @param {Set<string>} targetSet Destination folder set.
 */
function addVaultAncestorFolders(folderPath, targetSet) {
    let current = folderPath;
    while (current.length > 0 && !targetSet.has(current)) {
        targetSet.add(current);
        const slashIndex = current.lastIndexOf("/");
        current = slashIndex >= 0 ? current.slice(0, slashIndex) : "";
    }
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
 * Projects flat vault file and folder lists into per-directory child maps, lookup indices, and folder item counts.
 * @param {Array<VaultFileEntry>} rawFiles Flat vault file list.
 * @param {Array<string>} rawFolders Flat vault folder list.
 * @param {boolean} includeHidden Whether dot-prefixed entries are retained.
 * @returns {VaultProjection}
 */
function buildVaultDirectoryProjection(rawFiles, rawFolders, includeHidden) {
    const truncated = rawFiles.length > MAX_VAULT_ENTRIES || rawFolders.length > MAX_VAULT_ENTRIES;
    const { fileRecords, folderSet } = collectProjectionInputs(rawFiles, rawFolders, includeHidden);
    const indexed = indexProjectionEntries(folderSet, fileRecords);
    return { ...indexed, truncated };
}

/**
 * Converts a caught vault per-entry error into a structured `SystemFsBatchOutcome` failure record.
 * @param {unknown} sourcePath Source entry path.
 * @param {unknown} error Caught exception.
 * @returns {SystemFsBatchOutcome}
 */
function buildVaultErrorOutcome(sourcePath, error) {
    const record = error && typeof error === "object" ? /** @type {{ code?: unknown }} */ (error) : null;
    const errorCode =
        typeof record?.code === "string" && record.code.length > 0 ? record.code : "operation_failed";
    return {
        destinationPath: null,
        errorCode,
        sourcePath: typeof sourcePath === "string" ? sourcePath : "",
        status: "error",
    };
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
 * Deduplicates raw vault files, precomputes parent paths once, and collects all safe ancestor folders.
 * @param {Array<VaultFileEntry>} rawFiles Flat vault file list.
 * @param {Array<string>} rawFolders Flat vault folder list.
 * @param {boolean} includeHidden Whether dot-prefixed entries are retained.
 * @returns {{ fileRecords: Array<{ entry: import("./fs_adapter.js").ExplorerEntry, parentPath: string }>, folderSet: Set<string> }}
 */
function collectProjectionInputs(rawFiles, rawFolders, includeHidden) {
    const folderSet = new Set();
    const seenFilePaths = new Set();
    /** @type {Array<{ entry: import("./fs_adapter.js").ExplorerEntry, parentPath: string }>} */
    const fileRecords = [];
    const cappedFiles = Math.min(rawFiles.length, MAX_VAULT_ENTRIES);

    for (let index = 0; index < cappedFiles; index += 1) {
        const entry = normalizeVaultFile(rawFiles[index], includeHidden);
        if (entry === null || seenFilePaths.has(entry.path)) {
            continue;
        }
        seenFilePaths.add(entry.path);
        const parentPath = getParentPath(entry.path, "vault") ?? "";
        fileRecords.push({ entry, parentPath });
        addVaultAncestorFolders(parentPath, folderSet);
    }

    const cappedFolders = Math.min(rawFolders.length, MAX_VAULT_ENTRIES);
    for (let index = 0; index < cappedFolders; index += 1) {
        const folderPath = rawFolders[index];
        if (isSafeVaultRelativePath(folderPath) && (includeHidden || !isHiddenVaultPath(folderPath))) {
            addVaultAncestorFolders(folderPath, folderSet);
        }
    }

    return { fileRecords, folderSet };
}

/**
 * Copies a single file inside Vault v1 fallback using host `copyVaultFile` or text read/write.
 * @param {string} sourcePath Source vault-relative path.
 * @param {string} targetPath Destination vault-relative path.
 * @param {Readonly<PluginFilesApi> | undefined} filesApi Plugin files API.
 * @param {Readonly<ScopedPluginTransport>} transport Scoped host transport.
 */
async function copySingleVaultFile(sourcePath, targetPath, filesApi, transport) {
    if (!isSafeVaultRelativePath(sourcePath) || !isSafeVaultRelativePath(targetPath)) {
        throw createCodedError("Invalid vault file path.", "invalid_path");
    }
    if (typeof filesApi?.copyVaultFile === "function") {
        await filesApi.copyVaultFile(sourcePath, targetPath);
        return;
    }
    if (
        typeof transport?.readVaultFileBase64 === "function" &&
        typeof transport?.saveRawTextFile === "function"
    ) {
        const decoded = await readValidatedVaultTextPayload(sourcePath, transport);
        await transport.saveRawTextFile(targetPath, decoded);
        return;
    }
    throw createCodedError(
        "Copying files requires Stratomicon system_fs:write host support.",
        "capability_unavailable"
    );
}

/**
 * Copies one vault file into `targetDir` while honoring `conflictPolicy` without destructive pre-deletes.
 * @param {{
 *   conflictPolicy: "fail" | "overwrite" | "rename" | "skip",
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   filesApi: Readonly<PluginFilesApi> | undefined,
 *   pruneRecentPath: (path: string, isDir?: boolean) => void,
 *   targetByLowerName: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   targetDir: string,
 *   targetSiblings: Set<string>,
 *   transport: Readonly<ScopedPluginTransport>,
 * }} options Copy operation arguments.
 * @returns {Promise<SystemFsBatchOutcome>}
 */
async function copyVaultEntryWithPolicy(options) {
    const {
        conflictPolicy,
        entry,
        filesApi,
        pruneRecentPath,
        targetByLowerName,
        targetDir,
        targetSiblings,
        transport,
    } = options;
    if (
        !isSafeVaultRelativePath(entry?.path) ||
        typeof entry?.name !== "string" ||
        entry.name.length === 0 ||
        entry.name.includes("/")
    ) {
        throw createCodedError("Invalid entry path.", "invalid_path");
    }
    if (entry.isDir) {
        throw createCodedError(
            "Copying folders requires Stratomicon system_fs:write support.",
            "unsupported_folder_copy"
        );
    }
    const hasNativeCopy = typeof filesApi?.copyVaultFile === "function";
    const hasTextCopy =
        typeof transport?.readVaultFileBase64 === "function" &&
        typeof transport?.saveRawTextFile === "function";
    if (!hasNativeCopy && !hasTextCopy) {
        throw createCodedError(
            "Copying files requires Stratomicon system_fs:write host support.",
            "capability_unavailable"
        );
    }

    const existing = targetByLowerName.get(entry.name.toLowerCase()) ?? null;
    let targetName = entry.name;
    if (existing !== null) {
        if (conflictPolicy === "fail") {
            return { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entry.path, status: "error" };
        }
        if (conflictPolicy === "skip") {
            return { destinationPath: null, errorCode: null, sourcePath: entry.path, status: "skipped" };
        }
        if (conflictPolicy === "rename") {
            targetName = buildUniqueCopyName(entry.name, targetSiblings, { alreadyLowercaseSet: true });
        }
    }

    const destinationPath = joinDirectoryPath(targetDir, targetName, "vault");
    if (!isSafeVaultRelativePath(destinationPath)) {
        throw createCodedError("Target file path is invalid.", "invalid_path");
    }
    if (conflictPolicy === "overwrite" && destinationPath === entry.path) {
        return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
    }

    /** @type {string | null} */
    let decodedPayload = null;
    if (!hasNativeCopy) {
        decodedPayload = await readValidatedVaultTextPayload(entry.path, transport);
    }
    if (existing !== null && conflictPolicy === "overwrite" && existing.path !== entry.path) {
        const usesRawSaveOnly = !existing.isDir && !hasNativeCopy && existing.path === destinationPath;
        if (!usesRawSaveOnly) {
            await deleteSingleVaultEntry(existing, filesApi, transport);
            pruneRecentPath(existing.path, existing.isDir);
        }
    }

    if (hasNativeCopy) {
        await filesApi.copyVaultFile(entry.path, destinationPath);
    } else {
        await transport.saveRawTextFile(destinationPath, /** @type {string} */ (decodedPayload));
    }
    targetSiblings.add(targetName.toLowerCase());
    targetByLowerName.set(targetName.toLowerCase(), { ...entry, name: targetName, path: destinationPath });
    return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
}

/**
 * Creates a standard `Error` instance annotated with a structured `code` string.
 * @param {string} message Human-readable error message.
 * @param {string} code Structured error code.
 * @returns {Error & { code: string }}
 */
function createCodedError(message, code) {
    return Object.assign(new Error(message), { code });
}

/**
 * Constructs a monomorphic synthetic `ExplorerEntry` for a vault directory path.
 * @param {string} folderPath Normalized vault-relative folder path.
 * @returns {import("./fs_adapter.js").ExplorerEntry}
 */
function createVaultFolderEntry(folderPath) {
    const slashIndex = folderPath.lastIndexOf("/");
    const name = slashIndex >= 0 ? folderPath.slice(slashIndex + 1) : folderPath;
    return {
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
        return UTF8_DECODER_FATAL.decode(bytes);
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
    if (!isSafeVaultRelativePath(entry?.path)) {
        throw createCodedError("Invalid entry path.", "invalid_path");
    }
    if (typeof entry.name !== "string" || entry.name.length === 0 || entry.name.includes("/")) {
        throw createCodedError("Invalid entry name.", "invalid_path");
    }
    if (entry.isDir) {
        if (typeof filesApi?.deleteFolder === "function") {
            await filesApi.deleteFolder(entry.path, { recursive: true });
            return;
        }
        throw createCodedError(
            "Deleting folders requires Stratomicon deleteFolder or system_fs:write support.",
            "capability_unavailable"
        );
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
    throw createCodedError(
        "Deleting non-.nom files requires Stratomicon deleteVaultFile or system_fs:write support.",
        "capability_unavailable"
    );
}

/**
 * Builds directory child lists, `O(1)` exact/case-insensitive lookup maps, and direct folder child counts.
 * @param {Set<string>} folderSet Unique safe folder paths.
 * @param {Array<{ entry: import("./fs_adapter.js").ExplorerEntry, parentPath: string }>} fileRecords Deduplicated file records.
 * @returns {{
 *   allEntries: Array<import("./fs_adapter.js").ExplorerEntry>,
 *   childrenByDir: Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>,
 *   entryByLowerPath: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   entryByPath: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 * }}
 */
function indexProjectionEntries(folderSet, fileRecords) {
    const childrenByDir = new Map();
    const entryByPath = new Map();
    const entryByLowerPath = new Map();
    const folderEntries = [];

    for (const folderPath of folderSet) {
        const folderEntry = createVaultFolderEntry(folderPath);
        const parentPath = getParentPath(folderPath, "vault") ?? "";
        folderEntries.push(folderEntry);
        registerDirectoryChild(childrenByDir, parentPath, folderEntry);
        entryByPath.set(folderEntry.path, folderEntry);
        entryByLowerPath.set(folderEntry.path.toLowerCase(), folderEntry);
    }

    const fileEntries = [];
    for (const record of fileRecords) {
        fileEntries.push(record.entry);
        registerDirectoryChild(childrenByDir, record.parentPath, record.entry);
        entryByPath.set(record.entry.path, record.entry);
        const lowerPath = record.entry.path.toLowerCase();
        if (!entryByLowerPath.has(lowerPath)) {
            entryByLowerPath.set(lowerPath, record.entry);
        }
    }

    for (const folderEntry of folderEntries) {
        folderEntry.childCount = (childrenByDir.get(folderEntry.path) ?? []).length;
    }

    return {
        allEntries: [...folderEntries, ...fileEntries],
        childrenByDir,
        entryByLowerPath,
        entryByPath,
    };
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
 * Moves one vault file or folder into `targetDir` with explicit `targetName`.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Entry to move.
 * @param {string} targetDir Target vault-relative folder (`""` for root).
 * @param {string} targetName Destination entry name.
 * @param {Readonly<PluginFilesApi> | undefined} filesApi Plugin files API.
 * @returns {Promise<string>}
 */
async function moveSingleVaultEntry(entry, targetDir, targetName, filesApi) {
    if (!isSafeVaultRelativePath(entry?.path)) {
        throw createCodedError("Invalid entry path.", "invalid_path");
    }
    const targetPath = joinDirectoryPath(targetDir, targetName, "vault");
    if (!isSafeVaultRelativePath(targetPath)) {
        throw createCodedError("Target path is invalid.", "invalid_path");
    }
    if (targetPath === entry.path) {
        return targetPath;
    }
    if (entry.isDir) {
        if (typeof filesApi?.moveFolder === "function") {
            await filesApi.moveFolder(entry.path, targetPath);
            return targetPath;
        }
        throw createCodedError(
            "Moving folders requires Stratomicon moveFolder or system_fs:write support.",
            "capability_unavailable"
        );
    }
    if (typeof filesApi?.moveVaultFile !== "function") {
        throw createCodedError("Moving files is unavailable in this host.", "capability_unavailable");
    }
    await filesApi.moveVaultFile(entry.path, targetPath);
    return targetPath;
}

/**
 * Moves one vault file or folder into `targetDir` while honoring `conflictPolicy` and verifying capabilities first.
 * @param {{
 *   conflictPolicy: "fail" | "overwrite" | "rename" | "skip",
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   filesApi: Readonly<PluginFilesApi> | undefined,
 *   pruneRecentPath: (path: string, isDir?: boolean) => void,
 *   targetByLowerName: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   targetDir: string,
 *   targetSiblings: Set<string>,
 *   transport: Readonly<ScopedPluginTransport>,
 * }} options Move operation arguments.
 * @returns {Promise<SystemFsBatchOutcome>}
 */
async function moveVaultEntryWithPolicy(options) {
    const {
        conflictPolicy,
        entry,
        filesApi,
        pruneRecentPath,
        targetByLowerName,
        targetDir,
        targetSiblings,
        transport,
    } = options;
    if (
        !isSafeVaultRelativePath(entry?.path) ||
        typeof entry?.name !== "string" ||
        entry.name.length === 0 ||
        entry.name.includes("/")
    ) {
        throw createCodedError("Invalid entry path.", "invalid_path");
    }
    const directPath = joinDirectoryPath(targetDir, entry.name, "vault");
    if (!isSafeVaultRelativePath(directPath)) {
        throw createCodedError("Target path is invalid.", "invalid_path");
    }
    if (directPath === entry.path) {
        return { destinationPath: directPath, errorCode: null, sourcePath: entry.path, status: "ok" };
    }
    if (entry.isDir && (targetDir === entry.path || targetDir.startsWith(`${entry.path}/`))) {
        throw createCodedError("Cannot move a folder into itself.", "self_target");
    }
    if (entry.isDir && typeof filesApi?.moveFolder !== "function") {
        throw createCodedError(
            "Moving folders requires Stratomicon moveFolder or system_fs:write support.",
            "capability_unavailable"
        );
    }
    if (!entry.isDir && typeof filesApi?.moveVaultFile !== "function") {
        throw createCodedError("Moving files is unavailable in this host.", "capability_unavailable");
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
            targetName = buildUniqueCopyName(entry.name, targetSiblings, { alreadyLowercaseSet: true });
        } else if (conflictPolicy === "overwrite") {
            await deleteSingleVaultEntry(existing, filesApi, transport);
            pruneRecentPath(existing.path, existing.isDir);
        }
    }

    const destinationPath = await moveSingleVaultEntry(entry, targetDir, targetName, filesApi);
    pruneRecentPath(entry.path, Boolean(entry.isDir));
    targetSiblings.add(targetName.toLowerCase());
    targetByLowerName.set(targetName.toLowerCase(), { ...entry, name: targetName, path: destinationPath });
    return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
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
    const basename = slashIndex >= 0 ? raw.relativePath.slice(slashIndex + 1) : raw.relativePath;
    const name =
        typeof raw.fileName === "string" && isSafeSingleSegment(raw.fileName) ? raw.fileName : basename;
    const extension = extractLowercaseExtension(name);
    const entityId =
        typeof raw.entityId === "string" && raw.entityId.length > 0
            ? raw.entityId
            : typeof raw.documentId === "string" && raw.documentId.length > 0
              ? raw.documentId
              : null;
    return {
        childCount: null,
        createdAtMs:
            typeof raw.createdAtMs === "number" && Number.isFinite(raw.createdAtMs) ? raw.createdAtMs : null,
        documentId: entityId,
        extension,
        isDir: false,
        isExecutable: false,
        isHidden: hidden,
        isNom: Boolean(raw.isNom || extension === "nom"),
        isReadonly: false,
        isSymlink: false,
        mimeType: typeof raw.mimeType === "string" ? raw.mimeType : "",
        modifiedAtMs:
            typeof raw.modifiedAtMs === "number" && Number.isFinite(raw.modifiedAtMs)
                ? raw.modifiedAtMs
                : null,
        name,
        originalPath: null,
        path: raw.relativePath,
        permissionsText: null,
        sizeBytes:
            typeof raw.sizeBytes === "number" && Number.isFinite(raw.sizeBytes) && raw.sizeBytes >= 0
                ? raw.sizeBytes
                : 0,
        symlinkTarget: null,
        trashId: null,
    };
}

/**
 * Reads and validates a UTF-8 text payload from `transport.readVaultFileBase64`, rejecting missing or binary payloads.
 * @param {string} sourcePath Source vault-relative path.
 * @param {Readonly<ScopedPluginTransport>} transport Scoped host transport.
 * @returns {Promise<string>}
 */
async function readValidatedVaultTextPayload(sourcePath, transport) {
    const binary = await transport.readVaultFileBase64(sourcePath);
    if (typeof binary?.bytesBase64 !== "string") {
        throw createCodedError("Failed to read source file content.", "read_failed");
    }
    const decoded = decodeBase64ToUtf8IfText(binary.bytesBase64);
    if (decoded === null) {
        throw createCodedError(
            "Copying binary files requires Stratomicon copyVaultFile or system_fs:write support.",
            "binary_copy_unsupported"
        );
    }
    return decoded;
}

/**
 * Registers `child` under `parentPath` inside `childrenByDir`.
 * @param {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>} childrenByDir Directory child map.
 * @param {string} parentPath Parent vault-relative path (`""` for root).
 * @param {import("./fs_adapter.js").ExplorerEntry} child Child entry.
 */
function registerDirectoryChild(childrenByDir, parentPath, child) {
    let bucket = childrenByDir.get(parentPath);
    if (!bucket) {
        bucket = [];
        childrenByDir.set(parentPath, bucket);
    }
    bucket.push(child);
}

/**
 * @typedef {{
 *   allEntries: Array<import("./fs_adapter.js").ExplorerEntry>,
 *   childrenByDir: Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>,
 *   entryByLowerPath: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   entryByPath: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   truncated: boolean,
 * }} VaultProjection
 */
