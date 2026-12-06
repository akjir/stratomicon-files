// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Dual-mode desktop and vault filesystem adapter factory for `stratomicon-files`.
 * Uses Stratomicon's desktop `context.systemFs` host API when available, falling back
 * automatically to `fs_adapter_vault.js` on Stratomicon v1 hosts.
 */

import {
    buildUniqueCopyName,
    expandHomeShorthand,
    extractLowercaseExtension,
    getParentPath,
    isSafeSingleSegment,
    isSafeSystemPath,
    joinDirectoryPath,
    matchesSearchFilter,
    parseSearchQuery,
    stripControlCharacters,
} from "./file_browser_model.js";
import { createVaultFallbackAdapter, resolvePlaceIconName } from "./fs_adapter_vault.js";

const MAX_JOB_ID_LENGTH = 128;
const MAX_LABEL_LENGTH = 128;
const MAX_PERMISSIONS_LENGTH = 64;
const MAX_RECENTS = 40;
const TRAILING_SEPARATORS_PATTERN = /[\\/]+$/;
const VALID_CONFLICT_POLICIES = Object.freeze(new Set(["fail", "overwrite", "rename", "skip"]));
const WINDOWS_ABSOLUTE_PATTERN = /^[A-Za-z]:[\\/]/;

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
 * Computes sequential collision-free duplicate names for legacy hosts that omit batch outcomes.
 * @param {ReadonlyArray<ExplorerEntry>} entries Entries being duplicated.
 * @param {Iterable<string>} siblingNames Existing sibling entry names.
 * @returns {Array<string>}
 */
function buildLegacyDuplicateNames(entries, siblingNames) {
    const occupied = new Set();
    for (const sibling of siblingNames ?? []) {
        occupied.add(String(sibling).toLowerCase());
    }
    const createdNames = [];
    for (const entry of entries) {
        const nextName = buildUniqueCopyName(entry.name, occupied, { alreadyLowercaseSet: true });
        occupied.add(nextName.toLowerCase());
        createdNames.push(nextName);
    }
    return createdNames;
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
        let rawCaps = null;
        if (typeof systemFs.getCapabilities === "function") {
            try {
                rawCaps = await systemFs.getCapabilities();
            } catch {
                rawCaps = null;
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
        if (homePlace && isSafeSystemPath(homePlace.path)) {
            cachedHomePath = homePlace.path;
        }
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
            const lowerTarget = targetArchive.toLowerCase();
            const format =
                typeof options?.format === "string" && options.format.length > 0
                    ? stripControlCharacters(options.format, 32).trim()
                    : lowerTarget.endsWith(".tar.gz") || lowerTarget.endsWith(".tgz")
                      ? "tar.gz"
                      : "zip";
            const safeJobId = sanitizeJobId(options?.jobId);
            const compressOptions = safeJobId ? { format, jobId: safeJobId } : { format };
            await systemFs.compressEntries(sourcePaths, targetArchive, compressOptions);
        },
        async copyEntries(entries, targetDir, options = {}) {
            if (typeof systemFs.copyEntries !== "function") {
                throw new Error("Copying entries requires Stratomicon system_fs:write support.");
            }
            const sourcePaths = resolveValidatedEntryPaths(entries, cachedHomePath, cachedSeparator);
            const validTargetDir = resolveValidatedSystemPath(targetDir, cachedHomePath, cachedSeparator);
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
            const deleteOptions = safeJobId ? { jobId: safeJobId } : undefined;
            await systemFs.deletePermanently(paths, deleteOptions);
        },
        async duplicateEntries(entries, parentPath, siblingNames) {
            if (typeof systemFs.copyEntries !== "function") {
                throw new Error("Duplicating entries requires Stratomicon system_fs:write support.");
            }
            const sourcePaths = resolveValidatedEntryPaths(entries, cachedHomePath, cachedSeparator);
            const validParent = resolveValidatedSystemPath(parentPath, cachedHomePath, cachedSeparator);
            const rawOutcomes = await systemFs.copyEntries(sourcePaths, validParent, { conflictPolicy: "rename" });
            const result = normalizeTransferOutcomes(rawOutcomes, entries, validParent, cachedSeparator);
            if (result.failed.length > 0) {
                const reason = result.failed[0].errorCode ?? "operation_failed";
                if (result.succeeded.length === 0) {
                    throw new Error(`Duplicate failed (${reason}).`);
                }
                throw new Error(
                    `Duplicated ${result.succeeded.length} item(s), ${result.failed.length} failed (${reason}).`
                );
            }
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
        getCapabilities,
        async listDirectory(dirPath, options = {}) {
            const validDirPath = resolveValidatedSystemPath(dirPath, cachedHomePath, cachedSeparator);
            const rawListing = await systemFs.listDirectory(validDirPath, {
                includeHidden: Boolean(options?.includeHidden),
            });
            const rawEntries = Array.isArray(rawListing?.entries) ? rawListing.entries : [];
            const entries = [];
            for (const item of rawEntries) {
                const normalized = normalizeSystemEntry(item);
                if (normalized !== null) {
                    entries.push(normalized);
                }
            }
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
            return {
                entries,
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
            const raw = await systemFs.listRecents({ limit: MAX_RECENTS });
            const entries = [];
            for (const item of Array.isArray(raw) ? raw : []) {
                const normalized = normalizeSystemEntry(item);
                if (normalized !== null) {
                    entries.push(normalized);
                }
            }
            return entries;
        },
        async listTrash() {
            if (typeof systemFs.listTrash !== "function") {
                return [];
            }
            const raw = await systemFs.listTrash();
            if (!Array.isArray(raw)) {
                return [];
            }
            const items = [];
            for (const entry of raw) {
                const normalized = normalizeTrashEntry(entry);
                if (normalized !== null) {
                    items.push(normalized);
                }
            }
            return items;
        },
        async moveEntries(entries, targetDir, options = {}) {
            if (typeof systemFs.moveEntries !== "function") {
                throw new Error("Moving entries requires Stratomicon system_fs:write support.");
            }
            const sourcePaths = resolveValidatedEntryPaths(entries, cachedHomePath, cachedSeparator);
            const validTargetDir = resolveValidatedSystemPath(targetDir, cachedHomePath, cachedSeparator);
            const rawOutcomes = await systemFs.moveEntries(
                sourcePaths,
                validTargetDir,
                sanitizeTransferOptions(options)
            );
            return normalizeTransferOutcomes(rawOutcomes, entries, validTargetDir, cachedSeparator);
        },
        async openEntry(entry, appId = null) {
            const validPath = resolveValidatedSystemPath(entry?.path, cachedHomePath, cachedSeparator);
            if (typeof systemFs.openWithApp === "function") {
                const safeAppId = typeof appId === "string" && appId.length > 0 ? appId : null;
                await systemFs.openWithApp(validPath, safeAppId);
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
                /** @type {{ extensions: string[], includeHidden: boolean, jobId?: string, maxResults: number, query: string }} */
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
                const results = await systemFs.searchDirectory(validRootPath, searchOptions);
                const entries = [];
                for (const item of Array.isArray(results) ? results : []) {
                    const normalized = normalizeSystemEntry(item);
                    if (normalized !== null) {
                        entries.push(normalized);
                    }
                }
                return entries;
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
                const raw = await systemFs.statPath(validPath);
                return normalizeSystemEntry(raw);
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
 * Extracts the final non-empty basename segment from a path after stripping trailing separators.
 * @param {unknown} rawPath Source path.
 * @returns {string}
 */
function extractBasename(rawPath) {
    if (typeof rawPath !== "string" || rawPath.length === 0) {
        return "";
    }
    const stripped = rawPath.replace(TRAILING_SEPARATORS_PATTERN, "");
    if (stripped.length === 0) {
        return "/";
    }
    const parts = stripped.split(/[\\/]/);
    return parts[parts.length - 1] ?? stripped;
}

/**
 * Returns true when `rawPath` uses a leading tilde home shorthand (`~`, `~/...`, `~\...`).
 * @param {string} rawPath Candidate path.
 * @returns {boolean}
 */
function isTildeShorthand(rawPath) {
    return rawPath === "~" || rawPath.startsWith("~/") || rawPath.startsWith("~\\");
}

/**
 * Filters and sanitizes host `SystemAppInfo[]` entries returned by `listOpenWithApps`.
 * @param {unknown} rawApps Raw host app list.
 * @returns {Array<SystemAppInfo>}
 */
function normalizeOpenWithApps(rawApps) {
    if (!Array.isArray(rawApps)) {
        return [];
    }
    const apps = [];
    for (const app of rawApps) {
        if (!app || typeof app !== "object" || typeof app.id !== "string" || app.id.length === 0) {
            continue;
        }
        const rawName = typeof app.name === "string" ? app.name : app.id;
        const cleanName = stripControlCharacters(rawName, MAX_LABEL_LENGTH).trim();
        apps.push({
            id: app.id,
            isDefault: Boolean(app.isDefault),
            name: cleanName || app.id,
        });
    }
    return apps;
}

/**
 * Filters and sanitizes host `SystemPlaceEntry[]` items returned by `listPlaces`.
 * @param {unknown} rawPlaces Raw host places list.
 * @returns {Array<SystemPlaceEntry>}
 */
function normalizePlacesList(rawPlaces) {
    if (!Array.isArray(rawPlaces)) {
        return [];
    }
    const places = [];
    for (const place of rawPlaces) {
        if (
            !place ||
            typeof place !== "object" ||
            typeof place.path !== "string" ||
            isTildeShorthand(place.path) ||
            !isSafeSystemPath(place.path)
        ) {
            continue;
        }
        const fallbackLabel = extractBasename(place.path) || place.path;
        const cleanLabel = stripControlCharacters(
            typeof place.label === "string" ? place.label : fallbackLabel,
            MAX_LABEL_LENGTH
        ).trim();
        const label = cleanLabel || fallbackLabel;
        places.push({
            icon:
                typeof place.icon === "string" && place.icon.length > 0
                    ? place.icon
                    : resolvePlaceIconName(label),
            id: typeof place.id === "string" && place.id.length > 0 ? place.id : place.path,
            kind: typeof place.kind === "string" && place.kind.length > 0 ? place.kind : "user_dir",
            label,
            path: place.path,
        });
    }
    return places;
}

/**
 * Normalizes a host `SystemFsEntry` into a validated `ExplorerEntry` or `null`.
 * @param {SystemFsEntry | null | undefined} raw Raw host entry.
 * @returns {ExplorerEntry | null}
 */
function normalizeSystemEntry(raw) {
    if (!raw || typeof raw !== "object" || typeof raw.path !== "string" || !isSafeSystemPath(raw.path)) {
        return null;
    }
    const fallbackName = extractBasename(raw.path) || raw.path;
    const rawName = typeof raw.name === "string" && raw.name.length > 0 ? raw.name : fallbackName;
    const name = stripControlCharacters(rawName).trim() || fallbackName;
    const isDir = Boolean(raw.isDir);
    const rawExtension =
        typeof raw.extension === "string"
            ? stripControlCharacters(raw.extension).trim().replace(/^\.+/, "").toLowerCase()
            : "";
    const extension = isDir ? "" : rawExtension || extractLowercaseExtension(name);
    return {
        childCount:
            typeof raw.childCount === "number" && Number.isFinite(raw.childCount) && raw.childCount >= 0
                ? Math.floor(raw.childCount)
                : null,
        createdAtMs:
            typeof raw.createdAtMs === "number" && Number.isFinite(raw.createdAtMs) ? raw.createdAtMs : null,
        documentId: null,
        extension,
        isDir,
        isExecutable: Boolean(raw.isExecutable),
        isHidden: Boolean(raw.isHidden || name.startsWith(".")),
        isNom: !isDir && extension === "nom",
        isReadonly: Boolean(raw.isReadonly),
        isSymlink: Boolean(raw.isSymlink),
        mimeType: typeof raw.mimeType === "string" ? stripControlCharacters(raw.mimeType, MAX_LABEL_LENGTH) : "",
        modifiedAtMs:
            typeof raw.modifiedAtMs === "number" && Number.isFinite(raw.modifiedAtMs) ? raw.modifiedAtMs : null,
        name,
        originalPath: null,
        path: raw.path,
        permissionsText:
            typeof raw.permissionsText === "string"
                ? stripControlCharacters(raw.permissionsText, MAX_PERMISSIONS_LENGTH)
                : null,
        sizeBytes:
            typeof raw.sizeBytes === "number" && Number.isFinite(raw.sizeBytes) && raw.sizeBytes >= 0
                ? raw.sizeBytes
                : 0,
        symlinkTarget:
            typeof raw.symlinkTarget === "string" ? stripControlCharacters(raw.symlinkTarget) : null,
        trashId: null,
    };
}

/**
 * Classifies host `SystemFsBatchOutcome[]` arrays into succeeded, skipped, and failed buckets.
 * Synthesizes `"ok"` outcomes only when `rawOutcomes` is `undefined` or `null`; other non-array
 * values are treated as failed transfers with `errorCode: "transfer_failed"`.
 * @param {unknown} rawOutcomes Raw host transfer response.
 * @param {ReadonlyArray<ExplorerEntry>} entries Submitted source entries.
 * @param {string} targetDir Target directory path.
 * @param {"/" | "\\"} separator Platform path separator.
 * @returns {TransferBatchResult}
 */
function normalizeTransferOutcomes(rawOutcomes, entries, targetDir, separator) {
    if (rawOutcomes === undefined || rawOutcomes === null) {
        const synthesized = entries.map((entry) => ({
            destinationPath: joinDirectoryPath(targetDir, entry.name, "system", separator),
            errorCode: null,
            sourcePath: entry.path,
            status: "ok",
        }));
        return { failed: [], outcomes: synthesized, skipped: [], succeeded: synthesized };
    }
    if (!Array.isArray(rawOutcomes)) {
        const failedItems = entries.map((entry) => ({
            destinationPath: null,
            errorCode: "transfer_failed",
            sourcePath: entry.path,
            status: "error",
        }));
        return { failed: failedItems, outcomes: failedItems, skipped: [], succeeded: [] };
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
 * Normalizes a host `SystemTrashEntry` into an `ExplorerEntry` or `null` when malformed.
 * @param {SystemTrashEntry | null | undefined} item Raw host trash item.
 * @returns {ExplorerEntry | null}
 */
function normalizeTrashEntry(item) {
    if (!item || typeof item !== "object") {
        return null;
    }
    const trashPath = typeof item.trashPath === "string" && item.trashPath.length > 0 ? item.trashPath : "";
    const trashId = typeof item.id === "string" && item.id.length > 0 ? item.id : "";
    const entryPath = trashPath || trashId;
    if (entryPath.length === 0) {
        return null;
    }
    const fallbackName = extractBasename(entryPath) || entryPath;
    const rawName = typeof item.name === "string" && item.name.length > 0 ? item.name : fallbackName;
    const name = stripControlCharacters(rawName).trim() || fallbackName;
    const isDir = Boolean(item.isDir);
    const extension = isDir ? "" : extractLowercaseExtension(name);
    return {
        childCount: null,
        createdAtMs: null,
        documentId: null,
        extension,
        isDir,
        isExecutable: false,
        isHidden: false,
        isNom: !isDir && extension === "nom",
        isReadonly: false,
        isSymlink: false,
        mimeType: "",
        modifiedAtMs:
            typeof item.deletedAtMs === "number" && Number.isFinite(item.deletedAtMs)
                ? item.deletedAtMs
                : null,
        name,
        originalPath:
            typeof item.originalPath === "string" ? stripControlCharacters(item.originalPath) : null,
        path: entryPath,
        permissionsText: null,
        sizeBytes:
            typeof item.sizeBytes === "number" && Number.isFinite(item.sizeBytes) && item.sizeBytes >= 0
                ? item.sizeBytes
                : 0,
        symlinkTarget: null,
        trashId: trashId || entryPath,
    };
}

/**
 * Validates and resolves an archive target path from a relative filename or absolute system path.
 * @param {unknown} archiveName User-entered archive filename or absolute path.
 * @param {unknown} parentDir Active directory when `archiveName` is relative.
 * @param {string} homePath Cached absolute home path.
 * @param {"/" | "\\"} separator Platform separator.
 * @returns {string}
 */
function resolveArchiveTargetPath(archiveName, parentDir, homePath, separator) {
    if (typeof archiveName !== "string" || archiveName.length === 0) {
        throw new Error("Enter a valid archive filename.");
    }
    const isAbsolute =
        archiveName.startsWith("/") ||
        isTildeShorthand(archiveName) ||
        WINDOWS_ABSOLUTE_PATTERN.test(archiveName);
    if (isAbsolute) {
        return resolveValidatedSystemPath(archiveName, homePath, separator);
    }
    if (!isSafeSingleSegment(archiveName)) {
        throw new Error("Enter a valid archive filename without path separators or traversal.");
    }
    const validParent = resolveValidatedSystemPath(parentDir, homePath, separator);
    const joined = joinDirectoryPath(validParent, archiveName, "system", separator);
    return resolveValidatedSystemPath(joined, homePath, separator);
}

/**
 * Validates every entry path in `entries` via `resolveValidatedSystemPath`.
 * @param {ReadonlyArray<ExplorerEntry>} entries Candidate explorer entries.
 * @param {string} homePath Cached absolute home path.
 * @param {"/" | "\\"} separator Platform separator.
 * @returns {Array<string>}
 */
function resolveValidatedEntryPaths(entries, homePath, separator) {
    if (!Array.isArray(entries)) {
        throw new Error("Invalid entry list.");
    }
    return entries.map((entry) => resolveValidatedSystemPath(entry?.path, homePath, separator));
}

/**
 * Expands a leading `~` when `homePath` is known, rejects unexpanded `~` or unsafe paths, and returns the validated path.
 * @param {unknown} rawPath Candidate desktop path.
 * @param {string} homePath Known absolute home path (`""` when unknown).
 * @param {"/" | "\\"} separator Native platform separator.
 * @returns {string}
 */
function resolveValidatedSystemPath(rawPath, homePath, separator) {
    if (typeof rawPath !== "string" || rawPath.length === 0) {
        throw new Error("Invalid system path.");
    }
    const expanded =
        homePath.length > 0 && isTildeShorthand(rawPath)
            ? expandHomeShorthand(rawPath, homePath, separator)
            : rawPath;
    if (isTildeShorthand(expanded) || !isSafeSystemPath(expanded)) {
        throw new Error("Invalid system path.");
    }
    return expanded;
}

/**
 * Sanitizes an optional host job identifier or returns `""` when empty or invalid.
 * @param {unknown} rawJobId Candidate job ID.
 * @returns {string}
 */
function sanitizeJobId(rawJobId) {
    if (typeof rawJobId !== "string" || rawJobId.length === 0) {
        return "";
    }
    return stripControlCharacters(rawJobId, MAX_JOB_ID_LENGTH).trim();
}

/**
 * Sanitizes optional copy/move transfer options (`conflictPolicy`, `jobId`).
 * @param {unknown} options Raw caller options.
 * @returns {{ conflictPolicy?: string, jobId?: string }}
 */
function sanitizeTransferOptions(options) {
    if (!options || typeof options !== "object") {
        return {};
    }
    const record = /** @type {{ conflictPolicy?: unknown, jobId?: unknown }} */ (options);
    /** @type {{ conflictPolicy?: string, jobId?: string }} */
    const clean = {};
    if (typeof record.conflictPolicy === "string" && VALID_CONFLICT_POLICIES.has(record.conflictPolicy)) {
        clean.conflictPolicy = record.conflictPolicy;
    }
    const safeJobId = sanitizeJobId(record.jobId);
    if (safeJobId.length > 0) {
        clean.jobId = safeJobId;
    }
    return clean;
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
