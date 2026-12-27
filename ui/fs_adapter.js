// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Dual-mode desktop and vault filesystem adapter factory for `stratomicon-files`.
 * Uses Stratomicon's desktop `context.systemFs` host API when available, falling back
 * automatically to `fs_adapter_vault.js` on Stratomicon v1 hosts.
 */

import {
    extractBasename,
    getParentPath,
    isSafeSingleSegment,
    isSafeSystemPath,
    matchesSearchFilter,
    parseSearchQuery,
    resolveVaultRelativePathFromSystemPath,
    stripControlCharacters,
} from "./file_browser_model.js";
import {
    buildLegacyDuplicateNames,
    isTildeShorthand,
    normalizeOpenWithApps,
    normalizePlacesList,
    normalizeSystemEntries,
    normalizeSystemEntry,
    normalizeTransferOutcomes,
    normalizeTrashEntries,
    resolveArchiveTargetPath,
    resolveValidatedEntryPaths,
    resolveValidatedSystemPath,
    sanitizeJobId,
    sanitizeTransferOptions,
} from "./fs_adapter_system_codec.js";
import { createVaultFallbackAdapter } from "./fs_adapter_vault.js";
import { tryRunSystemVaultBridgedTransfer } from "./fs_adapter_vault_bridge.js";

const MAX_RECENTS = 40;

/**
 * Creates a capability-aware filesystem adapter spanning Stratomicon System-FS and Vault v1 fallback.
 * @param {ShellPluginContext} context Frozen plugin activation context.
 * @returns {ExplorerFsAdapter}
 */
export function createFsAdapter(context) {
    const systemFs = context.systemFs ?? null;
    if (systemFs && typeof systemFs.listDirectory === "function") {
        return createSystemFsAdapter(context, systemFs);
    }
    return createVaultFallbackAdapter(context);
}

/**
 * Throws a descriptive error when a system duplicate batch reports failed outcomes.
 * @param {TransferBatchResult} result Normalized batch transfer result.
 */
function assertDuplicateBatchSucceeded(result) {
    if (result.failed.length === 0) {
        return;
    }
    const reason = result.failed[0].errorCode ?? "operation_failed";
    if (result.succeeded.length === 0) {
        throw new Error(`Duplicate failed (${reason}).`);
    }
    throw new Error(`Duplicated ${result.succeeded.length} item(s), ${result.failed.length} failed (${reason}).`);
}

/**
 * Builds validated `compressEntries` host options from the target archive path and caller overrides.
 * @param {string} targetArchive Validated destination archive path.
 * @param {{ format?: string, jobId?: string }} [options] Caller options.
 * @returns {{ format: string, jobId?: string }}
 */
function buildCompressOptions(targetArchive, options) {
    const lowerTarget = targetArchive.toLowerCase();
    const format =
        typeof options?.format === "string" && options.format.length > 0
            ? stripControlCharacters(options.format, 32).trim()
            : lowerTarget.endsWith(".tar.gz") || lowerTarget.endsWith(".tgz")
              ? "tar.gz"
              : "zip";
    const safeJobId = sanitizeJobId(options?.jobId);
    return safeJobId ? { format, jobId: safeJobId } : { format };
}

/**
 * Builds sanitized host search options for `systemFs.searchDirectory`.
 * @param {{ extensions: Array<string>, nameQuery: string }} parsed Parsed search query.
 * @param {{ includeHidden?: boolean, jobId?: string }} [options] Caller search options.
 * @returns {{ extensions: Array<string>, includeHidden: boolean, jobId?: string, maxResults: number, query: string }}
 */
function buildSearchOptions(parsed, options) {
    /** @type {{ extensions: Array<string>, includeHidden: boolean, jobId?: string, maxResults: number, query: string }} */
    const searchOptions = {
        extensions: parsed.extensions,
        includeHidden: Boolean(options?.includeHidden),
        maxResults: 500,
        query: parsed.nameQuery,
    };
    const safeJobId = sanitizeJobId(options?.jobId);
    if (safeJobId) {
        searchOptions.jobId = safeJobId;
    }
    return searchOptions;
}

/**
 * Probes host capabilities and places to compute desktop `ExplorerCapabilities` and cached path metadata.
 * @param {Readonly<SystemFsHostApi>} systemFs Desktop filesystem host API.
 * @param {ShellPluginContext["shell"]} shell Host shell API.
 * @param {string} currentHomePath Previously discovered absolute home path.
 * @returns {Promise<{ capabilities: ExplorerCapabilities, homePath: string, separator: "/" | "\\" }>}
 */
async function buildSystemCapabilities(systemFs, shell, currentHomePath) {
    let rawCapabilities = null;
    if (typeof systemFs.getCapabilities === "function") {
        try {
            rawCapabilities = await systemFs.getCapabilities();
        } catch {
            rawCapabilities = null;
        }
    }
    let places = [];
    if (typeof systemFs.listPlaces === "function") {
        try {
            places = normalizePlacesList(await systemFs.listPlaces());
        } catch {
            places = [];
        }
    }
    const homePlace = places.find((place) => place.kind === "home") ?? places[0] ?? null;
    const homePath = homePlace && isSafeSystemPath(homePlace.path) ? homePlace.path : currentHomePath;
    const platformCaps = await Promise.resolve(shell.getPlatformCapabilities?.()).catch(() => null);
    const platform = rawCapabilities?.platform || platformCaps?.os || platformCaps?.platform || "linux";
    const separator = rawCapabilities?.pathSeparator === "\\" ? "\\" : "/";
    return {
        capabilities: {
            canChmod: Boolean(rawCapabilities?.canChmod && typeof systemFs.setExecutable === "function"),
            canCompress: Boolean(rawCapabilities?.canCompress && typeof systemFs.compressEntries === "function"),
            canCopy: Boolean(rawCapabilities?.canWrite && typeof systemFs.copyEntries === "function"),
            canDeleteNonNom: Boolean(
                rawCapabilities?.canWrite && typeof systemFs.deletePermanently === "function"
            ),
            canMoveFolder: Boolean(rawCapabilities?.canWrite && typeof systemFs.moveEntries === "function"),
            canOpenExternally: Boolean(rawCapabilities?.canOpenWith && typeof systemFs.openWithApp === "function"),
            canOpenSystemFile: Boolean(rawCapabilities?.canRead !== false && typeof shell?.openSystemFile === "function"),
            canOpenTerminal: Boolean(
                rawCapabilities?.canOpenTerminal && typeof systemFs.openTerminal === "function"
            ),
            canOpenVaultFile: typeof shell?.openVaultFile === "function",
            canOpenWith: Boolean(rawCapabilities?.canOpenWith && typeof systemFs.listOpenWithApps === "function"),
            canRecents: Boolean(rawCapabilities?.canRecents && typeof systemFs.listRecents === "function"),
            canReveal: false,
            canTrash: Boolean(rawCapabilities?.canTrash && typeof systemFs.trashEntries === "function"),
            canWatch: Boolean(rawCapabilities?.canWatch && typeof systemFs.watchDirectory === "function"),
            canWrite: Boolean(rawCapabilities?.canWrite),
            homeLabel: "~",
            homePath: homePath || (separator === "\\" ? "C:\\" : "/"),
            mode: "system",
            pathSeparator: separator,
            platform,
        },
        homePath,
        separator,
    };
}

/**
 * Creates the desktop System-FS adapter delegating directly to Stratomicon's `context.systemFs` API.
 * @param {ShellPluginContext} context Host plugin context.
 * @param {Readonly<SystemFsHostApi>} systemFs Desktop filesystem host API.
 * @returns {ExplorerFsAdapter}
 */
function createSystemFsAdapter(context, systemFs) {
    const { shell } = context;
    let cachedHomePath = "";
    let cachedSeparator = /** @type {"/" | "\\"} */ ("/");

    return {
        async cancelJob(jobId) {
            const safeJobId = sanitizeJobId(jobId);
            if (safeJobId && typeof systemFs.cancelJob === "function") {
                return Boolean(await systemFs.cancelJob(safeJobId));
            }
            return false;
        },
        async compressEntries(entries, archiveName, parentDir, options = {}) {
            if (typeof systemFs.compressEntries !== "function") {
                throw new Error("Archive compression requires Stratomicon system_fs:write support.");
            }
            const sourcePaths = resolveValidatedEntryPaths(entries, cachedHomePath, cachedSeparator);
            const targetArchive = resolveArchiveTargetPath(
                archiveName,
                parentDir,
                cachedHomePath,
                cachedSeparator
            );
            const compressOptions = buildCompressOptions(targetArchive, options);
            await systemFs.compressEntries(sourcePaths, targetArchive, compressOptions);
        },
        async copyEntries(entries, targetDir, options = {}) {
            if (typeof systemFs.copyEntries !== "function") {
                throw new Error("Copying entries requires Stratomicon system_fs:write support.");
            }
            const sourcePaths = resolveValidatedEntryPaths(entries, cachedHomePath, cachedSeparator);
            const validTargetDir = resolveValidatedSystemPath(targetDir, cachedHomePath, cachedSeparator);
            const bridged = await tryRunSystemVaultBridgedTransfer({
                entries,
                filesApi: context.files,
                mode: "copy",
                options,
                separator: cachedSeparator,
                shell,
                systemFs,
                targetDir: validTargetDir,
            });
            if (bridged !== null) {
                return bridged;
            }
            const rawOutcomes = await systemFs.copyEntries(
                sourcePaths,
                validTargetDir,
                sanitizeTransferOptions(options)
            );
            return normalizeTransferOutcomes(rawOutcomes, entries, validTargetDir, cachedSeparator);
        },
        async createDirectory(parentPath, name) {
            if (!isSafeSingleSegment(name)) {
                throw new Error("Enter a valid folder name without path separators or traversal.");
            }
            const validParent = resolveValidatedSystemPath(parentPath, cachedHomePath, cachedSeparator);
            if (typeof systemFs.createDirectory !== "function") {
                throw new Error("Folder creation is unavailable.");
            }
            await systemFs.createDirectory(validParent, name);
        },
        async createFile(parentPath, name) {
            if (!isSafeSingleSegment(name)) {
                throw new Error("Enter a valid file name without path separators or traversal.");
            }
            const validParent = resolveValidatedSystemPath(parentPath, cachedHomePath, cachedSeparator);
            if (typeof systemFs.createFile !== "function") {
                throw new Error("File creation is unavailable.");
            }
            await systemFs.createFile(validParent, name);
        },
        async deletePermanently(entries, options = {}) {
            if (typeof systemFs.deletePermanently !== "function") {
                throw new Error("Permanent deletion requires Stratomicon system_fs:write support.");
            }
            const paths = resolveValidatedEntryPaths(entries, cachedHomePath, cachedSeparator);
            const safeJobId = sanitizeJobId(options?.jobId);
            await systemFs.deletePermanently(paths, safeJobId ? { jobId: safeJobId } : undefined);
        },
        async duplicateEntries(entries, parentPath, siblingNames) {
            if (typeof systemFs.copyEntries !== "function") {
                throw new Error("Duplicating entries requires Stratomicon system_fs:write support.");
            }
            const sourcePaths = resolveValidatedEntryPaths(entries, cachedHomePath, cachedSeparator);
            const validParent = resolveValidatedSystemPath(parentPath, cachedHomePath, cachedSeparator);
            const rawOutcomes = await systemFs.copyEntries(sourcePaths, validParent, { conflictPolicy: "rename" });
            const result = normalizeTransferOutcomes(rawOutcomes, entries, validParent, cachedSeparator);
            assertDuplicateBatchSucceeded(result);
            if (Array.isArray(rawOutcomes)) {
                return result.succeeded.map((outcome) =>
                    extractBasename(outcome.destinationPath || outcome.sourcePath)
                );
            }
            return buildLegacyDuplicateNames(entries, siblingNames);
        },
        async emptyTrash() {
            if (typeof systemFs.emptyTrash !== "function") {
                throw new Error("Emptying Trash requires Stratomicon system_fs:trash support.");
            }
            await systemFs.emptyTrash();
        },
        async getCapabilities() {
            const resolved = await buildSystemCapabilities(systemFs, shell, cachedHomePath);
            cachedHomePath = resolved.homePath;
            cachedSeparator = resolved.separator;
            return resolved.capabilities;
        },
        async listDirectory(dirPath, options = {}) {
            const validDirPath = resolveValidatedSystemPath(dirPath, cachedHomePath, cachedSeparator);
            const rawListing = await systemFs.listDirectory(validDirPath, {
                includeHidden: Boolean(options?.includeHidden),
            });
            const { listingPath, parentPath } = resolveListingPaths(rawListing, validDirPath);
            return {
                entries: normalizeSystemEntries(rawListing?.entries),
                parentPath,
                path: listingPath,
                truncated: Boolean(rawListing?.truncated),
            };
        },
        async listOpenWithApps(entryPath) {
            if (typeof systemFs.listOpenWithApps !== "function") {
                return [];
            }
            const validPath = resolveValidatedSystemPath(entryPath, cachedHomePath, cachedSeparator);
            return normalizeOpenWithApps(await systemFs.listOpenWithApps(validPath));
        },
        async listPlaces() {
            if (typeof systemFs.listPlaces !== "function") {
                return [];
            }
            const places = normalizePlacesList(await systemFs.listPlaces());
            const homePlace = places.find((place) => place.kind === "home");
            if (homePlace && isSafeSystemPath(homePlace.path)) {
                cachedHomePath = homePlace.path;
            }
            return places;
        },
        async listRecents() {
            if (typeof systemFs.listRecents !== "function") {
                return [];
            }
            return normalizeSystemEntries(await systemFs.listRecents({ limit: MAX_RECENTS }));
        },
        async listTrash() {
            if (typeof systemFs.listTrash !== "function") {
                return [];
            }
            return normalizeTrashEntries(await systemFs.listTrash());
        },
        async moveEntries(entries, targetDir, options = {}) {
            if (typeof systemFs.moveEntries !== "function") {
                throw new Error("Moving entries requires Stratomicon system_fs:write support.");
            }
            const sourcePaths = resolveValidatedEntryPaths(entries, cachedHomePath, cachedSeparator);
            const validTargetDir = resolveValidatedSystemPath(targetDir, cachedHomePath, cachedSeparator);
            const bridged = await tryRunSystemVaultBridgedTransfer({
                entries,
                filesApi: context.files,
                mode: "move",
                options,
                separator: cachedSeparator,
                shell,
                systemFs,
                targetDir: validTargetDir,
            });
            if (bridged !== null) {
                return bridged;
            }
            const rawOutcomes = await systemFs.moveEntries(
                sourcePaths,
                validTargetDir,
                sanitizeTransferOptions(options)
            );
            return normalizeTransferOutcomes(rawOutcomes, entries, validTargetDir, cachedSeparator);
        },
        async openEntry(entry, appId = null) {
            const validPath = resolveValidatedSystemPath(entry?.path, cachedHomePath, cachedSeparator);
            const safeAppId = typeof appId === "string" && appId.length > 0 ? appId : null;
            if (safeAppId === null && (await tryOpenViaStratomiconFileHandling(shell, validPath, entry))) {
                return;
            }
            if (typeof systemFs.openWithApp === "function") {
                await systemFs.openWithApp(validPath, safeAppId);
                return;
            }
            throw new Error("Opening files externally requires Stratomicon os:launch support.");
        },
        async openExternally(entry) {
            const validPath = resolveValidatedSystemPath(entry?.path, cachedHomePath, cachedSeparator);
            if (typeof systemFs.openWithApp === "function") {
                await systemFs.openWithApp(validPath, null);
                return;
            }
            throw new Error("Opening files externally requires Stratomicon os:launch support.");
        },
        async openTerminal(dirPath) {
            if (typeof systemFs.openTerminal !== "function") {
                throw new Error("Open Terminal Here requires Stratomicon os:launch support.");
            }
            const validDirPath = resolveValidatedSystemPath(dirPath, cachedHomePath, cachedSeparator);
            await systemFs.openTerminal(validDirPath);
        },
        async renameEntry(entry, newName) {
            if (!isSafeSingleSegment(newName)) {
                throw new Error("Enter a valid name without path separators or traversal.");
            }
            const validEntryPath = resolveValidatedSystemPath(entry?.path, cachedHomePath, cachedSeparator);
            if (typeof systemFs.renameEntry !== "function") {
                throw new Error("Renaming entries requires Stratomicon system_fs:write support.");
            }
            const updated = await systemFs.renameEntry(validEntryPath, newName);
            return updated && typeof updated === "object"
                ? normalizeSystemEntry(/** @type {SystemFsEntry} */ (updated))
                : null;
        },
        async restoreTrashEntries(trashIds) {
            if (typeof systemFs.restoreTrashEntries !== "function") {
                throw new Error("Restoring Trash entries requires Stratomicon system_fs:trash support.");
            }
            if (!Array.isArray(trashIds)) {
                throw new Error("Invalid Trash entry list.");
            }
            await systemFs.restoreTrashEntries(trashIds);
        },
        async revealInExplorer() {
            throw new Error("Reveal in system explorer is only available for vault-relative entries.");
        },
        async searchDirectory(rootPath, rawQuery, options = {}) {
            const validRootPath = resolveValidatedSystemPath(rootPath, cachedHomePath, cachedSeparator);
            const parsed = parseSearchQuery(rawQuery);
            if (typeof systemFs.searchDirectory === "function") {
                const searchOptions = buildSearchOptions(parsed, options);
                return normalizeSystemEntries(await systemFs.searchDirectory(validRootPath, searchOptions));
            }
            const listing = await this.listDirectory(validRootPath, options);
            return listing.entries.filter((entry) => matchesSearchFilter(entry, parsed, validRootPath));
        },
        async setExecutable(entryPath, executable) {
            if (typeof systemFs.setExecutable !== "function") {
                throw new Error("Changing executable permissions requires Stratomicon system_fs:write support.");
            }
            const validEntryPath = resolveValidatedSystemPath(entryPath, cachedHomePath, cachedSeparator);
            await systemFs.setExecutable(validEntryPath, Boolean(executable));
        },
        async statPath(entryPath) {
            if (typeof systemFs.statPath !== "function") {
                return null;
            }
            let validPath = "";
            try {
                validPath = resolveValidatedSystemPath(entryPath, cachedHomePath, cachedSeparator);
            } catch {
                return null;
            }
            try {
                return normalizeSystemEntry(await systemFs.statPath(validPath));
            } catch {
                return null;
            }
        },
        async trashEntries(entries) {
            if (typeof systemFs.trashEntries !== "function") {
                throw new Error("Moving items to Trash requires Stratomicon system_fs:trash support.");
            }
            const paths = resolveValidatedEntryPaths(entries, cachedHomePath, cachedSeparator);
            await systemFs.trashEntries(paths);
        },
        async unwatchDirectory(watchId) {
            if (typeof systemFs.unwatchDirectory === "function") {
                await systemFs.unwatchDirectory(watchId);
            }
        },
        async watchDirectory(dirPath) {
            if (typeof systemFs.watchDirectory !== "function") {
                return null;
            }
            const validDirPath = resolveValidatedSystemPath(dirPath, cachedHomePath, cachedSeparator);
            return systemFs.watchDirectory(validDirPath);
        },
    };
}

/**
 * Resolves validated `listingPath` and `parentPath` values from a raw host directory listing response.
 * @param {SystemDirListing | null | undefined} rawListing Raw host listing payload.
 * @param {string} validDirPath Requested validated directory path.
 * @returns {{ listingPath: string, parentPath: string | null }}
 */
function resolveListingPaths(rawListing, validDirPath) {
    const listingPath =
        typeof rawListing?.path === "string" &&
        !isTildeShorthand(rawListing.path) &&
        isSafeSystemPath(rawListing.path)
            ? rawListing.path
            : validDirPath;
    const parentPath =
        rawListing?.parentPath === null
            ? null
            : typeof rawListing?.parentPath === "string" &&
                !isTildeShorthand(rawListing.parentPath) &&
                isSafeSystemPath(rawListing.parentPath)
              ? rawListing.parentPath
              : getParentPath(listingPath, "system");
    return { listingPath, parentPath };
}

/**
 * Attempts to open desktop `validPath` through Stratomicon File handling (`shell.openSystemFile`
 * first when provided by host so Stratomicon runs authoritative in-vault/out-of-vault routing in
 * one RPC, falling back to `shell.openVaultFile` on older hosts). Skips symlinks cleanly.
 * @param {ShellPluginContext["shell"]} shell Host Shell API.
 * @param {string} validPath Validated absolute desktop file path.
 * @param {ExplorerEntry | null | undefined} entry Target entry metadata.
 * @returns {Promise<boolean>}
 */
async function tryOpenViaStratomiconFileHandling(shell, validPath, entry) {
    if (entry?.isSymlink) {
        return false;
    }
    const mimeType = typeof entry?.mimeType === "string" ? entry.mimeType.trim() : "";
    const openOptions = mimeType.length > 0 ? { mimeType } : undefined;
    if (typeof shell?.openSystemFile === "function") {
        const opened = await Promise.resolve(
            openOptions ? shell.openSystemFile(validPath, openOptions) : shell.openSystemFile(validPath)
        );
        return opened === true;
    }
    if (typeof shell?.openVaultFile === "function") {
        const snapshot = await Promise.resolve(shell.getVaultSnapshot?.()).catch(() => null);
        const vaultPath = typeof snapshot?.vaultPath === "string" ? snapshot.vaultPath : "";
        const vaultRelativePath =
            vaultPath.length > 0 ? resolveVaultRelativePathFromSystemPath(validPath, vaultPath) : null;
        if (vaultRelativePath !== null) {
            const opened = await Promise.resolve(
                openOptions ? shell.openVaultFile(vaultRelativePath, openOptions) : shell.openVaultFile(vaultRelativePath)
            );
            return opened !== false;
        }
    }
    return false;
}

/**
 * @typedef {{
 *   childCount: number | null,
 *   createdAtMs: number | null,
 *   documentId: string | null,
 *   extension: string,
 *   isDir: boolean,
 *   isExecutable: boolean,
 *   isHidden: boolean,
 *   isNom: boolean,
 *   isReadonly: boolean,
 *   isSymlink: boolean,
 *   mimeType: string,
 *   modifiedAtMs: number | null,
 *   name: string,
 *   originalPath: string | null,
 *   path: string,
 *   permissionsText: string | null,
 *   sizeBytes: number,
 *   symlinkTarget: string | null,
 *   trashId: string | null,
 * }} ExplorerEntry
 */

/**
 * @typedef {{
 *   failed: Array<SystemFsBatchOutcome>,
 *   outcomes: Array<SystemFsBatchOutcome>,
 *   skipped: Array<SystemFsBatchOutcome>,
 *   succeeded: Array<SystemFsBatchOutcome>,
 * }} TransferBatchResult
 */

/**
 * @typedef {{
 *   canChmod: boolean,
 *   canCompress: boolean,
 *   canCopy: boolean,
 *   canDeleteNonNom: boolean,
 *   canMoveFolder: boolean,
 *   canOpenExternally: boolean,
 *   canOpenSystemFile: boolean,
 *   canOpenTerminal: boolean,
 *   canOpenVaultFile: boolean,
 *   canOpenWith: boolean,
 *   canRecents: boolean,
 *   canReveal: boolean,
 *   canTrash: boolean,
 *   canWatch: boolean,
 *   canWrite: boolean,
 *   homeLabel: string,
 *   homePath: string,
 *   mode: "system" | "vault",
 *   pathSeparator: "/" | "\\",
 *   platform: string,
 * }} ExplorerCapabilities
 */

/**
 * @typedef {{
 *   cancelJob: (jobId: string) => Promise<boolean>,
 *   compressEntries: (entries: ReadonlyArray<ExplorerEntry>, archiveName: string, parentDir: string, options?: { format?: string, jobId?: string }) => Promise<void>,
 *   copyEntries: (entries: ReadonlyArray<ExplorerEntry>, targetDir: string, options?: { conflictPolicy?: string, jobId?: string }) => Promise<TransferBatchResult>,
 *   createDirectory: (parentPath: string, name: string) => Promise<void>,
 *   createFile: (parentPath: string, name: string) => Promise<void>,
 *   deletePermanently: (entries: ReadonlyArray<ExplorerEntry>, options?: { jobId?: string }) => Promise<void>,
 *   duplicateEntries: (entries: ReadonlyArray<ExplorerEntry>, parentPath: string, siblingNames: Iterable<string>) => Promise<Array<string>>,
 *   emptyTrash: () => Promise<void>,
 *   getCapabilities: () => Promise<ExplorerCapabilities>,
 *   listDirectory: (dirPath: string, options?: { includeHidden?: boolean }) => Promise<{ entries: Array<ExplorerEntry>, parentPath: string | null, path: string, truncated: boolean }>,
 *   listOpenWithApps: (entryPath: string) => Promise<Array<SystemAppInfo>>,
 *   listPlaces: () => Promise<Array<SystemPlaceEntry>>,
 *   listRecents: () => Promise<Array<ExplorerEntry>>,
 *   listTrash: () => Promise<Array<ExplorerEntry>>,
 *   moveEntries: (entries: ReadonlyArray<ExplorerEntry>, targetDir: string, options?: { conflictPolicy?: string, jobId?: string }) => Promise<TransferBatchResult>,
 *   openEntry: (entry: ExplorerEntry, appId?: string | null) => Promise<void>,
 *   openExternally?: (entry: ExplorerEntry) => Promise<void>,
 *   openTerminal: (dirPath: string) => Promise<void>,
 *   renameEntry: (entry: ExplorerEntry, newName: string) => Promise<ExplorerEntry | null>,
 *   restoreTrashEntries: (trashIds: Array<string>) => Promise<void>,
 *   revealInExplorer: (entry: ExplorerEntry) => Promise<void>,
 *   searchDirectory: (rootPath: string, rawQuery: string, options?: { includeHidden?: boolean, jobId?: string }) => Promise<Array<ExplorerEntry>>,
 *   setExecutable: (entryPath: string, executable: boolean) => Promise<void>,
 *   statPath: (entryPath: string) => Promise<ExplorerEntry | null>,
 *   trashEntries: (entries: ReadonlyArray<ExplorerEntry>) => Promise<void>,
 *   unwatchDirectory: (watchId: string) => Promise<void>,
 *   watchDirectory: (dirPath: string) => Promise<string | null>,
 * }} ExplorerFsAdapter
 */
