// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Stratomicon Vault v1 fallback filesystem adapter projecting flat vault listings into
 * navigable directories, child counts, recents, and v1-compatible file/folder mutations.
 */

import { JOB_CANCELLED_ERROR_CODE } from "../domain/file_browser_constants.js";
import { buildOpenFileOptions } from "../domain/file_browser_formatters.js";
import { isSafeSingleSegment, isSafeVaultRelativePath } from "../domain/file_browser_path_security.js";
import { getParentPath, joinDirectoryPath } from "../domain/file_browser_paths.js";
import { matchesSearchFilter, parseSearchQuery } from "../domain/file_browser_sort.js";
import { buildVaultCapabilities } from "./fs_adapter_capabilities.js";
import { createCodedError } from "./fs_adapter_outcome_helpers.js";
import { deleteSingleVaultEntry, runVaultTransferBatch } from "./fs_adapter_vault_ops.js";
import {
    buildVaultDirectoryProjection,
    loadRawVaultSnapshot,
    normalizeVaultJobId,
    normalizeVaultOpenSiblings,
    pruneVaultRecentPath,
    recordVaultRecentEntry,
} from "./fs_adapter_vault_projection.js";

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
                await transport.saveRawTextFile(targetPath, "", null);
                return;
            }
            throw new Error("File creation is unavailable in this host.");
        },
        async deletePermanently(entries, options = {}) {
            await runTrackedVaultJob(options?.jobId, async (isCancelled) => {
                for (const entry of entries) {
                    if (isCancelled()) {
                        throw createCodedError("Operation cancelled.", JOB_CANCELLED_ERROR_CODE);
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
            const places = [createVaultPlaceEntry("vault-root", "Vault", "", "home", "home")];
            for (const entry of projection.childrenByDir.get("") ?? []) {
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

/**
 * Maps standard folder names (`Documents`, `Downloads`, `Music`, `Pictures`, `Videos`) to icon tokens.
 * @param {string} label Place display name.
 * @returns {string}
 */
export function resolvePlaceIconName(label) {
    const key = String(label ?? "").trim().toLowerCase();
    return Object.hasOwn(SPECIAL_PLACE_ICONS, key) ? SPECIAL_PLACE_ICONS[key] : "folder";
}
