// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Dual-mode desktop and vault filesystem adapter factory for `stratomicon-files`.
 * Uses Stratomicon's desktop `context.systemFs` host API when available, falling back
 * automatically to `fs_adapter_vault.js` on Stratomicon v1 hosts.
 */

import {
    buildUniqueCopyName,
    extractLowercaseExtension,
    getParentPath,
    isSafeSingleSegment,
    isSafeSystemPath,
    joinDirectoryPath,
    matchesSearchFilter,
    parseSearchQuery,
} from "./file_browser_model.js";
import { createVaultFallbackAdapter, resolvePlaceIconName } from "./fs_adapter_vault.js";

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
 * Creates the desktop System-FS adapter delegating directly to Stratomicon's `context.systemFs` API.
 * @param {ShellPluginContext} context Host plugin context.
 * @param {Readonly<SystemFsHostApi>} systemFs Desktop filesystem host API.
 * @returns {ExplorerFsAdapter}
 */
function createSystemFsAdapter(context, systemFs) {
    const { shell } = context;
    let cachedHomePath = "";
    let cachedSeparator = /** @type {"/" | "\\"} */ ("/");

    /** @returns {Promise<ExplorerCapabilities>} */
    const getCapabilities = async () => {
        const rawCaps =
            typeof systemFs.getCapabilities === "function"
                ? await systemFs.getCapabilities()
                : null;
        const places = typeof systemFs.listPlaces === "function" ? await systemFs.listPlaces() : [];
        const homePlace = places.find((place) => place.kind === "home") ?? places[0] ?? null;
        cachedHomePath = homePlace?.path ?? cachedHomePath;
        const platform = rawCaps?.platform || shell.getPlatformCapabilities?.()?.platform || "linux";
        const separator = rawCaps?.pathSeparator === "\\" ? "\\" : "/";
        cachedSeparator = separator;
        return {
            canChmod: Boolean(rawCaps?.canChmod && typeof systemFs.setExecutable === "function"),
            canCompress: Boolean(rawCaps?.canCompress && typeof systemFs.compressEntries === "function"),
            canCopy: Boolean(rawCaps?.canWrite && typeof systemFs.copyEntries === "function"),
            canDeleteNonNom: Boolean(rawCaps?.canWrite && typeof systemFs.deletePermanently === "function"),
            canMoveFolder: Boolean(rawCaps?.canWrite && typeof systemFs.moveEntries === "function"),
            canOpenTerminal: Boolean(rawCaps?.canOpenTerminal && typeof systemFs.openTerminal === "function"),
            canOpenWith: Boolean(rawCaps?.canOpenWith && typeof systemFs.listOpenWithApps === "function"),
            canRecents: Boolean(rawCaps?.canRecents && typeof systemFs.listRecents === "function"),
            canReveal: false,
            canTrash: Boolean(rawCaps?.canTrash && typeof systemFs.trashEntries === "function"),
            canWatch: Boolean(rawCaps?.canWatch && typeof systemFs.watchDirectory === "function"),
            canWrite: Boolean(rawCaps?.canWrite),
            homeLabel: "~",
            homePath: cachedHomePath || (separator === "\\" ? "C:\\" : "/"),
            mode: "system",
            pathSeparator: separator,
            platform,
        };
    };

    return {
        async cancelJob(jobId) {
            if (typeof systemFs.cancelJob === "function") {
                return Boolean(await systemFs.cancelJob(jobId));
            }
            return false;
        },
        async compressEntries(entries, archiveName, parentDir, options = {}) {
            if (typeof systemFs.compressEntries !== "function") {
                throw new Error("Archive compression requires Stratomicon system_fs:write support.");
            }
            const targetArchive =
                archiveName.includes("/") || archiveName.includes("\\")
                    ? archiveName
                    : joinDirectoryPath(parentDir, archiveName, "system", cachedSeparator);
            const lowerTarget = targetArchive.toLowerCase();
            const format =
                typeof options.format === "string" && options.format.length > 0
                    ? options.format
                    : lowerTarget.endsWith(".tar.gz") || lowerTarget.endsWith(".tgz")
                      ? "tar.gz"
                      : "zip";
            const compressOptions = options.jobId ? { format, jobId: options.jobId } : { format };
            await systemFs.compressEntries(
                entries.map((entry) => entry.path),
                targetArchive,
                compressOptions
            );
        },
        async copyEntries(entries, targetDir, options = {}) {
            if (typeof systemFs.copyEntries !== "function") {
                throw new Error("Copying entries requires Stratomicon system_fs:write support.");
            }
            const rawOutcomes = await systemFs.copyEntries(
                entries.map((entry) => entry.path),
                targetDir,
                options
            );
            return normalizeTransferOutcomes(rawOutcomes, entries, targetDir, cachedSeparator);
        },
        async createDirectory(parentPath, name) {
            if (!isSafeSingleSegment(name)) {
                throw new Error("Enter a valid folder name without path separators or traversal.");
            }
            if (typeof systemFs.createDirectory !== "function") {
                throw new Error("Folder creation is unavailable.");
            }
            await systemFs.createDirectory(parentPath, name);
        },
        async createFile(parentPath, name) {
            if (!isSafeSingleSegment(name)) {
                throw new Error("Enter a valid file name without path separators or traversal.");
            }
            if (typeof systemFs.createFile !== "function") {
                throw new Error("File creation is unavailable.");
            }
            await systemFs.createFile(parentPath, name);
        },
        async deletePermanently(entries, options = {}) {
            if (typeof systemFs.deletePermanently !== "function") {
                throw new Error("Permanent deletion requires Stratomicon system_fs:write support.");
            }
            const deleteOptions = options.jobId ? { jobId: options.jobId } : undefined;
            await systemFs.deletePermanently(
                entries.map((entry) => entry.path),
                deleteOptions
            );
        },
        async duplicateEntries(entries, parentPath, siblingNames) {
            if (typeof systemFs.copyEntries !== "function") {
                throw new Error("Duplicating entries requires Stratomicon system_fs:write support.");
            }
            const rawOutcomes = await systemFs.copyEntries(
                entries.map((entry) => entry.path),
                parentPath,
                { conflictPolicy: "rename" }
            );
            const result = normalizeTransferOutcomes(rawOutcomes, entries, parentPath, cachedSeparator);
            if (result.succeeded.length === 0 && result.failed.length > 0) {
                throw new Error(`Duplicate failed (${result.failed[0].errorCode ?? "operation_failed"}).`);
            }
            if (Array.isArray(rawOutcomes)) {
                return result.succeeded.map(
                    (outcome) => outcome.destinationPath?.split(/[\\/]/).pop() ?? outcome.sourcePath
                );
            }
            return entries.map((entry) => buildUniqueCopyName(entry.name, siblingNames));
        },
        async emptyTrash() {
            if (typeof systemFs.emptyTrash !== "function") {
                throw new Error("Emptying Trash requires Stratomicon system_fs:trash support.");
            }
            await systemFs.emptyTrash();
        },
        getCapabilities,
        async listDirectory(dirPath, options = {}) {
            if (!isSafeSystemPath(dirPath)) {
                throw new Error("Invalid directory path.");
            }
            const rawListing = await systemFs.listDirectory(dirPath, {
                includeHidden: Boolean(options.includeHidden),
            });
            return {
                entries: (rawListing?.entries ?? [])
                    .map((item) => normalizeSystemEntry(item))
                    .filter((item) => item !== null),
                parentPath: rawListing?.parentPath ?? getParentPath(dirPath, "system"),
                path: rawListing?.path || dirPath,
                truncated: Boolean(rawListing?.truncated),
            };
        },
        async listOpenWithApps(entryPath) {
            if (typeof systemFs.listOpenWithApps !== "function") {
                return [];
            }
            const apps = await systemFs.listOpenWithApps(entryPath);
            return Array.isArray(apps) ? apps : [];
        },
        async listPlaces() {
            if (typeof systemFs.listPlaces !== "function") {
                return [];
            }
            const places = await systemFs.listPlaces();
            if (!Array.isArray(places)) {
                return [];
            }
            const homePlace = places.find((place) => place.kind === "home");
            if (homePlace?.path) {
                cachedHomePath = homePlace.path;
            }
            return places.map((place) => ({
                icon: place.icon || resolvePlaceIconName(place.label),
                id: place.id,
                kind: place.kind,
                label: place.label,
                path: place.path,
            }));
        },
        async listRecents() {
            if (typeof systemFs.listRecents !== "function") {
                return [];
            }
            const raw = await systemFs.listRecents({ limit: MAX_RECENTS });
            return (Array.isArray(raw) ? raw : [])
                .map((item) => normalizeSystemEntry(item))
                .filter((item) => item !== null);
        },
        async listTrash() {
            if (typeof systemFs.listTrash !== "function") {
                return [];
            }
            const raw = await systemFs.listTrash();
            if (!Array.isArray(raw)) {
                return [];
            }
            return raw.map((item) => ({
                childCount: item.isDir ? 0 : null,
                createdAtMs: null,
                documentId: null,
                extension: item.isDir ? "" : extractLowercaseExtension(item.name),
                isDir: Boolean(item.isDir),
                isExecutable: false,
                isHidden: false,
                isNom: false,
                isReadonly: false,
                isSymlink: false,
                mimeType: "",
                modifiedAtMs: item.deletedAtMs ?? null,
                name: item.name,
                originalPath: item.originalPath,
                path: item.trashPath || item.id,
                permissionsText: null,
                sizeBytes: Number.isFinite(item.sizeBytes) ? item.sizeBytes : 0,
                symlinkTarget: null,
                trashId: item.id,
            }));
        },
        async moveEntries(entries, targetDir, options = {}) {
            if (typeof systemFs.moveEntries !== "function") {
                throw new Error("Moving entries requires Stratomicon system_fs:write support.");
            }
            const rawOutcomes = await systemFs.moveEntries(
                entries.map((entry) => entry.path),
                targetDir,
                options
            );
            return normalizeTransferOutcomes(rawOutcomes, entries, targetDir, cachedSeparator);
        },
        async openEntry(entry, appId = null) {
            if (typeof systemFs.openWithApp === "function") {
                await systemFs.openWithApp(entry.path, appId);
                return;
            }
            throw new Error("Opening files externally requires Stratomicon os:launch support.");
        },
        async openTerminal(dirPath) {
            if (typeof systemFs.openTerminal !== "function") {
                throw new Error("Open Terminal Here requires Stratomicon os:launch support.");
            }
            await systemFs.openTerminal(dirPath);
        },
        async renameEntry(entry, newName) {
            if (!isSafeSingleSegment(newName)) {
                throw new Error("Enter a valid name without path separators or traversal.");
            }
            if (typeof systemFs.renameEntry !== "function") {
                throw new Error("Renaming entries requires Stratomicon system_fs:write support.");
            }
            const updated = await systemFs.renameEntry(entry.path, newName);
            return updated && typeof updated === "object" ? normalizeSystemEntry(/** @type {SystemFsEntry} */ (updated)) : null;
        },
        async restoreTrashEntries(trashIds) {
            if (typeof systemFs.restoreTrashEntries !== "function") {
                throw new Error("Restoring Trash entries requires Stratomicon system_fs:trash support.");
            }
            await systemFs.restoreTrashEntries(trashIds);
        },
        async revealInExplorer() {
            throw new Error("Reveal in system explorer is only available for vault-relative entries.");
        },
        async searchDirectory(rootPath, rawQuery, options = {}) {
            const parsed = parseSearchQuery(rawQuery);
            if (typeof systemFs.searchDirectory === "function") {
                /** @type {{ extensions: string[], includeHidden: boolean, jobId?: string, maxResults: number, query: string }} */
                const searchOptions = {
                    extensions: parsed.extensions,
                    includeHidden: Boolean(options.includeHidden),
                    maxResults: 500,
                    query: parsed.nameQuery,
                };
                if (typeof options.jobId === "string" && options.jobId.length > 0) {
                    searchOptions.jobId = options.jobId;
                }
                const results = await systemFs.searchDirectory(rootPath, searchOptions);
                return (Array.isArray(results) ? results : [])
                    .map((item) => normalizeSystemEntry(item))
                    .filter((item) => item !== null);
            }
            const listing = await this.listDirectory(rootPath, options);
            return listing.entries.filter((entry) => matchesSearchFilter(entry, parsed));
        },
        async setExecutable(entryPath, executable) {
            if (typeof systemFs.setExecutable !== "function") {
                throw new Error("Changing executable permissions requires Stratomicon system_fs:write support.");
            }
            await systemFs.setExecutable(entryPath, executable);
        },
        async statPath(entryPath) {
            if (typeof systemFs.statPath !== "function" || !isSafeSystemPath(entryPath)) {
                return null;
            }
            try {
                const raw = await systemFs.statPath(entryPath);
                return normalizeSystemEntry(raw);
            } catch {
                return null;
            }
        },
        async trashEntries(entries) {
            if (typeof systemFs.trashEntries !== "function") {
                throw new Error("Moving items to Trash requires Stratomicon system_fs:trash support.");
            }
            await systemFs.trashEntries(entries.map((entry) => entry.path));
        },
        async unwatchDirectory(watchId) {
            if (typeof systemFs.unwatchDirectory === "function") {
                await systemFs.unwatchDirectory(watchId);
            }
        },
        async watchDirectory(dirPath) {
            if (typeof systemFs.watchDirectory === "function") {
                return systemFs.watchDirectory(dirPath);
            }
            return null;
        },
    };
}

/**
 * Normalizes a host `SystemFsEntry` into a validated `ExplorerEntry` or `null`.
 * @param {SystemFsEntry | null | undefined} raw Raw host entry.
 * @returns {ExplorerEntry | null}
 */
function normalizeSystemEntry(raw) {
    if (!raw || typeof raw !== "object" || !isSafeSystemPath(raw.path)) {
        return null;
    }
    const name =
        typeof raw.name === "string" && raw.name.length > 0
            ? raw.name
            : raw.path.split(/[\\/]/).pop() ?? raw.path;
    const isDir = Boolean(raw.isDir);
    const extension = isDir ? "" : (raw.extension || extractLowercaseExtension(name)).toLowerCase();
    return {
        childCount: typeof raw.childCount === "number" ? raw.childCount : null,
        createdAtMs: typeof raw.createdAtMs === "number" ? raw.createdAtMs : null,
        documentId: null,
        extension,
        isDir,
        isExecutable: Boolean(raw.isExecutable),
        isHidden: Boolean(raw.isHidden || name.startsWith(".")),
        isNom: !isDir && extension === "nom",
        isReadonly: Boolean(raw.isReadonly),
        isSymlink: Boolean(raw.isSymlink),
        mimeType: typeof raw.mimeType === "string" ? raw.mimeType : "",
        modifiedAtMs: typeof raw.modifiedAtMs === "number" ? raw.modifiedAtMs : null,
        name,
        originalPath: null,
        path: raw.path,
        permissionsText: typeof raw.permissionsText === "string" ? raw.permissionsText : null,
        sizeBytes: typeof raw.sizeBytes === "number" && Number.isFinite(raw.sizeBytes) ? raw.sizeBytes : 0,
        symlinkTarget: typeof raw.symlinkTarget === "string" ? raw.symlinkTarget : null,
        trashId: null,
    };
}

/**
 * Classifies host `SystemFsBatchOutcome[]` arrays into succeeded, skipped, and failed buckets.
 * Synthesizes `"ok"` outcomes when a legacy mock returns `undefined`.
 * @param {unknown} rawOutcomes Raw host transfer response.
 * @param {ReadonlyArray<ExplorerEntry>} entries Submitted source entries.
 * @param {string} targetDir Target directory path.
 * @param {"/" | "\\"} separator Platform path separator.
 * @returns {TransferBatchResult}
 */
function normalizeTransferOutcomes(rawOutcomes, entries, targetDir, separator) {
    if (!Array.isArray(rawOutcomes)) {
        const synthesized = entries.map((entry) => ({
            destinationPath: joinDirectoryPath(targetDir, entry.name, "system", separator),
            errorCode: null,
            sourcePath: entry.path,
            status: "ok",
        }));
        return { failed: [], outcomes: synthesized, skipped: [], succeeded: synthesized };
    }
    /** @type {Array<SystemFsBatchOutcome>} */
    const outcomes = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const succeeded = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const skipped = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const failed = [];
    for (const raw of rawOutcomes) {
        if (!raw || typeof raw !== "object" || typeof raw.sourcePath !== "string") {
            continue;
        }
        const item = {
            destinationPath: typeof raw.destinationPath === "string" ? raw.destinationPath : null,
            errorCode: typeof raw.errorCode === "string" ? raw.errorCode : null,
            sourcePath: raw.sourcePath,
            status: typeof raw.status === "string" ? raw.status : "error",
        };
        outcomes.push(item);
        if (item.status === "ok") {
            succeeded.push(item);
        } else if (item.status === "skipped") {
            skipped.push(item);
        } else {
            failed.push(item);
        }
    }
    return { failed, outcomes, skipped, succeeded };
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
 *   canOpenTerminal: boolean,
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
