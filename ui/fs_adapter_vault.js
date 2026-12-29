// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Stratomicon Vault v1 fallback filesystem adapter projecting flat vault listings into
 * navigable directories, child counts, recents, and v1-compatible file/folder mutations.
 */

import {
    boundOpenSiblingPaths,
    buildOpenFileOptions,
    extractLowercaseExtension,
    getParentPath,
    isSafeSingleSegment,
    isSafeVaultRelativePath,
    joinDirectoryPath,
    matchesSearchFilter,
    parseSearchQuery,
} from "./file_browser_model.js";
import { createCodedError } from "./fs_adapter_outcome_helpers.js";
import {
    deleteSingleVaultEntry,
    runVaultTransferBatch,
} from "./fs_adapter_vault_ops.js";

const MAX_JOB_ID_LENGTH = 128;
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

/**
 * Creates the Vault v1 fallback adapter backed strictly by `context.transport` and `context.files`.
 * @param {ShellPluginContext} context Host plugin context.
 * @returns {import("./fs_adapter.js").ExplorerFsAdapter}
 */
export function createVaultFallbackAdapter(context) {
    const { files, shell, transport } = context;
    /** @type {Map<string, { cancelled: boolean }>} */
    const activeVaultJobs = new Map();
    /** @type {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>} */
    const recentEntriesByVault = new Map();
    /** @type {Promise<{ files: Array<VaultFileEntry>, folders: Array<string> }> | null} */
    let pendingSnapshotPromise = null;
    /** @type {number | null} */
    let pendingSnapshotEpoch = null;
    let lastKnownVaultPath = "";

    const readVaultEpoch = () => {
        if (typeof shell.getVaultEpoch !== "function") {
            return null;
        }
        const epoch = shell.getVaultEpoch();
        return typeof epoch === "number" && Number.isFinite(epoch) ? epoch : null;
    };

    /** @type {number | null} */
    let lastKnownVaultEpoch = readVaultEpoch();

    const resolveActiveVaultKeyAsync = async () => {
        const epochBefore = readVaultEpoch();
        if (epochBefore !== lastKnownVaultEpoch) {
            lastKnownVaultPath = "";
            lastKnownVaultEpoch = epochBefore;
        }
        if (typeof shell.getVaultSnapshot === "function") {
            try {
                const snapshot = await Promise.resolve(shell.getVaultSnapshot());
                const epochAfter = readVaultEpoch();
                if (epochAfter !== epochBefore) {
                    lastKnownVaultPath = "";
                    lastKnownVaultEpoch = epochAfter;
                    return epochAfter !== null ? `epoch:${epochAfter}` : "";
                }
                if (typeof snapshot?.vaultPath === "string" && snapshot.vaultPath.length > 0) {
                    lastKnownVaultPath = snapshot.vaultPath;
                    lastKnownVaultEpoch = epochAfter;
                    return snapshot.vaultPath;
                }
                lastKnownVaultPath = "";
                lastKnownVaultEpoch = epochAfter;
                return epochAfter !== null ? `epoch:${epochAfter}` : "";
            } catch {
                const epochAfter = readVaultEpoch();
                if (epochAfter !== lastKnownVaultEpoch) {
                    lastKnownVaultPath = "";
                    lastKnownVaultEpoch = epochAfter;
                }
            }
        }
        if (lastKnownVaultPath.length > 0) {
            return lastKnownVaultPath;
        }
        return lastKnownVaultEpoch !== null ? `epoch:${lastKnownVaultEpoch}` : "";
    };

    const recordRecent = async (entry) => {
        const vaultKey = await resolveActiveVaultKeyAsync();
        recordVaultRecentEntry(recentEntriesByVault, vaultKey, entry);
    };

    const pruneRecentPath = async (targetPath, isDir = false) => {
        const vaultKey = await resolveActiveVaultKeyAsync();
        pruneVaultRecentPath(recentEntriesByVault, vaultKey, targetPath, isDir);
    };

    const loadVaultProjection = async (includeHidden) => {
        const currentEpoch = readVaultEpoch();
        if (pendingSnapshotPromise === null || pendingSnapshotEpoch !== currentEpoch) {
            const requestEpoch = currentEpoch;
            const activePromise = loadRawVaultSnapshot(transport, shell).finally(() => {
                if (pendingSnapshotPromise === activePromise) {
                    pendingSnapshotPromise = null;
                    pendingSnapshotEpoch = null;
                }
            });
            pendingSnapshotPromise = activePromise;
            pendingSnapshotEpoch = requestEpoch;
        }
        const snapshot = await pendingSnapshotPromise;
        return buildVaultDirectoryProjection(snapshot.files, snapshot.folders, includeHidden);
    };

    const runTrackedVaultJob = async (rawJobId, executor) => {
        const jobId = normalizeVaultJobId(rawJobId);
        if (jobId.length === 0) {
            return executor(() => false);
        }
        const token = { cancelled: false };
        activeVaultJobs.set(jobId, token);
        try {
            return await executor(() => token.cancelled);
        } finally {
            if (activeVaultJobs.get(jobId) === token) {
                activeVaultJobs.delete(jobId);
            }
        }
    };

    return {
        async cancelJob(jobId) {
            const safeJobId = normalizeVaultJobId(jobId);
            if (safeJobId.length === 0) {
                return false;
            }
            const token = activeVaultJobs.get(safeJobId);
            if (!token) {
                return false;
            }
            token.cancelled = true;
            return true;
        },
        async compressEntries() {
            throw new Error("Compress requires Stratomicon desktop system_fs:write host support.");
        },
        copyEntries: (entries, targetDir, options = {}) =>
            runTrackedVaultJob(options?.jobId, (isCancelled) =>
                runVaultTransferBatch({
                    entries,
                    filesApi: files,
                    isCancelled,
                    loadProjection: loadVaultProjection,
                    mode: "copy",
                    options,
                    pruneRecentPath,
                    targetDir,
                    transport,
                })
            ),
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
            if (typeof files?.createRawTextFile === "function") {
                await files.createRawTextFile(targetPath, "");
                return;
            }
            if (typeof transport?.createRawTextFile === "function") {
                await transport.createRawTextFile(targetPath, "");
                return;
            }
            if (typeof transport?.saveRawTextFile === "function") {
                await transport.saveRawTextFile(targetPath, "");
                return;
            }
            throw new Error("File creation is unavailable in this host.");
        },
        async deletePermanently(entries, options = {}) {
            await runTrackedVaultJob(options?.jobId, async (isCancelled) => {
                for (const entry of entries) {
                    if (isCancelled()) {
                        throw createCodedError("Operation cancelled.", "system_fs_job_cancelled");
                    }
                    await deleteSingleVaultEntry(entry, files, transport);
                    await pruneRecentPath(entry.path, Boolean(entry.isDir));
                }
            });
        },
        async emptyTrash() {
            throw new Error("OS Trash requires Stratomicon system_fs:trash host support.");
        },
        getCapabilities: async () => buildVaultCapabilities(files, shell, transport),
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
            const vaultKey = await resolveActiveVaultKeyAsync();
            const active = recentEntriesByVault.get(vaultKey);
            return active ? [...active] : [];
        },
        async listTrash() {
            return [];
        },
        moveEntries: (entries, targetDir, options = {}) =>
            runTrackedVaultJob(options?.jobId, (isCancelled) =>
                runVaultTransferBatch({
                    entries,
                    filesApi: files,
                    isCancelled,
                    loadProjection: loadVaultProjection,
                    mode: "move",
                    options,
                    pruneRecentPath,
                    targetDir,
                    transport,
                })
            ),
        async openEntry(entry, _appId = null, options = undefined) {
            if (!isSafeVaultRelativePath(entry?.path)) {
                throw new Error("Invalid entry path.");
            }
            if (typeof shell?.openVaultFile === "function") {
                const siblings = normalizeVaultOpenSiblings(options?.siblings, entry.path);
                const openOptions = buildOpenFileOptions(entry?.mimeType, siblings);
                const opened = await Promise.resolve(
                    openOptions ? shell.openVaultFile(entry.path, openOptions) : shell.openVaultFile(entry.path)
                );
                if (opened !== false) {
                    await recordRecent(entry);
                }
                return;
            }
            if (typeof transport?.openFileExternally === "function") {
                const opened = await Promise.resolve(transport.openFileExternally(entry.path));
                if (opened !== false) {
                    await recordRecent(entry);
                }
                return;
            }
            throw new Error("Opening files is unavailable in this host.");
        },
        async openExternally(entry) {
            if (!isSafeVaultRelativePath(entry?.path)) {
                throw new Error("Invalid entry path.");
            }
            if (typeof transport?.openFileExternally !== "function") {
                throw new Error("Opening files externally is unavailable in this host.");
            }
            await transport.openFileExternally(entry.path);
            await recordRecent(entry);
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
                await pruneRecentPath(entry.path, true);
                return null;
            }
            if (typeof files?.moveVaultFile !== "function") {
                throw new Error("File renaming is unavailable in this host.");
            }
            if (nextPath !== entry.path) {
                await files.moveVaultFile(entry.path, nextPath);
                await pruneRecentPath(entry.path, false);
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
 * Builds the capability descriptor for Vault fallback mode from active host APIs.
 * @param {Readonly<PluginFilesApi> | undefined} files Plugin files API.
 * @param {ShellPluginApi} shell Host Shell API.
 * @param {Readonly<ScopedPluginTransport>} transport Scoped host transport.
 * @returns {Promise<import("./fs_adapter.js").ExplorerCapabilities>}
 */
async function buildVaultCapabilities(files, shell, transport) {
    const platformCaps = await Promise.resolve(shell.getPlatformCapabilities?.()).catch(() => null);
    const hasTextCreate =
        typeof files?.createRawTextFile === "function" ||
        typeof transport?.createRawTextFile === "function" ||
        typeof transport?.saveRawTextFile === "function";
    return {
        canChmod: false,
        canCompress: false,
        canCopy:
            typeof files?.copyVaultFile === "function" ||
            (typeof transport?.readVaultFileBase64 === "function" && hasTextCreate),
        canCopyFolder: typeof files?.copyFolder === "function",
        canDeleteNonNom: typeof files?.deleteVaultFile === "function",
        canMoveFolder: typeof files?.moveFolder === "function",
        canOpenExternally: Boolean(
            typeof transport?.openFileExternally === "function" && platformCaps?.externalOpenSupported !== false
        ),
        canOpenSystemFile: false,
        canOpenTerminal: false,
        canOpenVaultFile: typeof shell?.openVaultFile === "function",
        canOpenWith: false,
        canRecents: true,
        canReveal: Boolean(
            typeof transport?.revealFileInExplorer === "function" &&
                platformCaps?.revealInExplorerSupported !== false
        ),
        canTrash: false,
        canWatch: Boolean(transport?.hasEventStream || transport?.kind === "plugin-bridge/1"),
        canWrite: Boolean(
            typeof transport?.createFolder === "function" || typeof files?.moveVaultFile === "function"
        ),
        homeLabel: "Vault",
        homePath: "",
        mode: "vault",
        pathSeparator: "/",
        platform: platformCaps?.os ?? platformCaps?.platform ?? "linux",
    };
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
    const snapshot = await Promise.resolve(shell.getVaultSnapshot?.()).catch(() => null);
    return {
        files: Array.isArray(snapshot?.files) ? snapshot.files : [],
        folders: Array.isArray(snapshot?.folders) ? snapshot.folders : [],
    };
}

/**
 * Normalizes a caller-supplied Vault job identifier into a bounded trimmed string.
 * @param {unknown} rawJobId Candidate job ID.
 * @returns {string}
 */
function normalizeVaultJobId(rawJobId) {
    if (typeof rawJobId !== "string") {
        return "";
    }
    const trimmed = rawJobId.trim();
    return trimmed.length > 0 && trimmed.length <= MAX_JOB_ID_LENGTH ? trimmed : "";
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
 * Validates, deduplicates, and bounds vault-relative sibling paths around `activeRelativePath`.
 * Returns `null` when empty or when `activeRelativePath` is absent from the validated list.
 * @param {unknown} rawSiblings Candidate sibling path list.
 * @param {string} activeRelativePath Opened vault-relative path.
 * @returns {Array<string> | null}
 */
function normalizeVaultOpenSiblings(rawSiblings, activeRelativePath) {
    if (!Array.isArray(rawSiblings) || rawSiblings.length === 0) {
        return null;
    }
    const seen = new Set();
    /** @type {Array<string>} */
    const validPaths = [];
    let currentIndex = -1;
    const cappedLength = Math.min(rawSiblings.length, MAX_VAULT_ENTRIES);
    for (let index = 0; index < cappedLength; index += 1) {
        const candidate = rawSiblings[index];
        if (typeof candidate !== "string") {
            continue;
        }
        const trimmed = candidate.trim();
        if (!isSafeVaultRelativePath(trimmed) || seen.has(trimmed)) {
            continue;
        }
        seen.add(trimmed);
        if (trimmed === activeRelativePath) {
            currentIndex = validPaths.length;
        }
        validPaths.push(trimmed);
    }
    return currentIndex >= 0 ? boundOpenSiblingPaths(validPaths, currentIndex) : null;
}

/**
 * Removes deleted or moved entries (plus descendants when `isDir` is true) from the vault recents list.
 * @param {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>} recentMap Recents map keyed by vault path.
 * @param {string} vaultKey Active vault key.
 * @param {string} targetPath Removed or renamed entry path.
 * @param {boolean} isDir True when `targetPath` is a directory.
 */
function pruneVaultRecentPath(recentMap, vaultKey, targetPath, isDir) {
    const current = recentMap.get(vaultKey);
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
    recentMap.set(vaultKey, retained);
}

/**
 * Records an opened entry at the front of the bounded LRU recents cache for `vaultKey`.
 * @param {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>} recentMap Recents map keyed by vault path.
 * @param {string} vaultKey Active vault key.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Opened entry.
 */
function recordVaultRecentEntry(recentMap, vaultKey, entry) {
    const current = recentMap.get(vaultKey) ?? [];
    const filtered = current.filter((item) => item.path !== entry.path);
    filtered.unshift({ ...entry, modifiedAtMs: entry.modifiedAtMs ?? Date.now() });
    if (filtered.length > MAX_RECENTS) {
        filtered.length = MAX_RECENTS;
    }
    recentMap.delete(vaultKey);
    recentMap.set(vaultKey, filtered);
    if (recentMap.size > MAX_TRACKED_VAULTS) {
        const oldestKey = recentMap.keys().next().value;
        if (typeof oldestKey === "string") {
            recentMap.delete(oldestKey);
        }
    }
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
