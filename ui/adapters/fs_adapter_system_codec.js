// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure validation, normalization, and batch-outcome codec helpers for Stratomicon's
 * desktop `context.systemFs` adapter.
 */

import { MAX_JOB_ID_LENGTH } from "../domain/file_browser_constants.js";
import { boundOpenSiblingPaths } from "../domain/file_browser_formatters.js";
import {
    isSafeSingleSegment,
    isSafeSystemPath,
    isStrictAbsoluteSystemPath,
    isTildeShorthand,
    stripControlCharacters,
} from "../domain/file_browser_path_security.js";
import {
    expandHomeShorthand,
    extractBasename,
    extractLowercaseExtension,
    getParentPath,
    isSameOrDescendantPath,
    joinDirectoryPath,
    normalizePathCompareKey,
    resolveVaultRelativePathFromSystemPath,
} from "../domain/file_browser_paths.js";
import { appendBatchOutcome, normalizeTransferErrorCode } from "./fs_adapter_outcome_helpers.js";
import { resolvePlaceIconName } from "./fs_adapter_vault.js";

const MAX_LABEL_LENGTH = 128;
const MAX_PERMISSIONS_LENGTH = 64;
const MAX_RAW_OPEN_SIBLINGS = 20_000;
const VALID_CONFLICT_POLICIES = Object.freeze(new Set(["fail", "overwrite", "rename", "skip"]));
const WINDOWS_ABSOLUTE_PATTERN = /^[A-Za-z]:[\\/]/;

/**
 * Filters and sanitizes host `SystemAppInfo[]` entries returned by `listOpenWithApps`.
 * @param {unknown} rawApps Raw host app list.
 * @returns {Array<SystemAppInfo>}
 */
export function normalizeOpenWithApps(rawApps) {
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
export function normalizePlacesList(rawPlaces) {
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
            availableBytes:
                typeof place.availableBytes === "number" && Number.isFinite(place.availableBytes)
                    ? place.availableBytes
                    : null,
            busType: typeof place.busType === "string" && place.busType.length > 0 ? place.busType : null,
            canEject: Boolean(place.canEject),
            canUnmount: Boolean(place.canUnmount),
            deviceId: typeof place.deviceId === "string" && place.deviceId.length > 0 ? place.deviceId : null,
            freeBytes:
                typeof place.freeBytes === "number" && Number.isFinite(place.freeBytes)
                    ? place.freeBytes
                    : null,
            fsType: typeof place.fsType === "string" && place.fsType.length > 0 ? place.fsType : null,
            icon:
                typeof place.icon === "string" && place.icon.length > 0
                    ? place.icon
                    : resolvePlaceIconName(label),
            id: typeof place.id === "string" && place.id.length > 0 ? place.id : place.path,
            isReadOnly: Boolean(place.isReadOnly),
            isRemovable: Boolean(place.isRemovable),
            kind: typeof place.kind === "string" && place.kind.length > 0 ? place.kind : "user_dir",
            label,
            path: place.path,
            totalBytes:
                typeof place.totalBytes === "number" && Number.isFinite(place.totalBytes)
                    ? place.totalBytes
                    : null,
            volumeLabel:
                typeof place.volumeLabel === "string" && place.volumeLabel.length > 0
                    ? stripControlCharacters(place.volumeLabel, MAX_LABEL_LENGTH).trim() || null
                    : null,
        });
    }
    return places;
}

/**
 * Normalizes an arbitrary host array of `SystemFsEntry` items, skipping malformed records.
 * @param {unknown} rawEntries Candidate raw entries list.
 * @returns {Array<import("./fs_adapter.js").ExplorerEntry>}
 */
export function normalizeSystemEntries(rawEntries) {
    if (!Array.isArray(rawEntries)) {
        return [];
    }
    const entries = [];
    for (const item of rawEntries) {
        const normalized = normalizeSystemEntry(item);
        if (normalized !== null) {
            entries.push(normalized);
        }
    }
    return entries;
}

/**
 * Normalizes a host `SystemFsEntry` into a validated `ExplorerEntry` or `null`.
 * @param {SystemFsEntry | null | undefined} raw Raw host entry.
 * @returns {import("./fs_adapter.js").ExplorerEntry | null}
 */
export function normalizeSystemEntry(raw) {
    if (
        !raw ||
        typeof raw !== "object" ||
        typeof raw.path !== "string" ||
        isTildeShorthand(raw.path) ||
        !isSafeSystemPath(raw.path)
    ) {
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
 * Validates, deduplicates, and bounds absolute desktop sibling paths around `activeSystemPath`,
 * optionally excluding paths residing inside `activeVaultPath` when opening out-of-vault files.
 * @param {unknown} rawSiblings Candidate desktop sibling path list.
 * @param {string} activeSystemPath Validated absolute path of the opened file.
 * @param {{ activeVaultPath?: string, homePath?: string, separator?: "/" | "\\" }} [options] Path context.
 * @returns {Array<string> | null}
 */
export function normalizeSystemOpenSiblings(rawSiblings, activeSystemPath, options = {}) {
    if (!Array.isArray(rawSiblings) || rawSiblings.length === 0) {
        return null;
    }
    const homePath = typeof options?.homePath === "string" ? options.homePath : "";
    const separator = options?.separator === "\\" ? "\\" : "/";
    const excludeVaultRoot = isStrictAbsoluteSystemPath(options?.activeVaultPath)
        ? /** @type {string} */ (options.activeVaultPath)
        : "";
    const activeCompareKey = normalizePathCompareKey(activeSystemPath, "system");
    const seenKeys = new Set();
    /** @type {Array<string>} */
    const validPaths = [];
    let currentIndex = -1;
    const cappedLength = Math.min(rawSiblings.length, MAX_RAW_OPEN_SIBLINGS);
    for (let index = 0; index < cappedLength; index += 1) {
        const resolved = tryResolveSystemSiblingPath(rawSiblings[index], homePath, separator);
        if (resolved === null) {
            continue;
        }
        if (
            excludeVaultRoot.length > 0 &&
            isSameOrDescendantPath(excludeVaultRoot, resolved, "system", separator)
        ) {
            continue;
        }
        const compareKey = normalizePathCompareKey(resolved, "system");
        if (seenKeys.has(compareKey)) {
            continue;
        }
        seenKeys.add(compareKey);
        if (compareKey === activeCompareKey) {
            currentIndex = validPaths.length;
        }
        validPaths.push(resolved);
    }
    return currentIndex >= 0 ? boundOpenSiblingPaths(validPaths, currentIndex) : null;
}

/**
 * Classifies host `SystemFsBatchOutcome[]` arrays into succeeded, skipped, and failed buckets.
 * Synthesizes `"ok"` outcomes only when `rawOutcomes` is `undefined` or `null`; other non-array
 * values are treated as failed transfers with `errorCode: "transfer_failed"`.
 * @param {unknown} rawOutcomes Raw host transfer response.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Submitted source entries.
 * @param {string} targetDir Target directory path.
 * @param {"/" | "\\"} separator Platform path separator.
 * @returns {import("./fs_adapter.js").TransferBatchResult}
 */
export function normalizeTransferOutcomes(rawOutcomes, entries, targetDir, separator) {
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
        const rawErrorCode = typeof raw.errorCode === "string" ? raw.errorCode.trim() : "";
        const item = {
            destinationPath: typeof raw.destinationPath === "string" ? raw.destinationPath : null,
            errorCode: rawErrorCode.length > 0 ? normalizeTransferErrorCode(rawErrorCode) : null,
            sourcePath: raw.sourcePath,
            status: typeof raw.status === "string" ? raw.status : "error",
        };
        appendBatchOutcome(item, outcomes, succeeded, skipped, failed);
    }
    return { failed, outcomes, skipped, succeeded };
}

/**
 * Normalizes an arbitrary host array of `SystemTrashEntry` items, skipping malformed records.
 * @param {unknown} rawItems Candidate raw trash items.
 * @returns {Array<import("./fs_adapter.js").ExplorerEntry>}
 */
export function normalizeTrashEntries(rawItems) {
    if (!Array.isArray(rawItems)) {
        return [];
    }
    const items = [];
    for (const entry of rawItems) {
        const normalized = normalizeTrashEntry(entry);
        if (normalized !== null) {
            items.push(normalized);
        }
    }
    return items;
}

/**
 * Normalizes a host `SystemTrashEntry` into an `ExplorerEntry` or `null` when malformed.
 * @param {SystemTrashEntry | null | undefined} item Raw host trash item.
 * @returns {import("./fs_adapter.js").ExplorerEntry | null}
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
 * Projects desktop sibling paths residing inside `vaultPath` into deduplicated, bounded vault-relative
 * paths centered around `activeVaultRelativePath`, skipping out-of-vault, dotfile, and unsafe entries.
 * @param {unknown} rawSiblings Candidate desktop sibling path list.
 * @param {string} activeVaultRelativePath Opened file's vault-relative path.
 * @param {string} vaultPath Active Stratomicon vault root path.
 * @param {string} homePath Cached absolute home path.
 * @param {"/" | "\\"} separator Native platform separator.
 * @returns {Array<string> | null}
 */
export function projectSystemOpenSiblingsToVault(
    rawSiblings,
    activeVaultRelativePath,
    vaultPath,
    homePath,
    separator
) {
    if (!Array.isArray(rawSiblings) || rawSiblings.length === 0 || !isStrictAbsoluteSystemPath(vaultPath)) {
        return null;
    }
    const foldCase = separator === "\\";
    const activeCompareKey = foldCase ? activeVaultRelativePath.toLowerCase() : activeVaultRelativePath;
    const seen = new Set();
    /** @type {Array<string>} */
    const relativePaths = [];
    let currentIndex = -1;
    const cappedLength = Math.min(rawSiblings.length, MAX_RAW_OPEN_SIBLINGS);
    for (let index = 0; index < cappedLength; index += 1) {
        const resolved = tryResolveSystemSiblingPath(rawSiblings[index], homePath, separator);
        if (resolved === null) {
            continue;
        }
        const relativePath = resolveVaultRelativePathFromSystemPath(resolved, vaultPath);
        if (relativePath === null) {
            continue;
        }
        const dedupKey = foldCase ? relativePath.toLowerCase() : relativePath;
        if (seen.has(dedupKey)) {
            continue;
        }
        seen.add(dedupKey);
        if (dedupKey === activeCompareKey) {
            currentIndex = relativePaths.length;
        }
        relativePaths.push(relativePath);
    }
    return currentIndex >= 0 ? boundOpenSiblingPaths(relativePaths, currentIndex) : null;
}

/**
 * Validates and resolves an archive target path from a relative filename or absolute system path.
 * @param {unknown} archiveName User-entered archive filename or absolute path.
 * @param {unknown} parentDir Active directory when `archiveName` is relative.
 * @param {string} homePath Cached absolute home path.
 * @param {"/" | "\\"} separator Platform separator.
 * @returns {string}
 */
export function resolveArchiveTargetPath(archiveName, parentDir, homePath, separator) {
    if (typeof archiveName !== "string" || archiveName.length === 0) {
        throw new Error("Enter a valid archive filename.");
    }
    const hasExplicitParent = parentDir !== undefined && parentDir !== null && parentDir !== "";
    if (hasExplicitParent) {
        if (!isSafeSingleSegment(archiveName)) {
            throw new Error("Enter a valid archive filename without path separators or traversal.");
        }
        const validParent = resolveValidatedSystemPath(parentDir, homePath, separator);
        const joined = joinDirectoryPath(validParent, archiveName, "system", separator);
        return resolveValidatedSystemPath(joined, homePath, separator);
    }
    const trimmed = archiveName.trim();
    const isAbsolute =
        trimmed.startsWith("/") ||
        isTildeShorthand(trimmed) ||
        WINDOWS_ABSOLUTE_PATTERN.test(trimmed);
    if (!isAbsolute) {
        if (!isSafeSingleSegment(archiveName)) {
            throw new Error("Enter a valid archive filename without path separators or traversal.");
        }
        throw new Error("Invalid system path.");
    }
    if (
        trimmed === "~" ||
        trimmed.endsWith("/") ||
        trimmed.endsWith("\\") ||
        (isTildeShorthand(trimmed) && trimmed.slice(1).replace(/^[/\\]+/, "").length === 0)
    ) {
        throw new Error("Enter a valid archive filename without path separators or traversal.");
    }
    const resolved = resolveValidatedSystemPath(trimmed, homePath, separator);
    if (
        resolved.endsWith("/") ||
        resolved.endsWith("\\") ||
        getParentPath(resolved, "system") === null ||
        !isSafeSingleSegment(extractBasename(resolved))
    ) {
        throw new Error("Enter a valid archive filename without path separators or traversal.");
    }
    return resolved;
}

/**
 * Validates every entry path in `entries` via `resolveValidatedSystemPath`.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate explorer entries.
 * @param {string} homePath Cached absolute home path.
 * @param {"/" | "\\"} separator Platform separator.
 * @returns {Array<string>}
 */
export function resolveValidatedEntryPaths(entries, homePath, separator) {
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
export function resolveValidatedSystemPath(rawPath, homePath, separator) {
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
export function sanitizeJobId(rawJobId) {
    if (typeof rawJobId !== "string" || rawJobId.length === 0) {
        return "";
    }
    return stripControlCharacters(rawJobId, MAX_JOB_ID_LENGTH).trim();
}

/**
 * Sanitizes optional copy/move transfer options (`conflictPolicy`, `jobId`).
 * @param {unknown} options Raw caller options.
 * @returns {SystemTransferOptions}
 */
export function sanitizeTransferOptions(options) {
    if (!options || typeof options !== "object") {
        return {};
    }
    const record = /** @type {{ conflictPolicy?: unknown, jobId?: unknown }} */ (options);
    /** @type {SystemTransferOptions} */
    const clean = {};
    if (typeof record.conflictPolicy === "string" && VALID_CONFLICT_POLICIES.has(record.conflictPolicy)) {
        clean.conflictPolicy = /** @type {SystemTransferOptions["conflictPolicy"]} */ (record.conflictPolicy);
    }
    const safeJobId = sanitizeJobId(record.jobId);
    if (safeJobId.length > 0) {
        clean.jobId = safeJobId;
    }
    return clean;
}

/**
 * Non-throwing sibling path validator expanding `~` when `homePath` is known.
 * @param {unknown} rawPath Candidate sibling system path.
 * @param {string} homePath Cached absolute home path.
 * @param {"/" | "\\"} separator Native platform separator.
 * @returns {string | null}
 */
function tryResolveSystemSiblingPath(rawPath, homePath, separator) {
    if (typeof rawPath !== "string" || rawPath.length === 0) {
        return null;
    }
    const expanded =
        homePath.length > 0 && isTildeShorthand(rawPath)
            ? expandHomeShorthand(rawPath, homePath, separator)
            : rawPath;
    if (isTildeShorthand(expanded) || !isSafeSystemPath(expanded)) {
        return null;
    }
    return expanded;
}
