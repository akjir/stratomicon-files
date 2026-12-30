// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure Stratomicon Vault directory projection, file normalization, sibling-list bounding,
 * and recents LRU cache helpers extracted from `fs_adapter_vault.js`.
 */

import { MAX_JOB_ID_LENGTH, MAX_RECENTS } from "../domain/file_browser_constants.js";
import { boundOpenSiblingPaths } from "../domain/file_browser_formatters.js";
import { isSafeSingleSegment, isSafeVaultRelativePath } from "../domain/file_browser_path_security.js";
import { extractLowercaseExtension, getParentPath } from "../domain/file_browser_paths.js";

const MAX_TRACKED_VAULTS = 16;
const MAX_VAULT_ENTRIES = 20_000;

/**
 * Projects flat vault file and folder lists into per-directory child maps, lookup indices, and folder item counts.
 * @param {Array<VaultFileEntry>} rawFiles Flat vault file list.
 * @param {Array<string>} rawFolders Flat vault folder list.
 * @param {boolean} includeHidden Whether dot-prefixed entries are retained.
 * @returns {VaultProjection}
 */
export function buildVaultDirectoryProjection(rawFiles, rawFolders, includeHidden) {
    const truncated = rawFiles.length > MAX_VAULT_ENTRIES || rawFolders.length > MAX_VAULT_ENTRIES;
    const { fileRecords, folderSet } = collectProjectionInputs(rawFiles, rawFolders, includeHidden);
    const indexed = indexProjectionEntries(folderSet, fileRecords);
    return { ...indexed, truncated };
}

/**
 * Loads raw vault files and folders via transport with snapshot fallback.
 * @param {Readonly<ScopedPluginTransport>} transport Scoped host transport.
 * @param {ShellPluginApi} shell Host Shell API.
 * @returns {Promise<{ files: Array<VaultFileEntry>, folders: Array<string> }>}
 */
export async function loadRawVaultSnapshot(transport, shell) {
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
export function normalizeVaultJobId(rawJobId) {
    if (typeof rawJobId !== "string") {
        return "";
    }
    const trimmed = rawJobId.trim();
    return trimmed.length > 0 && trimmed.length <= MAX_JOB_ID_LENGTH ? trimmed : "";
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
    const legacyDocumentId = /** @type {{ documentId?: unknown }} */ (raw).documentId;
    const entityId =
        typeof raw.entityId === "string" && raw.entityId.length > 0
            ? raw.entityId
            : typeof legacyDocumentId === "string" && legacyDocumentId.length > 0
              ? legacyDocumentId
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
