// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Stratomicon Vault v1 fallback filesystem adapter projecting flat vault listings into
 * navigable directories, child counts, recents, and v1-compatible file/folder mutations.
 */

import { buildOpenFileOptions } from "../domain/file_browser_formatters.js";
import { isSafeSingleSegment, isSafeVaultRelativePath } from "../domain/file_browser_path_security.js";
import { getParentPath, joinDirectoryPath } from "../domain/file_browser_paths.js";
import { matchesSearchFilter, parseSearchQuery } from "../domain/file_browser_sort.js";
import { buildVaultCapabilities, resolvePlaceIconName } from "./fs_adapter_capabilities.js";
import {
    createCodedError,
    JOB_CANCELLED_ERROR_CODE,
    sanitizeJobId,
} from "./fs_adapter_outcome_helpers.js";
import { deleteSingleVaultEntry, runVaultTransferBatch } from "./fs_adapter_vault_ops.js";
import {
    buildVaultDirectoryProjection,
    createVaultRootEntry,
    extractRootVaultFolders,
    loadRawVaultSnapshot,
    normalizeVaultOpenSiblings,
    pruneVaultRecentPath,
    recordVaultRecentEntry,
} from "./fs_adapter_vault_projection.js";

const TRAILING_SLASHES_PATTERN = /\/+$/;
const VAULT_MUTATION_VERSION_BY_SHELL = new WeakMap();
const VAULT_PROJECTION_CACHE_TTL_MS = 35;

/**
 * Creates the Vault v1 fallback adapter backed strictly by `context.transport` and `context.files`.
 * @param {ShellPluginContext} context Host plugin context.
 * @returns {import("./fs_adapter.js").ExplorerFsAdapter & { invalidateCache: () => void }}
 */
export function createVaultFallbackAdapter(context) {
    const { files, shell, transport } = context;
    const lifecycleSignal = context?.signal ?? null;
    /** @type {Map<string, { cancelled: boolean }>} */
    const activeVaultJobs = new Map();
    /** @type {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>} */
    const recentEntriesByVault = new Map();
    /**
     * Short epoch/mutation-keyed projection cache keyed by `includeHidden` so concurrent
     * subtree loads and chunked `statPath` calls project once instead of N times.
     * @type {Map<boolean, {
     *   epoch: number | null,
     *   expiresAtMs: number,
     *   mutationVersion: number,
     *   projection: import("./fs_adapter_vault_projection.js").VaultProjection,
     * }>}
     */
    const cachedProjections = new Map();
    /** @type {Promise<{ files: Array<VaultFileEntry>, folders: Array<string> }> | null} */
    let pendingSnapshotPromise = null;
    /** @type {number | null} */
    let pendingSnapshotEpoch = null;
    let pendingSnapshotMutationVersion = 0;
    /** @type {Map<boolean, Promise<import("./fs_adapter_vault_projection.js").VaultProjection>> | null} */
    let pendingProjectionByHidden = null;
    let projectionMutationVersion = 0;
    let cachedPlatform = "";
    let lastKnownVaultPath = "";
    /** @type {number | null} */
    let cachedVaultKeyEpoch = null;
    let hasCachedVaultKeyForEpoch = false;

    const readVaultEpoch = () => {
        if (typeof shell?.getVaultEpoch !== "function") {
            return null;
        }
        const epoch = shell.getVaultEpoch();
        return typeof epoch === "number" && Number.isFinite(epoch) ? epoch : null;
    };

    /** @type {number | null} */
    let lastKnownVaultEpoch = readVaultEpoch();

    const readMutationVersion = () => {
        const shared =
            shell && typeof shell === "object" ? VAULT_MUTATION_VERSION_BY_SHELL.get(shell) ?? 0 : 0;
        return projectionMutationVersion + shared;
    };

    const invalidateProjectionCache = () => {
        projectionMutationVersion += 1;
        if (shell && typeof shell === "object") {
            VAULT_MUTATION_VERSION_BY_SHELL.set(
                shell,
                (VAULT_MUTATION_VERSION_BY_SHELL.get(shell) ?? 0) + 1
            );
        }
        cachedProjections.clear();
        pendingSnapshotPromise = null;
        pendingSnapshotEpoch = null;
        pendingProjectionByHidden = null;
    };

    if (lifecycleSignal && typeof lifecycleSignal.addEventListener === "function") {
        if (lifecycleSignal.aborted) {
            invalidateProjectionCache();
        } else {
            lifecycleSignal.addEventListener(
                "abort",
                () => {
                    invalidateProjectionCache();
                    lastKnownVaultPath = "";
                    cachedVaultKeyEpoch = null;
                    hasCachedVaultKeyForEpoch = false;
                },
                { once: true }
            );
        }
    }

    const resolveCaseInsensitiveAsync = async () => {
        if (cachedPlatform.length === 0) {
            const platformCaps = await Promise.resolve(shell?.getPlatformCapabilities?.()).catch(() => null);
            cachedPlatform = String(platformCaps?.os ?? platformCaps?.platform ?? "linux").toLowerCase();
        }
        return cachedPlatform === "windows";
    };

    const resolveActiveVaultKeyAsync = async () => {
        const epochBefore = readVaultEpoch();
        if (epochBefore !== lastKnownVaultEpoch) {
            lastKnownVaultPath = "";
            lastKnownVaultEpoch = epochBefore;
            cachedVaultKeyEpoch = null;
            hasCachedVaultKeyForEpoch = false;
        }
        if (
            epochBefore !== null &&
            hasCachedVaultKeyForEpoch &&
            cachedVaultKeyEpoch === epochBefore &&
            lastKnownVaultPath.length > 0
        ) {
            return lastKnownVaultPath;
        }
        if (typeof shell?.getVaultSnapshot === "function") {
            try {
                const snapshot = await Promise.resolve(shell.getVaultSnapshot());
                const epochAfter = readVaultEpoch();
                if (epochAfter !== epochBefore) {
                    lastKnownVaultPath = "";
                    lastKnownVaultEpoch = epochAfter;
                    cachedVaultKeyEpoch = null;
                    hasCachedVaultKeyForEpoch = false;
                    return epochAfter !== null ? `epoch:${epochAfter}` : "";
                }
                if (typeof snapshot?.vaultPath === "string" && snapshot.vaultPath.length > 0) {
                    lastKnownVaultPath = snapshot.vaultPath;
                    lastKnownVaultEpoch = epochAfter;
                    cachedVaultKeyEpoch = epochAfter;
                    hasCachedVaultKeyForEpoch = epochAfter !== null;
                    return snapshot.vaultPath;
                }
                lastKnownVaultPath = "";
                lastKnownVaultEpoch = epochAfter;
                cachedVaultKeyEpoch = null;
                hasCachedVaultKeyForEpoch = false;
                return epochAfter !== null ? `epoch:${epochAfter}` : "";
            } catch {
                const epochAfter = readVaultEpoch();
                if (epochAfter !== lastKnownVaultEpoch) {
                    lastKnownVaultPath = "";
                    lastKnownVaultEpoch = epochAfter;
                    cachedVaultKeyEpoch = null;
                    hasCachedVaultKeyForEpoch = false;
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
        if (recentEntriesByVault.size === 0) {
            return;
        }
        const vaultKey = await resolveActiveVaultKeyAsync();
        pruneVaultRecentPath(recentEntriesByVault, vaultKey, targetPath, isDir);
    };

    const createBatchPruneRecentPath = () => {
        /** @type {string | null} */
        let batchVaultKey = null;
        return async (targetPath, isDir = false) => {
            if (recentEntriesByVault.size === 0) {
                return;
            }
            if (batchVaultKey === null) {
                batchVaultKey = await resolveActiveVaultKeyAsync();
            }
            pruneVaultRecentPath(recentEntriesByVault, batchVaultKey, targetPath, isDir);
        };
    };

    const loadCoalescedRawSnapshot = () => {
        const currentEpoch = readVaultEpoch();
        const currentMutation = readMutationVersion();
        if (
            pendingSnapshotPromise === null ||
            pendingSnapshotEpoch !== currentEpoch ||
            pendingSnapshotMutationVersion !== currentMutation
        ) {
            const requestEpoch = currentEpoch;
            const requestMutation = currentMutation;
            const projectionPromises = new Map();
            const activePromise = loadRawVaultSnapshot(transport, shell).finally(() => {
                if (pendingSnapshotPromise === activePromise) {
                    pendingSnapshotPromise = null;
                    pendingSnapshotEpoch = null;
                    pendingProjectionByHidden = null;
                }
            });
            pendingSnapshotPromise = activePromise;
            pendingSnapshotEpoch = requestEpoch;
            pendingSnapshotMutationVersion = requestMutation;
            pendingProjectionByHidden = projectionPromises;
        }
        return {
            projectionPromises: /** @type {Map<boolean, Promise<import("./fs_adapter_vault_projection.js").VaultProjection>>} */ (
                pendingProjectionByHidden
            ),
            requestEpoch: pendingSnapshotEpoch,
            requestMutation: pendingSnapshotMutationVersion,
            snapshotPromise: pendingSnapshotPromise,
        };
    };

    const loadVaultProjection = async (includeHidden) => {
        const normalizedHidden = Boolean(includeHidden);
        const currentEpoch = readVaultEpoch();
        const currentMutation = readMutationVersion();
        const cached = cachedProjections.get(normalizedHidden);
        if (
            cached &&
            cached.epoch === currentEpoch &&
            cached.mutationVersion === currentMutation &&
            Date.now() <= cached.expiresAtMs &&
            !lifecycleSignal?.aborted
        ) {
            return cached.projection;
        }
        if (cached) {
            cachedProjections.delete(normalizedHidden);
        }
        const { projectionPromises, requestEpoch, requestMutation, snapshotPromise } = loadCoalescedRawSnapshot();
        let projectionPromise = projectionPromises.get(normalizedHidden);
        if (!projectionPromise) {
            projectionPromise = snapshotPromise.then((snapshot) => {
                const projection = buildVaultDirectoryProjection(
                    snapshot.files,
                    snapshot.folders,
                    normalizedHidden
                );
                if (
                    !lifecycleSignal?.aborted &&
                    readVaultEpoch() === requestEpoch &&
                    readMutationVersion() === requestMutation
                ) {
                    cachedProjections.set(normalizedHidden, {
                        epoch: requestEpoch,
                        expiresAtMs: Date.now() + VAULT_PROJECTION_CACHE_TTL_MS,
                        mutationVersion: requestMutation,
                        projection,
                    });
                }
                return projection;
            });
            projectionPromises.set(normalizedHidden, projectionPromise);
        }
        return projectionPromise;
    };

    const runTrackedVaultJob = async (rawJobId, executor) => {
        const jobId = sanitizeJobId(rawJobId);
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
            const safeJobId = sanitizeJobId(jobId);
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
            throw createCodedError(
                "Compress requires Stratomicon desktop system_fs:write host support.",
                "capability_unavailable"
            );
        },
        async copyEntries(entries, targetDir, options = {}) {
            try {
                const caseInsensitive = await resolveCaseInsensitiveAsync();
                return await runTrackedVaultJob(options?.jobId, (isCancelled) =>
                    runVaultTransferBatch({
                        caseInsensitive,
                        entries,
                        filesApi: files,
                        isCancelled,
                        loadProjection: loadVaultProjection,
                        mode: "copy",
                        options,
                        pruneRecentPath: createBatchPruneRecentPath(),
                        targetDir,
                        transport,
                    })
                );
            } finally {
                invalidateProjectionCache();
            }
        },
        async createDirectory(parentPath, name) {
            if (!isSafeSingleSegment(name)) {
                throw createCodedError(
                    "Enter a valid folder name without slashes or traversal.",
                    "invalid_path"
                );
            }
            const targetPath = joinDirectoryPath(parentPath, name, "vault");
            if (!isSafeVaultRelativePath(targetPath)) {
                throw createCodedError("Target folder path is invalid.", "invalid_path");
            }
            if (typeof transport?.createFolder !== "function") {
                throw createCodedError("Folder creation is unavailable in this host.", "capability_unavailable");
            }
            try {
                await transport.createFolder(targetPath);
            } finally {
                invalidateProjectionCache();
            }
        },
        async createFile(parentPath, name) {
            if (!isSafeSingleSegment(name)) {
                throw createCodedError(
                    "Enter a valid file name without slashes or traversal.",
                    "invalid_path"
                );
            }
            const targetPath = joinDirectoryPath(parentPath, name, "vault");
            if (!isSafeVaultRelativePath(targetPath)) {
                throw createCodedError("Target file path is invalid.", "invalid_path");
            }
            try {
                if (typeof files?.createRawTextFile === "function") {
                    await files.createRawTextFile(targetPath, "");
                    return;
                }
                if (typeof transport?.createRawTextFile === "function") {
                    await transport.createRawTextFile(targetPath, "");
                    return;
                }
                if (typeof transport?.saveRawTextFile === "function") {
                    await transport.saveRawTextFile(targetPath, "", null);
                    return;
                }
                throw createCodedError("File creation is unavailable in this host.", "capability_unavailable");
            } finally {
                invalidateProjectionCache();
            }
        },
        async deletePermanently(entries, options = {}) {
            try {
                const pruneForBatch = createBatchPruneRecentPath();
                await runTrackedVaultJob(options?.jobId, async (isCancelled) => {
                    for (const entry of entries) {
                        if (isCancelled()) {
                            throw createCodedError("Operation cancelled.", JOB_CANCELLED_ERROR_CODE);
                        }
                        await deleteSingleVaultEntry(entry, files, transport);
                        await pruneForBatch(entry.path, Boolean(entry.isDir));
                    }
                });
            } finally {
                invalidateProjectionCache();
            }
        },
        async emptyTrash() {
            throw createCodedError(
                "OS Trash requires Stratomicon system_fs:trash host support.",
                "capability_unavailable"
            );
        },
        async getCapabilities() {
            const capabilities = await buildVaultCapabilities(files, shell, transport);
            cachedPlatform = String(capabilities.platform || "linux").toLowerCase();
            return capabilities;
        },
        invalidateCache() {
            invalidateProjectionCache();
        },
        async listDirectory(dirPath, options = {}) {
            if (dirPath !== "" && !isSafeVaultRelativePath(dirPath)) {
                throw createCodedError("Invalid vault folder path.", "invalid_path");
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
            const currentEpoch = readVaultEpoch();
            const cachedVisible = cachedProjections.get(false);
            const places = [createVaultPlaceEntry("vault-root", "Vault", "", "home", "home")];
            if (
                cachedVisible &&
                cachedVisible.epoch === currentEpoch &&
                cachedVisible.mutationVersion === readMutationVersion() &&
                Date.now() <= cachedVisible.expiresAtMs &&
                !lifecycleSignal?.aborted
            ) {
                for (const entry of cachedVisible.projection.childrenByDir.get("") ?? []) {
                    if (entry.isDir) {
                        places.push(
                            createVaultPlaceEntry(
                                `folder:${entry.path}`,
                                entry.name,
                                entry.path,
                                "user_dir",
                                resolvePlaceIconName(entry.name)
                            )
                        );
                    }
                }
                return places;
            }
            const { snapshotPromise } = loadCoalescedRawSnapshot();
            const snapshot = await snapshotPromise;
            const rootFolders = extractRootVaultFolders(snapshot.files, snapshot.folders);
            for (const folderName of rootFolders) {
                places.push(
                    createVaultPlaceEntry(
                        `folder:${folderName}`,
                        folderName,
                        folderName,
                        "user_dir",
                        resolvePlaceIconName(folderName)
                    )
                );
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
        async moveEntries(entries, targetDir, options = {}) {
            try {
                const caseInsensitive = await resolveCaseInsensitiveAsync();
                return await runTrackedVaultJob(options?.jobId, (isCancelled) =>
                    runVaultTransferBatch({
                        caseInsensitive,
                        entries,
                        filesApi: files,
                        isCancelled,
                        loadProjection: loadVaultProjection,
                        mode: "move",
                        options,
                        pruneRecentPath: createBatchPruneRecentPath(),
                        targetDir,
                        transport,
                    })
                );
            } finally {
                invalidateProjectionCache();
            }
        },
        async openEntry(entry, _appId = null, options = undefined) {
            if (!isSafeVaultRelativePath(entry?.path)) {
                throw createCodedError("Invalid entry path.", "invalid_path");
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
            throw createCodedError("Opening files is unavailable in this host.", "capability_unavailable");
        },
        async openExternally(entry) {
            if (!isSafeVaultRelativePath(entry?.path)) {
                throw createCodedError("Invalid entry path.", "invalid_path");
            }
            if (typeof transport?.openFileExternally !== "function") {
                throw createCodedError("Opening files externally is unavailable in this host.", "capability_unavailable");
            }
            await transport.openFileExternally(entry.path);
            await recordRecent(entry);
        },
        async openTerminal() {
            throw createCodedError(
                "Open Terminal Here requires Stratomicon os:launch host support.",
                "capability_unavailable"
            );
        },
        async renameEntry(entry, newName) {
            if (!isSafeSingleSegment(newName)) {
                throw createCodedError(
                    "Enter a valid replacement name without slashes or traversal.",
                    "invalid_path"
                );
            }
            if (!isSafeVaultRelativePath(entry?.path)) {
                throw createCodedError("Invalid entry path.", "invalid_path");
            }
            const parent = getParentPath(entry.path, "vault") ?? "";
            const nextPath = joinDirectoryPath(parent, newName, "vault");
            if (!isSafeVaultRelativePath(nextPath)) {
                throw createCodedError("Target path is invalid.", "invalid_path");
            }
            try {
                if (entry.isDir) {
                    if (typeof files?.renameFolder !== "function") {
                        throw createCodedError(
                            "Folder renaming is unavailable in this host.",
                            "capability_unavailable"
                        );
                    }
                    await files.renameFolder(entry.path, newName);
                    await pruneRecentPath(entry.path, true);
                    return null;
                }
                if (typeof files?.moveVaultFile !== "function") {
                    throw createCodedError("File renaming is unavailable in this host.", "capability_unavailable");
                }
                if (nextPath !== entry.path) {
                    await files.moveVaultFile(entry.path, nextPath);
                    await pruneRecentPath(entry.path, false);
                }
                return null;
            } finally {
                invalidateProjectionCache();
            }
        },
        async restoreTrashEntries() {
            throw createCodedError(
                "Restoring from Trash requires Stratomicon system_fs:trash host support.",
                "capability_unavailable"
            );
        },
        async revealInExplorer(entry) {
            if (!isSafeVaultRelativePath(entry?.path)) {
                throw createCodedError("Invalid entry path.", "invalid_path");
            }
            if (typeof transport?.revealFileInExplorer === "function") {
                await transport.revealFileInExplorer(entry.path);
            }
        },
        async searchDirectory(rootPath, rawQuery, options = {}) {
            if (typeof rootPath !== "string") {
                throw createCodedError("Invalid vault folder path.", "invalid_path");
            }
            const normalizedRoot = rootPath.replace(TRAILING_SLASHES_PATTERN, "");
            if (rootPath.length > 0 && !isSafeVaultRelativePath(normalizedRoot)) {
                throw createCodedError("Invalid vault folder path.", "invalid_path");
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
            throw createCodedError(
                "Make Executable requires Stratomicon desktop system_fs:write support.",
                "capability_unavailable"
            );
        },
        async statPath(entryPath) {
            if (entryPath === "") {
                const projection = await loadVaultProjection(true);
                return createVaultRootEntry((projection.childrenByDir.get("") ?? []).length);
            }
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
            throw createCodedError(
                `Moving ${entries.length} item(s) to OS Trash requires Stratomicon system_fs:trash support. Use Shift+Delete for .nom documents.`,
                "capability_unavailable"
            );
        },
        async unwatchDirectory() {},
        async watchDirectory() {
            return null;
        },
    };
}

/**
 * Builds a complete `SystemPlaceEntry` record for Vault sidebar places.
 * @param {string} id Place identifier.
 * @param {string} label Display label.
 * @param {string} path Vault-relative directory path.
 * @param {string} kind Place kind (`"home"` or `"user_dir"`).
 * @param {string} icon Icon token.
 * @returns {SystemPlaceEntry}
 */
function createVaultPlaceEntry(id, label, path, kind, icon) {
    return {
        availableBytes: null,
        busType: null,
        canEject: false,
        canUnmount: false,
        deviceId: null,
        freeBytes: null,
        fsType: null,
        icon,
        id,
        isReadOnly: false,
        isRemovable: false,
        kind,
        label,
        path,
        totalBytes: null,
        volumeLabel: null,
    };
}
