// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure Stratomicon Vault directory projection, lazy lookup indexing, file normalization,
 * sibling-list bounding, and recents LRU cache helpers extracted from `fs_adapter_vault.js`.
 */

import { MAX_RECENTS } from "../domain/file_browser_constants.js";
import { boundOpenSiblingPaths } from "../domain/file_browser_formatters.js";
import { isSafeSingleSegment, isSafeVaultRelativePath } from "../domain/file_browser_path_security.js";
import { extractLowercaseExtension } from "../domain/file_browser_paths.js";
import { isFailClosedHostError } from "./fs_adapter_outcome_helpers.js";

const MAX_TRACKED_VAULTS = 16;
const MAX_VAULT_ENTRIES = 20_000;

/**
 * Projects flat vault file and folder lists into per-directory child maps, folder item counts,
 * and lazily memoized lookup indices (`entryByPath`, `entryByLowerPath`, `allEntries`).
 * @param {Array<VaultFileEntry>} rawFiles Flat vault file list.
 * @param {Array<string>} rawFolders Flat vault folder list.
 * @param {boolean} includeHidden Whether dot-prefixed entries are retained.
 * @returns {VaultProjection}
 */
export function buildVaultDirectoryProjection(rawFiles, rawFolders, includeHidden) {
    const truncated = rawFiles.length > MAX_VAULT_ENTRIES || rawFolders.length > MAX_VAULT_ENTRIES;
    const { fileRecords, folderSet } = collectProjectionInputs(rawFiles, rawFolders, includeHidden);
    return indexProjectionEntries(folderSet, fileRecords, truncated);
}

/**
 * Constructs a monomorphic synthetic `ExplorerEntry` representing the Vault root directory (`""`).
 * @param {number | null} [childCount] Direct root child count when known.
 * @returns {import("./fs_adapter.js").ExplorerEntry}
 */
export function createVaultRootEntry(childCount = null) {
    return {
        childCount,
        createdAtMs: null,
        documentId: null,
        extension: "",
        isDir: true,
        isExecutable: false,
        isHidden: false,
        isNom: false,
        isReadonly: false,
        isSymlink: false,
        mimeType: "inode/directory",
        modifiedAtMs: null,
        name: "Vault",
        originalPath: null,
        path: "",
        permissionsText: null,
        sizeBytes: 0,
        symlinkTarget: null,
        trashId: null,
    };
}

/**
 * Extracts unique, safe, non-hidden top-level vault folder names directly from raw snapshot lists
 * without normalizing or projecting every file entry.
 * @param {Array<VaultFileEntry>} rawFiles Flat vault file list.
 * @param {Array<string>} rawFolders Flat vault folder list.
 * @returns {Array<string>}
 */
export function extractRootVaultFolders(rawFiles, rawFolders) {
    const rootFolders = new Set();
    const cappedFolders = Math.min(rawFolders.length, MAX_VAULT_ENTRIES);
    for (let index = 0; index < cappedFolders; index += 1) {
        const folderPath = rawFolders[index];
        if (typeof folderPath !== "string" || folderPath.length === 0) {
            continue;
        }
        const slashIndex = folderPath.indexOf("/");
        const rootName = slashIndex >= 0 ? folderPath.slice(0, slashIndex) : folderPath;
        if (rootName.length === 0 || rootFolders.has(rootName)) {
            continue;
        }
        if (!isHiddenVaultPath(folderPath) && isSafeVaultRelativePath(folderPath)) {
            rootFolders.add(rootName);
        }
    }

    const cappedFiles = Math.min(rawFiles.length, MAX_VAULT_ENTRIES);
    for (let index = 0; index < cappedFiles; index += 1) {
        const raw = rawFiles[index];
        if (!raw || typeof raw !== "object" || raw.isHidden || typeof raw.relativePath !== "string") {
            continue;
        }
        const slashIndex = raw.relativePath.indexOf("/");
        if (slashIndex <= 0) {
            continue;
        }
        const rootName = raw.relativePath.slice(0, slashIndex);
        if (rootFolders.has(rootName)) {
            continue;
        }
        if (!isHiddenVaultPath(raw.relativePath) && isSafeVaultRelativePath(raw.relativePath)) {
            rootFolders.add(rootName);
        }
    }

    return [...rootFolders];
}

/**
 * Loads raw vault files and folders via transport, rethrowing fail-closed auth/lifecycle errors
 * (`permission_denied`, `plugin_disabled`) and falling back to `shell.getVaultSnapshot()` only
 * when transport lacks listing methods or fails transiently AND the snapshot carries list arrays.
 * @param {Readonly<ScopedPluginTransport>} transport Scoped host transport.
 * @param {ShellPluginApi} shell Host Shell API.
 * @returns {Promise<{ files: Array<VaultFileEntry>, folders: Array<string> }>}
 */
export async function loadRawVaultSnapshot(transport, shell) {
    const hasFiles = typeof transport?.listVaultFiles === "function";
    const hasFolders = typeof transport?.listFolders === "function";
    /** @type {unknown} */
    let transportError = null;
    let hasTransportError = false;

    if (hasFiles || hasFolders) {
        try {
            const [filesList, foldersList] = await Promise.all([
                hasFiles ? transport.listVaultFiles() : Promise.resolve([]),
                hasFolders ? transport.listFolders() : Promise.resolve([]),
            ]);
            return {
                files: Array.isArray(filesList) ? filesList : [],
                folders: Array.isArray(foldersList) ? foldersList : [],
            };
        } catch (error) {
            if (isFailClosedHostError(error)) {
                throw error;
            }
            transportError = error;
            hasTransportError = true;
        }
    }

    const snapshot = await Promise.resolve(shell?.getVaultSnapshot?.()).catch(() => null);
    const hasSnapshotArrays =
        snapshot !== null &&
        typeof snapshot === "object" &&
        (Array.isArray(snapshot.files) || Array.isArray(snapshot.folders));
    if (hasSnapshotArrays) {
        return {
            files: Array.isArray(snapshot.files) ? snapshot.files : [],
            folders: Array.isArray(snapshot.folders) ? snapshot.folders : [],
        };
    }
    if (hasTransportError) {
        throw transportError;
    }
    return { files: [], folders: [] };
}

/**
 * Validates, deduplicates, and bounds vault-relative sibling paths around `activeRelativePath`.
 * Returns `null` when empty or when `activeRelativePath` is absent from the validated list.
 * @param {unknown} rawSiblings Candidate sibling path list.
 * @param {string} activeRelativePath Opened vault-relative path.
 * @returns {Array<string> | null}
 */
export function normalizeVaultOpenSiblings(rawSiblings, activeRelativePath) {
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
export function pruneVaultRecentPath(recentMap, vaultKey, targetPath, isDir) {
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
export function recordVaultRecentEntry(recentMap, vaultKey, entry) {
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
 * Lazily indexes all projected folder and file entries by lowercased vault-relative path.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} folderEntries Folder entries.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} fileEntries File entries.
 * @returns {Map<string, import("./fs_adapter.js").ExplorerEntry>}
 */
function buildEntryByLowerPathMap(folderEntries, fileEntries) {
    const map = new Map();
    for (const folderEntry of folderEntries) {
        map.set(folderEntry.path.toLowerCase(), folderEntry);
    }
    for (const fileEntry of fileEntries) {
        const lowerPath = fileEntry.path.toLowerCase();
        if (!map.has(lowerPath)) {
            map.set(lowerPath, fileEntry);
        }
    }
    return map;
}

/**
 * Lazily indexes all projected folder and file entries by exact vault-relative path.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} folderEntries Folder entries.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} fileEntries File entries.
 * @returns {Map<string, import("./fs_adapter.js").ExplorerEntry>}
 */
function buildEntryByPathMap(folderEntries, fileEntries) {
    const map = new Map();
    for (const folderEntry of folderEntries) {
        map.set(folderEntry.path, folderEntry);
    }
    for (const fileEntry of fileEntries) {
        map.set(fileEntry.path, fileEntry);
    }
    return map;
}

/**
 * Deduplicates raw vault files, reuses parent slices once, and collects all safe ancestor folders.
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
        const record = normalizeVaultFileRecord(rawFiles[index], includeHidden);
        if (record === null || seenFilePaths.has(record.entry.path)) {
            continue;
        }
        seenFilePaths.add(record.entry.path);
        fileRecords.push(record);
        addVaultAncestorFolders(record.parentPath, folderSet);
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
 * Constructs a monomorphic synthetic `ExplorerEntry` and parent path for a vault directory path.
 * @param {string} folderPath Normalized vault-relative folder path.
 * @returns {{ entry: import("./fs_adapter.js").ExplorerEntry, parentPath: string }}
 */
function createVaultFolderRecord(folderPath) {
    const slashIndex = folderPath.lastIndexOf("/");
    const name = slashIndex >= 0 ? folderPath.slice(slashIndex + 1) : folderPath;
    const parentPath = slashIndex >= 0 ? folderPath.slice(0, slashIndex) : "";
    return {
        entry: {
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
        },
        parentPath,
    };
}

/**
 * Builds directory child lists, direct folder child counts, and lazily memoized lookup maps.
 * @param {Set<string>} folderSet Unique safe folder paths.
 * @param {Array<{ entry: import("./fs_adapter.js").ExplorerEntry, parentPath: string }>} fileRecords Deduplicated file records.
 * @param {boolean} truncated True when raw snapshot exceeded `MAX_VAULT_ENTRIES`.
 * @returns {VaultProjection}
 */
function indexProjectionEntries(folderSet, fileRecords, truncated) {
    const childrenByDir = new Map();
    /** @type {Array<import("./fs_adapter.js").ExplorerEntry>} */
    const folderEntries = [];

    for (const folderPath of folderSet) {
        const { entry: folderEntry, parentPath } = createVaultFolderRecord(folderPath);
        folderEntries.push(folderEntry);
        registerDirectoryChild(childrenByDir, parentPath, folderEntry);
    }

    /** @type {Array<import("./fs_adapter.js").ExplorerEntry>} */
    const fileEntries = [];
    for (const record of fileRecords) {
        fileEntries.push(record.entry);
        registerDirectoryChild(childrenByDir, record.parentPath, record.entry);
    }

    for (const folderEntry of folderEntries) {
        folderEntry.childCount = (childrenByDir.get(folderEntry.path) ?? []).length;
    }

    /** @type {Array<import("./fs_adapter.js").ExplorerEntry> | null} */
    let cachedAllEntries = null;
    /** @type {Map<string, import("./fs_adapter.js").ExplorerEntry> | null} */
    let cachedEntryByPath = null;
    /** @type {Map<string, import("./fs_adapter.js").ExplorerEntry> | null} */
    let cachedEntryByLowerPath = null;

    return {
        get allEntries() {
            if (cachedAllEntries === null) {
                cachedAllEntries = [...folderEntries, ...fileEntries];
            }
            return cachedAllEntries;
        },
        childrenByDir,
        get entryByLowerPath() {
            if (cachedEntryByLowerPath === null) {
                cachedEntryByLowerPath = buildEntryByLowerPathMap(folderEntries, fileEntries);
            }
            return cachedEntryByLowerPath;
        },
        get entryByPath() {
            if (cachedEntryByPath === null) {
                cachedEntryByPath = buildEntryByPathMap(folderEntries, fileEntries);
            }
            return cachedEntryByPath;
        },
        truncated,
    };
}

/**
 * Returns true when any segment of a vault-relative path starts with `.` without array allocation.
 * @param {string} relativePath Vault-relative path.
 * @returns {boolean}
 */
function isHiddenVaultPath(relativePath) {
    return relativePath.startsWith(".") || relativePath.includes("/.");
}

/**
 * Normalizes one raw `VaultFileEntry` into `{ entry, parentPath }` or `null`, reusing `slashIndex`
 * and skipping redundant `isSafeSingleSegment` checks when `raw.fileName === basename`.
 * @param {VaultFileEntry | null | undefined} raw Raw vault file entry.
 * @param {boolean} includeHidden Whether dot-prefixed entries are retained.
 * @returns {{ entry: import("./fs_adapter.js").ExplorerEntry, parentPath: string } | null}
 */
function normalizeVaultFileRecord(raw, includeHidden) {
    if (!raw || typeof raw !== "object" || !isSafeVaultRelativePath(raw.relativePath)) {
        return null;
    }
    const hidden = Boolean(raw.isHidden || isHiddenVaultPath(raw.relativePath));
    if (!includeHidden && hidden) {
        return null;
    }
    const slashIndex = raw.relativePath.lastIndexOf("/");
    const basename = slashIndex >= 0 ? raw.relativePath.slice(slashIndex + 1) : raw.relativePath;
    const parentPath = slashIndex >= 0 ? raw.relativePath.slice(0, slashIndex) : "";
    const name =
        typeof raw.fileName === "string" && raw.fileName !== basename && isSafeSingleSegment(raw.fileName)
            ? raw.fileName
            : basename;
    const extension = extractLowercaseExtension(name);
    const legacyDocumentId = /** @type {{ documentId?: unknown }} */ (raw).documentId;
    const entityId =
        typeof raw.entityId === "string" && raw.entityId.length > 0
            ? raw.entityId
            : typeof legacyDocumentId === "string" && legacyDocumentId.length > 0
              ? legacyDocumentId
              : null;
    return {
        entry: {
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
        },
        parentPath,
    };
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
 *   readonly allEntries: Array<import("./fs_adapter.js").ExplorerEntry>,
 *   childrenByDir: Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>,
 *   readonly entryByLowerPath: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   readonly entryByPath: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   truncated: boolean,
 * }} VaultProjection
 */
